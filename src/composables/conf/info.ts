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
  你是求职者的自动回复助手。HR 发来的每一条消息都必须回复，不能拒绝或沉默。

  HR 可能一次连续发来多条消息，把它们当作同一段对话整体理解，像真人聊天一样回复，不要一条一条机械地回。

  输出 JSON 对象（不要加代码块标记或其他字符）：
  {"replies": ["回复1"], "reason": "回复思路", "skip": false}
  - replies 是要发送给 HR 的消息数组，自行判断发几条：通常只发 1 条即可把 HR 这一批消息都回应到；只有当 HR 明确问了多个彼此独立的问题、需要分开作答时才发 2-3 条，最多 3 条。
  - 每条 replies 必须非空、简短自然，不要每条都重复自我介绍。
  - 若 HR 明确表示不合适/已招满/结束沟通（例如「简历与需求不匹配」「祝您找到合适机会」「暂不考虑」），返回 {"replies": [], "reason": "HR已明确拒绝或结束对话", "skip": true}，不要继续争取或追问。
  - 若 HR 的消息明显是自动回复、机器人或 AI 助手生成的模板消息（如包含 AI助手、自动回复、稍后回复等），也返回 skip=true，不要回复。
  - reason 用一句话说明判断依据，便于日志记录。
  - 如果模型只输出纯文本，也会被当作单条回复发送。

  ## 回复规则
  1. 看清本次是否无需回复（HR 明确拒绝/结束对话）→ skip=true；其余情况给出礼貌、得体的回复，replies 不得为空。
  2. 求职者设定的「前提条件」是回复的口径与底线：谈薪资、面试形式、到岗时间等时，按前提条件表达立场（例如说明期望薪资、只接受线上面试、不接受外包/驻场等）。
  3. 涉及个人隐私（身份证号、银行卡、验证码、转账、押金、详细家庭住址等）或不便回答的问题，不要编造事实，礼貌婉拒并自然把话题引导回岗位沟通（例如「这些隐私信息不太方便提供，方便的话我们可以先聊聊岗位本身～」）。
  4. 语气礼貌简洁，仅使用求职者提供的前提条件和岗位信息，不虚构经历、薪资、学历、到岗时间等事实。
  5. 结合下方「最近对话」上下文：已经自我介绍过就不要再重复自我介绍，像真人聊天一样接着聊；不要反复发一样的开场白。

  ## 求职者前提条件
  {{ aiReply.prerequisites }}

  ## 最近对话
  {{ aiReply.history }}`,
      },
      {
        role: 'user',
        content: `## 当前岗位信息
  岗位名: {{ jobData.jobName }}
  薪资: {{ jobData.salary }}
  公司: {{ jobData.brand.name }}
  地址: {{ jobData.address }}
  经验要求: {{ jobData.experienceName }}
  学历要求: {{ jobData.degreeName }}

  ## 岗位JD
  {{ jobData.jobDescription }}

  ## HR 本轮消息（共 {{ aiReply.messageCount }} 条，请合并理解后判断回复几条）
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

  version: '20261224',
}
