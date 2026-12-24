import { ref } from 'vue'

import { counter } from '@/message'
import { parseGptJson } from '@/utils/ai'

import {
  mountAutoReplyLogPanel,
  pushAutoReplyLog,
  refreshAutoReplyToolbar,
  registerAutoReplyToolbar,
} from './autoReplyLog'
import type { GeekChatClientManager } from './chat'
import type { BossHelperCtx } from './index'
import {
  acceptResumeRequest,
  getChatHistory,
  getGeekChatFriendIds,
  getGeekFriendList,
} from './requests'
import type { BossGeekFriend } from './requests'

const PROCESSED_MIDS_KEY = 'local:ai-reply-mids'
const RUNNING_KEY = 'local:auto-reply-running'
const PENDING_KEY = 'local:auto-reply-pending'
const MAX_PROCESSED_MIDS = 500
const MAX_PENDING = 200
const ATTACHED_FLAG = '__bhAutoReplyAttached'

interface IncomingMsg {
  mid: string
  fromUid: number
  type: number
  bodyType: number
  text: string
  securityId: string
}

const running = ref(false)
const pending = ref<IncomingMsg[]>([])

function msgText(body: any): string {
  if (!body) return ''
  if (typeof body.text === 'string') return body.text.trim()
  return ''
}

function toIncomingMsg(raw: any): IncomingMsg | null {
  const mid = String(raw?.mid ?? '')
  const fromUid = Number(raw?.from?.uid ?? 0)
  if (!mid || !fromUid) return null
  return {
    mid,
    fromUid,
    type: Number(raw?.type ?? 0),
    bodyType: Number(raw?.body?.type ?? 0),
    text: msgText(raw?.body),
    securityId: String(raw?.securityId ?? ''),
  }
}

/** 是否 HR 索要附件简历（body.type===7 还包含换微信/换电话，必须按文本区分） */
function isResumeRequest(msg: IncomingMsg): boolean {
  return (
    msg.bodyType === 7 &&
    msg.text.length > 0 &&
    (msg.text.includes('我想要一份您的附件简历') ||
      msg.text.includes('附件简历，您是否同意') ||
      msg.text.includes('发送一份简历'))
  )
}

/** 仅处理人工文本消息；过滤系统通知、交换卡片、约面卡片等 */
function isPlainText(msg: IncomingMsg): boolean {
  return msg.bodyType === 1 && msg.text.length > 0 && msg.type !== 4
}

