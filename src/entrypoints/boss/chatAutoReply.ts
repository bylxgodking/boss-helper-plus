import { counter } from '@/message'
import { parseGptJson } from '@/utils/ai'

import { mountAutoReplyLogPanel, pushAutoReplyLog } from './autoReplyLog'
import type { GeekChatClientManager } from './chat'
import type { BossHelperCtx } from './index'
import { acceptResumeRequest, getGeekFriendList } from './requests'
import type { BossGeekFriend } from './requests'

const PROCESSED_MIDS_KEY = 'local:ai-reply-mids'
const MAX_PROCESSED_MIDS = 500
const ATTACHED_FLAG = '__bhAutoReplyAttached'

interface IncomingMsg {
  mid: string
  fromUid: number
  type: number
  bodyType: number
  text: string
  securityId: string
}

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

export function attachAutoReply(ctx: BossHelperCtx, geek: GeekChatClientManager) {
  if ((geek as any)[ATTACHED_FLAG]) return
  ;(geek as any)[ATTACHED_FLAG] = true

  const processed = new Set<string>()
  let queue: Promise<void> = Promise.resolve()
  const friends = new Map<number, BossGeekFriend>()

  mountAutoReplyLogPanel()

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
      `收到消息 mid=${msg.mid} (bodyType=${msg.bodyType}, type=${msg.type})`,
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
    if (!ctx.chatModel.createAgent(conf.aiReply, 'reply', { json: true })) {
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
      const result = parseGptJson<{ reply?: string; reason?: string }>(content)
      reply = result?.reply?.trim() || ''
      reason = result?.reason ?? ''
    } catch (e) {
      pushAutoReplyLog('error', 'reply', 'AI 生成回复失败，改用兜底话术', {
        mid: msg.mid,
        error: String(e),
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

  const init = loadProcessed()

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
        if (processed.has(msg.mid)) {
          pushAutoReplyLog('info', 'skip', '重复消息，已忽略', { mid: msg.mid })
          continue
        }
        // 同步加入内存集合，避免 MQTT 重连/重推导致重复回复；持久化写入串行到队列
        processed.add(msg.mid)
        queue = queue
          .then(async () => {
            await markProcessed(msg.mid)
            await handle(msg, selfUid)
          })
          .catch((e) => {
            pushAutoReplyLog('error', 'error', '队列任务异常', { mid: msg.mid, error: String(e) })
          })
      }
    })
  }

  const conf = ctx.conf.formData
  pushAutoReplyLog('info', 'init', '自动回复监听已挂载', {
    href: location.href,
    aiReplyEnable: conf.aiReply.enable,
    aiReplyModel: conf.aiReply.model,
    resumeEnable: conf.resume.enable,
    resumeId: conf.resume.resumeId,
    selfUid: geek.msgBuilder?.config.userId ?? 0,
  })
}
