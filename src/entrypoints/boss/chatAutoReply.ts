import { ref } from 'vue'

import { counter } from '@/message'
import { delay } from '@/utils'
import { parseGptJson } from '@/utils/ai'
import { logger } from '@/utils/logger'

import {
  agentBoardDumpDiagnostics,
  agentBoardGetWorkerCount,
  agentBoardInitWorkerCount,
  agentBoardOnViewAgentLog,
  agentBoardOnWorkerCountChange,
  agentBoardSetAgent,
  agentBoardSetSystem,
  agentBoardSetWorker,
  agentBoardTouch,
  replyAgentId,
} from './agentBoard'
import type { AgentStage, AgentStatus } from './agentBoard'
import {
  autoReplyStats,
  clearNeedHumanAttention,
  mountAutoReplyLogPanel,
  pushAutoReplyLog,
  pushNeedHumanAttention,
  pushResumeSentRecord,
  refreshAutoReplyToolbar,
  registerAutoReplyToolbar,
  setAutoReplyStats,
  setContactResolver,
  showAgentLogs,
} from './autoReplyLog'
import type { AutoReplyLogAction, AutoReplyLogLevel } from './autoReplyLog'
import type { GeekChatClientManager } from './chat'
import type { BossHelperCtx } from './index'
import {
  acceptExchangeCard,
  acceptJobLocation,
  getBossData,
  getChatHistory,
  getGeekChatFriendIds,
  getGeekChatInbox,
  getGeekFriendList,
  getJobDetail,
  getResumeList,
  sendResumeToBoss,
} from './requests'
import type { BossChatHistoryMessage, BossGeekFriend, ExchangeAcceptType } from './requests'

const PROCESSED_MIDS_KEY = 'local:ai-reply-mids-v2'
const ACCEPTED_CARDS_KEY = 'local:auto-accepted-cards'
const RUNNING_KEY = 'local:auto-reply-running'
const PENDING_KEY = 'local:auto-reply-pending'
const MAX_PROCESSED_MIDS = 1200
const MAX_PENDING = 300
const TURN_MERGE_MS = 2500 // 同一 HR 连续消息合并窗口
const MAX_REPLIES_PER_TURN = 3 // 单次最多回复条数
const MAX_MSGS_PER_TURN = 8 // 单次带入 AI 的最大消息数
const MAX_SCAN_CONVERSATIONS = 60 // 每批处理的会话数
const AI_REPLY_TIMEOUT_MS = 30_000 // AI 生成回复超时时间，防止队列卡住
const REPLY_STATS_KEY = 'local:auto-reply-stats'
const STATS_REFRESH_MS = 60_000 // 顶部统计每 60 秒刷新一次
const DUP_WINDOW_MS = 10_000 // 相同 HR 消息重复跳过窗口（仅短窗口）
const MAX_HISTORY = 60 // 每会话保留的最近对话轮数（尽量把完整对话传给 AI）
const MAX_HISTORY_CHARS = 8000 // 传给 AI 的完整对话字符上限
const CLOSING_LINE = '好的，感谢您的时间，祝顺利～' // HR 明确拒绝/结束时的简短收尾，不争取
const ATTACHED_FLAG = '__bhAutoReplyAttached'

interface ConvTurn {
  role: 'hr' | 'me'
  text: string
}

interface ChatJobInfo {
  title?: string
  salary?: string
  company?: string
  location?: string
  jobId?: string
  lid?: string
  url?: string
  description?: string
  experience?: string
  degree?: string
}

/** 从聊天历史的岗位卡片消息（body.jobDesc）提取真实招聘岗位信息 */
function extractJobInfoFromHistory(rawHistory: any[]): ChatJobInfo | undefined {
  for (let i = rawHistory.length - 1; i >= 0; i--) {
    const jd = (rawHistory[i] as any)?.body?.jobDesc
    if (!jd || typeof jd !== 'object') continue
    const title = String(jd.title ?? jd.jobName ?? '').trim()
    const salary = String(jd.salary ?? '').trim()
    const company = String(jd.company ?? jd.brandName ?? '').trim()
    const location = String(jd.city ?? jd.locationName ?? jd.address ?? '').trim()
    const jobId = String(jd.jobId ?? '').trim()
    const lid = String(jd.lid ?? '').trim()
    const url = String(jd.url ?? '').trim()
    const description = String(jd.content ?? jd.description ?? jd.postDescription ?? '').trim()
    const experience = String(jd.experience ?? jd.experienceName ?? '').trim()
    const degree = String(jd.education ?? jd.degreeName ?? '').trim()
    if (title || salary || company || location || description || lid) {
      return { title, salary, company, location, jobId, lid, url, description, experience, degree }
    }
  }
  return undefined
}

interface IncomingMsg {
  mid: string
  fromUid: number
  type: number
  bodyType: number
  text: string
  securityId: string
  /** body.type===7 卡片的 dialog.type（1=交换微信，11=交换联系方式，17=接受工作地点等） */
  dialogType?: number
  /** dialog.operated：true 表示用户已同意/拒绝过该卡片，补扫时应跳过 */
  dialogOperated?: boolean
  /** 消息级 pushText，作为 dialog 文案缺失时的兜底 */
  pushText?: string
}

/** 需要自动同意的 BOSS 系统卡片 */
type AcceptableCard = {
  kind: 'exchange' | 'location'
  type?: ExchangeAcceptType
  mid: string
  fromUid: number
  securityId: string
  label: string
  dialogOperated?: boolean
}

interface TurnTask {
  uid: number
  msgs: IncomingMsg[]
  /** 会话最后一条消息 mid，用于栈内按时间排序（最后发消息者优先） */
  lastMid: number
  startedAt: number
  stage: string
  stageAt: number
}

const running = ref(false)
const pending = ref<IncomingMsg[]>([])

/** body.type===7 卡片的真实文案在 body.dialog.text / body.dialog.title 里；普通文本在 body.text */
function msgText(body: any): string {
  if (!body) return ''
  if (typeof body.text === 'string' && body.text.trim()) return body.text.trim()
  const d = body.dialog
  if (d && typeof d === 'object') {
    if (typeof d.text === 'string' && d.text.trim()) return d.text.trim()
    if (typeof d.title === 'string' && d.title.trim()) return d.title.trim()
  }
  return ''
}

function toIncomingMsg(raw: any): IncomingMsg | null {
  const mid = String(raw?.mid ?? '')
  const fromUid = Number(raw?.from?.uid ?? 0)
  if (!mid || !fromUid) return null
  const dialog = raw?.body?.dialog
  return {
    mid,
    fromUid,
    type: Number(raw?.type ?? 0),
    bodyType: Number(raw?.body?.type ?? 0),
    text: msgText(raw?.body),
    securityId: String(raw?.securityId ?? ''),
    dialogType: dialog?.type !== undefined ? Number(dialog.type) : undefined,
    dialogOperated: dialog?.operated !== undefined ? Boolean(dialog.operated) : undefined,
    pushText: typeof raw?.pushText === 'string' ? raw.pushText : undefined,
  }
}

/** 识别 HR 发来的、需要自动同意的系统卡片（body.type===7） */
function detectAcceptableCard(msg: IncomingMsg): AcceptableCard | null {
  if (msg.bodyType !== 7) return null
  const text = `${msg.text} ${msg.pushText ?? ''}`.trim()
  // 工作地点：dialog.title=「您是否接受此工作地点?」，也可能在 pushText 中
  const base = {
    mid: msg.mid,
    fromUid: msg.fromUid,
    securityId: msg.securityId,
    dialogOperated: msg.dialogOperated,
  }
  if (text.includes('是否接受此工作地点') || msg.dialogType === 17) {
    return { ...base, kind: 'location', label: '接受工作地点' }
  }
  // 交换微信：body.dialog.text=「我想要和您交换微信，您是否同意」
  if (text.includes('交换微信') || text.includes('我想要和您交换微信')) {
    return { ...base, kind: 'exchange', type: 2 as const, label: '交换微信' }
  }
  // 交换联系方式：body.dialog.text=「我想要和您交换联系方式，您是否同意」
  if (
    text.includes('交换联系方式') ||
    text.includes('电话号码，您是否同意') ||
    text.includes('手机号，您是否同意')
  ) {
    return { ...base, kind: 'exchange', type: 1 as const, label: '交换联系方式' }
  }
  // 请求附件简历：body.dialog.text=「我想要一份您的附件简历，您是否同意」
  if (
    text.includes('我想要一份您的附件简历') ||
    text.includes('附件简历，您是否同意') ||
    text.includes('发送一份简历')
  ) {
    return { ...base, kind: 'exchange', type: 4 as const, label: '请求附件简历' }
  }
  return null
}

/** 是否 HR 发来的可自动同意卡片 */
function isAcceptableCard(msg: IncomingMsg): boolean {
  return detectAcceptableCard(msg) !== null
}

/** 仅处理人工文本消息；过滤系统通知、交换卡片、约面卡片等 */
function isPlainText(msg: IncomingMsg): boolean {
  return msg.bodyType === 1 && msg.text.length > 0 && msg.type !== 4
}

type ReplyAction = 'reply' | 'send_resume' | 'skip' | 'need_human'

interface ParsedReplies {
  replies: string[]
  reason: string
  /** AI 判断无需回复（如 HR 已明确拒绝/结束对话） */
  skip: boolean
  /** AI 意图识别结果 */
  action: ReplyAction
  format: 'json' | 'plain' | 'empty'
}

const REPLY_ACTIONS: ReplyAction[] = ['reply', 'send_resume', 'skip', 'need_human']

/** 兼容 JSON {action, replies, reason} / {replies, reason} / {reply, reason} / {skip} / 纯文本 */
function parseReplies(content: string): ParsedReplies {
  const trimmed = content.trim()
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  const candidate = fenced?.[1]?.trim() ?? trimmed
  if (candidate.startsWith('{')) {
    const parsed = parseGptJson<{
      action?: unknown
      replies?: unknown
      reply?: unknown
      reason?: unknown
      skip?: unknown
    }>(candidate)
    if (parsed && typeof parsed === 'object') {
      const reason = typeof parsed.reason === 'string' ? parsed.reason : ''
      const action: ReplyAction | null =
        typeof parsed.action === 'string' && REPLY_ACTIONS.includes(parsed.action as ReplyAction)
          ? (parsed.action as ReplyAction)
          : null
      const replies = Array.isArray(parsed.replies)
        ? parsed.replies
            .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
            .map((r) => r.trim())
        : typeof parsed.reply === 'string' && parsed.reply.trim()
          ? [parsed.reply.trim()]
          : []
      if (action === 'need_human') {
        return { replies: [], reason, skip: true, action: 'need_human', format: 'json' }
      }
      if (action === 'skip') {
        return { replies: [], reason, skip: true, action: 'skip', format: 'json' }
      }
      if (action === 'send_resume') {
        return {
          replies: replies.slice(0, MAX_REPLIES_PER_TURN),
          reason,
          skip: false,
          action: 'send_resume',
          format: 'json',
        }
      }
      if (action === 'reply') {
        return {
          replies: replies.slice(0, MAX_REPLIES_PER_TURN),
          reason,
          skip: replies.length === 0,
          action: 'reply',
          format: 'json',
        }
      }
      // 旧格式兼容：无 action 字段
      if (Array.isArray(parsed.replies)) {
        return {
          replies,
          reason,
          skip: replies.length === 0,
          action: replies.length === 0 ? 'skip' : 'reply',
          format: 'json',
        }
      }
      if (typeof parsed.reply === 'string' && parsed.reply.trim()) {
        return {
          replies: [parsed.reply.trim()],
          reason,
          skip: false,
          action: 'reply',
          format: 'json',
        }
      }
      if (parsed.skip === true) {
        return { replies: [], reason, skip: true, action: 'skip', format: 'json' }
      }
    }
  }
  const plain = candidate.replace(/^["「"]+|["」"]+$/g, '').trim()
  return {
    replies: plain ? [plain] : [],
    reason: plain ? 'AI 直接输出文本回复' : '',
    skip: false,
    action: plain ? 'reply' : 'skip',
    format: plain ? 'plain' : 'empty',
  }
}

