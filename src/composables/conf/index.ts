import { reactiveComputed, useSessionStorage, useStorageAsync, watchThrottled } from '@vueuse/core'
import { computed, reactive, ref, toRaw } from 'vue'

import { counter } from '@/message'
import { ExtStorage } from '@/message'
import type { ConfigLevel, FormData } from '@/types/formData'
import deepmerge, { jsonClone } from '@/utils/deepmerge'
import { exportJson, importJson } from '@/utils/jsonImportExport'
import { logger } from '@/utils/logger'

import { useAccounts } from '../useAccounts'
import { defaultFormData } from './info'

export * from './info'

export const appearanceConf = useStorageAsync(
  'appearance-conf',
  {
    jobView: 'cards' as 'cards' | 'table',
    tableHeight: 42, // 单位：10px
    hideHeader: false,
    changeIcon: false,
    dynamicTitle: false,
    changeBackground: false,
    blurCard: false,
    listSink: false,
    contentWidth: 1136,
    contentOffset: 25, // 0-25, 25则为关闭
    leftChat: false,
    chatBoxWidth: 600,
    defaultShowChatBox: false,
  },
  ExtStorage,
  { mergeDefaults: true },
)

const isLoading = ref(true)
const formData: FormData = reactive(jsonClone(defaultFormData))
const selectedPresets = useSessionStorage<Record<string, string>>('HelperPresets', {})
const accountState = useAccounts()
const formDataPreset = computed({
  get: () =>
    selectedPresets.value[accountState.activeAccount.value] ??
    accountState.currentAccount.value?.preset ??
    'default',
  set: (value: string) => {
    selectedPresets.value[accountState.activeAccount.value] = value
  },
})

const formDataKey = () => {
  if (formDataPreset.value !== 'default') {
    return `local:web-geek-job-FormData-${formDataPreset.value}`
  }
  return 'local:web-geek-job-FormData'
}

watchThrottled(
  formData,
  (v) => {
    logger.debug('formData改变', toRaw(v))
  },
  { throttle: 2000 },
)

