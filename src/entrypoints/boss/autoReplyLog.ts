import { ref } from 'vue'

import { counter } from '@/message'
import { logger } from '@/utils/logger'

import {
  agentBoardMount,
  agentBoardPushEvent,
  agentBoardSetSystem,
  agentBoardToggle,
  isDebugMode,
  toggleDebugMode,
} from './agentBoard'

export type AutoReplyLogLevel = 'info' | 'warn' | 'error'
export type AutoReplyLogAction =
  | 'init'
  | 'received'
  | 'skip'
  | 'resume'
  | 'contact'
  | 'reply'
  | 'batch'
  | 'error'
  | 'need_human'

export interface AutoReplyLogEntry {
  id: number
  /** 完整日期时间 YYYY-MM-DD HH:mm:ss */
  time: string
  level: AutoReplyLogLevel
  action: AutoReplyLogAction
  message: string
  detail?: string
  /** 产生该日志的并行回复 Agent 槽位（reply-1..），无则为系统/全局日志 */
  agentId?: string
}

/** 已发简历企业的详细记录（用于汇总回看投给过哪些公司/HR） */
export interface ResumeSentRecord {
  id: number
  time: string
  uid: number
  /** 企业名称 */
  company: string
  /** HR 名称 */
  hrName: string
  /** 岗位名称 */
  jobTitle: string
  /** 发送的简历名称 */
  resumeName: string
  /** 发送方式：卡片同意 / 主动发送 */
  mode: '卡片同意' | '主动发送'
  mid?: string
}

const STORAGE_KEY = 'local:auto-reply-logs'
const RESUME_SENT_KEY = 'local:auto-reply-resume-sent'
const STATS_VIEW_KEY = 'local:auto-reply-stats-view'
const MAX_LOGS = 500
const MAX_PANEL_LOGS = 200
const MAX_RESUME_SENT = 500
const PANEL_HOST_ID = 'bh-auto-reply-logs'

const ACTION_LABEL: Record<AutoReplyLogAction, string> = {
  init: '初始化',
  received: '收到消息',
  skip: '跳过',
  resume: '发简历',
  contact: '交换联系方式',
  reply: '回复',
  batch: '批次',
  error: '错误',
  need_human: '待人工',
}

/** detail 技术字段名 → 中文标签，避免日志里全是 uid/mid/stage 等裸字段 */
const DETAIL_KEY_LABEL: Record<string, string> = {
  uid: '用户ID',
  selfUid: '本人ID',
  mid: '消息ID',
  mids: '消息ID',
  droppedMids: '过滤的消息ID',
  index: '第几条',
  total: '共几条',
  stage: '阶段',
  elapsedMs: '耗时(ms)',
  reason: '原因',
  count: '断开次数',
  text: '消息内容',
  hrMessage: 'HR消息',
  reply: '回复内容',
  replies: '回复内容',
  action: 'AI动作',
  model: '模型',
  jobName: '岗位',
  jobTitle: '岗位',
  hrTitle: 'HR头衔',
  hrName: 'HR',
  company: '企业',
  brandName: '企业',
  contact: '联系人',
  resumeId: '简历ID',
  resumeName: '简历',
  resumeEnable: '自动发简历',
  securityId: '安全凭证',
  exchangeType: '交换类型',
  agentId: '回复 Agent',
  error: '错误',
  apiError: '接口错误',
  pending: '积压数',
  sent: '已发送',
  raw: 'AI原始返回',
  history: '历史对话',
  jobInfo: '岗位信息',
}

/** 队列看门狗阶段名 → 中文 */
const STAGE_LABEL: Record<string, string> = {
  queued: '排队中',
  getFriend: '获取联系人',
  fullHistory: '读取聊天记录',
  jobInfo: '获取岗位信息',
  ensureJobInfo: '获取岗位信息',
  ai: '调用AI',
  send: '发送消息',
}

/** 由自动回复控制器注册「uid → 人类可读名片」解析器，日志自动带上 HR/岗位身份 */
let contactResolver: ((uid: number) => string | undefined) | null = null
export function setContactResolver(fn: ((uid: number) => string | undefined) | null) {
  contactResolver = fn
}

export interface AutoReplyStats {
  /** 剩余未回消息数 */
  remaining: number
  /** 今日已自动回复条数 */
  replied: number
  /** 最近刷新时间戳 */
  updatedAt: number
}

export const autoReplyStats = ref<AutoReplyStats>({ remaining: 0, replied: 0, updatedAt: 0 })

export function refreshAutoReplyStatsPanel() {
  if (!panelHost) return
  const el = panelHost.shadowRoot?.getElementById('bh-ar-stats')
  if (!el) return
  const s = autoReplyStats.value
  const updated = s.updatedAt ? formatTime(new Date(s.updatedAt)) : '--:--:--'
  el.textContent = `剩余未回 ${s.remaining} 条 · 今日已回 ${s.replied} 条 · 已发简历 ${resumeSentRecords.value.length} 次/${uniqueCompanyCount()} 家企业 · 更新 ${updated}`
}

