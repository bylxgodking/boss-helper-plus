import type { LogEvent } from 'devlog-ui'

import { logger } from '@/utils/logger'

import './officeScene'

type OfficeStatus = 'thinking' | 'executing' | 'replying' | 'waiting' | 'done' | 'error'
interface OfficeAgent {
  key: string
  seed: number
  status: OfficeStatus
  idle?: boolean
  brand: { color: string; name: string }
  title: string
}
interface OfficeAnchor {
  key: string
  x: number
  y: number
  r: number
}
interface OfficeScene {
  dim: string
  setAgents(list: OfficeAgent[]): void
  start(): void
  stop(): void
  resize(): void
  selected?: string
}
type OfficeSceneCtor = new (
  canvas: HTMLCanvasElement,
  opts: { dim: string; onFrame: (a: OfficeAnchor[]) => void },
) => OfficeScene

function getOfficeSceneClass(): OfficeSceneCtor | null {
  const api = (globalThis as any).AgentOfficeScene as { Scene?: OfficeSceneCtor } | undefined
  return api?.Scene ?? null
}

/**
 * 多 Agent 实时看板：本项目有两条相互独立的自动化流水线，分开呈现——
 *  1) 打招呼 Agent（投递工作流 bossWorkflow / useDeliveryWorkflow）：筛选岗位 → 生成招呼语 → 投递
 *  2) AI 自动回复 Agent（attachAutoReply）：逐个 HR 会话排队 → AI 决策 → 发送消息
 * 带卡片滑动、脉冲心跳、事件流动画；调试模式放开完整日志。
 */

// ─────────────────── 打招呼 Agent（投递工作流） ───────────────────

export type GreetingStage =
  | 'filter'
  | 'detail'
  | 'aifilter'
  | 'greeting'
  | 'deliver'
  | 'bossinfo'
  | 'send'
  | 'done'

const GREETING_STAGES: Array<{ key: GreetingStage; label: string }> = [
  { key: 'filter', label: '多维筛选' },
  { key: 'detail', label: '岗位详情' },
  { key: 'aifilter', label: 'AI 过滤' },
  { key: 'greeting', label: '招呼语生成' },
  { key: 'deliver', label: '岗位投递' },
  { key: 'bossinfo', label: 'Boss 信息' },
  { key: 'send', label: '发送招呼语' },
  { key: 'done', label: '完成' },
]
const GREETING_INDEX = new Map<GreetingStage, number>(
  GREETING_STAGES.map((s, i) => [s.key, i]),
)

/** 工作流任务 id → 看板阶段 */
const TASK_STAGE: Record<string, GreetingStage> = {
  岗位详情获取: 'detail',
  AI过滤: 'aifilter',
  AI招呼语生成: 'greeting',
  岗位投递: 'deliver',
  Boss信息获取: 'bossinfo',
  自定义招呼语: 'send',
  AI招呼语: 'send',
}

export function greetingTaskStage(taskId: string): GreetingStage {
  return TASK_STAGE[taskId] ?? 'filter'
}

export interface GreetingAgentState {
  status: 'pending' | 'running' | 'stop' | 'error'
  mode: string
  stage: GreetingStage
  action: string
  jobName: string
  company: string
  current: number
  total: number
  success: number
  limit: number
  stageAt: number
  startedAt: number
  error?: string
}

const greeting: GreetingAgentState = {
  status: 'pending',
  mode: 'auto',
  stage: 'filter',
  action: '待机',
  jobName: '',
  company: '',
  current: 0,
  total: 0,
  success: 0,
  limit: 0,
  stageAt: Date.now(),
  startedAt: Date.now(),
}

export function greetingAgentSet(patch: Partial<GreetingAgentState>) {
  const stageChanged = patch.stage !== undefined && patch.stage !== greeting.stage
  Object.assign(greeting, patch)
  if (stageChanged) greeting.stageAt = Date.now()
  if (patch.status === 'running' && greeting.status !== 'running') {
    greeting.startedAt = Date.now()
  }
  if (boardVisible && activeTab === 'greeting') renderGreeting()
  syncOfficeAgents()
  renderTabs()
  if (patch.action) {
    agentBoardPushEvent(
      patch.status === 'error' ? 'error' : 'info',
      patch.action,
      patch.error,
      'greeting',
    )
  }
}

// ─────────────────── AI 自动回复 Agent（会话回复队列） ───────────────────

export type AgentStage =
  | 'queued'
  | 'getFriend'
  | 'fullHistory'
  | 'ensureJobInfo'
  | 'ai'
  | 'send'
  | 'done'

export type AgentStatus = 'running' | 'queued' | 'need_human' | 'error' | 'done'

export interface AgentState {
  uid: number
  name: string
  stage: AgentStage
  status: AgentStatus
  action: string
  stageAt: number
  startedAt: number
  finishedAt?: number
  detail?: string
}

export interface BoardEvent {
  id: number
  time: string
  level: 'info' | 'warn' | 'error' | 'debug'
  agent: 'greeting' | 'reply' | 'system'
  text: string
  detail?: string
}

export interface BoardSystem {
  mqtt: string
  mqttOk: boolean
  running: boolean
  queue: number
  pending: number
  remaining: number
  replied: number
  needHuman: number
}

const REPLY_STAGES: Array<{ key: AgentStage; label: string }> = [
  { key: 'queued', label: '排队' },
  { key: 'getFriend', label: '联系人' },
  { key: 'fullHistory', label: '聊天记录' },
  { key: 'ensureJobInfo', label: '岗位信息' },
  { key: 'ai', label: 'AI 决策' },
  { key: 'send', label: '发送消息' },
  { key: 'done', label: '完成' },
]
const STAGE_INDEX = new Map<AgentStage, number>(REPLY_STAGES.map((s, i) => [s.key, i]))

