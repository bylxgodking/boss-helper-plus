export interface Statistics {
  date: string
  success: number
  total: number
  repeat: number
  activityFilter: number
  tasks: {
    [key: string]: { [key: string]: number }
  }
}

const ConfigLevels = ['beginner', 'intermediate', 'advanced', 'expert'] as const
export type ConfigLevel = (typeof ConfigLevels)[number]

export interface FormData {
  configLevel: ConfigLevel
  company: FormDataSelect
  jobTitle: FormDataSelect
  jobContent: FormDataSelect
  hrPosition: FormDataSelect
  jobAddress: FormDataSelect
  salaryRange: FormSalaryRangeInput
  companySizeRange: FormDataRangeInput
  customGreeting: FormDataInput
  deliveryLimit: FormDataInputNumber
  greetingVariable: FormDataCheckbox
  activityFilter: FormDataCheckbox
  friendStatus: FormDataCheckbox
  bossGoldMedalHr: FormDataCheckbox
  sameCompanyFilter: FormDataCheckbox & { expire?: number }
  sameHrFilter: FormDataCheckbox & { expire?: number }
  goldHunterFilter: FormDataCheckbox
  notification: FormDataCheckbox
  useCache: FormDataCheckbox & { expire: number }
  aiGreeting: FormDataAi & {
    json?: boolean
    beforeImages?: string[]
    afterImages?: string[]
  }
  aiFiltering: FormDataAi & {
    score: number
    /** 目标岗位，例如「Agent 开发」，AI 据此判断岗位是否匹配 */
    targetRole: string
    /** 硬性排除条件，例如「数据标注、客服、销售」，命中即拒绝 */
    exclude: string
    /** 已上传 PDF 简历的文件名 */
    resumeFile: string
    /** 从 PDF 提取的简历原文 */
    resumeText: string
    /** AI 解析后的简历摘要，优先用于岗位匹配 */
    resumeSummary: string
  }
  aiReply: FormDataAi & {
    /** 用户个人信息与底线（毕业年份、所在城市、到岗时间、薪资、面试形式等），AI 照实作答 */
    prerequisites: string
  }
  /** 多 Agent 并行回复配置 */
  autoReply: {
    /** 并行回复 Agent 数量（1-8），可在看板直接增减 */
    agentCount: number
  }
  /** 自动发送附件简历配置（HR 索要简历时自动发送所选简历） */
  resume: {
    enable: boolean
    resumeId: string
    resumeName: string
  }
  /** 自动同意 BOSS 系统卡片（请求简历/交换联系方式/交换微信/接受工作地点），不经过大模型 */
  autoAcceptCards: {
    enable: boolean
  }
  amap: {
    key: string
    origins: string
    straightDistance: number
    drivingDistance: number
    drivingDuration: number
    walkingDistance: number
    walkingDuration: number
    enable: boolean
  }
  record: { model?: string[]; enable: boolean }
  // animation?: "frame" | "card" | "together";
  delayDeliveryStarts: number
  delayDeliveryInterval: number
  delayDeliveryPageNext: number

  version: string

  [key: string]: any
}

export interface FormInfoAi {
  label: string
  'data-help'?: string
}

export interface FormDataSelect {
  include: boolean
  value: string[]
  options: string[]
  enable: boolean
}

export interface FormDataInput {
  value: string | Array<CustomGreetingItem>
  enable: boolean
}

export type FormDataRange = [number, number, boolean]

export interface FormDataRangeInput {
  value: FormDataRange
  enable: boolean
}

export interface FormSalaryRangeInput {
  // 宽松/严格 默认宽松false
  value: FormDataRange // 8-13K
  advancedValue: {
    H: FormDataRange // 45-75元/时
    D: FormDataRange // 360-600元/天
    M: FormDataRange // 8000-13000元/月
  }
  enable: boolean
}

export interface FormDataInputNumber {
  value: number
}

export interface FormDataCheckbox {
  value: boolean
}

export type Prompt = Array<{
  role: 'system' | 'user' | 'assistant'
  content: string
}>

export interface FormDataAi {
  model?: string
  prompt: Prompt
  enable: boolean
}

export type CustomGreetingItemText = {
  type: 'text'
  content: string
}

export type CustomGreetingItemImage = {
  type: 'image'
  // image: Record<
  //   string,
  //   { meta?: any; model?: File } & (
  //     | { url: string; base64?: undefined }
  //     | { url?: undefined; base64: string }
  //   )
  // >
  image: string
  model?: File
}

export type CustomGreetingItem = CustomGreetingItemText | CustomGreetingItemImage
