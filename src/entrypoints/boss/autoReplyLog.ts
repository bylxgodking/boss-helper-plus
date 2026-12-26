import { ref } from 'vue'

import { counter } from '@/message'
import { logger } from '@/utils/logger'

export type AutoReplyLogLevel = 'info' | 'warn' | 'error'
export type AutoReplyLogAction =
  | 'init'
  | 'received'
  | 'skip'
  | 'resume'
  | 'reply'
  | 'batch'
  | 'error'
  | 'need_human'

export interface AutoReplyLogEntry {
  id: number
  time: string
  level: AutoReplyLogLevel
  action: AutoReplyLogAction
  message: string
  detail?: string
}

const STORAGE_KEY = 'local:auto-reply-logs'
const STATS_VIEW_KEY = 'local:auto-reply-stats-view'
const MAX_LOGS = 200
const MAX_PANEL_LOGS = 60
const PANEL_HOST_ID = 'bh-auto-reply-logs'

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
  el.textContent = `剩余未回 ${s.remaining} 条 · 已回 ${s.replied} 条 · 更新 ${updated}`
}

export function setAutoReplyStats(stats: Partial<AutoReplyStats>) {
  autoReplyStats.value = { ...autoReplyStats.value, ...stats }
  refreshAutoReplyStatsPanel()
  void counter.storageSet(STATS_VIEW_KEY, autoReplyStats.value).catch(() => {})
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
let nextId = 1
let loadPromise: Promise<void> | null = null
let persistTimer: ReturnType<typeof setTimeout> | undefined
let panelHost: HTMLElement | null = null
let panelBody: HTMLElement | null = null
let panelVisible = false

export interface AutoReplyToolbarState {
  running: boolean
  pending: number
}

let toolbarGetState: (() => AutoReplyToolbarState) | null = null
let toolbarOnToggle: (() => void) | null = null

/** 由自动回复控制器注册状态与启停回调，供右下角悬浮栏渲染按钮 */
export function registerAutoReplyToolbar(
  getState: () => AutoReplyToolbarState,
  onToggle: () => void,
) {
  toolbarGetState = getState
  toolbarOnToggle = onToggle
  refreshAutoReplyToolbar()
}

export function refreshAutoReplyToolbar() {
  if (!panelHost) return
  const shadow = panelHost.shadowRoot
  const runBtn = shadow?.getElementById('bh-ar-run')
  const status = shadow?.getElementById('bh-ar-status')
  if (!runBtn || !status || !toolbarGetState) return
  const { running, pending } = toolbarGetState()
  runBtn.textContent = running ? '停止回复消息' : '开始批量回复消息'
  runBtn.className = running ? 'bh-ar-run running' : 'bh-ar-run'
  status.textContent = running
    ? pending > 0
      ? `回复中 · 队列 ${pending}`
      : '回复中'
    : pending > 0
      ? `已停止 · 积压 ${pending} 条`
      : '已停止'
}

function formatTime(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function stringifyDetail(detail?: unknown): string | undefined {
  if (detail == null) return undefined
  const MAX_DETAIL = 4000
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
  try {
    await counter.storageSet(STORAGE_KEY, [])
  } catch (e) {
    logger.warn('自动回复日志: 清空失败', e)
  }
  renderPanel()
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
  .bh-ar-status {
    color: #e5e7eb; font-size: 11px; padding: 2px 6px; border-radius: 10px;
    background: rgba(17,24,39,.85); box-shadow: 0 2px 8px rgba(0,0,0,.25);
  }
  .bh-ar-toggle {
    border: 0; border-radius: 16px; padding: 6px 12px; cursor: pointer;
    background: #2563eb; color: #fff; font-size: 12px; box-shadow: 0 2px 8px rgba(0,0,0,.25);
  }
  .bh-ar-human-badge {
    border: 0; border-radius: 16px; padding: 6px 12px; cursor: pointer;
    background: #f59e0b; color: #111827; font-size: 12px; font-weight: 700;
    box-shadow: 0 2px 8px rgba(0,0,0,.25); display: none;
  }
  .bh-ar-human-banner {
    max-width: 420px; margin-bottom: 8px; padding: 8px 12px;
    background: #f59e0b; color: #111827; border-radius: 6px; font-size: 12px;
    font-weight: 600; box-shadow: 0 4px 16px rgba(0,0,0,.35); display: none;
    line-height: 1.5; word-break: break-all;
  }
  .bh-ar-panel {
    width: 420px; max-width: calc(100vw - 24px); margin-bottom: 8px;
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
  .bh-ar-actions { display: flex; gap: 6px; }
  .bh-ar-actions button {
    border: 0; border-radius: 4px; padding: 2px 8px; cursor: pointer;
    background: #374151; color: #e5e7eb; font-size: 12px;
  }
  .bh-ar-list { max-height: 360px; overflow-y: auto; padding: 6px 8px; }
  .bh-ar-item { padding: 4px 0; border-bottom: 1px solid #1f2937; word-break: break-all; }
  .bh-ar-item:last-child { border-bottom: 0; }
  .bh-ar-meta { color: #9ca3af; font-size: 11px; }
  .bh-ar-msg { margin-top: 2px; }
  .bh-ar-detail { margin-top: 2px; color: #9ca3af; font-size: 11px; white-space: pre-wrap; }
  .bh-ar-info .bh-ar-msg { color: #e5e7eb; }
  .bh-ar-warn .bh-ar-msg { color: #fbbf24; }
  .bh-ar-error .bh-ar-msg { color: #f87171; }
  .bh-ar-need_human .bh-ar-msg { color: #fbbf24; font-weight: 600; }
  .bh-ar-empty { color: #9ca3af; padding: 12px 0; text-align: center; }
`

function renderPanel() {
  if (!panelBody) return
  const entries = autoReplyLogs.value.slice(-MAX_PANEL_LOGS).reverse()
  panelBody.innerHTML =
    entries.length === 0
      ? '<div class="bh-ar-empty">暂无自动回复日志</div>'
      : entries
          .map((e) => {
            const esc = (s: string) =>
              s.replace(
                /[&<>"]/g,
                (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!,
              )
            return `<div class="bh-ar-item bh-ar-${e.level}">
              <div class="bh-ar-meta">${esc(e.time)} · ${esc(e.action)}</div>
              <div class="bh-ar-msg">${esc(e.message)}</div>
              ${e.detail ? `<div class="bh-ar-detail">${esc(e.detail)}</div>` : ''}
            </div>`
          })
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
      <div class="bh-ar-stats" id="bh-ar-stats">剩余未回 0 条 · 已回 0 条</div>
      <div class="bh-ar-list" id="bh-ar-list"></div>
    </div>
    <div class="bh-ar-bar">
      <span class="bh-ar-status" id="bh-ar-status">已停止</span>
      <button type="button" class="bh-ar-human-badge" id="bh-ar-human-badge"></button>
      <button type="button" class="bh-ar-run" id="bh-ar-run">开始批量回复消息</button>
      <button type="button" class="bh-ar-toggle" id="bh-ar-toggle">自动回复日志</button>
    </div>
  `
  shadow.append(style, root)
  panelBody = shadow.getElementById('bh-ar-list')
  const panel = shadow.getElementById('bh-ar-panel')
  shadow.getElementById('bh-ar-run')?.addEventListener('click', () => {
    toolbarOnToggle?.()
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
    void clearAutoReplyLogs()
  })
  shadow.getElementById('bh-ar-human-badge')?.addEventListener('click', () => {
    panelVisible = true
    if (panel) panel.style.display = 'block'
    renderPanel()
  })
  ;(document.body || document.documentElement).appendChild(host)
  panelHost = host
  refreshAutoReplyToolbar()
  refreshAutoReplyStatsPanel()
  renderNeedHumanBadge()
  if (panelVisible) renderPanel()
}

export function pushAutoReplyLog(
  level: AutoReplyLogLevel,
  action: AutoReplyLogAction,
  message: string,
  detail?: unknown,
) {
  const entry: AutoReplyLogEntry = {
    id: nextId++,
    time: formatTime(),
    level,
    action,
    message,
    detail: stringifyDetail(detail),
  }
  autoReplyLogs.value.push(entry)
  if (autoReplyLogs.value.length > MAX_LOGS) {
    autoReplyLogs.value.splice(0, autoReplyLogs.value.length - MAX_LOGS)
  }
  schedulePersist()
  const logDetail = entry.detail ? { detail: entry.detail } : undefined
  const prefix = `[自动回复:${action}] ${message}`
  if (level === 'error') logger.error(prefix, logDetail)
  else if (level === 'warn') logger.warn(prefix, logDetail)
  else logger.info(prefix, logDetail)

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

  // 用 toast 弹醒目提醒（内容脚本中 @nuxt/ui 的 toast 可能未挂载，做兜底）
  try {
    useToast().add({
      color: 'warning',
      title: `AI 拿不定主意，请手动回复「${info.name || info.company || 'HR'}」`,
      description: info.hrMessage ? info.hrMessage.slice(0, 120) : info.reason || '',
      duration: 0,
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
    )}`
    banner.style.display = 'block'
    if (needHumanBannerTimer) clearTimeout(needHumanBannerTimer)
    needHumanBannerTimer = setTimeout(() => {
      banner.style.display = 'none'
    }, 20_000)
  }
}

export function mountAutoReplyLogPanel() {
  void loadAutoReplyLogs().then(() => {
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
