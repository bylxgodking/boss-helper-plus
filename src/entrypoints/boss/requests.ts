// import axios from 'axios'

import {
  GreetError,
  BossHelperError,
  LimitError,
  PublishError,
  RateLimitError,
} from '@/composables/useApplying/deliverError'
import { calculateFileMD5 } from '@/utils/file'
import { logger } from '@/utils/logger'

import type { BossZpBossData, BossZpDetailData } from './types'

// const { userInfo } = useStore()
const toast = useToast()
export const sameCompanyKey = 'local:sameCompany'
export const sameHrKey = 'local:sameHr'

export async function getJobDetail(params: { securityId: string; lid: string }): Promise<{
  code: number
  message: string
  zpData: BossZpDetailData
}> {
  const token = window?.Cookie.get('bst')
  if (!token) {
    toast.add({
      title: '没有获取到token,请刷新重试',
      color: 'error',
    })
    throw new PublishError('没有获取到token')
  }
  const url = new URL('https://www.zhipin.com/wapi/zpgeek/job/detail.json')
  url.searchParams.set('securityId', params.securityId)
  url.searchParams.set('lid', params.lid)
  url.searchParams.set('_', String(Date.now()))

  return fetch(url.toString(), {
    headers: { Zp_token: token },
    signal: AbortSignal.timeout(5000),
  }).then((r) => r.json())
}

export async function sendPublishReq(
  data: { securityId: string; encryptJobId: string },
  errorMsg?: string,
  retries = 3,
  _params = {},
) {
  if (retries === 0) {
    throw new PublishError(errorMsg ?? '重试多次失败')
  }
  const url = new URL('https://www.zhipin.com/wapi/zpgeek/friend/add.json')
  Object.entries({
    securityId: data.securityId,
    jobId: data.encryptJobId,
    ..._params,
  }).forEach(([key, value]) => url.searchParams.append(key, String(value)))

  const token = window?.Cookie.get('bst')
  if (!token) {
    toast.add({
      title: '没有获取到token,请刷新重试',
      color: 'error',
    })
    throw new PublishError('没有获取到token')
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Zp_token: token },
      signal: AbortSignal.timeout(10_000),
    }).then((r) => r.json())

    res.code !== 0 && logger.error(`投递失败`, res)

    if (res.code === 1) {
      const content = String(
        res?.zpData?.bizData?.chatRemindDialog?.content || res.message || '未知错误',
      )
      // 命中限额弹窗 → 立刻发送确认请求
      if (content.includes('您今天已与120位BOSS沟通')) {
        try {
          const url = new URL('https://www.zhipin.com/wapi/zpCommon/actionLog/geek/chatremind.json')
          url.searchParams.set('ba', res.zpData.bizData.chatRemindDialog.ba)
          url.searchParams.set('action', 'addf-limit-popup-c')
          await fetch(url, {
            method: 'POST',
            headers: { Zp_token: token },
            signal: AbortSignal.timeout(10_000),
          })

          return sendPublishReq(data, undefined, retries, { cid: 1 })
        } catch (e) {
          logger.error('尝试确认投递限制失败', e)
          throw new PublishError(`投递限制确认失败]${content}`)
        }
      } else if (content.includes('您今天已与150位BOSS沟通')) {
        throw new LimitError(content)
      } else if (content.includes('操作过于频繁')) {
        throw new RateLimitError(content)
      }

      throw new PublishError(content)
    } else if (res.code !== 0) {
      throw new PublishError(`未知错误状态:${res.message}`)
    }
    return res
  } catch (e: any) {
    if (e instanceof BossHelperError) {
      throw e
    }
    return sendPublishReq(data, e?.message as string, retries - 1)
  }
}