export function setAutoReplyStats(stats: Partial<AutoReplyStats>) {
  const prev = autoReplyStats.value
  const next = { ...prev, ...stats }
  autoReplyStats.value = next
  refreshAutoReplyStatsPanel()
  // 数值未变化时不重复写存储（5 秒一次同步，避免无谓开销）
  if (prev.remaining === next.remaining && prev.replied === next.replied) return
  void counter.storageSet(STATS_VIEW_KEY, next).catch(() => {})
}

export async function loadAutoReplyStats() {
  try {
    const stored = await counter.storageGet<AutoReplyStats>(STATS_VIEW_KEY, {
      remaining: 0,
      replied: 0,
      updatedAt: 0,
    })
    if (stored && typeof stored === 'object') {
      autoReplyStats.value = {
        remaining: Number(stored.remaining) || 0,
        replied: Number(stored.replied) || 0,
        updatedAt: Number(stored.updatedAt) || 0,
      }
    }
  } catch (e) {
    logger.warn('自动回复统计: 读取失败', e)
  }
  refreshAutoReplyStatsPanel()
}

export const autoReplyLogs = ref<AutoReplyLogEntry[]>([])
/** 每个回复 Agent 的独立日志流（agentId -> 该 Agent 的日志数组） */
export const logsByAgent = ref<Record<string, AutoReplyLogEntry[]>>({})
let nextId = 1
let loadPromise: Promise<void> | null = null
let persistTimer: ReturnType<typeof setTimeout> | undefined
let panelHost: HTMLElement | null = null
let panelBody: HTMLElement | null = null
let panelVisible = false

export interface AutoReplyToolbarState {
  running: boolean
  pending: number
  /** 是否正在补扫历史未同意卡片 */
  scanningCards?: boolean
  /** 当前并行处理中的 Agent 数 / 池内 Agent 总数 */
  activeAgents?: number
  agentCount?: number
  /** 当前正在处理的会话（AI 正在回复的对象） */
  active?: {
    uid: number
    name: string
    stage: string
    startedAt: number
  } | null
}

let toolbarGetState: (() => AutoReplyToolbarState) | null = null
let toolbarOnToggle: (() => void) | null = null
let toolbarOnScanCards: (() => void) | null = null
let toolbarTickTimer: ReturnType<typeof setInterval> | undefined

/** 由自动回复控制器注册状态与启停回调，供右下角悬浮栏渲染按钮 */
export function registerAutoReplyToolbar(
  getState: () => AutoReplyToolbarState,
  onToggle: () => void,
  onScanCards?: () => void,
) {
  toolbarGetState = getState
  toolbarOnToggle = onToggle
  toolbarOnScanCards = onScanCards ?? null
  refreshAutoReplyToolbar()
  // 处理中每秒刷新耗时，让用户看到进度、不会误以为卡死
  if (!toolbarTickTimer) {
    toolbarTickTimer = setInterval(() => {
      if (toolbarGetState?.().active) refreshAutoReplyToolbar()
    }, 1000)
  }
}

export function refreshAutoReplyToolbar() {
  if (!panelHost) return
  const shadow = panelHost.shadowRoot
  const runBtn = shadow?.getElementById('bh-ar-run')
  const status = shadow?.getElementById('bh-ar-status')
  const scanBtn = shadow?.getElementById('bh-ar-scan-cards')
  if (!runBtn || !status || !toolbarGetState) return
  const { running, pending, active, scanningCards, activeAgents, agentCount } = toolbarGetState()
  runBtn.textContent = running ? '停止回复消息' : '开始批量回复消息'
  runBtn.className = running ? 'bh-ar-run running' : 'bh-ar-run'
  if (scanBtn) {
    scanBtn.textContent = scanningCards ? '补扫中…' : '补扫历史卡片'
    scanBtn.className = scanningCards ? 'bh-ar-scan-cards active' : 'bh-ar-scan-cards'
    ;(scanBtn as HTMLButtonElement).disabled = !!scanningCards
  }
  const agentsTag = agentCount ? ` · ${activeAgents ?? 0}/${agentCount} Agent` : ''
  if (running && active) {
    const elapsed = Math.max(0, Math.floor((Date.now() - active.startedAt) / 1000))
    const stage = STAGE_LABEL[active.stage] || '处理中'
    const queue = pending > 0 ? ` · 队列 ${pending}` : ''
    const slowHint = elapsed >= 45 ? ' · 耗时较长，超时将自动重试' : ''
    status.textContent = `AI 正在回复「${active.name}」的消息 · ${stage} · 已用 ${elapsed}s${agentsTag}${queue}${slowHint}`
    status.title = status.textContent
    status.className = elapsed >= 45 ? 'bh-ar-status active slow' : 'bh-ar-status active'
  } else {
    status.textContent = running
      ? `回复中${agentsTag}${pending > 0 ? ` · 队列 ${pending}` : ' · 等待新消息'}`
      : pending > 0
        ? `已停止 · 积压 ${pending} 条`
        : '已停止'
    status.title = ''
    status.className = 'bh-ar-status'
  }
}