const HOST_ID = 'bh-agent-board'
const DEBUG_KEY = '__BH_LOG_LEVEL__'
const MAX_AGENTS = 40
const MAX_EVENTS = 120
const MAX_DEBUG_EVENTS = 400

const agents = new Map<number, AgentState>()
const events: BoardEvent[] = []
let nextEventId = 1
let debugMode = false
let boardVisible = false
let activeTab: 'office' | 'greeting' | 'reply' = 'office'
let host: HTMLElement | null = null
let greetingBodyEl: HTMLElement | null = null
let replyBodyEl: HTMLElement | null = null
let rowsEl: HTMLElement | null = null
let eventsEl: HTMLElement | null = null
let systemEl: HTMLElement | null = null
let tabsEl: HTMLElement | null = null
let tickTimer: ReturnType<typeof setInterval> | undefined
let logSubscribed = false

const system: BoardSystem = {
  mqtt: '未知',
  mqttOk: false,
  running: false,
  queue: 0,
  pending: 0,
  remaining: 0,
  replied: 0,
  needHuman: 0,
}

function nowTime(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
}

export function isDebugMode(): boolean {
  return debugMode
}

/** 订阅底层 logger：调试模式下把全部 debug/info 日志（含 MQTT 协议帧）收进事件流 */
function subscribeLogger() {
  if (logSubscribed) return
  logSubscribed = true
  logger.subscribe((ev: LogEvent) => {
    if (!debugMode) return
    if (ev.message.startsWith('[Agent看板]') || ev.message.startsWith('[自动回复:')) return
    let detail = ''
    try {
      if (ev.data?.length) {
        detail = ev.data
          .map((d) => (typeof d === 'string' ? d : JSON.stringify(d)))
          .join(' ')
          .slice(0, 20_000)
      }
    } catch {
      detail = String(ev.data)
    }
    const src = ev.source?.file ? ` (${ev.source.file}:${ev.source.line})` : ''
    agentBoardPushEvent(ev.level === 'debug' ? 'debug' : ev.level, `${ev.message}${src}`, detail)
  })
}

/** 开启/关闭调试模式：放开日志截断、捕获 MQTT 协议帧、显示完整事件详情 */
export function setDebugMode(enabled: boolean) {
  subscribeLogger()
  debugMode = enabled
  try {
    localStorage.setItem(DEBUG_KEY, enabled ? 'debug' : 'warn')
  } catch {
    // ignore
  }
  logger.configure({
    minLevel: enabled ? 'debug' : 'warn',
    maxLogs: enabled ? 4000 : 1000,
  })
  logger.info(`[Agent看板] 调试模式已${enabled ? '开启：完整日志（含 MQTT 协议帧）' : '关闭'}`)
  syncDebugButton()
  if (enabled) renderEvents()
}

export function toggleDebugMode(): boolean {
  setDebugMode(!debugMode)
  return debugMode
}

function syncDebugButton() {
  const btn = host?.shadowRoot?.getElementById('ab-debug')
  if (!btn) return
  btn.textContent = debugMode ? '🐞 调试中' : '🐞 调试'
  btn.className = debugMode ? 'ab-chip active' : 'ab-chip'
}

/** 注册一个自动回复会话 Agent 及其当前状态 */
export function agentBoardSetAgent(info: {
  uid: number
  name?: string
  stage: AgentStage
  status: AgentStatus
  action: string
  startedAt?: number
  detail?: string
}) {
  const now = Date.now()
  const prev = agents.get(info.uid)
  const agent: AgentState = {
    uid: info.uid,
    name: info.name || prev?.name || `uid=${info.uid}`,
    stage: info.stage,
    status: info.status,
    action: info.action,
    startedAt: prev?.startedAt ?? info.startedAt ?? now,
    stageAt: prev && prev.stage === info.stage ? prev.stageAt : now,
    finishedAt: info.status === 'done' || info.status === 'error' ? now : undefined,
    detail: info.detail ?? prev?.detail,
  }
  agents.set(info.uid, agent)
  if (agents.size > MAX_AGENTS) {
    const removable = [...agents.values()]
      .filter((a) => a.status === 'done' || a.status === 'error')
      .sort((a, b) => (a.finishedAt ?? a.stageAt) - (b.finishedAt ?? b.stageAt))
    for (let i = 0; i < removable.length && agents.size > MAX_AGENTS; i++) {
      agents.delete(removable[i]!.uid)
    }
  }
  if (boardVisible && activeTab === 'reply') renderRows()
  syncOfficeAgents()
  renderTabs()
}

export function agentBoardTouch(uid: number) {
  const a = agents.get(uid)
  if (a) a.stageAt = Date.now()
  if (boardVisible && activeTab === 'reply') renderTimers()
  syncOfficeAgents()
}

export function agentBoardSetSystem(patch: Partial<BoardSystem>) {
  Object.assign(system, patch)
  if (boardVisible) renderSystem()
  syncOfficeAgents()
}

// ─────────────────── 像素办公室（两个 AI 小人） ───────────────────

let officeScene: OfficeScene | null = null
let officeCanvas: HTMLCanvasElement | null = null
let officeTagsEl: HTMLElement | null = null
const officeTags = new Map<string, HTMLElement>()
const OFFICE_TAG: Record<OfficeStatus, string> = {
  thinking: '思考中',
  executing: '执行中',
  replying: '回复中',
  waiting: '等你处理',
  done: '已完成',
  error: '异常',
}