export async function getBossData(
  job: { encryptUserId: string; securityId: string },
  errorMsg?: string,
  retries = 3,
): Promise<BossZpBossData> {
  if (retries === 0) {
    throw new GreetError(errorMsg ?? '重试多次失败')
  }
  const url = 'https://www.zhipin.com/wapi/zpchat/geek/getBossData'
  // userInfo.value?.token 不相等！
  const token = window?.Cookie.get('bst')
  if (!token) {
    toast.add({
      title: '没有获取到token,请刷新重试',
      color: 'error',
    })
    throw new GreetError('没有获取到token')
  }
  try {
    const body = new FormData()
    body.append('bossId', job.encryptUserId)
    body.append('securityId', job.securityId)
    body.append('bossSrc', '0')

    const res: {
      code: number
      message: string
      zpData: BossZpBossData
    } = await fetch(url, {
      body: body,
      method: 'POST',
      headers: { Zp_token: token },
      signal: AbortSignal.timeout(10_000),
    }).then((r) => r.json())

    if (res.code !== 0) {
      if (res.message === '非好友关系') {
        return await getBossData(job, '非好友关系', retries - 1)
      }
      throw new GreetError(`状态错误:${res.message}`)
    }
    return res.zpData
  } catch (e: any) {
    if (e instanceof GreetError) {
      throw e
    }
    return getBossData(job, e?.message as string, retries - 1)
  }
}

export async function uploadImage(securityId: string, file: File) {
  const toast = useToast()
  const token = window?.Cookie.get('bst')
  if (!token) {
    toast.add({
      title: '没有获取到token,请刷新重试',
      color: 'error',
    })
    throw new Error('没有获取到token')
  }

  const params = new URLSearchParams()
  params.append('fileMd5', await calculateFileMD5(file))
  params.append('fileSize', file.size.toString())
  params.append('source', 'chat_file')
  params.append('securityId', securityId)

  const quickRes: {
    code: number
    message: string
    zpData?: {
      metadata: {
        width: number
        height: number
        fileSize: number
        contentMd5: string
        originFilename: string
        aigcMetadataBO: {
          label: number
          contentProducer: any
          produceID: any
          reserveCode1: any
          contentPropagator: any
          propagateID: any
          reserveCode2: any
          aigcempty: boolean
          aigcnotEmpty: boolean
        }
      }
      url: string
      relativeUrl: string
      source: string
      tinyUrl: string
      relativeTinyUrl: string
      waterUrl: any
      relativeWaterUrl: any
      flagKey: any
      fileName: any
    }
  } = await fetch('https://www.zhipin.com/wapi/zpupload/quicklyUpload', {
    headers: {
      zp_token: token,
    },
    referrer: 'https://www.zhipin.com/web/geek/chat',
    body: params,
    method: 'POST',
  }).then((res) => res.json())
  if (quickRes.code === 0 && quickRes.zpData && quickRes.zpData.url) {
    return {
      tinyImage: {
        url: quickRes.zpData.tinyUrl,
        width: 200,
        height: 118,
      },
      originImage: {
        url: quickRes.zpData.url,
        width: quickRes.zpData.metadata.width,
        height: quickRes.zpData.metadata.height,
      },
    }
  }
  const body = new FormData()
  body.append('securityId', securityId)

  body.append('source', 'chat_file')
  body.append('file', file, file.name)

  const res: {
    code: number
    message: string
    zpData: {
      metadata: {
        width: number
        height: number
        fileSize: number
        contentMd5: string
        originFilename: string
        aigcMetadataBO: {
          label: number
          contentProducer: any
          produceID: any
          reserveCode1: any
          contentPropagator: any
          propagateID: any
          reserveCode2: any
          aigcnotEmpty: boolean
          aigcempty: boolean
        }
      }
      url: string
      relativeUrl: string
      source: string
      tinyUrl: string
      relativeTinyUrl: string
      waterUrl: any
      relativeWaterUrl: any
      flagKey: any
      fileName: any
    }
  } = await fetch('https://www.zhipin.com/wapi/zpupload/image/uploadSingle', {
    headers: {
      zp_token: token,
    },
    referrer: 'https://www.zhipin.com/web/geek/chat',
    body: body,
    method: 'POST',
  }).then((res) => res.json())
  if (res.code !== 0) {
    throw new Error('上传图片失败:' + res.message)
  }
  return {
    tinyImage: {
      url: res.zpData.tinyUrl,
      width: 200,
      height: 118,
    },
    originImage: {
      url: res.zpData.url,
      width: res.zpData.metadata.width,
      height: res.zpData.metadata.height,
    },
  }
}