/** 兼容两种输出：JSON {reply, reason} 或直接输出纯文本回复 */
function parseReply(content: string): { reply: string; reason: string } {
  const trimmed = content.trim()
  // 模型可能用 ```json 代码块包裹 JSON
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  const candidate = fenced?.[1]?.trim() ?? trimmed
  const parsed = parseGptJson<{ reply?: string; reason?: string }>(candidate)
  if (parsed?.reply && typeof parsed.reply === 'string' && parsed.reply.trim()) {
    return { reply: parsed.reply.trim(), reason: parsed.reason ?? '' }
  }
  // 非 JSON：整段文本即为回复正文（去掉首尾多余引号）
  const plain = candidate.replace(/^["「"]+|["」"]+$/g, '').trim()
  return { reply: plain, reason: plain ? 'AI 直接输出文本回复' : '' }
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

export function attachAutoReply(ctx: BossHelperCtx, geek: GeekChatClientManager) {
  if ((geek as any)[ATTACHED_FLAG]) return
  ;(geek as any)[ATTACHED_FLAG] = true

  const processed = new Set<string>()
  const pendingMids = new Set<string>()
  const friends = new Map<number, BossGeekFriend>()
  let draining = false
  let init: Promise<void>

  mountAutoReplyLogPanel()

  registerAutoReplyToolbar(
    () => ({ running: running.value, pending: pending.value.length }),
    () => {
      if (running.value) stop()
      else void start()
    },
  )

  async function loadProcessed() {
    try {
      const stored = await counter.storageGet<string[]>(PROCESSED_MIDS_KEY, [])
      if (Array.isArray(stored)) stored.forEach((mid) => processed.add(mid))
    } catch (e) {
      pushAutoReplyLog('warn', 'init', '读取已处理消息失败', e)
    }
  }

  async function markProcessed(mid: string) {
    processed.add(mid)
    if (processed.size > MAX_PROCESSED_MIDS) {
      const list = [...processed].slice(-MAX_PROCESSED_MIDS)
      processed.clear()
      list.forEach((m) => processed.add(m))
    }
    try {
      await counter.storageSet(PROCESSED_MIDS_KEY, [...processed])
    } catch (e) {
      pushAutoReplyLog('warn', 'skip', '保存已处理消息失败', e)
    }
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
      if (Array.isArray(stored)) {
        for (const m of stored.slice(-MAX_PENDING)) {
          if (m?.mid && !processed.has(m.mid) && !pendingMids.has(m.mid)) {
            pending.value.push(m)
            pendingMids.add(m.mid)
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

  async function getFriend(uid: number): Promise<BossGeekFriend | undefined> {
    if (friends.has(uid)) return friends.get(uid)
    try {
      const list = await getGeekFriendList([uid])
      const friend = list.find((f) => Number(f.uid) === uid)
      if (friend) friends.set(uid, friend)
      return friend
    } catch (e) {
      pushAutoReplyLog('warn', 'init', '获取联系人信息失败', { uid, error: String(e) })
      return undefined
    }
  }

  async function sendText(uid: number, encryptUid: string, text: string) {
    await geek.connect()
    const stanza = {
      uid,
      friendSource: 0,
      encryptUid,
      encryptGid: '',
      clientMid: Date.now(),
    }
    const m = geek.msgBuilder.createTextMessage(stanza, { text })
    await geek.send(geek.msgBuilder.encode(m), stanza.clientMid)
  }

  async function handle(msg: IncomingMsg, selfUid: number) {
    const conf = ctx.conf.formData
    const friend = await getFriend(msg.fromUid)
    const securityId = msg.securityId || friend?.securityId || ''
    pushAutoReplyLog(
      'info',
      'received',
      `处理消息 mid=${msg.mid} (bodyType=${msg.bodyType}, type=${msg.type})`,
      {
        text: msg.text,
        fromUid: msg.fromUid,
        selfUid,
        securityId: securityId ? '已获取' : '缺失',
        friend: friend
          ? { name: friend.name, title: friend.title, brandName: friend.brandName }
          : null,
      },
    )

    // 1) HR 索要简历：同意并发送用户所选附件简历
    if (isResumeRequest(msg)) {
      if (!conf.resume.enable || !conf.resume.resumeId) {
        pushAutoReplyLog('warn', 'skip', 'HR 索要附件简历，但未启用自动发简历或未选择简历', {
          mid: msg.mid,
          resumeEnable: conf.resume.enable,
          resumeId: conf.resume.resumeId,
        })
      } else if (!securityId) {
        pushAutoReplyLog('warn', 'skip', 'HR 索要附件简历，但缺少 securityId，跳过', {
          mid: msg.mid,
          uid: msg.fromUid,
        })
      } else {
        try {
          await acceptResumeRequest({
            securityId,
            mid: msg.mid,
            encryptResumeId: conf.resume.resumeId,
          })
          pushAutoReplyLog('info', 'resume', `已同意并发送附件简历：${conf.resume.resumeName}`, {
            mid: msg.mid,
            resumeId: conf.resume.resumeId,
          })
        } catch (e) {
          pushAutoReplyLog('error', 'resume', '自动发送简历失败', {
            mid: msg.mid,
            error: String(e),
          })
        }
      }
      return
    }

    // 2) AI 自动回复 HR 文本消息
    if (!conf.aiReply.enable) {
      pushAutoReplyLog('info', 'skip', '自动回复未启用（请在配置中开启 AI 自动回复）', {
        mid: msg.mid,
      })
      return
    }
    if (!isPlainText(msg)) {
      pushAutoReplyLog('info', 'skip', '非人工文本消息，跳过回复', {
        mid: msg.mid,
        bodyType: msg.bodyType,
        type: msg.type,
        text: msg.text,
      })
      return
    }
    let apiError: unknown
    // 不使用 Output.json()：它会给请求强制加 response_format，很多模型/中转不支持
    // 导致流直接报错（NoOutputGeneratedError）。提示词已要求输出 JSON，parseGptJson 可从文本解析。
    if (
      !ctx.chatModel.createAgent(conf.aiReply, 'reply', {
        onError: (e) => {
          apiError = e
        },
      })
    ) {
      pushAutoReplyLog('warn', 'skip', 'AI 回复模型未配置或模型数据未加载，跳过回复', {
        mid: msg.mid,
        model: conf.aiReply.model,
      })
      return
    }

    const jobName = friend?.title || '未知岗位'
    const jobData = {
      key: `chat::${msg.fromUid}`,
      jobName,
      positionName: jobName,
      jobDescription: '',
      experienceName: '',
      degreeName: '',
      salary: '',
      address: '',
      city: '',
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
        name: friend?.brandName || '',
        logo: '',
        scale: '',
        industry: '',
        introduce: '',
        labels: [],
      },
    }
    // HR 文本消息一律回复，前提条件只用于指导回复内容，不决定是否回复
    const fallback = '您好，收到您的消息，我这边会尽快与您沟通，感谢～'
    let reply = ''
    let reason = ''
    let aiRaw = ''
    try {
      const content = await ctx.chatModel
        .chat(
          'reply',
          {
            jobData,
            rawData: null,
            state: {},
            aiReply: {
              prerequisites: conf.aiReply.prerequisites,
              hrMessage: msg.text,
            },
          } as any,
          { disableMessages: true },
        )
        .then((r) => r.text)
      aiRaw = content
      const result = parseReply(content)
      reply = result.reply
      reason = result.reason
    } catch (e) {
      pushAutoReplyLog('error', 'reply', 'AI 生成回复失败，改用兜底话术', {
        mid: msg.mid,
        error: String(e),
        apiError: describeApiError(apiError),
      })
    }
    if (!reply) {
      reply = fallback
      reason = 'AI 未返回有效回复，使用兜底话术'
      pushAutoReplyLog('warn', 'reply', 'AI 未返回有效回复，使用兜底话术', {
        mid: msg.mid,
        aiRaw,
      })
    } else {
      pushAutoReplyLog('info', 'reply', `AI 已生成回复：${reply}`, { mid: msg.mid, reason })
    }
    try {
      await sendText(msg.fromUid, friend?.encryptBossId || '', reply)
      pushAutoReplyLog('info', 'reply', `已发送自动回复：${reply}`, { mid: msg.mid, reason })
    } catch (e) {
      pushAutoReplyLog('error', 'reply', '自动回复发送失败', {
        mid: msg.mid,
        error: String(e),
      })
    }
  }

  /** 把符合回复条件的消息加入队列；running 时立即处理，否则积压 */
  function enqueue(msg: IncomingMsg, source: 'live' | 'backlog') {
    if (processed.has(msg.mid) || pendingMids.has(msg.mid)) return
    pendingMids.add(msg.mid)
    pending.value.push(msg)
    if (pending.value.length > MAX_PENDING) {
      const dropped = pending.value.splice(0, pending.value.length - MAX_PENDING)
      dropped.forEach((m) => pendingMids.delete(m.mid))
    }
    void savePending()
    refreshAutoReplyToolbar()
    if (!running.value) {
      if (source === 'live') {
        pushAutoReplyLog('info', 'batch', '已停止回复，消息加入积压队列', { mid: msg.mid })
      }
      return
    }
    void drain()
  }

  /** 串行处理队列，停止后在处理下一条前退出，保留剩余积压 */
  async function drain() {
    if (draining) return
    draining = true
    const selfUid = geek.msgBuilder?.config.userId ?? 0
    try {
      while (running.value && pending.value.length > 0) {
        const msg = pending.value.shift()!
        pendingMids.delete(msg.mid)
        void savePending()
        refreshAutoReplyToolbar()
        if (processed.has(msg.mid)) continue
        await markProcessed(msg.mid)
        try {
          await handle(msg, selfUid)
        } catch (e) {
          pushAutoReplyLog('error', 'error', '队列任务异常', { mid: msg.mid, error: String(e) })
        }
      }
    } finally {
      draining = false
      refreshAutoReplyToolbar()
    }
  }

  /** 扫描全部会话历史，补回我方最后一条消息之后未处理的 HR 消息（按 mid 数值判断，与接口顺序无关） */
  async function scanBacklog(): Promise<number> {
    const selfUid = geek.msgBuilder?.config.userId ?? 0
    let friendIds: number[]
    try {
      friendIds = await getGeekChatFriendIds()
    } catch (e) {
      pushAutoReplyLog('warn', 'batch', '获取会话列表失败', { error: String(e) })
      return 0
    }
    pushAutoReplyLog('info', 'batch', `开始扫描会话补回未读，共 ${friendIds.length} 个会话`)

    const friendsByUid = new Map<number, BossGeekFriend>()
    for (let i = 0; i < friendIds.length && running.value; i += 150) {
      try {
        const list = await getGeekFriendList(friendIds.slice(i, i + 150))
        list.forEach((f) => friendsByUid.set(Number(f.uid), f))
      } catch (e) {
        pushAutoReplyLog('warn', 'batch', '批量获取联系人信息失败', { error: String(e) })
      }
    }

    let added = 0
    let scanned = 0
    for (const [uid, friend] of friendsByUid) {
      if (!running.value) break
      if (!friend.encryptBossId) continue
      try {
        const history = await getChatHistory(friend.encryptBossId, 50)
        scanned++
        // 我方发出的最大 mid；之后（mid 更大）的 HR 消息都是未回复的
        let lastSelfMid = 0
        for (const m of history) {
          const fromUid = Number(m?.from?.uid ?? 0)
          if (m?.received === false || (selfUid && fromUid === selfUid)) {
            lastSelfMid = Math.max(lastSelfMid, Number(m?.mid ?? 0))
          }
        }
        const unreplied = history
          .filter((m) => Number(m?.mid ?? 0) > lastSelfMid)
          .sort((a, b) => Number(a?.mid ?? 0) - Number(b?.mid ?? 0))
        let chatAdded = 0
        for (const raw of unreplied) {
          const msg = toIncomingMsg(raw)
          if (!msg || msg.fromUid === selfUid) continue
          if (!isPlainText(msg) && !isResumeRequest(msg)) continue
          if (processed.has(msg.mid) || pendingMids.has(msg.mid)) continue
          msg.securityId = msg.securityId || friend.securityId || ''
          pendingMids.add(msg.mid)
          pending.value.push(msg)
          added++
          chatAdded++
        }
        if (chatAdded > 0) {
          pushAutoReplyLog('info', 'batch', `会话补回 ${chatAdded} 条未读`, {
            uid,
            name: friend.name,
            history: history.length,
            lastSelfMid,
          })
        }
      } catch (e) {
        pushAutoReplyLog('warn', 'batch', '扫描会话历史失败', { uid, error: String(e) })
      }
    }
    pushAutoReplyLog(
      'info',
      'batch',
      `未读扫描完成，扫描 ${scanned} 个会话，新增 ${added} 条待处理消息`,
      {
        pending: pending.value.length,
      },
    )
    refreshAutoReplyToolbar()
    return added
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
    refreshAutoReplyToolbar()
    void scanBacklog().then(() => void drain())
  }

  function stop() {
    running.value = false
    void counter.storageSet(RUNNING_KEY, false).catch(() => {})
    pushAutoReplyLog('info', 'batch', '已停止回复消息', {
      pending: pending.value.length,
    })
    refreshAutoReplyToolbar()
  }

  init = Promise.all([loadProcessed(), loadPending(), loadRunning()]).then(() => {
    refreshAutoReplyToolbar()
    pushAutoReplyLog('info', 'init', '自动回复监听已挂载', {
      href: location.href,
      running: running.value,
      pending: pending.value.length,
      aiReplyEnable: ctx.conf.formData.aiReply.enable,
      aiReplyModel: ctx.conf.formData.aiReply.model,
      resumeEnable: ctx.conf.formData.resume.enable,
      resumeId: ctx.conf.formData.resume.resumeId,
      selfUid: geek.msgBuilder?.config.userId ?? 0,
    })
    // 运行中挂载时先补回所有未读消息，再处理积压队列
    if (running.value) {
      void scanBacklog().then(() => void drain())
    }
  })

  // 定时补扫未读，覆盖 MQTT 离线/多端产生的未读消息（按 mid 幂等，不会重复回复）
  setInterval(() => {
    if (running.value && !draining) {
      void scanBacklog().then(() => void drain())
    }
  }, 180_000)

  geek.onMessage = (protocol) => {
    const messages = protocol?.messages
    if (!Array.isArray(messages)) return
    const selfUid = geek.msgBuilder?.config.userId ?? 0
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
        if (processed.has(msg.mid) || pendingMids.has(msg.mid)) {
          pushAutoReplyLog('info', 'skip', '重复消息，已忽略', { mid: msg.mid })
          continue
        }
        enqueue(msg, 'live')
      }
    })
  }
}