/** 把两条 Agent 流水线的实时状态映射成办公室里的两个小人 */
function buildOfficeAgents(): OfficeAgent[] {
  const gStatus: OfficeStatus =
    greeting.status === 'error'
      ? 'error'
      : greeting.status === 'running'
        ? greeting.stage === 'deliver' || greeting.stage === 'send'
          ? 'replying'
          : greeting.stage === 'greeting' || greeting.stage === 'aifilter'
            ? 'thinking'
            : 'executing'
        : 'done'
  const runningReply = [...agents.values()].filter((a) => a.status === 'running')
  const rStatus: OfficeStatus =
    system.needHuman > 0 && !runningReply.length
      ? 'waiting'
      : runningReply.some((a) => a.stage === 'send')
        ? 'replying'
        : runningReply.some((a) => a.stage === 'ai')
          ? 'thinking'
          : runningReply.length
            ? 'executing'
            : system.running
              ? 'thinking'
              : 'done'
  const replyAction = runningReply[0]?.action || (system.running ? '等待新消息' : '待机')
  const gAction = greeting.status === 'running' ? greeting.action || '处理岗位中' : '等待执行'
  return [
    {
      key: 'greeting',
      seed: 11,
      status: gStatus,
      idle: gStatus === 'done',
      brand: { color: '#f59e0b', name: '打招呼 Agent' },
      title: `打招呼 · ${gAction}`,
    },
    {
      key: 'reply',
      seed: 42,
      status: rStatus,
      idle: rStatus === 'done',
      brand: { color: '#38bdf8', name: 'AI 自动回复 Agent' },
      title: `自动回复 · ${replyAction}`,
    },
  ]
}

function syncOfficeAgents() {
  if (!officeScene) return
  const list = buildOfficeAgents()
  officeScene.setAgents(list)
  for (const a of list) {
    let tag = officeTags.get(a.key)
    if (!tag) {
      tag = document.createElement('div')
      tag.className = 'ab-otag'
      officeTagsEl?.appendChild(tag)
      officeTags.set(a.key, tag)
    }
    const color = OFFICE_STATUS_COLOR[a.status]
    tag.innerHTML = `<i class="ab-odot" style="background:${color}"></i><span class="ab-otext">${esc(
      a.title,
    )}</span>`
    tag.dataset.status = a.status
  }
}

const OFFICE_STATUS_COLOR: Record<OfficeStatus, string> = {
  thinking: '#a78bfa',
  executing: '#38bdf8',
  replying: '#34d399',
  waiting: '#f59e0b',
  done: '#64748b',
  error: '#f87171',
}