export interface BossResumeAttachment {
  resumeId: string
  encryptResumeId?: string
  showName: string
  fileName: string
  resumeSize: number
  suffixName: string
  cvId?: string
}

function normalizeResumeList(raw: any[]): BossResumeAttachment[] {
  return (Array.isArray(raw) ? raw : []).map((item) => {
    const encryptResumeId = String(item?.encryptResumeId ?? item?.resumeId ?? '')
    return {
      // resumeId 统一存 encryptResumeId，供 exchange/request 直接发送
      resumeId: encryptResumeId,
      encryptResumeId,
      showName: item?.showName || item?.fileName || '未命名简历',
      fileName: item?.fileName || '',
      resumeSize: item?.resumeSize,
      suffixName: item?.suffixName || '',
      cvId: item?.cvId,
    }
  })
}

/** 发简历弹窗同源请求头 */
function resumeExchangeHeaders(token: string): Record<string, string> {
  return {
    zp_token: token,
    'x-requested-with': 'XMLHttpRequest',
    accept: 'application/json, text/plain, */*',
    'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
    origin: 'https://www.zhipin.com',
    referer: 'https://www.zhipin.com/web/geek/chat?ka=header-message',
  }
}

/** 获取当前账号的附件简历列表（发简历弹窗同源接口 checkbox.json?from=2，失败回退 sidebar.json） */
export async function getResumeList(): Promise<BossResumeAttachment[]> {
  const token = window?.Cookie.get('bst')
  if (!token) throw new Error('没有获取到token，请刷新BOSS页面重试')
  const fetchList = (url: string) =>
    fetch(url, {
      headers: {
        Zp_token: token,
        'x-requested-with': 'XMLHttpRequest',
        accept: 'application/json, text/plain, */*',
      },
      credentials: 'include',
      signal: AbortSignal.timeout(10_000),
    }).then((r) => r.json())

  const checkboxRes = await fetchList(
    'https://www.zhipin.com/wapi/zpgeek/resume/attachment/checkbox.json?from=2',
  )
  const checkboxList = normalizeResumeList(
    checkboxRes?.zpData?.attachmentList ?? checkboxRes?.zpData?.resumeList,
  )
  if (checkboxRes?.code === 0 && checkboxList.length) return checkboxList

  const sidebarRes = await fetchList('https://www.zhipin.com/wapi/zpgeek/resume/sidebar.json')
  if (sidebarRes?.code !== 0) {
    throw new Error(`获取简历列表失败:${checkboxRes?.message || sidebarRes?.message}`)
  }
  return normalizeResumeList(sidebarRes?.zpData?.attachmentList)
}

/**
 * 主动给 BOSS 发送附件简历（发简历按钮真实流程）。
 * 1) POST exchange/test 前置探测（securityId + type=3 + friendSource=0）
 * 2) POST exchange/request 发送（securityId + type=3 + encryptResumeId + mid=''）
 */
export async function sendResumeToBoss(data: {
  securityId: string
  encryptResumeId: string
}): Promise<void> {
  const token = window?.Cookie.get('bst')
  if (!token) throw new Error('没有获取到token，无法发送简历')
  const common = {
    method: 'POST' as const,
    headers: resumeExchangeHeaders(token),
    credentials: 'include' as const,
    signal: AbortSignal.timeout(10_000),
  }

  // 前置探测：尽力而为，不因探测失败阻断真正发送
  try {
    const testBody = new URLSearchParams({
      securityId: data.securityId,
      type: '3',
      friendSource: '0',
    })
    await fetch('https://www.zhipin.com/wapi/zpchat/exchange/test', {
      ...common,
      body: testBody.toString(),
    }).then((r) => r.json())
  } catch (e) {
    logger.warn('发简历前置探测失败，继续尝试发送', e)
  }

  const body = new URLSearchParams({
    securityId: data.securityId,
    type: '3',
    encryptResumeId: data.encryptResumeId,
    mid: '',
  })
  const res: { code: number; message?: string } = await fetch(
    'https://www.zhipin.com/wapi/zpchat/exchange/request',
    { ...common, body: body.toString() },
  ).then((r) => r.json())
  if (res.code !== 0) throw new Error(`发送简历失败:${res.message ?? res.code}`)
}