function formatTime(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function stringifyDetail(detail?: unknown): string | undefined {
  if (detail == null) return undefined
  // 调试模式下不截断，完整保留 AI 原始返回 / 协议帧 / 诊断快照
  const MAX_DETAIL = isDebugMode() ? 200_000 : 4000
  if (typeof detail === 'string') return detail.slice(0, MAX_DETAIL)
  try {
    const text = JSON.stringify(detail, (_k, v) =>
      typeof v === 'bigint' ? `${v}n` : typeof v === 'function' ? '[Function]' : v,
    )
    if (!text) return undefined
    return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}…` : text
  } catch {
    return Object.prototype.toString.call(detail)
  }
}

function schedulePersist() {
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = setTimeout(() => {
    persistTimer = undefined
    void counter.storageSet(STORAGE_KEY, [...autoReplyLogs.value]).catch((e) => {
      logger.warn('自动回复日志: 保存失败', e)
    })
  }, 300)
}

export async function loadAutoReplyLogs() {
  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        const stored = await counter.storageGet<AutoReplyLogEntry[]>(STORAGE_KEY, [])
        if (Array.isArray(stored)) {
          autoReplyLogs.value = stored.slice(-MAX_LOGS)
          nextId = Math.max(0, ...stored.map((e) => Number(e.id) || 0)) + 1
          const byAgent: Record<string, AutoReplyLogEntry[]> = {}
          for (const e of autoReplyLogs.value) {
            if (!e.agentId) continue
            const list = byAgent[e.agentId] ?? []
            list.push(e)
            if (list.length > MAX_LOGS_PER_AGENT) list.splice(0, list.length - MAX_LOGS_PER_AGENT)
            byAgent[e.agentId] = list
          }
          logsByAgent.value = byAgent
        }
      } catch (e) {
        logger.warn('自动回复日志: 读取失败', e)
      }
    })()
  }
  return loadPromise
}

export async function clearAutoReplyLogs() {
  if (persistTimer) {
    clearTimeout(persistTimer)
    persistTimer = undefined
  }
  autoReplyLogs.value = []
  logsByAgent.value = {}
  try {
    await counter.storageSet(STORAGE_KEY, [])
  } catch (e) {
    logger.warn('自动回复日志: 清空失败', e)
  }
  renderPanel()
}

export const resumeSentRecords = ref<ResumeSentRecord[]>([])
let nextResumeId = 1
let resumePersistTimer: ReturnType<typeof setTimeout> | undefined

function scheduleResumePersist() {
  if (resumePersistTimer) clearTimeout(resumePersistTimer)
  resumePersistTimer = setTimeout(() => {
    resumePersistTimer = undefined
    void counter.storageSet(RESUME_SENT_KEY, [...resumeSentRecords.value]).catch((e) => {
      logger.warn('发简历记录: 保存失败', e)
    })
  }, 300)
}

export async function loadResumeSentRecords() {
  try {
    const stored = await counter.storageGet<ResumeSentRecord[]>(RESUME_SENT_KEY, [])
    if (Array.isArray(stored)) {
      resumeSentRecords.value = stored.slice(-MAX_RESUME_SENT)
      nextResumeId = Math.max(0, ...stored.map((r) => Number(r.id) || 0)) + 1
    }
  } catch (e) {
    logger.warn('发简历记录: 读取失败', e)
  }
  renderResumeStats()
}

export async function clearResumeSentRecords() {
  if (resumePersistTimer) {
    clearTimeout(resumePersistTimer)
    resumePersistTimer = undefined
  }
  resumeSentRecords.value = []
  try {
    await counter.storageSet(RESUME_SENT_KEY, [])
  } catch (e) {
    logger.warn('发简历记录: 清空失败', e)
  }
  renderResumeStats()
  renderPanel()
}

/** 记录一次成功发送的简历（企业/HR/岗位/简历/方式/时间），供面板汇总回看 */
export function pushResumeSentRecord(info: {
  uid: number
  company?: string
  hrName?: string
  jobTitle?: string
  resumeName?: string
  mode: ResumeSentRecord['mode']
  mid?: string
}) {
  const record: ResumeSentRecord = {
    id: nextResumeId++,
    time: formatTime(),
    uid: info.uid,
    company: info.company || '未知企业',
    hrName: info.hrName || '未知HR',
    jobTitle: info.jobTitle || '',
    resumeName: info.resumeName || '',
    mode: info.mode,
    mid: info.mid,
  }
  resumeSentRecords.value.push(record)
  if (resumeSentRecords.value.length > MAX_RESUME_SENT) {
    resumeSentRecords.value.splice(0, resumeSentRecords.value.length - MAX_RESUME_SENT)
  }
  scheduleResumePersist()
  renderResumeStats()
}

/** 已发简历企业去重数量 */
function uniqueCompanyCount(): number {
  return new Set(resumeSentRecords.value.map((r) => r.company)).size
}

function renderResumeStats() {
  if (!panelHost) return
  const el = panelHost.shadowRoot?.getElementById('bh-ar-resume-stats')
  if (!el) return
  const total = resumeSentRecords.value.length
  const companies = uniqueCompanyCount()
  el.textContent = `已发简历 ${total} 次 · 涉及 ${companies} 家企业`
}

const PANEL_STYLE = `
  :host { all: initial; }
  .bh-ar-root { font: 12px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #e5e7eb; }
  .bh-ar-bar {
    display: flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: flex-end;
  }
  .bh-ar-run {
    border: 0; border-radius: 16px; padding: 6px 12px; cursor: pointer;
    background: #16a34a; color: #fff; font-size: 12px; font-weight: 600;
    box-shadow: 0 2px 8px rgba(0,0,0,.25);
  }
  .bh-ar-run.running { background: #dc2626; }
  .bh-ar-scan-cards {
    border: 1px solid #fbbf24; border-radius: 16px; padding: 6px 12px; cursor: pointer;
    background: #78350f; color: #fef3c7; font-size: 12px; font-weight: 600;
    box-shadow: 0 2px 8px rgba(0,0,0,.25);
  }
  .bh-ar-scan-cards.active { background: #b45309; }
  .bh-ar-scan-cards:disabled { opacity: .6; cursor: default; }
  .bh-ar-status {
    color: #e5e7eb; font-size: 11px; padding: 2px 8px; border-radius: 10px;
    background: rgba(17,24,39,.85); box-shadow: 0 2px 8px rgba(0,0,0,.25);
    max-width: min(520px, calc(100vw - 24px)); overflow: hidden;
    text-overflow: ellipsis; white-space: nowrap;
  }
  .bh-ar-status.active {
    color: #bfdbfe; background: rgba(30,64,175,.9); font-weight: 600;
  }
  .bh-ar-status.active::before {
    content: ''; display: inline-block; width: 6px; height: 6px; margin-right: 6px;
    border-radius: 50%; background: #60a5fa; vertical-align: middle;
    animation: bh-ar-pulse 1.2s ease-in-out infinite;
  }
  .bh-ar-status.active.slow { color: #fde68a; background: rgba(146,64,14,.92); }
  .bh-ar-status.active.slow::before { background: #fbbf24; }
  @keyframes bh-ar-pulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: .35; transform: scale(.7); }
  }
  .bh-ar-toggle {
    border: 0; border-radius: 16px; padding: 6px 12px; cursor: pointer;
    background: #2563eb; color: #fff; font-size: 12px; box-shadow: 0 2px 8px rgba(0,0,0,.25);
  }
  .bh-ar-board {
    border: 1px solid #38bdf8; border-radius: 16px; padding: 6px 12px; cursor: pointer;
    background: #0c4a6e; color: #e0f2fe; font-size: 12px; font-weight: 600;
    box-shadow: 0 2px 8px rgba(0,0,0,.25);
  }
  .bh-ar-debug {
    border: 1px solid #475569; border-radius: 16px; padding: 6px 10px; cursor: pointer;
    background: #1e293b; color: #cbd5e1; font-size: 12px; box-shadow: 0 2px 8px rgba(0,0,0,.25);
  }
  .bh-ar-debug.active { border-color: #a78bfa; background: #4c1d95; color: #ede9fe; }
  .bh-ar-human-badge {
    border: 0; border-radius: 16px; padding: 6px 12px; cursor: pointer;
    background: #f59e0b; color: #111827; font-size: 12px; font-weight: 700;
    box-shadow: 0 2px 8px rgba(0,0,0,.25); display: none;
  }
  .bh-ar-human-banner {
    max-width: 680px; margin-bottom: 8px; padding: 8px 12px;
    background: #f59e0b; color: #111827; border-radius: 6px; font-size: 12px;
    font-weight: 600; box-shadow: 0 4px 16px rgba(0,0,0,.35); display: none;
    line-height: 1.5; word-break: break-all;
  }
  .bh-ar-panel {
    width: 680px; max-width: calc(100vw - 24px); margin-bottom: 8px;
    background: #111827; border: 1px solid #374151; border-radius: 8px;
    box-shadow: 0 8px 24px rgba(0,0,0,.35); overflow: hidden;
  }
  .bh-ar-head {
    display: flex; align-items: center; justify-content: space-between;
    padding: 8px 10px; background: #1f2937; font-weight: 600;
  }
  .bh-ar-stats {
    padding: 6px 10px; background: #0f172a; color: #93c5fd;
    font-size: 12px; border-bottom: 1px solid #1f2937;
  }
  .bh-ar-resume-stats {
    padding: 5px 10px; background: #0b1220; color: #86efac;
    font-size: 12px; border-bottom: 1px solid #1f2937;
  }
  .bh-ar-tabs {
    display: flex; gap: 4px; padding: 6px 8px; background: #111827;
    border-bottom: 1px solid #1f2937; flex-wrap: wrap;
  }
  .bh-ar-tabs button {
    border: 0; border-radius: 6px; padding: 4px 10px; cursor: pointer;
    background: #1f2937; color: #9ca3af; font-size: 12px;
  }
  .bh-ar-tabs button.active { background: #2563eb; color: #fff; font-weight: 600; }
  .bh-ar-agent-filter {
    display: flex; gap: 4px; padding: 6px 8px; background: #0b1220;
    border-bottom: 1px solid #1f2937; flex-wrap: wrap;
  }
  .bh-ar-agent-filter button {
    border: 1px solid #334155; border-radius: 6px; padding: 3px 9px; cursor: pointer;
    background: #16233b; color: #93c5fd; font-size: 11px;
  }
  .bh-ar-agent-filter button.active { background: #1d4ed8; border-color: #60a5fa; color: #fff; font-weight: 600; }
  .bh-ar-actions { display: flex; gap: 6px; }
  .bh-ar-actions button {
    border: 0; border-radius: 4px; padding: 2px 8px; cursor: pointer;
    background: #374151; color: #e5e7eb; font-size: 12px;
  }
  .bh-ar-list { max-height: 600px; overflow-y: auto; padding: 6px 8px; }
  .bh-ar-item { padding: 6px 0; border-bottom: 1px solid #1f2937; word-break: break-all; }
  .bh-ar-item:last-child { border-bottom: 0; }
  .bh-ar-meta { color: #9ca3af; font-size: 11px; }
  .bh-ar-tag {
    display: inline-block; padding: 0 5px; border-radius: 4px; margin-right: 5px;
    font-size: 10px; font-weight: 600; background: #374151; color: #e5e7eb;
  }
  .bh-ar-tag.resume { background: #166534; color: #bbf7d0; }
  .bh-ar-tag.need_human { background: #92400e; color: #fde68a; }
  .bh-ar-tag.reply { background: #1e40af; color: #bfdbfe; }
  .bh-ar-tag.skip { background: #374151; color: #d1d5db; }
  .bh-ar-tag.error { background: #991b1b; color: #fecaca; }
  .bh-ar-msg { margin-top: 2px; }
  .bh-ar-detail {
    margin-top: 3px; color: #9ca3af; font-size: 11px; white-space: pre-wrap;
    background: #0b1220; border-radius: 4px; padding: 4px 6px; line-height: 1.45;
  }
  .bh-ar-info .bh-ar-msg { color: #e5e7eb; }
  .bh-ar-warn .bh-ar-msg { color: #fbbf24; }
  .bh-ar-error .bh-ar-msg { color: #f87171; }
  .bh-ar-need_human .bh-ar-msg { color: #fbbf24; font-weight: 600; }
  .bh-ar-empty { color: #9ca3af; padding: 12px 0; text-align: center; }
  .bh-ar-resume-table { width: 100%; border-collapse: collapse; font-size: 12px; }
  .bh-ar-resume-table th, .bh-ar-resume-table td {
    text-align: left; padding: 5px 6px; border-bottom: 1px solid #1f2937; vertical-align: top;
  }
  .bh-ar-resume-table th { color: #9ca3af; font-weight: 600; background: #0f172a; position: sticky; top: 0; }
  .bh-ar-resume-table tr:hover td { background: #1f2937; }
  .bh-ar-mode {
    display: inline-block; padding: 0 5px; border-radius: 4px; font-size: 10px;
  }
  .bh-ar-mode.active { background: #166534; color: #bbf7d0; }
  .bh-ar-mode.accept { background: #1e40af; color: #bfdbfe; }
`

type PanelTab = 'all' | 'resume' | 'need_human' | 'reply' | 'skip' | 'error'
let panelTab: PanelTab = 'all'
/** 单独查看某个 Agent 的日志时为其 agentId；空串表示全部 */
let panelAgentFilter = ''

/** 由看板「日志」按钮调用：打开日志面板并只看指定 Agent 的日志 */
export function showAgentLogs(agentId: string) {
  panelAgentFilter = agentId
  panelTab = 'all'
  panelVisible = true
  const panel = panelHost?.shadowRoot?.getElementById('bh-ar-panel')
  if (panel) panel.style.display = 'block'
  renderAgentFilter()
  renderPanelTabs()
  renderPanel()
}

function escHtml(s: string): string {
  return s.replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!,
  )
}

/** 把 JSON 字符串美化成易读的多行「中文标签: 值」，避免一坨转义 JSON 和裸字段 */
export function formatAutoReplyDetail(detail?: string): string | undefined {
  if (!detail) return undefined
  const trimmed = detail.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const obj = JSON.parse(trimmed)
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        return Object.entries(obj)
          .map(([k, v]) => {
            const label = DETAIL_KEY_LABEL[k] || k
            let value = typeof v === 'string' ? v : JSON.stringify(v)
            if (k === 'stage' && typeof v === 'string' && STAGE_LABEL[v]) {
              value = `${STAGE_LABEL[v]}（${v}）`
            }
            return `${label}: ${value}`
          })
          .join('\n')
      }
      return JSON.stringify(obj, null, 2)
    } catch {
      // 部分截断的 JSON，直接原样显示
    }
  }
  return detail
}

function renderResumeTable(): string {
  const records = [...resumeSentRecords.value].reverse()
  if (!records.length) return '<div class="bh-ar-empty">暂无发简历记录</div>'
  const rows = records
    .map((r) => {
      const modeCls = r.mode === '主动发送' ? 'active' : 'accept'
      return `<tr>
        <td>${escHtml(r.time)}</td>
        <td>${escHtml(r.company)}</td>
        <td>${escHtml(r.hrName)}</td>
        <td>${escHtml(r.jobTitle || '-')}</td>
        <td>${escHtml(r.resumeName || '-')}</td>
        <td><span class="bh-ar-mode ${modeCls}">${escHtml(r.mode)}</span></td>
      </tr>`
    })
    .join('')
  return `<table class="bh-ar-resume-table">
    <thead><tr><th>时间</th><th>企业</th><th>HR</th><th>岗位</th><th>简历</th><th>方式</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`
}

function renderLogsList(): string {
  const source = panelAgentFilter
    ? (logsByAgent.value[panelAgentFilter] ?? [])
    : autoReplyLogs.value
  const filtered =
    panelTab === 'all'
      ? source
      : source.filter((e) => {
          if (panelTab === 'error') return e.level === 'error' || e.action === 'error'
          return e.action === panelTab
        })
  const entries = filtered.slice(-MAX_PANEL_LOGS).reverse()
  if (!entries.length) return '<div class="bh-ar-empty">暂无匹配日志</div>'
  return entries
    .map((e) => {
      const label = ACTION_LABEL[e.action] || e.action
      return `<div class="bh-ar-item bh-ar-${e.level}">
        <div class="bh-ar-meta">${escHtml(e.time)} · <span class="bh-ar-tag ${escHtml(
          e.action,
        )}">${escHtml(label)}</span>${escHtml(e.action)}</div>
        <div class="bh-ar-msg">${escHtml(e.message)}</div>
        ${
          e.detail
            ? `<div class="bh-ar-detail">${escHtml(formatAutoReplyDetail(e.detail) || '')}</div>`
            : ''
        }
      </div>`
    })
    .join('')
}

function renderAgentFilter() {
  const el = panelHost?.shadowRoot?.getElementById('bh-ar-agent-filter')
  if (!el) return
  const ids = Object.keys(logsByAgent.value).sort((a, b) => {
    const na = Number(a.replace('reply-', '')) || 0
    const nb = Number(b.replace('reply-', '')) || 0
    return na - nb
  })
  if (!ids.length) {
    el.style.display = 'none'
    el.innerHTML = ''
    return
  }
  el.style.display = 'flex'
  const chips = [
    `<button type="button" data-agent="" class="${panelAgentFilter === '' ? 'active' : ''}">全部 Agent</button>`,
    ...ids.map(
      (id) =>
        `<button type="button" data-agent="${escHtml(id)}" class="${
          panelAgentFilter === id ? 'active' : ''
        }">${escHtml(id.replace('reply-', 'A'))} · ${logsByAgent.value[id]!.length}</button>`,
    ),
  ]
  el.innerHTML = chips.join('')
}

function renderPanel() {
  if (!panelBody) return
  renderAgentFilter()
  panelBody.innerHTML = panelTab === 'resume' ? renderResumeTable() : renderLogsList()
}

function renderPanelTabs() {
  if (!panelHost) return
  const tabs = panelHost.shadowRoot?.getElementById('bh-ar-tabs')
  if (!tabs) return
  const list: Array<{ key: PanelTab; label: string }> = [
    { key: 'all', label: '全部日志' },
    { key: 'resume', label: '已发简历企业' },
    { key: 'need_human', label: '待人工' },
    { key: 'reply', label: '回复' },
    { key: 'skip', label: '跳过' },
    { key: 'error', label: '错误' },
  ]
  tabs.innerHTML = list
    .map(
      (t) =>
        `<button type="button" data-tab="${t.key}" class="${
          panelTab === t.key ? 'active' : ''
        }">${t.label}</button>`,
    )
    .join('')
}

function ensurePanel() {
  if (panelHost?.isConnected) return
  const existing = document.getElementById(PANEL_HOST_ID)
  if (existing) existing.remove()

  const host = document.createElement('div')
  host.id = PANEL_HOST_ID
  host.style.cssText =
    'position:fixed;right:12px;bottom:12px;z-index:2147483000;pointer-events:auto;'
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = PANEL_STYLE
  const root = document.createElement('div')
  root.className = 'bh-ar-root'
  root.innerHTML = `
    <div class="bh-ar-human-banner" id="bh-ar-human-banner"></div>
    <div class="bh-ar-panel" id="bh-ar-panel" style="display:none">
      <div class="bh-ar-head">
        <span>自动回复日志</span>
        <div class="bh-ar-actions">
          <button type="button" id="bh-ar-clear">清空</button>
          <button type="button" id="bh-ar-close">×</button>
        </div>
      </div>
      <div class="bh-ar-stats" id="bh-ar-stats">剩余未回 0 条 · 今日已回 0 条</div>
      <div class="bh-ar-resume-stats" id="bh-ar-resume-stats">已发简历 0 次 · 涉及 0 家企业</div>
      <div class="bh-ar-tabs" id="bh-ar-tabs"></div>
      <div class="bh-ar-agent-filter" id="bh-ar-agent-filter" style="display:none"></div>
      <div class="bh-ar-list" id="bh-ar-list"></div>
    </div>
    <div class="bh-ar-bar">
      <span class="bh-ar-status" id="bh-ar-status">已停止</span>
      <button type="button" class="bh-ar-human-badge" id="bh-ar-human-badge"></button>
      <button type="button" class="bh-ar-debug" id="bh-ar-debug">🐞 调试</button>
      <button type="button" class="bh-ar-run" id="bh-ar-run">开始批量回复消息</button>
      <button type="button" class="bh-ar-scan-cards" id="bh-ar-scan-cards" title="慢速扫描全部会话历史，补同意所有未处理的简历/联系方式/微信/工作地点卡片">补扫历史卡片</button>
      <button type="button" class="bh-ar-board" id="bh-ar-board">Agent 看板</button>
      <button type="button" class="bh-ar-toggle" id="bh-ar-toggle">自动回复日志</button>
    </div>
  `
  shadow.append(style, root)
  panelBody = shadow.getElementById('bh-ar-list')
  const panel = shadow.getElementById('bh-ar-panel')
  shadow.getElementById('bh-ar-run')?.addEventListener('click', () => {
    toolbarOnToggle?.()
  })
  shadow.getElementById('bh-ar-scan-cards')?.addEventListener('click', () => {
    toolbarOnScanCards?.()
  })
  const debugBtn = shadow.getElementById('bh-ar-debug')
  const syncDebug = () => {
    if (!debugBtn) return
    const on = isDebugMode()
    debugBtn.textContent = on ? '🐞 调试中' : '🐞 调试'
    debugBtn.className = on ? 'bh-ar-debug active' : 'bh-ar-debug'
  }
  debugBtn?.addEventListener('click', () => {
    toggleDebugMode()
    syncDebug()
  })
  syncDebug()
  shadow.getElementById('bh-ar-board')?.addEventListener('click', () => {
    agentBoardToggle()
  })
  const toggle = shadow.getElementById('bh-ar-toggle')
  toggle?.addEventListener('click', () => {
    panelVisible = !panelVisible
    if (panel) panel.style.display = panelVisible ? 'block' : 'none'
    if (panelVisible) renderPanel()
  })
  shadow.getElementById('bh-ar-close')?.addEventListener('click', () => {
    panelVisible = false
    if (panel) panel.style.display = 'none'
  })
  shadow.getElementById('bh-ar-clear')?.addEventListener('click', () => {
    if (panelTab === 'resume') void clearResumeSentRecords()
    else void clearAutoReplyLogs()
  })
  shadow.getElementById('bh-ar-human-badge')?.addEventListener('click', () => {
    panelVisible = true
    panelTab = 'need_human'
    if (panel) panel.style.display = 'block'
    renderPanelTabs()
    renderPanel()
  })
  shadow.getElementById('bh-ar-tabs')?.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement)?.closest('button[data-tab]') as HTMLElement | null
    const tab = btn?.dataset.tab as PanelTab | undefined
    if (!tab) return
    panelTab = tab
    renderPanelTabs()
    renderPanel()
  })
  shadow.getElementById('bh-ar-agent-filter')?.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement)?.closest('button[data-agent]') as HTMLElement | null
    if (!btn) return
    panelAgentFilter = btn.dataset.agent ?? ''
    renderAgentFilter()
    renderPanel()
  })
  ;(document.body || document.documentElement).appendChild(host)
  panelHost = host
  refreshAutoReplyToolbar()
  refreshAutoReplyStatsPanel()
  renderResumeStats()
  renderNeedHumanBadge()
  renderPanelTabs()
  if (panelVisible) renderPanel()
}

const MAX_LOGS_PER_AGENT = 300

export function pushAutoReplyLog(
  level: AutoReplyLogLevel,
  action: AutoReplyLogAction,
  message: string,
  detail?: unknown,
  agentId?: string,
) {
  // 带 uid 的日志自动补上「联系人」名片，避免只看到一串看不懂的 uid/mid
  let enriched = detail
  if (
    contactResolver &&
    detail &&
    typeof detail === 'object' &&
    !Array.isArray(detail) &&
    'uid' in detail
  ) {
    const uid = Number((detail as { uid?: unknown }).uid)
    const contact = Number.isFinite(uid) && uid > 0 ? contactResolver(uid) : undefined
    if (contact) enriched = { contact, ...(detail as Record<string, unknown>) }
  }
  const entry: AutoReplyLogEntry = {
    id: nextId++,
    time: formatTime(),
    level,
    action,
    message,
    detail: stringifyDetail(enriched),
    agentId,
  }
  autoReplyLogs.value.push(entry)
  if (autoReplyLogs.value.length > MAX_LOGS) {
    autoReplyLogs.value.splice(0, autoReplyLogs.value.length - MAX_LOGS)
  }
  if (agentId) {
    const list = logsByAgent.value[agentId] ? [...logsByAgent.value[agentId]!] : []
    list.push(entry)
    if (list.length > MAX_LOGS_PER_AGENT) list.splice(0, list.length - MAX_LOGS_PER_AGENT)
    logsByAgent.value = { ...logsByAgent.value, [agentId]: list }
  }
  schedulePersist()
  const logDetail = entry.detail ? { detail: entry.detail } : undefined
  const prefix = `${agentId ? `[${agentId}] ` : ''}[自动回复:${action}] ${message}`
  if (level === 'error') logger.error(prefix, logDetail)
  else if (level === 'warn') logger.warn(prefix, logDetail)
  else logger.info(prefix, logDetail)

  // 同步到 Agent 实时看板的事件流（调试模式带完整 detail）
  agentBoardPushEvent(
    level,
    `[${ACTION_LABEL[action] || action}] ${message}`,
    entry.detail,
    'reply',
    agentId,
  )

  if (document.body) {
    ensurePanel()
    if (panelVisible) renderPanel()
  }
}

/** 待人工介入计数（AI 拿不定主意时 +1，用户手动回复或启停时清零） */
let needHumanCount = 0
let needHumanBannerTimer: ReturnType<typeof setTimeout> | undefined

function renderNeedHumanBadge() {
  if (!panelHost) return
  const badge = panelHost.shadowRoot?.getElementById('bh-ar-human-badge')
  if (!badge) return
  badge.textContent = needHumanCount > 0 ? `⚠ ${needHumanCount} 条待人工回复` : ''
  badge.style.display = needHumanCount > 0 ? 'inline-block' : 'none'
}

export function clearNeedHumanAttention() {
  needHumanCount = 0
  renderNeedHumanBadge()
  agentBoardSetSystem({ needHuman: 0 })
}

/**
 * AI 拿不定主意时调用：不自动回复，醒目提醒用户本人介入。
 * 在右下角悬浮栏显示「待人工回复」徽标与临时横幅，并写一条 need_human 日志。
 */
export function pushNeedHumanAttention(info: {
  uid: number
  name?: string
  company?: string
  hrMessage?: string
  reason?: string
}) {
  needHumanCount++
  agentBoardSetSystem({ needHuman: needHumanCount })
  pushAutoReplyLog(
    'warn',
    'need_human',
    `需人工介入：${info.name || info.company || 'HR'}(uid=${info.uid})`,
    {
      hrMessage: info.hrMessage,
      reason: info.reason,
      uid: info.uid,
    },
  )
  renderNeedHumanBadge()

  // 仅弹出可自动消失的提醒，不阻塞也不暂停自动回复队列；AI 继续处理其他会话
  try {
    useToast().add({
      color: 'warning',
      title: `需人工回复「${info.name || info.company || 'HR'}」（AI 已跳过，继续处理其他消息）`,
      description: info.hrMessage ? info.hrMessage.slice(0, 120) : info.reason || '',
      duration: 8000,
    })
  } catch {
    // 悬浮栏徽标与横幅已提供提醒
  }

  const banner = panelHost?.shadowRoot?.getElementById('bh-ar-human-banner')
  if (banner) {
    const esc = (s: string) =>
      s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
    banner.innerHTML = `⚠ 请手动回复「${esc(info.name || info.company || 'HR')}」：${esc(
      (info.hrMessage || info.reason || '').slice(0, 100),
    )}（AI 已跳过该会话，继续处理其他消息）`
    banner.style.display = 'block'
    if (needHumanBannerTimer) clearTimeout(needHumanBannerTimer)
    needHumanBannerTimer = setTimeout(() => {
      banner.style.display = 'none'
    }, 10_000)
  }
}

export function mountAutoReplyLogPanel() {
  agentBoardMount()
  void loadAutoReplyLogs().then(() => {
    void loadResumeSentRecords()
    if (document.body) ensurePanel()
    else document.addEventListener('DOMContentLoaded', () => ensurePanel(), { once: true })
    if (autoReplyLogs.value.length) {
      pushAutoReplyLog('info', 'init', '已恢复历史自动回复日志', {
        count: autoReplyLogs.value.length,
      })
    }
  })
  void loadAutoReplyStats()
}