const FROM_VERSION: [string, (from: Partial<FormData>) => Partial<FormData>][] = [
  [
    '20250826',
    (from) => {
      if (from.salaryRange && typeof from.salaryRange.value === 'string') {
        const [min, max] = (from.salaryRange.value as string).split('-').map(Number)
        from.salaryRange.value = [min ?? 0, max ?? 0, false]
      }
      if (from.companySizeRange && typeof from.companySizeRange.value === 'string') {
        const [min, max] = (from.companySizeRange.value as string).split('-').map(Number)
        from.companySizeRange.value = [min ?? 0, max ?? 0, false]
      }
      return from
    },
  ],
  [
    '20260521',
    (from) => {
      if (from.aiFiltering?.prompt) {
        if (typeof from.aiFiltering.prompt === 'string') {
          from.aiFiltering.prompt = [
            {
              role: 'user',
              content: from.aiFiltering.prompt,
            },
          ]
        }
      } else {
        from.aiFiltering = {
          ...defaultFormData.aiFiltering,
          ...from.aiFiltering,
          prompt: defaultFormData.aiFiltering.prompt,
        }
      }
      if (from.aiGreeting?.prompt) {
        if (typeof from.aiGreeting.prompt === 'string') {
          from.aiGreeting.prompt = [
            {
              role: 'user',
              content: from.aiGreeting.prompt,
            },
          ]
        }
      } else {
        from.aiGreeting = {
          ...defaultFormData.aiGreeting,
          ...from.aiGreeting,
          prompt: defaultFormData.aiGreeting.prompt,
        }
      }
      if (from.jobAddress) {
        from.jobAddress = {
          ...from.jobAddress,
          include: true,
        }
      }
      return from
    },
  ],
  [
    '20260718',
    (from) => {
      if (!('delay' in from) || typeof from.delay !== 'object') {
        return from
      }
      Object.entries(from.delay as Record<string, number>).forEach(([key, value]) => {
        // @ts-ignore
        from[`delay${key.charAt(0).toUpperCase() + key.slice(1)}`] = value
      })
      delete from['delay']
      return from
    },
  ],
  [
    '20261224',
    (from) => {
      // 修复被招呼语提示词污染/仍是旧版默认的 aiReply、aiFiltering 提示词
      const promptText = (prompt: unknown) =>
        Array.isArray(prompt)
          ? prompt.map((m: any) => (typeof m?.content === 'string' ? m.content : '')).join('\n')
          : ''
      const isGreetingLike = (text: string) =>
        /##\s*outputformat|招呼语字符串|求职小能手/.test(text)
      const replyText = promptText(from.aiReply?.prompt)
      const replyOldDefault =
        /interface aiReplyResult|直接输出要发送给 HR 的回复正文/.test(replyText) &&
        !replyText.includes('replies')
      if (
        !replyText ||
        isGreetingLike(replyText) ||
        replyOldDefault ||
        !replyText.includes('aiReply.hrMessage')
      ) {
        from.aiReply = {
          ...defaultFormData.aiReply,
          ...from.aiReply,
          prompt: jsonClone(defaultFormData.aiReply.prompt),
        }
      }
      const filterText = promptText(from.aiFiltering?.prompt)
      if (!filterText || isGreetingLike(filterText) || !filterText.includes('aiFiltering')) {
        from.aiFiltering = {
          ...defaultFormData.aiFiltering,
          ...from.aiFiltering,
          prompt: jsonClone(defaultFormData.aiFiltering.prompt),
        }
      }
      return from
    },
  ],
  [
    '20261226',
    (from) => {
      // 旧版默认筛选提示词补充简历匹配规则；用户自定义提示词保持原样
      const filterText = Array.isArray(from.aiFiltering?.prompt)
        ? from.aiFiltering.prompt
            .map((m: any) => (typeof m?.content === 'string' ? m.content : ''))
            .join('\n')
        : ''
      if (
        filterText &&
        filterText.includes('## 硬性判断') &&
        !filterText.includes('aiFiltering.resume')
      ) {
        from.aiFiltering = {
          ...defaultFormData.aiFiltering,
          ...from.aiFiltering,
          prompt: jsonClone(defaultFormData.aiFiltering.prompt),
        }
      }
      return from
    },
  ],
  [
    '20261227',
    (from) => {
      // 修正默认过滤分数过高（10 分导致中性岗位全被跳过）与旧版过严的简历 reject 规则
      const filterText = Array.isArray(from.aiFiltering?.prompt)
        ? from.aiFiltering.prompt
            .map((m: any) => (typeof m?.content === 'string' ? m.content : ''))
            .join('\n')
        : ''
      const isOldDefaultPrompt =
        filterText.includes('## 简历匹配') &&
        filterText.includes('必须设 reject=true 并在 rejectReason 中写明差距') &&
        !filterText.includes('优先用打分体现匹配度')
      if (from.aiFiltering?.score === 10 || isOldDefaultPrompt) {
        from.aiFiltering = {
          ...defaultFormData.aiFiltering,
          ...from.aiFiltering,
          score: from.aiFiltering?.score === 10 ? 0 : (from.aiFiltering?.score ?? 0),
          ...(isOldDefaultPrompt ? { prompt: jsonClone(defaultFormData.aiFiltering.prompt) } : {}),
        }
      }
      return from
    },
  ],
  [
    '20261228',
    (from) => {
      // 「前提条件」重构为「个人信息与底线」：仅刷新仍是旧版默认提示词的用户，自定义提示词保持不变
      const replyText = Array.isArray(from.aiReply?.prompt)
        ? from.aiReply.prompt
            .map((m: any) => (typeof m?.content === 'string' ? m.content : ''))
            .join('\n')
        : ''
      if (
        replyText.includes('## 求职者前提条件') ||
        replyText.includes('【前提条件】求职者设定的')
      ) {
        from.aiReply = {
          ...defaultFormData.aiReply,
          ...from.aiReply,
          prompt: jsonClone(defaultFormData.aiReply.prompt),
        }
      }
      return from
    },
  ],
]