/** exchange/accept 的 type：1=交换联系方式（电话），2=交换微信，4=同意附件简历 */
export type ExchangeAcceptType = 1 | 2 | 4
/** @deprecated 保留别名兼容旧调用 */
export type ContactExchangeType = 1 | 2

/**
 * 同意 BOSS 交换类系统卡片（body.type===7），按真实抓包对齐：
 * 1) POST exchange/testAccept 前置探测（mid&type&securityId）
 * 2) POST exchange/accept 同意（securityId&type&mid&scene=，type=4 另带 encryptResumeId）
 *
 * type=1 交换联系方式 / type=2 交换微信 / type=4 同意附件简历。
 */
export async function acceptExchangeCard(data: {
  securityId: string
  mid: string
  type: ExchangeAcceptType
  encryptResumeId?: string
}): Promise<void> {
  const token = window?.Cookie.get('bst')
  if (!token) throw new Error('没有获取到token，无法同意交换请求')
  const common = {
    method: 'POST' as const,
    headers: resumeExchangeHeaders(token),
    credentials: 'include' as const,
    signal: AbortSignal.timeout(10_000),
  }

  // 前置探测：尽力而为，不因探测失败阻断真正同意
  try {
    const testBody = new URLSearchParams({
      mid: data.mid,
      type: String(data.type),
      securityId: data.securityId,
    })
    await fetch('https://www.zhipin.com/wapi/zpchat/exchange/testAccept', {
      ...common,
      body: testBody.toString(),
    }).then((r) => r.json())
  } catch (e) {
    logger.warn('同意交换卡片前置探测失败，继续尝试同意', e)
  }

  const body = new URLSearchParams({
    securityId: data.securityId,
    type: String(data.type),
    mid: data.mid,
    scene: '',
  })
  if (data.type === 4 && data.encryptResumeId) body.set('encryptResumeId', data.encryptResumeId)
  const res: { code: number; message?: string } = await fetch(
    'https://www.zhipin.com/wapi/zpchat/exchange/accept',
    { ...common, body: body.toString() },
  ).then((r) => r.json())
  if (res.code !== 0) throw new Error(`同意交换请求失败:${res.message ?? res.code}`)
}

/** 同意 HR 的附件简历索要并发送指定简历（type=4） */
export async function acceptResumeRequest(data: {
  securityId: string
  mid: string
  encryptResumeId: string
}): Promise<void> {
  await acceptExchangeCard({ ...data, type: 4 })
}

/** 同意 HR 发起的「交换联系方式 / 交换微信」系统卡片（type=1|2） */
export async function acceptContactExchange(data: {
  securityId: string
  mid: string
  type: ContactExchangeType
}): Promise<void> {
  await acceptExchangeCard(data)
}

/**
 * 同意 HR 发来的「您是否接受此工作地点?」卡片（body.type===7，body.dialog.type===17）。
 * 真实抓包：POST /wapi/zpchat/message/acceptSendJobLocation，body=toUserId(<HR uid>)&messageId(<卡片 mid>)。
 */
export async function acceptJobLocation(data: {
  toUserId: number | string
  messageId: string
}): Promise<void> {
  const token = window?.Cookie.get('bst')
  if (!token) throw new Error('没有获取到token，无法同意工作地点')
  const body = new URLSearchParams({
    toUserId: String(data.toUserId),
    messageId: data.messageId,
  })
  const res: { code: number; message?: string } = await fetch(
    'https://www.zhipin.com/wapi/zpchat/message/acceptSendJobLocation',
    {
      method: 'POST',
      headers: resumeExchangeHeaders(token),
      credentials: 'include',
      signal: AbortSignal.timeout(10_000),
      body: body.toString(),
    },
  ).then((r) => r.json())
  if (res.code !== 0) throw new Error(`同意工作地点失败:${res.message ?? res.code}`)
}

export interface BossGeekFriend {
  uid: number
  encryptBossId: string
  securityId: string
  encryptJobId: string
  brandName: string
  title: string
  name: string
  unreadCount?: number
  unreadMsgCount?: number
  lastFromId?: number | string
  lastMessageInfo?: {
    text?: string
    message?: string
    fromId?: number | string
    fromUid?: number | string
    from?: number | string
    unread?: boolean
  }
}