/** 每帧把名牌弹窗跟随到小人头顶 */
function placeOfficeTags(anchors: OfficeAnchor[]) {
  if (!officeTagsEl) return
  const seen = new Set<string>()
  for (const p of anchors) {
    const tag = officeTags.get(p.key)
    if (!tag) continue
    seen.add(p.key)
    const tf = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px) translate(-50%, -100%)`
    if (tag.style.transform !== tf) tag.style.transform = tf
  }
  for (const [k, tag] of officeTags) {
    tag.hidden = !seen.has(k) || activeTab !== 'office'
  }
}

function ensureOfficeScene() {
  if (officeScene || !officeCanvas) return
  const Scene = getOfficeSceneClass()
  if (!Scene) return
  officeScene = new Scene(officeCanvas, {
    dim: '2d',
    onFrame: (anchors) => {
      if (boardVisible && activeTab === 'office' && !document.hidden) placeOfficeTags(anchors)
    },
  })
  syncOfficeAgents()
}

export function agentBoardPushEvent(
  level: BoardEvent['level'],
  text: string,
  detail?: string,
  agent: BoardEvent['agent'] = 'reply',
) {
  if (level === 'debug' && !debugMode) return
  const ev: BoardEvent = {
    id: nextEventId++,
    time: nowTime(),
    level,
    agent,
    text,
    detail: debugMode ? detail : undefined,
  }
  events.push(ev)
  const cap = debugMode ? MAX_DEBUG_EVENTS : MAX_EVENTS
  if (events.length > cap) events.splice(0, events.length - cap)
  if (boardVisible) renderEvents()
}

/** 看门狗重置等严重异常：输出一份完整诊断快照 */
export function agentBoardDumpDiagnostics(title: string, snapshot: Record<string, unknown>) {
  const text = JSON.stringify(snapshot, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v), 2)
  agentBoardPushEvent('error', title, text)
  logger.error(`[Agent看板] ${title}`, snapshot)
}

const STYLE = `
  :host { all: initial; }
  .ab-root {
    font: 12px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
    color: #e6edf7;
    width: 960px; max-width: calc(100vw - 24px);
    background: #0b1120; border: 1px solid #1e293b; border-radius: 12px;
    box-shadow: 0 18px 48px rgba(0,0,0,.5), 0 0 0 1px rgba(56,189,248,.08);
    overflow: hidden;
  }
  .ab-head {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 10px 14px; background: linear-gradient(100deg, #111c33, #0f172a 60%);
    border-bottom: 1px solid #1e293b;
  }
  .ab-title { display: flex; align-items: baseline; gap: 10px; }
  .ab-title strong { font-size: 14px; letter-spacing: .2px; color: #f1f5f9; }
  .ab-title .ab-sub { font-size: 11px; color: #64748b; }
  .ab-head-right { display: flex; align-items: center; gap: 6px; }
  .ab-chip {
    border: 1px solid #334155; border-radius: 8px; padding: 4px 9px; cursor: pointer;
    background: #16233b; color: #cbd5e1; font-size: 11px;
  }
  .ab-chip:hover { border-color: #38bdf8; color: #fff; }
  .ab-chip.active { background: #334155; border-color: #a78bfa; color: #e9d5ff; }
  .ab-live {
    display: inline-flex; align-items: center; gap: 6px; font-size: 11px; color: #7dd3fc;
    padding: 3px 8px; border-radius: 20px; background: rgba(56,189,248,.1);
  }
  .ab-live .dot {
    width: 7px; height: 7px; border-radius: 50%; background: #38bdf8;
    box-shadow: 0 0 0 0 rgba(56,189,248,.6); animation: ab-beacon 1.8s infinite;
  }
  .ab-live.off { color: #94a3b8; background: rgba(148,163,184,.1); }
  .ab-live.off .dot { background: #64748b; animation: none; }
  .ab-tabs {
    display: flex; gap: 4px; padding: 8px 14px 0; background: #0d1527;
    border-bottom: 1px solid #1e293b;
  }
  .ab-tab {
    border: 0; border-bottom: 2px solid transparent; border-radius: 8px 8px 0 0;
    padding: 7px 14px; cursor: pointer; background: transparent;
    color: #64748b; font-size: 12px; font-weight: 600; display: flex; align-items: center; gap: 8px;
  }
  .ab-tab:hover { color: #cbd5e1; }
  .ab-tab.on { color: #f1f5f9; border-bottom-color: #38bdf8; background: #131f36; }
  .ab-tab .badge {
    font-size: 10px; font-weight: 600; padding: 1px 7px; border-radius: 10px;
    background: #1e293b; color: #94a3b8;
  }
  .ab-tab.on .badge { background: #0c4a6e; color: #7dd3fc; }
  .ab-tab .badge.run { background: #064e3b; color: #6ee7b7; }
  .ab-system {
    display: flex; flex-wrap: wrap; gap: 6px; padding: 8px 14px;
    background: #0f172a; border-bottom: 1px solid #1e293b;
  }
  .ab-stat {
    display: flex; align-items: center; gap: 6px; padding: 3px 9px; border-radius: 7px;
    background: #131f36; border: 1px solid #1e2d4a; font-size: 11px; color: #94a3b8;
  }
  .ab-stat b { color: #e2e8f0; font-variant-numeric: tabular-nums; font-weight: 600; }
  .ab-stat.ok .ab-dot { background: #34d399; }
  .ab-stat.bad .ab-dot { background: #fb7185; }
  .ab-dot { width: 6px; height: 6px; border-radius: 50%; background: #64748b; }
  /* 像素办公室视图 */
  .ab-office {
    position: relative; height: 380px; margin: 10px 14px; border-radius: 8px;
    border: 6px solid #475569; background: #1b1f2a; overflow: hidden;
    box-shadow: inset 0 0 0 2px #94a3b8, 0 6px 20px rgba(0,0,0,.35);
  }
  .ab-office canvas { display: block; width: 100%; height: 100%; cursor: grab; }
  .ab-otags { position: absolute; inset: 0; pointer-events: none; }
  .ab-otag {
    position: absolute; left: 0; top: 0; display: inline-flex; align-items: center; gap: 5px;
    padding: 2px 8px 2px 6px; border-radius: 999px; white-space: nowrap;
    background: rgba(240,243,248,.95); color: #1f2937; font-size: 11px; font-weight: 600;
    box-shadow: 0 2px 8px rgba(0,0,0,.35); max-width: 240px;
    will-change: transform;
  }
  .ab-otag[hidden] { display: none; }
  .ab-otag .ab-otext { overflow: hidden; text-overflow: ellipsis; }
  .ab-odot { flex: 0 0 auto; width: 7px; height: 7px; border-radius: 50%; }
  .ab-otag[data-status="waiting"] { box-shadow: 0 0 0 2px #f59e0b, 0 2px 8px rgba(0,0,0,.35); }
  .ab-otag[data-status="error"] { box-shadow: 0 0 0 2px #f87171, 0 2px 8px rgba(0,0,0,.35); }
  .ab-office-legend {
    display: flex; gap: 12px; padding: 0 14px 8px; font-size: 10px; color: #64748b;
  }
  .ab-office-legend span { display: inline-flex; align-items: center; gap: 5px; }
  .ab-office-legend i { width: 7px; height: 7px; border-radius: 50%; display: inline-block; }
  /* 打招呼 Agent 专属视图 */
  .ab-greeting { padding: 14px; }
  .ab-g-hero {
    display: flex; justify-content: space-between; align-items: flex-start; gap: 14px;
    padding: 12px 14px; border-radius: 10px; background: #111e36;
    border: 1px solid #1e2d4a; margin-bottom: 12px;
  }
  .ab-g-job { min-width: 0; }
  .ab-g-label { font-size: 10px; color: #64748b; margin-bottom: 3px; }
  .ab-g-name {
    font-size: 15px; font-weight: 700; color: #f1f5f9;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 520px;
  }
  .ab-g-company { font-size: 11px; color: #94a3b8; margin-top: 2px; }
  .ab-g-action {
    display: inline-flex; align-items: center; gap: 7px; margin-top: 8px;
    font-size: 12px; color: #7dd3fc; font-weight: 600;
  }
  .ab-g-action .pulse {
    width: 7px; height: 7px; border-radius: 50%; background: #38bdf8;
    animation: ab-beacon 1.4s infinite;
  }
  .ab-g-metrics { display: flex; gap: 8px; flex: 0 0 auto; }
  .ab-g-metric {
    text-align: center; padding: 6px 12px; border-radius: 8px;
    background: #0b1120; border: 1px solid #1e2d4a; min-width: 76px;
  }
  .ab-g-metric b { display: block; font-size: 17px; color: #f1f5f9; font-variant-numeric: tabular-nums; }
  .ab-g-metric span { font-size: 10px; color: #64748b; }
  .ab-g-progress {
    height: 5px; border-radius: 4px; background: #1e293b; overflow: hidden; margin-bottom: 12px;
  }
  .ab-g-progress i {
    display: block; height: 100%; background: linear-gradient(90deg, #38bdf8, #34d399);
    transition: width .5s ease;
  }
  .ab-g-phase-head { display: flex; justify-content: space-between; font-size: 10px; color: #64748b; margin-bottom: 6px; }
  .ab-g-track {
    display: grid; grid-template-columns: repeat(8, 1fr); gap: 6px;
  }
  .ab-g-cell {
    position: relative; padding: 10px 4px; border-radius: 8px; text-align: center;
    background: #111c32; border: 1px solid #1e2d4a; font-size: 10px; color: #64748b;
    overflow: hidden;
  }
  .ab-g-cell .num { display: block; font-size: 9px; color: #475569; margin-bottom: 3px; }
  .ab-g-cell.passed { background: #082f24; border-color: #14532d; color: #86efac; }
  .ab-g-cell.passed .num { color: #34d399; }
  .ab-g-cell.current {
    background: #0c4a6e; border-color: #38bdf8; color: #e0f2fe; font-weight: 600;
    box-shadow: 0 0 16px rgba(56,189,248,.3);
  }
  .ab-g-cell.current .num { color: #7dd3fc; }
  .ab-g-cell.current::after {
    content: ''; position: absolute; inset: 0; width: 45%;
    background: linear-gradient(90deg, transparent, rgba(125,211,252,.22), transparent);
    animation: ab-sweep 1.8s infinite;
  }
  .ab-g-cell.error { background: #450a0a; border-color: #f87171; color: #fecaca; }
  /* 自动回复 Agent 专属视图 */
  .ab-phases {
    display: grid; grid-template-columns: 190px repeat(7, 1fr);
    gap: 6px; padding: 8px 14px 6px;
    border-bottom: 1px solid #1e293b; font-size: 10px; color: #64748b;
  }
  .ab-phase { text-align: center; position: relative; padding-bottom: 4px; }
  .ab-phase::after {
    content: ''; position: absolute; left: 50%; bottom: 0; width: 4px; height: 4px;
    border-radius: 50%; background: #334155; transform: translateX(-50%);
  }
  .ab-phase.on { color: #7dd3fc; }
  .ab-phase.on::after { background: #38bdf8; box-shadow: 0 0 8px #38bdf8; }
  .ab-rows { max-height: 260px; overflow-y: auto; padding: 6px 14px; }
  .ab-empty { color: #475569; text-align: center; padding: 26px 0; font-size: 12px; }
  .ab-row {
    display: grid; grid-template-columns: 190px 1fr; align-items: center;
    gap: 6px; padding: 5px 0; border-bottom: 1px solid rgba(30,41,59,.6);
    animation: ab-slide-in .28s ease-out;
  }
  .ab-row:last-child { border-bottom: 0; }
  .ab-who { min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .ab-name {
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    color: #e2e8f0; font-size: 11px; font-weight: 600;
  }
  .ab-meta { display: flex; align-items: center; gap: 6px; font-size: 10px; color: #64748b; }
  .ab-state {
    display: inline-block; padding: 0 5px; border-radius: 4px; font-size: 10px; font-weight: 600;
  }
  .ab-state.running { background: #0c4a6e; color: #7dd3fc; }
  .ab-state.queued { background: #1e293b; color: #94a3b8; }
  .ab-state.need_human { background: #78350f; color: #fcd34d; }
  .ab-state.error { background: #7f1d1d; color: #fecaca; }
  .ab-state.done { background: #14532d; color: #86efac; }
  .ab-timer { font-variant-numeric: tabular-nums; color: #94a3b8; }
  .ab-track {
    position: relative; height: 34px; border-radius: 8px;
    background: repeating-linear-gradient(90deg, #111c32 0, #111c32 calc(14.2857% - 1px), #1e2d4a calc(14.2857% - 1px), #1e2d4a 14.2857%);
    overflow: hidden;
  }
  .ab-token {
    position: absolute; top: 3px; left: 3px; height: 28px;
    width: calc(14.2857% - 6px);
    border-radius: 6px; padding: 0 6px;
    display: flex; align-items: center; gap: 5px;
    background: #1e3a5f; border: 1px solid #38bdf8;
    color: #e0f2fe; font-size: 10px; white-space: nowrap; overflow: hidden;
    transform: translateX(calc(var(--col, 0) * (100% + 6px)));
    transition: transform .6s cubic-bezier(.22,1,.36,1), background .3s, border-color .3s;
    box-shadow: 0 0 14px rgba(56,189,248,.25);
  }
  .ab-token::before {
    content: ''; flex: 0 0 auto; width: 6px; height: 6px; border-radius: 50%;
    background: #38bdf8; box-shadow: 0 0 8px #38bdf8;
  }
  .ab-token.running::before { animation: ab-beacon 1.4s infinite; }
  .ab-token.need_human { background: #451a03; border-color: #f59e0b; color: #fde68a; box-shadow: 0 0 12px rgba(245,158,11,.25); }
  .ab-token.need_human::before { background: #f59e0b; box-shadow: 0 0 8px #f59e0b; }
  .ab-token.error { background: #450a0a; border-color: #f87171; color: #fecaca; box-shadow: 0 0 12px rgba(248,113,113,.25); }
  .ab-token.error::before { background: #f87171; box-shadow: none; }
  .ab-token.done { background: #052e16; border-color: #22c55e; color: #bbf7d0; box-shadow: none; }
  .ab-token.done::before { background: #22c55e; box-shadow: none; }
  .ab-token.queued { background: #1e293b; border-color: #475569; color: #cbd5e1; box-shadow: none; }
  .ab-token.queued::before { background: #64748b; box-shadow: none; }
  .ab-token .ab-act { overflow: hidden; text-overflow: ellipsis; }
  .ab-token.running::after {
    content: ''; position: absolute; inset: 0; width: 40%;
    background: linear-gradient(90deg, transparent, rgba(125,211,252,.18), transparent);
    animation: ab-sweep 1.8s infinite;
  }
  .ab-feed-wrap { border-top: 1px solid #1e293b; }
  .ab-feed-head {
    display: flex; align-items: center; justify-content: space-between;
    padding: 6px 14px; background: #0d1527; color: #64748b; font-size: 11px;
  }
  .ab-events { max-height: 130px; overflow-y: auto; padding: 4px 14px 8px; }
  .ab-event {
    display: flex; gap: 8px; padding: 3px 0; font-size: 11px;
    border-bottom: 1px solid rgba(30,41,59,.4); animation: ab-slide-in .22s ease-out;
  }
  .ab-event:last-child { border-bottom: 0; }
  .ab-event .t { color: #475569; font-variant-numeric: tabular-nums; flex: 0 0 auto; }
  .ab-event .who { flex: 0 0 auto; font-size: 10px; color: #64748b; }
  .ab-event.info .m { color: #cbd5e1; }
  .ab-event.debug .m { color: #64748b; font-family: ui-monospace, monospace; font-size: 10px; }
  .ab-event.warn .m { color: #fcd34d; }
  .ab-event.error .m { color: #fca5a5; }
  .ab-event .body { min-width: 0; word-break: break-all; }
  .ab-detail {
    margin-top: 2px; color: #94a3b8; background: #0f172a; border-radius: 4px;
    padding: 4px 6px; font-family: ui-monospace, monospace; font-size: 10px;
    white-space: pre-wrap; max-height: 220px; overflow: auto;
  }
  @keyframes ab-beacon {
    0% { box-shadow: 0 0 0 0 rgba(56,189,248,.6); }
    70% { box-shadow: 0 0 0 6px rgba(56,189,248,0); }
    100% { box-shadow: 0 0 0 0 rgba(56,189,248,0); }
  }
  @keyframes ab-sweep {
    0% { transform: translateX(-120%); }
    100% { transform: translateX(320%); }
  }
  @keyframes ab-slide-in {
    from { opacity: 0; transform: translateY(-6px); }
    to { opacity: 1; transform: translateY(0); }
  }
  @media (prefers-reduced-motion: reduce) {
    .ab-token, .ab-row, .ab-event, .ab-g-progress i { transition: none !important; animation: none !important; }
    .ab-g-cell.current::after, .ab-token.running::after, .ab-token.running::before,
    .ab-g-action .pulse, .ab-live .dot { animation: none !important; }
  }
`

function sortedAgents(): AgentState[] {
  const rank: Record<AgentStatus, number> = {
    running: 0,
    need_human: 1,
    error: 2,
    queued: 3,
    done: 4,
  }
  return [...agents.values()].sort((a, b) => {
    if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status]
    return b.stageAt - a.stageAt
  })
}

const STATUS_LABEL: Record<AgentStatus, string> = {
  running: '运行中',
  queued: '排队',
  need_human: '待人工',
  error: '异常',
  done: '完成',
}

function elapsedText(a: AgentState): string {
  const end = a.finishedAt ?? Date.now()
  return `${Math.max(0, Math.floor((end - a.startedAt) / 1000))}s`
}

function renderTabs() {
  if (!tabsEl) return
  const gRun = greeting.status === 'running'
  const rRun = [...agents.values()].filter((a) => a.status === 'running').length
  const gBadge = gRun ? '运行中' : greeting.status === 'error' ? '异常' : '待机'
  const rBadge = rRun ? `${rRun} 运行中` : `${agents.size} 会话`
  tabsEl.innerHTML = `
    <button type="button" class="ab-tab ${activeTab === 'office' ? 'on' : ''}" data-tab="office">
      🏢 办公室 <span class="badge ${gRun || rRun ? 'run' : ''}">2 个 AI</span>
    </button>
    <button type="button" class="ab-tab ${activeTab === 'greeting' ? 'on' : ''}" data-tab="greeting">
      打招呼 Agent <span class="badge ${gRun ? 'run' : ''}">${gBadge}</span>
    </button>
    <button type="button" class="ab-tab ${activeTab === 'reply' ? 'on' : ''}" data-tab="reply">
      AI 自动回复 Agent <span class="badge ${rRun ? 'run' : ''}">${rBadge}</span>
    </button>
  `
}

function renderGreeting() {
  if (!greetingBodyEl) return
  const idx = GREETING_INDEX.get(greeting.stage) ?? 0
  const isRunning = greeting.status === 'running'
  const progress = greeting.total > 0 ? Math.min(100, (greeting.current / greeting.total) * 100) : 0
  const stateLabel =
    greeting.status === 'running'
      ? '运行中'
      : greeting.status === 'stop'
        ? '已停止'
        : greeting.status === 'error'
          ? '异常'
          : '待机'
  greetingBodyEl.innerHTML = `
    <div class="ab-greeting">
      <div class="ab-g-hero">
        <div class="ab-g-job">
          <div class="ab-g-label">当前处理岗位 · ${esc(stateLabel)}（${esc(greeting.mode)}）</div>
          <div class="ab-g-name">${esc(greeting.jobName || '暂无处理中的岗位')}</div>
          <div class="ab-g-company">${esc(greeting.company || '点击「开始执行」后实时显示每个岗位的处理进度')}</div>
          <div class="ab-g-action">
            ${isRunning ? '<i class="pulse"></i>' : ''}
            <span>${esc(greeting.action || (isRunning ? '运行中' : '待机'))}</span>
          </div>
          ${greeting.error ? `<div class="ab-g-company" style="color:#fca5a5">${esc(greeting.error)}</div>` : ''}
        </div>
        <div class="ab-g-metrics">
          <div class="ab-g-metric"><b>${greeting.current}/${greeting.total || '-'}</b><span>当前 / 总数</span></div>
          <div class="ab-g-metric"><b>${greeting.success}${greeting.limit ? `/${greeting.limit}` : ''}</b><span>今日投递</span></div>
        </div>
      </div>
      <div class="ab-g-progress"><i style="width:${progress}%"></i></div>
      <div class="ab-g-phase-head"><span>投递流水线（8 个阶段）</span><span>数据来自 bossWorkflow / useDeliveryWorkflow</span></div>
      <div class="ab-g-track">
        ${GREETING_STAGES.map((s, i) => {
          const cls =
            greeting.status === 'error' && i === idx
              ? 'error'
              : i === idx && isRunning
                ? 'current'
                : i < idx
                  ? 'passed'
                  : ''
          return `<div class="ab-g-cell ${cls}"><span class="num">${String(i + 1).padStart(2, '0')}</span>${s.label}</div>`
        }).join('')}
      </div>
    </div>
  `
}

function renderRows() {
  if (!rowsEl) return
  const list = sortedAgents()
  if (!list.length) {
    rowsEl.innerHTML = '<div class="ab-empty">暂无会话 Agent · 开始批量回复后将实时显示每个会话的进度</div>'
  } else {
    rowsEl.innerHTML = list
      .map((a) => {
        const col = STAGE_INDEX.get(a.stage) ?? 0
        return `<div class="ab-row" data-uid="${a.uid}">
          <div class="ab-who">
            <div class="ab-name" title="${esc(a.name)}">${esc(a.name)}</div>
            <div class="ab-meta">
              <span class="ab-state ${a.status}">${STATUS_LABEL[a.status]}</span>
              <span class="ab-timer">${elapsedText(a)}</span>
            </div>
          </div>
          <div class="ab-track">
            <div class="ab-token ${a.status}" style="--col:${col}" title="${esc(a.action)}">
              <span class="ab-act">${esc(a.action)}</span>
            </div>
          </div>
        </div>`
      })
      .join('')
  }
}

function renderTimers() {
  if (!rowsEl) return
  rowsEl.querySelectorAll<HTMLElement>('.ab-row[data-uid]').forEach((row) => {
    const a = agents.get(Number(row.dataset.uid))
    if (!a) return
    const t = row.querySelector('.ab-timer')
    if (t) t.textContent = elapsedText(a)
  })
  if (boardVisible && activeTab === 'office') syncOfficeAgents()
}

function renderSystem() {
  if (!systemEl) return
  systemEl.innerHTML = `
    <span class="ab-stat ${system.mqttOk ? 'ok' : 'bad'}"><i class="ab-dot"></i>MQTT <b>${esc(system.mqtt)}</b></span>
    <span class="ab-stat ${system.running ? 'ok' : ''}"><i class="ab-dot"></i>回复引擎 <b>${system.running ? '运行中' : '已停止'}</b></span>
    <span class="ab-stat"><i class="ab-dot"></i>处理栈 <b>${system.queue}</b></span>
    <span class="ab-stat"><i class="ab-dot"></i>积压 <b>${system.pending}</b></span>
    <span class="ab-stat"><i class="ab-dot"></i>剩余未回 <b>${system.remaining}</b></span>
    <span class="ab-stat"><i class="ab-dot"></i>今日已回 <b>${system.replied}</b></span>
    <span class="ab-stat ${system.needHuman > 0 ? 'bad' : ''}"><i class="ab-dot"></i>待人工 <b>${system.needHuman}</b></span>
  `
  const live = host?.shadowRoot?.getElementById('ab-live')
  if (live) {
    const on = system.running || greeting.status === 'running'
    live.className = on ? 'ab-live' : 'ab-live off'
    const txt = live.querySelector('.txt')
    if (txt) txt.textContent = on ? '实时' : '待机'
  }
  renderTabs()
}

const AGENT_TAG: Record<BoardEvent['agent'], string> = {
  greeting: '打招呼',
  reply: '自动回复',
  system: '系统',
}

function renderEvents() {
  if (!eventsEl) return
  const list = events.slice(-(debugMode ? 80 : 40))
  if (!list.length) {
    eventsEl.innerHTML = '<div class="ab-empty" style="padding:10px 0">暂无事件</div>'
    return
  }
  eventsEl.innerHTML = list
    .map(
      (e) => `<div class="ab-event ${e.level}">
        <span class="t">${esc(e.time)}</span>
        <span class="who">[${AGENT_TAG[e.agent]}]</span>
        <div class="body">
          <div class="m">${esc(e.text)}</div>
          ${e.detail ? `<div class="ab-detail">${esc(e.detail)}</div>` : ''}
        </div>
      </div>`,
    )
    .join('')
  eventsEl.scrollTop = eventsEl.scrollHeight
}

function setTab(tab: 'office' | 'greeting' | 'reply') {
  activeTab = tab
  if (!host) return
  const o = host.shadowRoot?.getElementById('ab-office-body')
  const g = host.shadowRoot?.getElementById('ab-greeting-body')
  const r = host.shadowRoot?.getElementById('ab-reply-body')
  if (o) o.style.display = tab === 'office' ? 'block' : 'none'
  if (g) g.style.display = tab === 'greeting' ? 'block' : 'none'
  if (r) r.style.display = tab === 'reply' ? 'block' : 'none'
  renderTabs()
  if (tab === 'office') {
    ensureOfficeScene()
    officeScene?.resize()
    syncOfficeAgents()
    officeScene?.start()
  } else {
    officeScene?.stop()
  }
  if (tab === 'greeting') renderGreeting()
  if (tab === 'reply') renderRows()
}

function ensureHost() {
  if (host?.isConnected) return
  const old = document.getElementById(HOST_ID)
  if (old) old.remove()
  const el = document.createElement('div')
  el.id = HOST_ID
  el.style.cssText =
    'position:fixed;right:12px;bottom:58px;z-index:2147482999;pointer-events:auto;'
  const shadow = el.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = STYLE
  const root = document.createElement('div')
  root.className = 'ab-root'
  root.innerHTML = `
    <div class="ab-head">
      <div class="ab-title">
        <strong>Agent 实时看板</strong>
        <span class="ab-sub">打招呼 · 自动回复 独立运行</span>
      </div>
      <div class="ab-head-right">
        <span class="ab-live off" id="ab-live"><i class="dot"></i><span class="txt">待机</span></span>
        <button type="button" class="ab-chip" id="ab-export">导出日志</button>
        <button type="button" class="ab-chip" id="ab-debug">🐞 调试</button>
        <button type="button" class="ab-chip" id="ab-close">收起</button>
      </div>
    </div>
    <div class="ab-tabs" id="ab-tabs"></div>
    <div class="ab-system" id="ab-system"></div>
    <div id="ab-office-body">
      <div class="ab-office">
        <canvas id="ab-office-canvas"></canvas>
        <div class="ab-otags" id="ab-otags"></div>
      </div>
      <div class="ab-office-legend">
        <span><i style="background:#f59e0b"></i>打招呼 Agent</span>
        <span><i style="background:#38bdf8"></i>AI 自动回复 Agent</span>
        <span>可拖拽平移 · 滚轮缩放</span>
      </div>
    </div>
    <div id="ab-greeting-body" style="display:none"><div id="ab-greeting"></div></div>
    <div id="ab-reply-body" style="display:none">
      <div class="ab-phases">
        <span>会话 / 状态</span>
        ${REPLY_STAGES.map((s) => `<span class="ab-phase" data-stage="${s.key}">${s.label}</span>`).join('')}
      </div>
      <div class="ab-rows" id="ab-rows"></div>
    </div>
    <div class="ab-feed-wrap">
      <div class="ab-feed-head"><span>实时事件流（两条 Agent 独立）</span><span id="ab-event-count"></span></div>
      <div class="ab-events" id="ab-events"></div>
    </div>
  `
  shadow.append(style, root)
  officeCanvas = shadow.querySelector<HTMLCanvasElement>('#ab-office-canvas')
  officeTagsEl = shadow.getElementById('ab-otags')
  greetingBodyEl = shadow.getElementById('ab-greeting')
  replyBodyEl = shadow.getElementById('ab-reply-body')
  rowsEl = shadow.getElementById('ab-rows')
  eventsEl = shadow.getElementById('ab-events')
  systemEl = shadow.getElementById('ab-system')
  tabsEl = shadow.getElementById('ab-tabs')
  tabsEl?.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement)?.closest('button[data-tab]') as HTMLElement | null
    const tab = btn?.dataset.tab as 'office' | 'greeting' | 'reply' | undefined
    if (tab) setTab(tab)
  })
  shadow.getElementById('ab-close')?.addEventListener('click', () => agentBoardToggle(false))
  shadow.getElementById('ab-debug')?.addEventListener('click', () => toggleDebugMode())
  shadow.getElementById('ab-export')?.addEventListener('click', () => {
    const text = agentBoardExportLogs()
    const blob = new Blob([text], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `agent-board-log-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  })
  ;(document.body || document.documentElement).appendChild(el)
  host = el
  syncDebugButton()
  renderTabs()
  renderGreeting()
  renderRows()
  renderSystem()
  renderEvents()
  if (!tickTimer) tickTimer = setInterval(renderTimers, 1000)
}

export function agentBoardToggle(force?: boolean) {
  const next = force ?? !boardVisible
  boardVisible = next
  if (next) {
    ensureHost()
    if (host) host.style.display = 'block'
    renderGreeting()
    renderRows()
    renderSystem()
    renderEvents()
    setTab(activeTab)
  } else if (host) {
    host.style.display = 'none'
    officeScene?.stop()
  }
}

export function agentBoardMount() {
  subscribeLogger()
  if (!document.body) {
    document.addEventListener('DOMContentLoaded', () => ensureHost(), { once: true })
  } else {
    ensureHost()
    if (host) host.style.display = 'none'
  }
  try {
    const saved = localStorage.getItem(DEBUG_KEY)
    if (saved === 'debug') setDebugMode(true)
  } catch {
    // ignore
  }
}

/** 导出完整日志（调试用），返回 JSON 文本 */
export function agentBoardExportLogs(extra?: Record<string, unknown>): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      debugMode,
      greetingAgent: greeting,
      system,
      replyAgents: sortedAgents(),
      events,
      ...extra,
    },
    null,
    2,
  )
}
