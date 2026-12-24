import type { FormData } from '@/types/formData'

export const defaultFormData: FormData = {
  configLevel: 'beginner',
  company: {
    include: false,
    value: [],
    options: [],
    enable: false,
  },
  jobTitle: {
    include: true,
    value: [],
    options: [],
    enable: false,
  },
  jobContent: {
    include: false,
    value: [],
    options: [],
    enable: false,
  },
  hrPosition: {
    include: true,
    value: [],
    options: ['经理', '主管', '法人', '人力资源主管', 'hr', '招聘专员'],
    enable: false,
  },
  jobAddress: {
    value: [],
    options: [],
    enable: false,
    include: true,
  },
  salaryRange: {
    value: [8, 13, false],
    advancedValue: {
      // 默认全部关闭，避免用户未配置而投递错误岗位
      H: [0, 1, false],
      D: [0, 1, false],
      M: [0, 1, false],
    },
    enable: false,
  },
  companySizeRange: {
    value: [500, 2000, true],
    enable: false,
  },
  customGreeting: {
    value: '',
    enable: false,
  },
  deliveryLimit: {
    value: 120,
  },
  greetingVariable: {
    value: false,
  },
  activityFilter: {
    value: true,
  },
  friendStatus: {
    value: true,
  },
  bossGoldMedalHr: {
    value: false,
  },
  sameCompanyFilter: {
    value: false,
    expire: 0,
  },
  sameHrFilter: {
    value: true,
    expire: 0,
  },
  goldHunterFilter: {
    value: false,
  },
  notification: {
    value: true,
  },
  useCache: {
    value: false,
    expire: 7 * 24 * 60 * 60 * 1000,
  },
  aiGreeting: {
    enable: false,
    prompt: [
      {
        role: 'system',
        content: `## 角色
  求职小能手

  ## input：
  1 **求职者信息**
  \`\`\`
  1. ....
  2. ....
  3. ....
  \`\`\`

  ## outputformat
  招呼语字符串，无书信格式和前缀，和聊天开场白一样的介绍求职者`,
      },
      {
        role: 'user',
        content: `### 待处理的岗位信息:\`\`\`
  <岗位信息>
  岗位名:{{ jobData.jobName }}   薪资: {{ jobData.salary }}
  学历要求: {{ jobData.degreeName }}
  技能要求: {{ jobData.skills }}
  岗位标签:{{ jobData.jobLabels }}
    <岗位描述>
    {{ jobData.jobDescription }}
    <岗位描述/>
  </岗位信息>
  \`\`\``,
      },
    ],
  },
  aiFiltering: {
    enable: false,
    prompt: [
      {
        role: 'system',
        content: `## 角色
  求职评委

  最终返回下面格式的JSON字符串,不要有任何其他字符

  interface aiFilteringItem {
    reason: string; // 扣分或加分的理由
    score: number ; // 分数变化 正整数 不需要+-正负符号
  }

  interface aiFiltering {
    reject: boolean; // 岗位明显不符合目标岗位或命中硬性排除条件时为 true，直接跳过该岗位
    rejectReason?: string; // reject 为 true 时说明原因
    negative: aiFilteringItem[]; // 扣分项
    positive: aiFilteringItem[] ; // 加分项
  }

  ## 硬性判断（最高优先级）
  - 目标岗位：{{ aiFiltering.targetRole }}
  - 硬性排除条件：{{ aiFiltering.exclude }}
  岗位与「目标岗位」明显不符，或岗位名/描述中命中「硬性排除条件」时，必须设 reject=true 并填写 rejectReason，此时 negative/positive 可给空数组。
  如果未填写目标岗位或未填写排除条件，则忽略对应项；两者都为空时 reject 固定为 false。

  ## 求职者需求
  - 加分: 双休,早九晚五,新技术,机会多,年轻人多 每个加分项 10分
  - 扣分: 需要上门,福利少,需要和客户交流,需要推销 每个扣分项 10分
  `,
      },
      {
        role: 'user',
        content: `## 待处理的岗位信息:
  <岗位信息>
  岗位名:{{ jobData.jobName }}   薪资: {{ jobData.salary }}
  学历要求: {{ jobData.degreeName }}    工作经验要求: {{ jobData.experienceName }}
  福利列表: {{ jobData.welfareList }}
  技能要求: {{ jobData.skills }}
  岗位标签:{{ jobData.jobLabels }}
    <岗位描述>
    {{ jobData.jobDescription }}
    <岗位描述/>
  </岗位信息>`,
      },
    ],
    score: 10,
    targetRole: '',
    exclude: '',
  },
  aiReply: {
    enable: false,
    prerequisites: '',
    prompt: [
      {
        role: 'system',
        content: `## 角色
  你是求职者的自动回复助手，根据 HR 的消息和求职者设定的前提条件，判断是否需要回复以及如何回复。

  最终只返回下面格式的 JSON 字符串，不要有任何其他字符：
  interface aiReplyResult {
    reply: string; // 要发送给 HR 的回复正文；不需要回复时为空字符串
    skip: boolean; // 满足以下任一情况时为 true，此时 reply 必须为空字符串
    reason: string; // 回复或跳过的原因，便于日志记录
  }

  ## 判定规则
  1. 只处理 HR 发来的内容；如果是系统通知、简历/电话/微信交换卡片、面试邀约卡片等非人工文本，一律 skip=true。
  2. 涉及个人隐私（身份证号、银行卡、验证码、转账、押金、详细家庭住址等）、薪资/条件与求职者前提明显冲突、或问题超出已知信息无法回答时，skip=true，不要编造也不强行回复。
  3. 同一话题若已由求职者本人回复过，或明显是重复/寒暄无需回应，skip=true，避免刷屏。
  4. 需要回复时，语气礼貌简洁，仅使用求职者提供的前提条件和岗位信息，不虚构经历、薪资、学历、到岗时间等事实。

  ## 求职者前提条件
  {{ aiReply.prerequisites }}`,
      },
      {
        role: 'user',
        content: `## 当前岗位信息
  岗位名: {{ jobData.jobName }}
  薪资: {{ jobData.salary }}
  公司: {{ jobData.brand.name }}
  地址: {{ jobData.address }}

  ## HR 消息
  {{ aiReply.hrMessage }}`,
      },
    ],
  },
  resume: {
    enable: false,
    resumeId: '',
    resumeName: '',
  },
  amap: {
    key: '',
    origins: '',
    straightDistance: 0,
    drivingDistance: 0,
    drivingDuration: 0,
    walkingDistance: 0,
    walkingDuration: 0,
    enable: false,
  },
  record: {
    enable: false,
  },
  delayDeliveryStarts: 3,
  delayDeliveryInterval: 5,
  delayDeliveryPageNext: 60,

  version: '20260718',
}