export interface BossChatInboxItem {
  uid?: number | string
  friendId?: number | string
  encryptBossId?: string
  encryptUid?: string
  name?: string
  brandName?: string
  title?: string
  lastMsg?: string
  lastMsgText?: string
  lastContent?: string
  lastTime?: string
  unreadCount?: number
  unreadMsgCount?: number
}

/** 获取聊天收件箱（带未读数的会话列表，按最近活跃排序） */
export async function getGeekChatInbox(page = 1): Promise<BossChatInboxItem[]> {
  const res: {
    code: number
    message?: string
    zpData?: { result?: BossChatInboxItem[]; friendList?: BossChatInboxItem[] }
  } = await fetch('https://www.zhipin.com/wapi/zprelation/friend/getGeekFriendList.json', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
      'x-requested-with': 'XMLHttpRequest',
    },
    body: `page=${page}`,
    signal: AbortSignal.timeout(10_000),
  }).then((r) => r.json())
  if (res.code !== 0) throw new Error(`获取聊天收件箱失败:${res.message ?? res.code}`)
  const list = res.zpData?.result ?? res.zpData?.friendList ?? []
  return Array.isArray(list) ? list : []
}

/** 按 bossId 查询会话所需的 securityId / encryptBossId 及岗位信息 */
export async function getGeekFriendList(friendIds: number[]): Promise<BossGeekFriend[]> {
  if (!friendIds.length) return []
  const ids = friendIds.slice(0, 199).join(',')
  const res: {
    code: number
    message: string
    zpData?: { result?: BossGeekFriend[] }
  } = await fetch(
    `https://www.zhipin.com/wapi/zprelation/friend/getGeekFriendList.json?friendIds=${ids}`,
    {
      credentials: 'include',
      signal: AbortSignal.timeout(10_000),
    },
  ).then((r) => r.json())
  if (res.code !== 0) throw new Error(`获取联系人信息失败:${res.message}`)
  return res.zpData?.result ?? []
}

/** 获取全部聊天会话的好友 uid 列表（按更新时间） */
export async function getGeekChatFriendIds(): Promise<number[]> {
  const res: {
    code: number
    message?: string
    zpData?: { friendList?: { friendId?: number }[] }
  } = await fetch('https://www.zhipin.com/wapi/zprelation/friend/geekFilterByLabel?labelId=0', {
    credentials: 'include',
    signal: AbortSignal.timeout(10_000),
  }).then((r) => r.json())
  if (res.code !== 0) throw new Error(`获取会话列表失败:${res.message ?? res.code}`)
  return (res.zpData?.friendList ?? [])
    .map((f) => Number(f.friendId))
    .filter((id) => Number.isSafeInteger(id) && id > 0)
}

export interface BossChatHistoryMessage {
  mid: number
  type: number
  received?: boolean
  from?: { uid?: number; name?: string }
  to?: { uid?: number }
  body?: {
    type?: number
    text?: string
    dialog?: {
      type?: number
      title?: string
      text?: string
      operated?: boolean
      buttons?: Array<{ text?: string; url?: string; templateId?: number }>
    }
  }
  securityId?: string
  bizType?: number
  pushText?: string
}

/** 拉取单个会话的历史消息（按 mid 升序，旧->新；支持分页与 maxMsgId 游标） */
export async function getChatHistory(
  bossId: string,
  count = 30,
  page = 1,
  maxMsgId = 0,
): Promise<BossChatHistoryMessage[]> {
  const url =
    `https://www.zhipin.com/wapi/zpchat/geek/historyMsg?bossId=${encodeURIComponent(bossId)}` +
    `&maxMsgId=${maxMsgId}&c=${count}&page=${page}&src=0`
  const res: {
    code: number
    message?: string
    zpData?: { messages?: BossChatHistoryMessage[] }
  } = await fetch(url, {
    credentials: 'include',
    signal: AbortSignal.timeout(10_000),
  }).then((r) => r.json())
  if (res.code !== 0) throw new Error(`获取聊天历史失败:${res.message ?? res.code}`)
  return res.zpData?.messages ?? []
}