/** 识别 HR 明确拒绝 / 结束对话的常见表述（这类消息不应继续争取） */
function isRejectionMessage(text: string): boolean {
  const t = text.trim()
  if (!t) return false
  if (/(暂不考虑|已招满|招满|岗位已关闭|职位已关闭|停止招聘|招聘已结束)/.test(t)) return true
  if (/祝您?.*(找到|收获).*(合适|满意|机会)/.test(t)) return true
  if (/(不(太|完全|够)?(匹配|合适|符合|适合))/.test(t)) {
    if (/(抱歉|遗憾|不好意思|祝|暂无|暂时|目前)/.test(t)) return true
  }
  return false
}

/** 判断是否 HR 侧的 AI / 自动回复 / 机器人消息（这类不需要我们回复） */
function isHrAutoMessage(text: string): boolean {
  const t = text.trim()
  if (!t) return false
  if (/(AI助手|AI招聘|智能助手|智能招聘|自动回复|机器人|系统自动|自动生成)/i.test(t)) return true
  if (/(我是|这里是|这边是).{0,12}(AI|智能体|机器人|助手)/i.test(t)) return true
  if (/(当前|正在).{0,6}(忙|不在)|稍后回复|稍后联系|尽快回复|看到.{0,6}(回复|联系)/.test(t))
    return true
  if (/感谢您?的?(投递|关注|简历).{0,20}(合适|联系|回复)/.test(t)) return true
  if (/祝您?.*(找到|收获).*(合适|满意|机会)/.test(t)) return true
  return false
}

/** 归一化文本用于重复内容判定 */
function normalizeMsgText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** 会话是否「还在等我们回复」：有未读，或最后一条消息来自 HR */
function isWaitingConversation(friend: BossGeekFriend, inbox?: any): boolean {
  const unread =
    Number(friend.unreadCount ?? 0) > 0 ||
    Number(friend.unreadMsgCount ?? 0) > 0 ||
    !!friend.lastMessageInfo?.unread ||
    (inbox != null && Number(inbox.unreadMsgCount ?? inbox.unreadCount ?? 0) > 0)
  if (unread) return true
  const lm = friend.lastMessageInfo
  const fromCandidates = [
    lm?.fromId,
    lm?.fromUid,
    lm?.from,
    (friend as any).lastFromId,
    inbox?.lastFromId,
    inbox?.fromId,
  ]
  const uid = Number(friend.uid)
  for (const candidate of fromCandidates) {
    const from = Number(candidate ?? 0)
    if (from > 0 && uid > 0 && from === uid) return true
  }
  return false
}

/** 从聊天页 DOM 抓可见会话的未读名称（虚拟滚动仅覆盖可见区，用于补充） */
function collectPageUnreadNames(): Set<string> {
  const names = new Set<string>()
  document
    .querySelectorAll('.user-list-content .friend-content, .user-list .friend-content')
    .forEach((el) => {
      const badge = Array.from(
        el.querySelectorAll('.notice-badge, .badge-count, .unread-count'),
      ).find((b) => {
        const s = getComputedStyle(b)
        return s.display !== 'none' && s.visibility !== 'hidden'
      })
      if (!badge) return
      const name = el.querySelector('.name-text')?.textContent?.trim()
      if (name) names.add(name)
    })
  return names
}

/** 提取 AI SDK 底层错误的关键信息（HTTP 状态、响应体、原因），便于定位真实失败原因 */
function describeApiError(error: unknown): Record<string, unknown> | undefined {
  if (!error) return undefined
  const info: Record<string, unknown> = {
    name: (error as any)?.name,
    message: error instanceof Error ? error.message : Object.prototype.toString.call(error),
  }
  for (const key of ['statusCode', 'url', 'responseBody', 'data', 'cause'] as const) {
    const value = (error as any)?.[key]
    if (value !== undefined && value !== null) {
      info[key] = typeof value === 'string' ? value.slice(0, 600) : value
    }
  }
  return info
}

/** 自身 uid：优先用页面 _PAGE.uid（与消息 from.uid 同口径），避免 MQTT 尚未连接时取不到 */
function getSelfUid(geek: GeekChatClientManager): number {
  const page = (window as any)._PAGE
  return Number(page?.uid) || Number(page?.userId) || Number(geek.msgBuilder?.config.userId) || 0
}