export const useConf = () => {
  const toast = useToast()

  async function formDataHandler(from: Partial<FormData>) {
    try {
      for (let i = FROM_VERSION.length - 1; i >= 0; i--) {
        const [version, fn] = FROM_VERSION[i]!
        if ((from?.version ?? '20240401') >= version) {
          break
        }
        from = fn(from)
        from.version = version
      }
    } catch (err) {
      logger.error('用户配置初始化失败', err)
      toast.add({
        title: `用户配置初始化失败: ${String(err)}`,
        color: 'error',
      })
    }
    return from
  }

  async function init() {
    isLoading.value = true
    try {
      await accountState.init()
      let from = await counter.storageGet<Partial<FormData>>(formDataKey(), {})
      from = (await formDataHandler(from)) ?? from
      const data = deepmerge<FormData>(defaultFormData, from)
      Object.assign(formData, data)
    } catch (e) {
      toast.add({
        title: `配置加载失败: ${String(e)}`,
        color: 'error',
      })
      logger.error('配置加载失败', e)
    } finally {
      isLoading.value = false
    }
  }

  async function confSaving(options?: { silent?: boolean } | Event) {
    try {
      await counter.storageSet(formDataKey(), jsonClone(formData))

      if (!options || !('silent' in options) || !options.silent) {
        toast.add({ title: '保存成功', color: 'success' })
      }
      logger.debug('formData保存')
    } catch (error: any) {
      toast.add({
        title: `保存失败: ${error.message}`,
        color: 'error',
      })
      throw error
    }
    // const helper = useHelper()
    // helper.workflow?.rebuild()
  }

  async function confReload() {
    const v = deepmerge<FormData>(defaultFormData, await counter.storageGet(formDataKey(), {}))
    deepmerge(formData, v, { clone: false })
    logger.debug('formData已重置')
    toast.add({
      title: '重置成功',
      color: 'success',
    })
  }

  async function confExport() {
    const data = deepmerge<FormData>(defaultFormData, await counter.storageGet(formDataKey(), {}))
    exportJson(data, '打招呼配置')
  }

  async function confImportData(raw: Partial<FormData>, options?: { silent?: boolean }) {
    let jsonData = (await formDataHandler(raw)) ?? raw
    deepmerge(formData, jsonData, { clone: false })
    if (!options?.silent) {
      toast.add({
        title: '导入成功, 切记要手动保存哦',
        color: 'success',
      })
    }
  }

  async function confImport() {
    const jsonData = await importJson<Partial<FormData>>()
    await confImportData(jsonData)
  }

  function confRecommend() {
    deepmerge(
      formData,
      [
        'deliveryLimit',
        'activityFilter',
        'friendStatus',
        'sameCompanyFilter',
        'sameHrFilter',
        'goldHunterFilter',
        'notification',
        'useCache',
        'delayDeliveryStarts',
        'delayDeliveryInterval',
        'delayDeliveryPageNext',
      ].reduce(
        (result, key) => {
          result[key] = defaultFormData[key as keyof FormData]
          return result
        },
        {} as Record<string, any>,
      ),
      { clone: false },
    )
    logger.debug('formData推荐配置已应用')
    toast.add({
      title: '推荐配置已应用, 不会自动保存, 请手动保存或重载恢复',
      color: 'success',
    })
  }

  function confDelete() {
    deepmerge(formData, defaultFormData, { clone: false })
    logger.debug('formData已清空')
    toast.add({
      title: '配置清空成功, 不会自动保存, 请手动保存或重载恢复',
      color: 'success',
    })
  }

  const order: Record<ConfigLevel, number> = {
    beginner: 1,
    intermediate: 2,
    advanced: 3,
    expert: 4,
  }

  const configLevel = reactiveComputed(() => {
    const val = order[formData.configLevel]
    return {
      intermediate: order['intermediate'] <= val,
      advanced: order['advanced'] <= val,
      expert: order['expert'] <= val,
    }
  })

  async function switchPreset(value: string) {
    isLoading.value = true
    try {
      formDataPreset.value = value
      await init()
    } catch (e) {
      toast.add({
        title: `预设切换失败: ${String(e)}`,
        color: 'error',
      })
      logger.error('预设切换失败', e)
    } finally {
      isLoading.value = false
    }
  }

  return {
    confInit: init,
    confSaving,
    confReload,
    confExport,
    confImport,
    confImportData,
    confDelete,
    confRecommend,
    formDataKey,
    defaultFormData,
    formData,
    configLevel,
    formDataPreset,
    switchPreset,
    isLoading,
  }
}