export function attachAutoReply(ctx: BossHelperCtx, geek: GeekChatClientManager) {
  if ((geek as any)[ATTACHED_FLAG]) return
  ;(geek as any)[ATTACHED_FLAG] = true

  const processed = new Set<string>()
  const acceptedCardMids = new Set<string>() // 已同意过的系统卡片 mid，补扫时避免重复同意
  const seenMids = new Set<string>() // 已入缓冲/积压/正在处理的消息，防止重复
  const friends = new Map<number, BossGeekFriend>()
  const turnBuffers = new Map<number, IncomingMsg[]>() // 按 HR 合并连续消息
  const turnTimers = new Map<number, ReturnType<typeof setTimeout>>()
  const historyByUid = new Map<number, ConvTurn[]>() // 每个 HR 的最近对话上下文
  const jobInfoByUid = new Map<number, ChatJobInfo>() // 会话对应的真实招聘岗位信息（来自岗位卡片/BossData/JD接口）
  const jobDetailTried = new Set<number>()
  const bossDataTried = new Set<number>()
  const jobInfoAttempted = new Set<number>()
  const lastRepliedByUid = new Map<number, { text: string; at: number }>() // 已回复内容，避免重复回
  const lastClosingByUid = new Map<number, number>() // 已发过拒绝收尾的时间，避免重复收尾
  // 待处理对话栈：按会话最后一条消息 mid 升序排列，pop() 取 mid 最大者
  // 即「最后发消息的 HR 最先回复」；处理期间新到的实时消息会压到栈顶优先处理
  const turnStack: TurnTask[] = []

  /** 并行回复 Agent 槽位 */
  interface WorkerSlot {
    agentId: string
    index: number
    task: TurnTask | null
    gen: number
    running: boolean
    promise: Promise<void>
  }
  const workers: WorkerSlot[] = []
  const activeUids = new Set<number>() // 同一 HR 同时只由一个 Agent 处理，避免重复回复
  let processorGen = 0
  let processing: Promise<void> = Promise.resolve()
  let scanning = false
  let scanningCards = false
  let init: Promise<void>
  let repliedToday = 0
  let statsDate = ''
  let statsRefreshing = false
  let consecutiveSendFailures = 0
  let lastMqttDisconnectLogAt = 0
  let mqttDisconnectCount = 0
  let mqttDisconnectWindowStart = 0
  let lastMqttDisconnectCountAt = 0
  const dupSkipLogged = new Set<string>()

  /** 阶段名 → Agent 看板展示的简短动作 */
  const STAGE_ACTION: Record<string, string> = {
    queued: '排队等待',
    getFriend: '获取联系人',
    fullHistory: '读取聊天记录',
    ensureJobInfo: '获取岗位信息',
    ai: 'AI 决策中',
    send: '发送消息',
  }

  /** 把当前系统状态同步到 Agent 看板 */
  function boardSyncSystem(extra?: Partial<Parameters<typeof agentBoardSetSystem>[0]>) {
    agentBoardSetSystem({
      running: running.value,
      queue: turnStack.length,
      pending: pending.value.length,
      remaining: autoReplyStats.value.remaining,
      replied: repliedToday,
      ...extra,
    })
  }

  /** 更新某个会话 Agent 在看板上的阶段/状态/动作 */
  function boardAgent(
    uid: number,
    stage: AgentStage,
    status: AgentStatus,
    action: string,
    detail?: string,
    agentId?: string,
  ) {
    const owner = agentId ? workers.find((w) => w.agentId === agentId) : undefined
    agentBoardSetAgent({
      uid,
      name: describeContact(uid) || `uid=${uid}`,
      agentId,
      stage,
      status,
      action,
      startedAt: owner?.task?.uid === uid ? owner.task.startedAt : undefined,
      detail,
    })
    if (agentId && owner) {
      agentBoardSetWorker(agentId, {
        status: status === 'running' ? 'running' : status === 'need_human' ? 'error' : 'idle',
        stage,
        action,
        uid,
        name: describeContact(uid),
      })
    }
    boardSyncSystem()
  }

  /** 生成绑定到具体回复 Agent 的日志函数，保证每个 Agent 日志独立 */
  function agentLog(agentId?: string) {
    return (
      level: AutoReplyLogLevel,
      action: AutoReplyLogAction,
      message: string,
      detail?: unknown,
    ) => pushAutoReplyLog(level, action, message, detail, agentId)
  }

  function setTaskStage(stage: string, agentId?: string) {
    const worker = agentId
      ? workers.find((w) => w.agentId === agentId)
      : workers.find((w) => w.task)
    const task = worker?.task
    if (task) {
      task.stage = stage
      task.stageAt = Date.now()
      refreshAutoReplyToolbar()
      boardAgent(
        task.uid,
        stage as AgentStage,
        'running',
        STAGE_ACTION[stage] || stage,
        undefined,
        worker?.agentId,
      )
    }
  }

  async function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        promise,
        new Promise<T>((resolve) => {
          timer = setTimeout(() => resolve(fallback), ms)
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  const turnBufferedAt = new Map<number, number>()

  function todayKey() {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }

  async function loadRepliedStats() {
    try {
      const stored = await counter.storageGet<{ date: string; replied: number }>(REPLY_STATS_KEY, {
        date: todayKey(),
        replied: 0,
      })
      statsDate = todayKey()
      repliedToday = stored && stored.date === statsDate ? Number(stored.replied) || 0 : 0
      setAutoReplyStats({ replied: repliedToday })
    } catch (e) {
      pushAutoReplyLog('warn', 'init', '读取自动回复统计失败', e)
    }
  }

  async function saveRepliedStats() {
    try {
      await counter.storageSet(REPLY_STATS_KEY, {
        date: statsDate || todayKey(),
        replied: repliedToday,
      })
    } catch {
      // ignore
    }
  }

  function bumpReplied(n = 1) {
    const today = todayKey()
    if (statsDate !== today) {
      statsDate = today
      repliedToday = 0
    }
    repliedToday += n
    void saveRepliedStats()
    setAutoReplyStats({ replied: repliedToday })
  }

  /** 从 BOSS 页面读取真实未读数：左侧「未读(N)」标签 + 会话列表红点徽标，取较大者 */
  function collectPageUnreadTotal(): number {
    let labelTotal = 0
    document
      .querySelectorAll('.label-list li .label-name, .label-list .label-name')
      .forEach((el) => {
        const txt = (el.textContent || '').trim()
        if (!txt.startsWith('未读')) return
        const m = txt.match(/(\d+)/)
        if (m?.[1]) labelTotal = Math.max(labelTotal, parseInt(m[1], 10) || 0)
      })
    let badgeTotal = 0
    document
      .querySelectorAll('.user-list-content .friend-content, .user-list .friend-content')
      .forEach((card) => {
        const badge = Array.from(
          card.querySelectorAll('.notice-badge, .badge-count, .unread-count'),
        ).find((el) => {
          const s = getComputedStyle(el)
          return s.display !== 'none' && s.visibility !== 'hidden'
        })
        if (!badge) return
        const digits = (badge.textContent || '').replace(/\D/g, '')
        badgeTotal += digits ? parseInt(digits, 10) || 1 : 1 // 纯红点无数字按 1 条计
      })
    return Math.max(labelTotal, badgeTotal)
  }

  /** 本地队列里尚未处理的 HR 消息数（BOSS 页面红点延迟时的兜底，反映真实积压） */
  function collectLocalQueuedCount(): number {
    let n = pending.value.length
    for (const list of turnBuffers.values()) n += list.length
    for (const task of turnStack) n += task.msgs.length
    for (const w of workers) if (w.task) n += w.task.msgs.length
    return n
  }

  /** 零网络开销地同步「剩余未回」与今日已回（取接口/页面红点/本地队列三者最大值） */
  function syncStatsFromDom(apiUnread = 0) {
    const remaining = Math.max(apiUnread, collectPageUnreadTotal(), collectLocalQueuedCount())
    setAutoReplyStats({ remaining, replied: repliedToday, updatedAt: Date.now() })
    boardSyncSystem({ remaining })
  }

  /** 刷新顶部统计：剩余未回（未读消息数）与今日已回 */
  async function refreshReplyStats() {
    // 扫描期间不再直接放弃：扫描可能持续数分钟，之前导致统计长期停在 0
    if (statsRefreshing) return
    statsRefreshing = true
    try {
      let apiUnread = 0
      const seen = new Set<string>()
      try {
        // 拉前几页收件箱，避免只查第 1 页漏掉未读；BOSS 接口 unreadMsgCount 常为 0，仅作补充
        for (let page = 1; page <= 3; page++) {
          const list = await getGeekChatInbox(page)
          if (!Array.isArray(list) || !list.length) break
          let fresh = 0
          for (const it of list) {
            const key = it?.encryptBossId
              ? String(it.encryptBossId)
              : it?.uid != null
                ? `uid:${it.uid}`
                : it?.friendId != null
                  ? `uid:${it.friendId}`
                  : ''
            if (!key || seen.has(key)) continue
            seen.add(key)
            fresh++
            apiUnread +=
              Number(it?.unreadMsgCount ?? it?.unreadCount ?? (it as any)?.unreadNum ?? 0) || 0
          }
          if (fresh === 0 || list.length < 100) break
        }
      } catch {
        // 收件箱失败时用聊天页 DOM 未读徽标兜底
      }
      syncStatsFromDom(apiUnread)
    } finally {
      statsRefreshing = false
    }
  }

  function appendHistory(uid: number, role: ConvTurn['role'], text: string) {
    const list = historyByUid.get(uid) ?? []
    list.push({ role, text })
    if (list.length > MAX_HISTORY) list.splice(0, list.length - MAX_HISTORY)
    historyByUid.set(uid, list)
  }

  function formatHistory(uid: number): string {
    const list = historyByUid.get(uid) ?? []
    return list
      .map((t) => `${t.role === 'hr' ? 'HR' : '我'}: ${t.text}`)
      .join('\n')
      .slice(-MAX_HISTORY_CHARS)
  }

  /** 用服务端聊天历史重建对话上下文（含用户手动回复），force=true 时覆盖已有缓存 */
  function seedHistoryFromRaw(uid: number, rawHistory: any[], selfUid: number, force = false) {
    if (!force && historyByUid.has(uid)) return
    const list: ConvTurn[] = []
    for (const m of rawHistory) {
      const text = msgText(m?.body)
      if (!text) continue
      const fromUid = Number(m?.from?.uid ?? 0)
      const isSelf = m?.received === false || (selfUid && fromUid === selfUid)
      list.push({ role: isSelf ? 'me' : 'hr', text })
    }
    historyByUid.set(uid, list.slice(-MAX_HISTORY))
  }

  /** 获取会话对应的真实招聘岗位（不能用 HR 的职称 friend.title 当岗位名） */
  async function ensureJobInfo(
    uid: number,
    friend?: BossGeekFriend,
    agentId?: string,
  ): Promise<ChatJobInfo | undefined> {
    const log = agentLog(agentId)
    let cached = jobInfoByUid.get(uid)
    // 同一会话只做一次补全尝试，避免每条消息都重复打 history/detail 接口
    if (jobInfoAttempted.has(uid)) return cached
    jobInfoAttempted.add(uid)

    // 1) 从聊天历史岗位卡片读取 title/salary/lid/JD 摘要（body.jobDesc）
    if (friend?.encryptBossId && (!cached || !cached.title || !cached.lid)) {
      try {
        const history = await getChatHistory(friend.encryptBossId, 80)
        const info = extractJobInfoFromHistory(history)
        if (info) {
          cached = { ...cached, ...info }
          jobInfoByUid.set(uid, cached)
        }
      } catch {
        // ignore
      }
    }
    if (cached?.title && cached?.description) return cached

    // 2) 复用 boss-helper 的 getJobDetail 接口获取完整 JD（securityId + lid）
    if (friend?.securityId && cached?.lid && !jobDetailTried.has(uid)) {
      jobDetailTried.add(uid)
      try {
        const res = await getJobDetail({ securityId: friend.securityId, lid: cached.lid })
        const ji = (res as any)?.zpData?.jobInfo
        if (res?.code === 0 && ji) {
          const brand = (res as any).zpData?.brandComInfo?.brandName
          const info: ChatJobInfo = {
            ...cached,
            title: String(ji.jobName || ji.positionName || cached.title || '').trim(),
            salary: String(ji.salaryDesc || cached.salary || '').trim(),
            company: String(brand || cached.company || '').trim(),
            location: String(ji.address || ji.locationName || cached.location || '').trim(),
            experience: String(ji.experienceName || cached.experience || '').trim(),
            degree: String(ji.degreeName || cached.degree || '').trim(),
            description: String(ji.postDescription || cached.description || '').trim(),
          }
          jobInfoByUid.set(uid, info)
          cached = info
        } else {
          log('warn', 'init', '获取岗位JD失败', {
            uid,
            code: res?.code,
            message: (res as any)?.message,
          })
        }
      } catch (e) {
        log('warn', 'init', '获取岗位JD异常', { uid, error: String(e) })
      }
    }
    if (cached?.title && cached?.description) return cached

    // 3) BossData 兜底（岗位基础信息，不含完整 JD）
    if (!cached?.title && friend?.encryptBossId && friend?.securityId && !bossDataTried.has(uid)) {
      bossDataTried.add(uid)
      try {
        const res = await getBossData(
          { encryptUserId: friend.encryptBossId, securityId: friend.securityId },
          undefined,
          1,
        )
        const job = res?.job
        const data = res?.data
        const info: ChatJobInfo = {
          ...cached,
          title: String(job?.jobName ?? '').trim() || cached?.title,
          salary: String(job?.salaryDesc ?? '').trim() || cached?.salary,
          company: String(job?.brandName ?? '').trim() || cached?.company,
          location: String(job?.locationName ?? '').trim() || cached?.location,
          experience: String(job?.experienceName ?? '').trim() || cached?.experience,
          degree: String(job?.degreeName ?? '').trim() || cached?.degree,
          jobId: String(data?.encryptJobId ?? '').trim() || cached?.jobId,
        }
        if (info.title) {
          jobInfoByUid.set(uid, info)
          cached = info
        }
      } catch (e) {
        log('warn', 'init', '获取岗位基本信息失败', { uid, error: String(e) })
      }
    }
    return cached
  }

  /** 拼出人类可读的「HR + 企业 + 岗位」名片，避免日志里只有 uid/mid 看不懂是谁 */
  function describeContact(uid: number): string | undefined {
    const friend = friends.get(uid)
    const job = jobInfoByUid.get(uid)
    const who = friend?.name || friend?.brandName || ''
    const title = friend?.title || ''
    const company = friend?.brandName || job?.company || ''
    const jobBits = [job?.title, job?.salary, job?.location].filter(Boolean).join(' ')
    const parts = [who, title ? `（${title}）` : ''].filter(Boolean)
    const head = parts.join('')
    const org = company && company !== who ? company : ''
    const header = [head || `uid=${uid}`, org].filter(Boolean).join(' · ')
    return jobBits ? `${header}｜${jobBits}` : header
  }

  setContactResolver(describeContact)
  mountAutoReplyLogPanel()

  /** 慢速扫描全部会话历史，补同意所有未处理过的系统卡片（请求简历/联系方式/微信/工作地点） */
  async function scanUnacceptedCards() {
    if (scanningCards) return
    await init
    scanningCards = true
    refreshAutoReplyToolbar()
    pushAutoReplyLog('info', 'batch', '开始补扫历史未同意卡片（较慢，避免触发风控）')
    let conversations = 0
    let accepted = 0
    let skipped = 0
    let failed = 0
    try {
      const friendIds = await getGeekChatFriendIds()
      const allFriends: BossGeekFriend[] = []
      for (let i = 0; i < friendIds.length; i += 150) {
        try {
          allFriends.push(...(await getGeekFriendList(friendIds.slice(i, i + 150))))
        } catch (e) {
          pushAutoReplyLog('warn', 'batch', '补扫时批量获取联系人失败', { error: String(e) })
        }
      }
      pushAutoReplyLog('info', 'batch', `补扫共 ${allFriends.length} 个会话`)
      for (const friend of allFriends) {
        if (!friend.encryptBossId) continue
        const uid = Number(friend.uid)
        conversations++
        try {
          // 用 maxMsgId 游标分页拉全量历史，翻到不足一页为止（最多 10 页）
          const allHistory: BossChatHistoryMessage[] = []
          let cursor = 0
          for (let page = 0; page < 10; page++) {
            const batch = await getChatHistory(friend.encryptBossId, 100, 1, cursor)
            allHistory.push(...batch)
            if (batch.length < 100) break
            cursor = batch.reduce((min, m) => Math.min(min, Number(m?.mid ?? 0)), Infinity)
            if (!Number.isFinite(cursor) || cursor <= 0) break
            await delay(250)
          }
          const sorted = [...allHistory].sort((a, b) => Number(a?.mid ?? 0) - Number(b?.mid ?? 0))
          for (const raw of sorted) {
            const msg = toIncomingMsg(raw)
            if (!msg) continue
            const card = detectAcceptableCard(msg)
            if (!card) continue
            // 已同意/拒绝过的卡片、或本插件已处理过的 mid，直接跳过
            if (card.dialogOperated || acceptedCardMids.has(card.mid) || processed.has(card.mid)) {
              skipped++
              continue
            }
            const ok = await handleAcceptableCard(
              { ...card, securityId: card.securityId || friend.securityId || '' },
              uid || card.fromUid,
              friend,
            )
            if (ok) accepted++
            else failed++
            // 卡片间加间隔，避免短时间密集请求触发风控
            await delay(600 + Math.floor(Math.random() * 500))
          }
        } catch (e) {
          failed++
          pushAutoReplyLog('warn', 'batch', '补扫会话历史失败', {
            uid,
            company: friend.brandName,
            error: String(e),
          })
        }
        // 会话间放慢节奏
        await delay(400 + Math.floor(Math.random() * 400))
      }
      pushAutoReplyLog(
        'info',
        'batch',
        `补扫完成：${conversations} 个会话，同意 ${accepted} 张卡片，跳过 ${skipped} 张，失败 ${failed} 次`,
        { conversations, accepted, skipped, failed },
      )
    } catch (e) {
      pushAutoReplyLog('error', 'batch', '补扫历史卡片异常', { error: String(e) })
    } finally {
      scanningCards = false
      refreshAutoReplyToolbar()
    }
  }

  registerAutoReplyToolbar(
    () => {
      const first = workers.find((w) => w.task)
      return {
        running: running.value,
        pending: pending.value.length,
        scanningCards,
        activeAgents: workers.filter((w) => w.task).length,
        agentCount: workers.length,
        active: first?.task
          ? {
              uid: first.task.uid,
              name: describeContact(first.task.uid) || `uid=${first.task.uid}`,
              stage: first.task.stage,
              startedAt: first.task.startedAt,
            }
          : null,
      }
    },
    () => {
      if (running.value) stop()
      else void start()
    },
    () => {
      void scanUnacceptedCards()
    },
  )

  // 看板增减回复 Agent 时实时扩缩 worker 池，并同步到持久化配置
  agentBoardOnWorkerCountChange((n) => {
    syncWorkerPool(n)
    try {
      ctx.conf.formData.autoReply.agentCount = n
      void ctx.conf.confSaving({ silent: true }).catch(() => {})
    } catch {
      // ignore
    }
  })
  agentBoardOnViewAgentLog((agentId) => showAgentLogs(agentId))

  geek.onStatus = (event, detail) => {
    const now = Date.now()
    const rawReason =
      detail && typeof detail === 'object' && 'reason' in detail
        ? (detail as { reason?: unknown }).reason
        : undefined
    const reason = typeof rawReason === 'string' ? rawReason : ''
    if (event === 'connect') {
      consecutiveSendFailures = 0
      boardSyncSystem({ mqtt: '已连接', mqttOk: true })
      // 稳定连接时补记一条；反复闪断期间不刷屏
      if (lastMqttDisconnectLogAt && now - lastMqttDisconnectLogAt > 60_000) {
        pushAutoReplyLog('info', 'batch', 'MQTT 已连接')
      }
    } else if (event === 'close' || event === 'offline') {
      boardSyncSystem({ mqtt: '断开重连中', mqttOk: false })
      // 同一次断开 close / offline 会先后各触发一次，只按一次计，避免阈值被翻倍误触发
      const selfInitiated = /主动断开重连|等待业务回执超时/.test(reason)
      const sameDrop = lastMqttDisconnectCountAt > 0 && now - lastMqttDisconnectCountAt < 3000
      if (!selfInitiated && !sameDrop) {
        lastMqttDisconnectCountAt = now
        if (mqttDisconnectWindowStart && now - mqttDisconnectWindowStart > 60_000) {
          mqttDisconnectCount = 0
          mqttDisconnectWindowStart = now
        } else if (!mqttDisconnectWindowStart) {
          mqttDisconnectWindowStart = now
        }
        mqttDisconnectCount++
      }
      if (!lastMqttDisconnectLogAt || now - lastMqttDisconnectLogAt > 60_000) {
        lastMqttDisconnectLogAt = now
        pushAutoReplyLog(
          'warn',
          'batch',
          `MQTT 连接断开（${reason || '未知原因'}），正在按退避重连`,
          {
            reason: reason || '未知原因',
            count: mqttDisconnectCount,
            selfInitiated,
          },
        )
      }
      if (running.value && mqttDisconnectCount >= 5) {
        pushAutoReplyLog(
          'error',
          'batch',
          'MQTT 连续断开多次，已自动停止自动回复（可能被平台限制或风控，请稍后重试）',
          { count: mqttDisconnectCount },
        )
        stop()
      }
    } else if (event === 'error' || event === 'reconnect-failed') {
      boardSyncSystem({ mqtt: '错误/重连失败', mqttOk: false })
      if (!lastMqttDisconnectLogAt || now - lastMqttDisconnectLogAt > 60_000) {
        lastMqttDisconnectLogAt = now
        pushAutoReplyLog('error', 'batch', event === 'error' ? 'MQTT 错误' : 'MQTT 重连失败', {
          error: describeApiError(detail),
        })
      }
    }
  }

  async function loadProcessed() {
    try {
      const stored = await counter.storageGet<string[]>(PROCESSED_MIDS_KEY, [])
      if (Array.isArray(stored)) stored.forEach((mid) => processed.add(mid))
    } catch (e) {
      pushAutoReplyLog('warn', 'init', '读取已处理消息失败', e)
    }
    try {
      const stored = await counter.storageGet<string[]>(ACCEPTED_CARDS_KEY, [])
      if (Array.isArray(stored)) stored.forEach((mid) => acceptedCardMids.add(mid))
    } catch (e) {
      pushAutoReplyLog('warn', 'init', '读取已同意卡片失败', e)
    }
  }

  let acceptedCardPersistTimer: ReturnType<typeof setTimeout> | undefined
  function markAcceptedCards() {
    if (acceptedCardPersistTimer) clearTimeout(acceptedCardPersistTimer)
    acceptedCardPersistTimer = setTimeout(() => {
      const list = [...acceptedCardMids].slice(-MAX_PROCESSED_MIDS)
      void counter.storageSet(ACCEPTED_CARDS_KEY, list).catch((e) => {
        pushAutoReplyLog('warn', 'skip', '保存已同意卡片失败', e)
      })
    }, 800)
  }

  async function markProcessed(mids: string[]) {
    for (const mid of mids) {
      processed.add(mid)
      seenMids.add(mid)
    }
    if (processed.size > MAX_PROCESSED_MIDS) {
      const list = [...processed].slice(-MAX_PROCESSED_MIDS)
      processed.clear()
      list.forEach((m) => processed.add(m))
    }
    if (seenMids.size > MAX_PROCESSED_MIDS) {
      const list = [...seenMids].slice(-MAX_PROCESSED_MIDS)
      seenMids.clear()
      list.forEach((m) => seenMids.add(m))
    }
    // 持久化不阻塞回复队列：即使存储接口偶发挂起，也不影响后续消息处理
    void counter.storageSet(PROCESSED_MIDS_KEY, [...processed]).catch((e) => {
      pushAutoReplyLog('warn', 'skip', '保存已处理消息失败', e)
    })
  }

  async function savePending() {
    try {
      await counter.storageSet(PENDING_KEY, pending.value.slice(-MAX_PENDING))
    } catch (e) {
      pushAutoReplyLog('warn', 'batch', '保存积压消息失败', e)
    }
  }

  async function loadPending() {
    try {
      const stored = await counter.storageGet<IncomingMsg[]>(PENDING_KEY, [])
      const selfUid = getSelfUid(geek)
      if (Array.isArray(stored)) {
        for (const m of stored.slice(-MAX_PENDING)) {
          if (m?.mid && m.fromUid !== selfUid && !processed.has(m.mid) && !seenMids.has(m.mid)) {
            pending.value.push(m)
            seenMids.add(m.mid)
          }
        }
      }
    } catch (e) {
      pushAutoReplyLog('warn', 'batch', '读取积压消息失败', e)
    }
  }

  async function loadRunning() {
    try {
      running.value = Boolean(await counter.storageGet<boolean>(RUNNING_KEY, false))
    } catch (e) {
      pushAutoReplyLog('warn', 'init', '读取自动回复运行状态失败', e)
    }
  }

  async function getFriend(uid: number, agentId?: string): Promise<BossGeekFriend | undefined> {
    const log = agentLog(agentId)
    if (friends.has(uid)) return friends.get(uid)
    try {
      const list = await getGeekFriendList([uid])
      const friend = list.find((f) => Number(f.uid) === uid)
      if (friend) {
        friends.set(uid, friend)
        refreshAutoReplyToolbar()
      }
      return friend
    } catch (e) {
      log('warn', 'init', '获取联系人信息失败', { uid, error: String(e) })
      return undefined
    }
  }

  const SEND_TEXT_TIMEOUT_MS = 22_000 // 连接(≤25s) + 回执(≤15s) 可能叠加，给单次发送设硬上限

  /** 超时即 reject 的 Promise 竞速，避免单次发送把整个队列拖死 */
  async function withDeadline<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`${label}超时（${ms}ms）`)), ms)
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  let lastClientMid = 0
  /** 生成单调递增的 clientMid，避免多 Agent 同一毫秒发送时 clientMid 冲突导致回执错配 */
  function nextClientMid(): number {
    const now = Date.now()
    lastClientMid = now > lastClientMid ? now : lastClientMid + 1
    return lastClientMid
  }

  async function sendText(uid: number, encryptUid: string, text: string, agentId?: string) {
    const log = agentLog(agentId)
    await withDeadline(
      (async () => {
        const connectStart = Date.now()
        await geek.connect()
        const connectMs = Date.now() - connectStart
        const stanza = {
          uid,
          friendSource: 0,
          encryptUid,
          encryptGid: '',
          clientMid: nextClientMid(),
        }
        const m = geek.msgBuilder.createTextMessage(stanza, { text })
        const sendStart = Date.now()
        await geek.send(geek.msgBuilder.encode(m), stanza.clientMid)
        log(
          'info',
          'reply',
          `MQTT 发送回执已确认（连接 ${connectMs}ms / 回执 ${Date.now() - sendStart}ms）`,
          {
            uid,
            connectMs,
            ackMs: Date.now() - sendStart,
            clientMid: stanza.clientMid,
          },
        )
      })(),
      SEND_TEXT_TIMEOUT_MS,
      '单条消息发送',
    )
  }

  /** 拉取会话完整历史（按 mid 升序），用于把全部对话交给 AI 做意图识别 */
  async function fetchFullHistory(
    friend?: BossGeekFriend,
    count = 30,
    agentId?: string,
  ): Promise<any[]> {
    const log = agentLog(agentId)
    if (!friend?.encryptBossId) return []
    try {
      const history = await withTimeout(getChatHistory(friend.encryptBossId, count), 6000, [])
      return [...history].sort((a, b) => Number(a?.mid ?? 0) - Number(b?.mid ?? 0))
    } catch (e) {
      log('warn', 'batch', '拉取完整聊天历史失败', { error: String(e) })
      return []
    }
  }

  /**
   * 检测本轮 HR 消息之后用户是否已手动回复（含任意端发的消息）。
   * 用「历史尾部已包含本轮 HR 文本 + 最后一条有意义消息来自我方」双条件，避免 history 接口滞后误判。
   */
  function hasManualReplyAfterTurn(sorted: any[], selfUid: number, msgs: IncomingMsg[]): boolean {
    const meaningful = sorted.filter((m) => Number(m?.type ?? 0) !== 4)
    if (!meaningful.length) return false
    const last = meaningful[meaningful.length - 1]
    const fromUid = Number(last?.from?.uid ?? 0)
    const lastIsSelf = last?.received === false || (selfUid > 0 && fromUid === selfUid)
    if (!lastIsSelf) return false
    // 确认历史已同步到本轮 HR 消息，避免历史滞后把旧的我方消息当成「刚手动回复」
    const tailTexts = meaningful
      .slice(-Math.max(MAX_MSGS_PER_TURN, msgs.length + 4))
      .map((m) => String(m?.body?.text ?? '').trim())
      .filter(Boolean)
    const hrTexts = msgs.map((m) => m.text.trim()).filter(Boolean)
    return hrTexts.some((t) => tailTexts.some((ht) => ht === t || ht.includes(t) || t.includes(ht)))
  }

  /** 解析请求简历卡片应使用的附件简历：优先配置，否则实时读取第一份 */
  async function resolveAttachResume(): Promise<{ id: string; name: string } | null> {
    const conf = ctx.conf.formData
    if (conf.resume?.resumeId) {
      return { id: conf.resume.resumeId, name: conf.resume.resumeName || '' }
    }
    try {
      const list = await getResumeList()
      if (list[0]?.resumeId) {
        return { id: list[0].resumeId, name: list[0].showName || list[0].fileName || '' }
      }
    } catch (e) {
      logger.warn('自动同意简历卡片时获取附件简历列表失败', e)
    }
    return null
  }

  /** 同意一张 BOSS 系统卡片（请求简历 / 交换联系方式 / 交换微信 / 接受工作地点） */
  async function handleAcceptableCard(
    card: AcceptableCard,
    uid: number,
    friend?: BossGeekFriend,
    agentId?: string,
  ): Promise<boolean> {
    const log = agentLog(agentId)
    if (acceptedCardMids.has(card.mid) || card.dialogOperated) {
      log('info', 'skip', `卡片已处理，跳过：${card.label}`, {
        mid: card.mid,
        uid,
      })
      return true
    }
    const conf = ctx.conf.formData
    if (conf.autoAcceptCards?.enable === false) {
      log('info', 'skip', `自动同意卡片未启用，跳过：${card.label}`, {
        mid: card.mid,
        uid,
      })
      return false
    }
    const base = {
      mid: card.mid,
      uid,
      company: friend?.brandName,
      hrName: friend?.name,
      jobTitle: jobInfoByUid.get(uid)?.title,
    }
    try {
      if (card.kind === 'location') {
        await acceptJobLocation({ toUserId: card.fromUid, messageId: card.mid })
      } else if (card.type) {
        const securityId = card.securityId || friend?.securityId || ''
        if (!securityId) {
          log('warn', 'contact', `${card.label}缺少 securityId，跳过`, base)
          return false
        }
        let encryptResumeId: string | undefined
        let resumeName = ''
        if (card.type === 4) {
          const picked = await resolveAttachResume()
          if (!picked) {
            log('warn', 'resume', 'HR 请求附件简历，但未找到可发送的附件简历', base)
            return false
          }
          encryptResumeId = picked.id
          resumeName = picked.name
        }
        await acceptExchangeCard({
          securityId,
          mid: card.mid,
          type: card.type,
          encryptResumeId,
        })
        if (card.type === 4) {
          log('info', 'resume', `已同意并发送附件简历：${resumeName || '附件简历'}`, {
            ...base,
            resumeId: encryptResumeId,
          })
          pushResumeSentRecord({
            uid,
            company: friend?.brandName,
            hrName: friend?.name,
            jobTitle: jobInfoByUid.get(uid)?.title,
            resumeName: resumeName || '附件简历',
            mode: '卡片同意',
            mid: card.mid,
          })
        }
      }
      acceptedCardMids.add(card.mid)
      markAcceptedCards()
      if (card.kind === 'location' || card.type !== 4) {
        log('info', 'contact', `已同意${card.label}`, base)
      }
      return true
    } catch (e) {
      log('error', 'contact', `同意${card.label}失败`, { ...base, error: String(e) })
      return false
    }
  }

  /** 处理同一 HR 的一次对话（多条连续消息合并为一次回复决策） */
  async function handleTurn(
    uid: number,
    rawMsgs: IncomingMsg[],
    agentId?: string,
  ): Promise<boolean> {
    const log = agentLog(agentId)
    const conf = ctx.conf.formData
    const selfUid = getSelfUid(geek)
    // 硬过滤：任何情况下都不回复自己发的消息
    const msgs = rawMsgs.filter((m) => m.fromUid !== selfUid)
    if (msgs.length !== rawMsgs.length) {
      log('info', 'skip', '已过滤自身发送的消息，不参与回复', {
        uid,
        selfUid,
        droppedMids: rawMsgs.filter((m) => m.fromUid === selfUid).map((m) => m.mid),
      })
    }
    if (!msgs.length) return true
    setTaskStage('getFriend', agentId)
    const friend = await getFriend(uid, agentId)
    const securityId = msgs.find((m) => m.securityId)?.securityId || friend?.securityId || ''
    log(
      'info',
      'received',
      `收到「${friend?.brandName || '未知企业'} · ${friend?.name || 'HR'}」${msgs.length} 条消息`,
      {
        mids: msgs.map((m) => m.mid),
        texts: msgs.map((m) => m.text),
        selfUid,
        securityId: securityId ? '已获取' : '缺失',
        friend: friend
          ? { name: friend.name, title: friend.title, brandName: friend.brandName }
          : null,
      },
    )

    // 0) 用完整聊天历史刷新对话上下文（包含用户手动回复），并检测用户是否已手动回复本轮
    setTaskStage('fullHistory', agentId)
    const fullHistory = await fetchFullHistory(friend, 30, agentId)
    if (fullHistory.length) {
      seedHistoryFromRaw(uid, fullHistory, selfUid, true)
      if (hasManualReplyAfterTurn(fullHistory, selfUid, msgs)) {
        log('info', 'skip', '检测到本轮消息后用户已手动回复，跳过自动回复', {
          uid,
          mids: msgs.map((m) => m.mid),
        })
        return true
      }
    }

    // 1) 自动同意 BOSS 系统卡片（请求简历 / 交换联系方式 / 交换微信 / 接受工作地点），不经过大模型
    for (const msg of msgs) {
      const card = detectAcceptableCard(msg)
      if (card)
        await handleAcceptableCard(
          { ...card, securityId: card.securityId || securityId },
          uid,
          friend,
          agentId,
        )
    }

    // 2) AI 自动回复：一次对话只调用一次 AI，由 AI 判断要发几条
    const plainMsgs = msgs.filter(isPlainText).slice(-MAX_MSGS_PER_TURN)
    if (!plainMsgs.length || !conf.aiReply.enable) {
      if (plainMsgs.length && !conf.aiReply.enable) {
        log('info', 'skip', '自动回复未启用（请在配置中开启 AI 自动回复）', {
          uid,
        })
        return false
      }
      return true
    }
    const mids = msgs.map((m) => m.mid)
    const hrMessage = plainMsgs
      .map((m) => m.text)
      .join('\n')
      .slice(0, 3000)
    const normalizedHr = normalizeMsgText(hrMessage)

    // 拒绝/结束对话：只回一句简短礼貌收尾，不争取、不追问，且同一会话只回一次
    if (isRejectionMessage(hrMessage)) {
      for (const m of plainMsgs) appendHistory(uid, 'hr', m.text)
      const lastClosingAt = lastClosingByUid.get(uid)
      if (lastClosingAt && Date.now() - lastClosingAt < 24 * 60 * 60 * 1000) {
        log('info', 'skip', 'HR 消息为拒绝/结束语，本会话已收尾过，不再重复', {
          uid,
          mids,
          text: hrMessage,
        })
        return true
      }
      try {
        await sendText(uid, friend?.encryptBossId || '', CLOSING_LINE, agentId)
        lastClosingByUid.set(uid, Date.now())
        appendHistory(uid, 'me', CLOSING_LINE)
        bumpReplied(1)
        log('info', 'reply', `HR 拒绝/结束对话，已简短收尾：${CLOSING_LINE}`, {
          uid,
          mids,
          text: hrMessage,
        })
        await delay(1200 + Math.floor(Math.random() * 1200))
      } catch (e) {
        log('error', 'reply', '拒绝收尾发送失败', { uid, error: String(e) })
      }
      return true
    }
    if (isHrAutoMessage(hrMessage)) {
      for (const m of plainMsgs) appendHistory(uid, 'hr', m.text)
      log('info', 'skip', 'HR 消息疑似 AI/自动回复，跳过', {
        uid,
        mids,
        text: hrMessage,
      })
      return true
    }
    // 重复内容：相同 HR 在窗口内重复发同样的话，不再重复回复
    const lastReplied = lastRepliedByUid.get(uid)
    if (
      lastReplied &&
      lastReplied.text === normalizedHr &&
      Date.now() - lastReplied.at < DUP_WINDOW_MS
    ) {
      for (const m of plainMsgs) appendHistory(uid, 'hr', m.text)
      log('info', 'skip', '与已回复过的 HR 消息内容相同，跳过重复回复', {
        uid,
        mids,
        text: hrMessage,
        lastRepliedAt: new Date(lastReplied.at).toLocaleTimeString(),
      })
      return true
    }

    let apiError: unknown
    // 兜底：若自动回复提示词被招呼语模板污染（含 outputformat/招呼语字符串等），改用默认自动回复提示词
    const configuredPromptText = JSON.stringify(conf.aiReply.prompt ?? '')
    const promptContaminated = /##\s*outputformat|招呼语字符串|求职小能手/.test(
      configuredPromptText,
    )
    // 旧版提示词没有 action 决策结构，自动回退到默认新版提示词，保证意图识别生效
    const promptOutdated = !/need_human/.test(configuredPromptText)
    const useDefaultPrompt = promptContaminated || promptOutdated
    const effectiveReply = useDefaultPrompt
      ? { ...conf.aiReply, prompt: ctx.conf.defaultFormData.aiReply.prompt }
      : conf.aiReply
    if (promptContaminated) {
      log('warn', 'skip', '检测到自动回复提示词疑似招呼语模板，已临时改用默认自动回复提示词', {
        uid,
        model: conf.aiReply.model,
      })
    } else if (promptOutdated) {
      log(
        'warn',
        'skip',
        '检测到自动回复提示词为旧版（缺少 action/need_human 决策），已临时改用默认新版提示词',
        { uid, model: conf.aiReply.model },
      )
    }
    // 不使用 Output.json()：它会给请求强制加 response_format，很多模型/中转不支持
    if (
      !ctx.chatModel.createAgent(effectiveReply, 'reply', {
        onError: (e) => {
          apiError = e
        },
      })
    ) {
      log('warn', 'skip', 'AI 回复模型未配置或模型数据未加载，跳过回复', {
        uid,
        model: conf.aiReply.model,
      })
      return false
    }

    const priorHistory = formatHistory(uid)
    for (const m of plainMsgs) appendHistory(uid, 'hr', m.text)

    setTaskStage('ensureJobInfo', agentId)
    const jobInfo = await withTimeout(
      ensureJobInfo(uid, friend, agentId),
      6000,
      jobInfoByUid.get(uid),
    )
    // 岗位名必须来自会话岗位卡片/BossData，不能用 HR 的职称（friend.title 是对方身份）
    const jobName = jobInfo?.title || '未知岗位'
    const jobData = {
      key: `chat::${uid}`,
      jobName,
      positionName: jobName,
      jobDescription: jobInfo?.description || '',
      experienceName: jobInfo?.experience || '',
      degreeName: jobInfo?.degree || '',
      salary: jobInfo?.salary || '',
      address: jobInfo?.location || '',
      city: jobInfo?.location || '',
      showSkills: [],
      jobLabels: [],
      skills: [],
      boss: {
        name: friend?.name || '',
        title: friend?.title || '',
        avatar: '',
        certificated: false,
      },
      brand: {
        name: jobInfo?.company || friend?.brandName || '',
        logo: '',
        scale: '',
        industry: '',
        introduce: '',
        labels: [],
      },
    }
    const promptText = JSON.stringify(effectiveReply.prompt ?? '')
    const promptUsesHistory = promptText.includes('aiReply.history')
    const promptUsesReplies = promptText.includes('replies')
    const promptUsesJd = promptText.includes('jobData.jobDescription')
    // 旧提示词未引用岗位JD时，把真实岗位信息+JD拼进消息，避免 AI 只看到 HR 身份或缺少岗位上下文
    const jobContext = [
      `【真实招聘岗位】岗位名：${jobName}`,
      jobInfo?.salary ? `薪资：${jobInfo.salary}` : '',
      `公司：${jobData.brand.name}`,
      jobInfo?.location ? `地址：${jobInfo.location}` : '',
      jobInfo?.experience ? `经验要求：${jobInfo.experience}` : '',
      jobInfo?.degree ? `学历要求：${jobInfo.degree}` : '',
      jobInfo?.description ? `岗位JD：\n${jobInfo.description.slice(0, 3000)}` : '',
    ]
      .filter(Boolean)
      .join('\n')
    const hrMessageWithJob = promptUsesJd ? hrMessage : `${jobContext}\n\n【HR 消息】\n${hrMessage}`
    const hrMessageForPrompt = promptUsesHistory
      ? hrMessageWithJob
      : priorHistory
        ? `【最近对话】\n${priorHistory}\n【本轮 HR 消息】\n${hrMessageWithJob}`
        : hrMessageWithJob
    log('info', 'reply', `正在为「${describeContact(uid)}」调用 AI 生成回复`, {
      model: conf.aiReply.model,
      mids,
      messageCount: plainMsgs.length,
      jobName,
      jobInfo,
      hrTitle: friend?.title || '',
      hrMessage,
      history: priorHistory,
      promptUsesHistory,
      promptUsesReplies,
      promptUsesJd,
    })

    let replies: string[] = []
    let reason = ''
    let aiRaw = ''
    let aiFormat = ''
    let aiAction: ReplyAction | null = null
    let aiFailed = false
    setTaskStage('ai', agentId)
    const startAt = Date.now()
    const controller = new AbortController()
    let timeoutReject: ((reason: Error) => void) | null = null
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutReject = reject
    })
    const abortTimer = setTimeout(() => {
      const err = new Error(`AI 回复超时（${AI_REPLY_TIMEOUT_MS}ms）`)
      controller.abort(err)
      timeoutReject?.(err)
    }, AI_REPLY_TIMEOUT_MS)
    try {
      const chatPromise = ctx.chatModel
        .chat(
          'reply',
          {
            jobData,
            rawData: null,
            state: {},
            aiReply: {
              prerequisites: conf.aiReply.prerequisites,
              hrMessage: hrMessageForPrompt,
              history: priorHistory,
              messageCount: plainMsgs.length,
            },
          } as any,
          {
            disableMessages: true,
            timeout: AI_REPLY_TIMEOUT_MS,
            abortSignal: controller.signal,
          },
        )
        .then((r) => r.text)
      // 硬超时兜底：即使底层流/自定义 fetch 不响应 abort，也不让整条回复队列卡死
      const content = await Promise.race([chatPromise, timeoutPromise])
      aiRaw = content
      const result = parseReplies(content)
      replies = result.replies
      reason = result.reason
      aiFormat = result.format
      aiAction = result.action
      const reasonBrief = reason ? `：${reason.slice(0, 100)}` : ''
      log(
        'info',
        'reply',
        `「${describeContact(uid)}」AI 判断${reasonBrief}（耗时 ${Date.now() - startAt}ms）`,
        {
          uid,
          mids,
          elapsedMs: Date.now() - startAt,
          format: aiFormat,
          action: aiAction,
          replies,
          reason,
          raw: aiRaw,
        },
      )
    } catch (e) {
      aiFailed = true
      log('error', 'reply', 'AI 生成回复失败，将提醒用户手动介入', {
        uid,
        mids,
        elapsedMs: Date.now() - startAt,
        error: String(e),
        apiError: describeApiError(apiError),
      })
    } finally {
      clearTimeout(abortTimer)
    }

    // 提醒用户介入：AI 拿不定主意 / 调用失败 / 明确需要本人处理时，一律不自动回复
    const askHuman = (why: string) => {
      pushNeedHumanAttention({
        uid,
        name: friend?.name,
        company: friend?.brandName,
        hrMessage,
        reason: why,
      })
      log('warn', 'need_human', `已跳过该会话并提醒用户介入（AI 继续处理其他消息）：${why}`, {
        uid,
        mids,
        reason,
        action: aiAction,
        raw: aiRaw,
      })
      boardAgent(uid, 'done', 'need_human', '需人工介入', why, agentId)
      // 仅跳过本轮，不暂停/停止队列；标记已处理避免重复提醒，后续新消息仍会正常进入队列
      return true
    }

    if (aiFailed) return askHuman('AI 调用失败或超时')
    if (aiAction === 'need_human') return askHuman(reason || 'AI 拿不定主意，需本人判断')
    // AI 明确 skip：仅当属于拒绝/自动回复/无新内容时可以静默跳过；否则交给人
    if (aiAction === 'skip') {
      if (isRejectionMessage(hrMessage) || isHrAutoMessage(hrMessage)) {
        log('info', 'skip', 'AI 判断本轮无需回复，跳过', {
          uid,
          mids,
          reason,
          raw: aiRaw,
        })
        return true
      }
      return askHuman(reason || 'AI 判断无需回复，但消息非拒绝/自动回复')
    }
    if (!aiAction || !replies.length) {
      // 未给出有效意图或空回复，不再用生硬兜底话术乱回，改为提醒用户
      return askHuman(reason || 'AI 未给出有效决策')
    }

    // 主动发简历：HR 用自然语言索要简历（非系统申请卡片）
    if (aiAction === 'send_resume') {
      if (!conf.resume.enable || !conf.resume.resumeId || !securityId) {
        return askHuman('HR 索要简历，但自动发简历未启用/未选简历/缺 securityId')
      }
      try {
        await sendResumeToBoss({
          securityId,
          encryptResumeId: conf.resume.resumeId,
        })
        log('info', 'resume', `已主动发送附件简历：${conf.resume.resumeName}`, {
          uid,
          mids,
          resumeId: conf.resume.resumeId,
          company: jobInfo?.company || friend?.brandName,
          hrName: friend?.name,
          jobName,
          reason,
        })
        pushResumeSentRecord({
          uid,
          company: jobInfo?.company || friend?.brandName,
          hrName: friend?.name,
          jobTitle: jobName,
          resumeName: conf.resume.resumeName,
          mode: '主动发送',
          mid: String(mids[0] ?? ''),
        })
      } catch (e) {
        log('error', 'resume', '主动发送简历失败', {
          uid,
          mids,
          error: String(e),
        })
        return askHuman(`主动发送简历失败：${String(e)}`)
      }
      // 若有附言（如「好的，已发您附件简历～」）则一并发送
      if (!replies.length) return true
    }

    // 发送前二次校验：AI 调用期间用户可能已手动回复，避免重复回
    const freshHistory = await fetchFullHistory(friend, 30, agentId)
    if (freshHistory.length && hasManualReplyAfterTurn(freshHistory, selfUid, msgs)) {
      log('info', 'skip', '发送前检测到用户已手动回复，放弃自动回复', {
        uid,
        mids: msgs.map((m) => m.mid),
      })
      return true
    }

    log(
      'info',
      'reply',
      `「${describeContact(uid)}」AI 已生成 ${replies.length} 条回复：${replies.join(' | ')}`,
      {
        uid,
        mids,
        action: aiAction,
        reason,
        format: aiFormat,
        elapsedMs: Date.now() - startAt,
      },
    )
    setTaskStage('send', agentId)
    let sent = 0
    for (let idx = 0; idx < replies.length; idx++) {
      const reply = replies[idx]!
      if (!running.value) {
        log('info', 'batch', '停止回复，中止本轮剩余消息', { uid, sent })
        break
      }
      // 每发一条都刷新阶段心跳，避免多条回复/重连累计耗时被看门狗误判为卡死
      setTaskStage('send', agentId)
      agentBoardTouch(uid)
      log('info', 'reply', `正在发送第 ${idx + 1}/${replies.length} 条回复：${reply}`, {
        uid,
        index: idx + 1,
        total: replies.length,
        mids,
      })
      try {
        await sendText(uid, friend?.encryptBossId || '', reply, agentId)
        sent++
        consecutiveSendFailures = 0
        mqttDisconnectCount = 0
        mqttDisconnectWindowStart = 0
        bumpReplied(1)
        appendHistory(uid, 'me', reply)
        log('info', 'reply', `已回复「${describeContact(uid)}」：${reply}`, {
          uid,
          index: sent,
          total: replies.length,
          reason,
        })
      } catch (e) {
        consecutiveSendFailures++
        log('error', 'reply', '自动回复发送失败', {
          uid,
          reply,
          error: String(e),
          consecutiveFailures: consecutiveSendFailures,
        })
        if (consecutiveSendFailures >= 3) {
          log(
            'error',
            'batch',
            '连续 3 次发送失败，已自动停止自动回复（请检查 MQTT 连接、平台限制或账号风控）',
            { uid, error: String(e) },
          )
          stop()
        }
        break
      }
      if (replies.length > 1) await delay(600)
    }
    if (sent > 0) {
      lastRepliedByUid.set(uid, { text: normalizedHr, at: Date.now() })
      // 拟人间隔，避免短时间高频发送触发平台限流/断连
      await delay(1200 + Math.floor(Math.random() * 1200))
      return true
    }
    return false
  }

  /** 按 lastMid 升序插入栈，保证栈顶始终是最后发消息的会话 */
  function pushTask(task: TurnTask) {
    let i = turnStack.length
    while (i > 0 && turnStack[i - 1]!.lastMid > task.lastMid) i--
    turnStack.splice(i, 0, task)
  }

  /** 按看板设置同步并行 Agent 槽位数量（1..8），扩缩 worker 池 */
  function syncWorkerPool(count: number) {
    const target = Math.max(1, Math.min(8, Math.round(Number(count) || 2)))
    while (workers.length < target) {
      const index = workers.length + 1
      const slot: WorkerSlot = {
        agentId: replyAgentId(index),
        index,
        task: null,
        gen: processorGen,
        running: false,
        promise: Promise.resolve(),
      }
      workers.push(slot)
      agentBoardSetWorker(slot.agentId, { status: 'idle', action: '待机' })
    }
    while (workers.length > target) {
      const slot = workers.pop()!
      slot.gen++ // 作废该槽位的循环
      if (slot.task) {
        // 正在处理的任务退回积压，避免丢失
        slot.task.msgs.forEach((m) => {
          pending.value.push(m)
          seenMids.add(m.mid)
        })
        activeUids.delete(slot.task.uid)
        slot.task = null
        void savePending()
      }
    }
    kickWorkers()
  }

  /** 取一个当前无其他 Agent 在处理、lastMid 最大的任务 */
  function takeNextTask(): TurnTask | null {
    for (let i = turnStack.length - 1; i >= 0; i--) {
      const task = turnStack[i]!
      if (activeUids.has(task.uid)) continue
      turnStack.splice(i, 1)
      return task
    }
    return null
  }

  /** 单个回复 Agent 的独立消费循环：从共享栈取任务，并行处理不同 HR */
  function runWorker(slot: WorkerSlot) {
    if (slot.running) return
    const gen = ++slot.gen
    slot.running = true
    slot.promise = (async () => {
      try {
        while (running.value && gen === slot.gen && gen === processorGen) {
          const task = takeNextTask()
          if (!task) break
          activeUids.add(task.uid)
          slot.task = task
          agentLog(slot.agentId)(
            'info',
            'batch',
            `开始处理「${describeContact(task.uid) || `uid=${task.uid}`}」`,
          )
          refreshAutoReplyToolbar()
          boardAgent(task.uid, 'queued', 'running', '开始处理', undefined, slot.agentId)
          boardSyncSystem()
          try {
            if (!running.value) {
              task.msgs.forEach((m) => {
                pending.value.push(m)
                seenMids.add(m.mid)
              })
              void savePending()
              refreshAutoReplyToolbar()
              continue
            }
            let handled = false
            try {
              handled = await handleTurn(task.uid, task.msgs, slot.agentId)
            } catch (e) {
              agentLog(slot.agentId)('error', 'error', '对话任务异常', {
                uid: task.uid,
                error: String(e),
              })
            }
            if (handled) {
              await markProcessed(task.msgs.map((m) => m.mid))
              boardAgent(task.uid, 'done', 'done', '已处理', undefined, slot.agentId)
            } else {
              // 未真正处理（如自动回复未启用/模型未配置/发送失败）：不标记已处理，下次扫描可重试
              task.msgs.forEach((m) => seenMids.delete(m.mid))
              boardAgent(task.uid, 'done', 'error', '本轮未完成，待重试', undefined, slot.agentId)
            }
          } catch (e) {
            agentLog(slot.agentId)('error', 'error', '对话任务收尾异常', {
              uid: task.uid,
              error: String(e),
              stage: task.stage,
            })
            boardAgent(task.uid, 'done', 'error', '处理异常', undefined, slot.agentId)
          } finally {
            activeUids.delete(task.uid)
            if (slot.task === task) {
              slot.task = null
              agentBoardSetWorker(slot.agentId, { status: 'idle', action: '待机', uid: undefined })
              refreshAutoReplyToolbar()
              boardSyncSystem()
            }
          }
        }
      } catch (e) {
        agentLog(slot.agentId)('error', 'error', '回复队列异常', { error: String(e) })
      } finally {
        slot.running = false
        syncStatsFromDom()
      }
    })()
  }

  /** 唤醒所有空闲槽位并行消费栈 */
  function kickWorkers() {
    for (const slot of workers) {
      if (!slot.running) runWorker(slot)
    }
    processing = Promise.all(workers.map((w) => w.promise)).then(() => undefined)
  }

  /** 将一次对话压入待处理栈；若已停止则放回积压队列 */
  function scheduleTurn(uid: number, msgs: IncomingMsg[]) {
    if (!msgs.length) return
    const lastMid = msgs.reduce((max, m) => Math.max(max, Number(m.mid) || 0), 0)
    const task: TurnTask = {
      uid,
      msgs,
      lastMid,
      startedAt: Date.now(),
      stage: 'queued',
      stageAt: Date.now(),
    }
    pushTask(task)
    if (!workers.some((w) => w.task?.uid === uid)) {
      boardAgent(uid, 'queued', 'queued', '排队等待')
    }
    boardSyncSystem()
    kickWorkers()
  }

  /** 滚动合并窗口到期：把同一 HR 的连续消息作为一次对话处理 */
  function flushTurn(uid: number) {
    turnTimers.delete(uid)
    turnBufferedAt.delete(uid)
    const msgs = turnBuffers.get(uid)
    turnBuffers.delete(uid)
    if (!msgs?.length) return
    scheduleTurn(uid, msgs)
  }

  /** 新消息入口：运行中按 HR 合并，停止时加入积压 */
  function enqueue(msg: IncomingMsg, source: 'live' | 'backlog') {
    const selfUid = getSelfUid(geek)
    if (selfUid && msg.fromUid === selfUid) {
      pushAutoReplyLog('info', 'skip', '忽略自己发送的消息', { mid: msg.mid, selfUid })
      return
    }
    if (seenMids.has(msg.mid) || processed.has(msg.mid)) return
    seenMids.add(msg.mid)
    if (source === 'live') {
      const label = describeContact(msg.fromUid)
      pushAutoReplyLog(
        'info',
        'received',
        label
          ? `收到「${label}」的消息：${msg.text || '（非文本消息）'}`
          : `收到消息：${msg.text || '（非文本消息）'}`,
        { uid: msg.fromUid, mid: msg.mid, type: msg.type, bodyType: msg.bodyType },
      )
    }
    if (!running.value) {
      pending.value.push(msg)
      if (pending.value.length > MAX_PENDING) {
        const dropped = pending.value.splice(0, pending.value.length - MAX_PENDING)
        dropped.forEach((m) => seenMids.delete(m.mid))
      }
      void savePending()
      refreshAutoReplyToolbar()
      syncStatsFromDom()
      if (source === 'live') {
        pushAutoReplyLog('info', 'batch', '已停止回复，消息加入积压队列', { mid: msg.mid })
      }
      return
    }
    const list = turnBuffers.get(msg.fromUid) ?? []
    list.push(msg)
    turnBuffers.set(msg.fromUid, list)
    turnBufferedAt.set(msg.fromUid, Date.now())
    const timer = turnTimers.get(msg.fromUid)
    if (timer) clearTimeout(timer)
    turnTimers.set(
      msg.fromUid,
      setTimeout(() => flushTurn(msg.fromUid), source === 'backlog' ? 0 : TURN_MERGE_MS),
    )
    syncStatsFromDom()
  }

  /** 把停止期间积压的消息按 HR 合并成一次对话处理 */
  function flushPending() {
    const selfUid = getSelfUid(geek)
    const items = pending.value.splice(0, pending.value.length)
    void savePending()
    refreshAutoReplyToolbar()
    if (!items.length) return
    const byUid = new Map<number, IncomingMsg[]>()
    for (const m of items) {
      if (selfUid && m.fromUid === selfUid) continue
      const list = byUid.get(m.fromUid) ?? []
      list.push(m)
      byUid.set(m.fromUid, list)
    }
    for (const [uid, msgs] of byUid) scheduleTurn(uid, msgs)
  }

  /** 扫描会话：最后一条是 HR 发的（且不是 HR 的 AI/自动回复）或未读 -> 合并为一次对话回复 */
  async function scanBacklog(): Promise<number> {
    if (scanning) return 0
    scanning = true
    try {
      return await scanBacklogInner()
    } finally {
      scanning = false
      // 扫描结束后再刷新统计（此时 scanning=false，避免被跳过）
      syncStatsFromDom()
      void refreshReplyStats()
    }
  }

  async function scanBacklogInner(): Promise<number> {
    const selfUid = getSelfUid(geek)
    const conf = ctx.conf.formData
    // 即使 AI 回复和自动发简历都关闭，只要自动回复在运行，仍需处理系统卡片
    const autoAcceptOn = conf.autoAcceptCards?.enable !== false
    if (!conf.aiReply.enable && !conf.resume.enable && !autoAcceptOn) {
      pushAutoReplyLog('warn', 'batch', '自动回复、自动发简历与自动同意卡片均未启用，跳过扫描')
      return 0
    }
    let friendIds: number[]
    try {
      friendIds = await getGeekChatFriendIds()
    } catch (e) {
      pushAutoReplyLog('warn', 'batch', '获取会话列表失败', { error: String(e) })
      return 0
    }
    const allFriends: BossGeekFriend[] = []
    for (let i = 0; i < friendIds.length && running.value; i += 150) {
      try {
        const list = await getGeekFriendList(friendIds.slice(i, i + 150))
        allFriends.push(...list)
        list.forEach((f) => friends.set(Number(f.uid), f))
      } catch (e) {
        pushAutoReplyLog('warn', 'batch', '批量获取联系人信息失败', { error: String(e) })
      }
    }
    // 收件箱接口（POST page）返回带未读数的会话列表，分页拉取
    const inboxList: any[] = []
    const inboxByKey = new Map<string, any>()
    const seenInboxKeys = new Set<string>()
    try {
      for (let page = 1; page <= 10 && running.value; page++) {
        const list = await getGeekChatInbox(page)
        if (!Array.isArray(list) || !list.length) break
        let newCount = 0
        for (const it of list) {
          const key = it?.encryptBossId
            ? String(it.encryptBossId)
            : it?.uid != null
              ? `uid:${it.uid}`
              : it?.friendId != null
                ? `uid:${it.friendId}`
                : ''
          if (key && !seenInboxKeys.has(key)) {
            seenInboxKeys.add(key)
            inboxList.push(it)
            newCount++
          }
          if (it?.encryptBossId) inboxByKey.set(String(it.encryptBossId), it)
          if (it?.uid != null) inboxByKey.set(`uid:${it.uid}`, it)
          if (it?.friendId != null) inboxByKey.set(`uid:${it.friendId}`, it)
        }
        if (newCount === 0 || list.length < 100) break
      }
    } catch (e) {
      pushAutoReplyLog('warn', 'batch', '获取聊天收件箱失败', { error: String(e) })
    }
    const inboxUnreadNames = new Set(
      inboxList
        .filter(
          (it) =>
            Number(it?.unreadMsgCount ?? it?.unreadCount ?? 0) > 0 &&
            typeof it?.name === 'string' &&
            it.name.trim(),
        )
        .map((it) => String(it.name).trim()),
    )
    const domUnreadNames = collectPageUnreadNames()
    const inboxOf = (f: BossGeekFriend) =>
      inboxByKey.get(String(f.encryptBossId || '')) ?? inboxByKey.get(`uid:${f.uid}`) ?? undefined
    const targets = allFriends.filter((f) => {
      if (isWaitingConversation(f, inboxOf(f))) return true
      if (inboxUnreadNames.size > 0 && inboxUnreadNames.has(f.name)) return true
      return domUnreadNames.size > 0 && domUnreadNames.has(f.name)
    })
    pushAutoReplyLog(
      'info',
      'batch',
      `开始扫描待回复会话，共 ${targets.length} 个，每批 ${MAX_SCAN_CONVERSATIONS} 个分批处理（总会话 ${allFriends.length}，收件箱 ${inboxList.length} 条，DOM未读 ${domUnreadNames.size}）`,
    )
    if (!targets.length) {
      pushAutoReplyLog('info', 'batch', '未找到待回复会话，字段诊断如下', {
        selfUid,
        sampleFriends: allFriends.slice(0, 3).map((f) => ({
          uid: f.uid,
          name: f.name,
          unreadCount: f.unreadCount,
          unreadMsgCount: f.unreadMsgCount,
          lastFromId: f.lastFromId,
          lastMessageInfo: f.lastMessageInfo,
        })),
        sampleInbox: inboxList.slice(0, 3).map((it) => ({
          uid: it?.uid,
          friendId: it?.friendId,
          encryptBossId: it?.encryptBossId,
          name: it?.name,
          unreadCount: it?.unreadCount,
          unreadMsgCount: it?.unreadMsgCount,
          lastMsg: it?.lastMsg ?? it?.lastMsgText ?? it?.lastContent,
        })),
        domUnreadNames: [...domUnreadNames].slice(0, 5),
      })
    }

    let turns = 0
    let msgCount = 0
    let lastSelfCount = 0
    let hrAutoCount = 0
    let rejectCount = 0
    let noUnreplied = 0
    const hrAutoSamples: string[] = []
    let scannedRequests = 0
    const totalBatches = Math.ceil(targets.length / MAX_SCAN_CONVERSATIONS)
    for (
      let offset = 0;
      offset < targets.length && running.value;
      offset += MAX_SCAN_CONVERSATIONS
    ) {
      const batch = targets.slice(offset, offset + MAX_SCAN_CONVERSATIONS)
      const batchNo = Math.floor(offset / MAX_SCAN_CONVERSATIONS) + 1
      if (totalBatches > 1) {
        pushAutoReplyLog(
          'info',
          'batch',
          `处理第 ${batchNo}/${totalBatches} 批（${batch.length} 个会话）`,
        )
      }
      for (const friend of batch) {
        if (!running.value) break
        const uid = Number(friend.uid)
        if (!uid || !friend.encryptBossId) continue
        try {
          // 请求间加一点间隔，避免短时间大量 history 请求触发平台风控
          if (scannedRequests++ > 0) await delay(250)
          const history = await getChatHistory(friend.encryptBossId, 30)
          const sorted = [...history].sort((a, b) => Number(a?.mid ?? 0) - Number(b?.mid ?? 0))
          seedHistoryFromRaw(uid, sorted, selfUid)
          const historyJob = extractJobInfoFromHistory(sorted)
          if (historyJob) jobInfoByUid.set(uid, { ...jobInfoByUid.get(uid), ...historyJob })
          // 只处理「最后一条消息是对方（HR）发的」
          const meaningful = sorted.filter((m) => Number(m?.type ?? 0) !== 4)
          const last = meaningful[meaningful.length - 1]
          if (!last) {
            noUnreplied++
            continue
          }
          const lastFromUid = Number(last?.from?.uid ?? 0)
          const lastIsSelf = last?.received === false || (selfUid > 0 && lastFromUid === selfUid)
          if (lastIsSelf) {
            lastSelfCount++
            continue
          }
          const lastMsg = toIncomingMsg(last)
          if (lastMsg && isHrAutoMessage(lastMsg.text)) {
            hrAutoCount++
            if (hrAutoSamples.length < 3) hrAutoSamples.push(lastMsg.text.slice(0, 80))
            continue
          }
          // 拒绝/结束对话也进入 handleTurn，由它回一句简短收尾（同一会话只回一次）
          if (lastMsg && isRejectionMessage(lastMsg.text)) {
            rejectCount++
          }
          // historyMsg 的 received===false 表示我方发送；结合 uid 找我方最大 mid
          let lastSelfMid = 0
          for (const m of sorted) {
            const fromUid = Number(m?.from?.uid ?? 0)
            if (m?.received === false || (selfUid && fromUid === selfUid)) {
              lastSelfMid = Math.max(lastSelfMid, Number(m?.mid ?? 0))
            }
          }
          const unreplied = sorted
            .filter((m) => Number(m?.mid ?? 0) > lastSelfMid)
            .filter((m) => m?.received !== false)
            .map(toIncomingMsg)
            .filter((m): m is IncomingMsg => m !== null)
            .filter((m) => m.fromUid !== selfUid && (isPlainText(m) || isAcceptableCard(m)))
            .filter((m) => !processed.has(m.mid) && !seenMids.has(m.mid))
            .slice(-MAX_MSGS_PER_TURN)
          if (!unreplied.length) {
            noUnreplied++
            continue
          }
          unreplied.forEach((m) => {
            m.securityId = m.securityId || friend.securityId || ''
            seenMids.add(m.mid)
          })
          scheduleTurn(uid, unreplied)
          turns++
          msgCount += unreplied.length
        } catch (e) {
          pushAutoReplyLog('warn', 'batch', '扫描会话历史失败', { uid, error: String(e) })
        }
      }
      // 本批全部压栈后再等回复处理完：栈内按 lastMid 弹出，最后发消息的 HR 先回复
      if (running.value) await processing
      if (running.value && offset + MAX_SCAN_CONVERSATIONS < targets.length) await delay(2000)
    }
    if (hrAutoCount > 0) {
      pushAutoReplyLog('info', 'batch', `已跳过 HR 侧 AI/自动回复会话 ${hrAutoCount} 个`, {
        samples: hrAutoSamples,
      })
    }
    pushAutoReplyLog(
      'info',
      'batch',
      `未读扫描完成：目标 ${targets.length} 个，末条为我方 ${lastSelfCount}，HR-AI/自动 ${hrAutoCount}，拒绝 ${rejectCount}，无新消息 ${noUnreplied}，合并为 ${turns} 次回复（涉及 ${msgCount} 条消息）`,
    )
    refreshAutoReplyToolbar()
    void refreshReplyStats()
    return turns
  }

  function clearTimers() {
    for (const timer of turnTimers.values()) clearTimeout(timer)
    turnTimers.clear()
    // 合并窗口与待处理栈内尚未处理的消息转入积压，避免停止时丢失
    for (const msgs of turnBuffers.values()) {
      pending.value.push(...msgs)
    }
    turnBuffers.clear()
    // 作废旧消费循环，所有 Agent 正在处理的任务与栈内任务退回积压
    processorGen++
    for (const slot of workers) {
      slot.gen++
      slot.running = false
      if (slot.task) {
        slot.task.msgs.forEach((m) => {
          pending.value.push(m)
          seenMids.add(m.mid)
        })
        activeUids.delete(slot.task.uid)
        slot.task = null
        agentBoardSetWorker(slot.agentId, { status: 'idle', action: '待机', uid: undefined })
      }
      slot.promise = Promise.resolve()
    }
    processing = Promise.resolve()
    for (const task of turnStack.splice(0)) {
      pending.value.push(...task.msgs)
    }
    turnBufferedAt.clear()
    void savePending()
  }

  async function start() {
    await init
    if (running.value) return
    running.value = true
    try {
      await counter.storageSet(RUNNING_KEY, true)
    } catch (e) {
      pushAutoReplyLog('warn', 'batch', '保存运行状态失败', e)
    }
    pushAutoReplyLog('info', 'batch', '开始批量回复消息', {
      pending: pending.value.length,
      aiReplyEnable: ctx.conf.formData.aiReply.enable,
    })
    clearNeedHumanAttention()
    refreshAutoReplyToolbar()
    void refreshReplyStats()
    flushPending()
    void scanBacklog()
  }

  function stop() {
    running.value = false
    clearTimers()
    void counter.storageSet(RUNNING_KEY, false).catch(() => {})
    pushAutoReplyLog('info', 'batch', '已停止回复消息', {
      pending: pending.value.length,
    })
    refreshAutoReplyToolbar()
    syncStatsFromDom()
  }

  init = Promise.all([loadProcessed(), loadPending(), loadRunning(), loadRepliedStats()]).then(
    () => {
      // 以看板持久化的 Agent 数量为准（agentBoardMount 已从 localStorage 恢复），同步 worker 池与配置
      const count = agentBoardGetWorkerCount()
      agentBoardInitWorkerCount(count)
      syncWorkerPool(count)
      if (ctx.conf.formData.autoReply) ctx.conf.formData.autoReply.agentCount = count
      refreshAutoReplyToolbar()
      const selfUid = getSelfUid(geek)
      pushAutoReplyLog('info', 'init', '自动回复监听已挂载', {
        href: location.href,
        running: running.value,
        agentCount: workers.length,
        pending: pending.value.length,
        aiReplyEnable: ctx.conf.formData.aiReply.enable,
        aiReplyModel: ctx.conf.formData.aiReply.model,
        resumeEnable: ctx.conf.formData.resume.enable,
        resumeId: ctx.conf.formData.resume.resumeId,
        selfUid,
        rawPageUid: (window as any)._PAGE?.uid,
        rawPageUserId: (window as any)._PAGE?.userId,
      })
      if (!selfUid) {
        pushAutoReplyLog('warn', 'init', '未获取到自身 uid，无法过滤自己发送的消息')
      }
      void refreshReplyStats()
      if (running.value) {
        flushPending()
        void scanBacklog()
      }
    },
  )

  // 页面红点/本地队列每 5 秒同步一次，保证「剩余未回」实时准确且零接口压力
  setInterval(() => {
    syncStatsFromDom()
  }, 5000)

  // 顶部统计每 60 秒带接口再校准一次（剩余未回 / 今日已回）
  setInterval(() => {
    void refreshReplyStats()
  }, STATS_REFRESH_MS)

  // 队列看门狗：兜底合并定时器被后台节流/markProcessed 等挂起导致「只收到不回」
  setInterval(() => {
    const now = Date.now()
    for (const [uid, at] of [...turnBufferedAt]) {
      if (now - at > 8000) {
        const timer = turnTimers.get(uid)
        if (timer) clearTimeout(timer)
        flushTurn(uid)
      }
    }
    // 逐个 Agent 检查卡住任务：仅重置卡住的槽位，不影响其他 Agent 正常回复
    for (const slot of workers) {
      const stuck = slot.task
      if (!stuck || now - stuck.stageAt <= 60_000) continue
      slot.task = null
      slot.gen++
      slot.running = false
      slot.promise = Promise.resolve()
      activeUids.delete(stuck.uid)
      // 作废该槽位循环，卡住任务的消息退回积压，允许新消息重新触发消费
      processorGen++
      stuck.msgs.forEach((m) => {
        pending.value.push(m)
        seenMids.add(m.mid)
      })
      for (const task of turnStack.splice(0)) {
        task.msgs.forEach((m) => seenMids.delete(m.mid))
        pending.value.push(...task.msgs)
      }
      void savePending()
      agentBoardSetWorker(slot.agentId, { status: 'error', action: '卡住已重置', uid: undefined })
      boardAgent(
        stuck.uid,
        'done',
        'error',
        `卡住：${STAGE_ACTION[stuck.stage] || stuck.stage}`,
        undefined,
        slot.agentId,
      )
      const diag = {
        agentId: slot.agentId,
        uid: stuck.uid,
        mids: stuck.msgs.map((m) => m.mid),
        stage: stuck.stage,
        stageLabel: STAGE_ACTION[stuck.stage] || stuck.stage,
        stageElapsedMs: now - stuck.stageAt,
        elapsedMs: now - stuck.startedAt,
        stackSize: turnStack.length,
        pending: pending.value.length,
        running: running.value,
        consecutiveSendFailures,
        mqttDisconnectCount,
        mqttDisconnectReason: (geek as any)?.disconnectReason,
        contact: describeContact(stuck.uid),
        hint: '点右下角「🐞 调试」查看完整日志与 MQTT 协议帧',
      }
      agentLog(slot.agentId)(
        'error',
        'error',
        `处理「${describeContact(stuck.uid)}」卡住超过60秒（阶段：${STAGE_ACTION[stuck.stage] || stuck.stage}），已重置该 Agent`,
        diag,
      )
      agentBoardDumpDiagnostics('看门狗重置：完整诊断快照', diag)
      // 重启所有空闲槽位继续消费积压
      kickWorkers()
      break
    }
    refreshAutoReplyToolbar()
    syncStatsFromDom()
  }, 5000)

  // 定时补扫未读，覆盖 MQTT 离线/多端产生的未读消息（按 mid 幂等，不会重复回复）
  setInterval(() => {
    if (running.value) void scanBacklog()
  }, 180_000)

  geek.onMessage = (protocol) => {
    const messages = protocol?.messages
    if (!Array.isArray(messages)) return
    const selfUid = getSelfUid(geek)
    const incoming = messages
      .map((raw: any) => toIncomingMsg(raw))
      .filter((m: IncomingMsg | null): m is IncomingMsg => m !== null)
    if (!incoming.length) return
    void init.then(() => {
      for (const msg of incoming) {
        if (msg.fromUid === selfUid) {
          pushAutoReplyLog('info', 'skip', '忽略自己发送的消息', { mid: msg.mid })
          continue
        }
        if (processed.has(msg.mid) || seenMids.has(msg.mid)) {
          if (!dupSkipLogged.has(msg.mid)) {
            if (dupSkipLogged.size > 1000) dupSkipLogged.clear()
            dupSkipLogged.add(msg.mid)
            pushAutoReplyLog('info', 'skip', '重复消息，已忽略', { mid: msg.mid })
          }
          continue
        }
        enqueue(msg, 'live')
      }
    })
  }
}
