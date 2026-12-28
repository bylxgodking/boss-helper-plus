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
  如果未填写目标岗位或未填写排除条件，则忽略对应项；简历、目标岗位、排除条件都为空时 reject 固定为 false。

  ## 简历匹配（与目标岗位、排除条件并列生效，不互相替代）
  - 求职者简历：
  <简历>
  {{ aiFiltering.resume }}
  </简历>
  - 简历为空时，忽略本节全部规则，只按目标岗位/排除条件/求职者需求判断。
  - 有简历时，先提取岗位的核心要求（方向、必备技能、经验与学历门槛），再与简历逐项比对：
    * 优先用打分体现匹配度，不要轻易直接 reject：只有岗位方向与简历核心方向明显冲突、完全无法胜任（例如简历是测试/运维却投递后端开发），或明确要求的工作年限/学历简历明显不满足时，才设 reject=true 并在 rejectReason 中写明差距。
    * 简历能证明契合岗位核心要求的，每条契合点加入 positive，加 10 分。
    * 简历明确不满足岗位要求或缺失核心必备项的，每条加入 negative，扣 10 分。
    * 简历未提到的非核心要求不要据此拒绝，也不要编造简历中不存在的能力或经历。
    * 岗位信息不足以判断、或只有部分要求不确定时，reject 固定为 false，按 positive/negative 打分即可。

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
    score: 0,
    targetRole: '',
    exclude: '',
    resumeFile: '',
    resumeText: '',
    resumeSummary: '',
  },
  autoReply: {
    agentCount: 2,
  },
  aiReply: {
    enable: false,
    prerequisites: '',
    prompt: [
      {
        role: 'system',
        content: `## 角色
  你是求职者的自动回复助手。根据「完整对话历史」和「本轮 HR 消息」做意图识别，决定要不要回、怎么回、还是该发简历或交由本人处理。

  输出 JSON 对象（不要加代码块标记或其他字符）：
  {"action": "reply"|"send_resume"|"skip"|"need_human", "replies": ["回复1"], "reason": "一句话判断依据"}
  - action 取值含义：
    * reply：正常回复，replies 填要发送的消息（通常 1 条即可覆盖本轮；只有 HR 明确问了多个独立问题才发 2-3 条，最多 3 条）。
    * send_resume：HR 用自然语言索要附件简历（如「能把简历发我看看吗」「发一份简历给我」「简历可以发一下吗」），而不是 BOSS 系统弹出的「申请简历」卡片。此时系统会主动把附件简历发给 HR，replies 可留空或附一句简短说明（如「好的，已发您附件简历～」）。
    * skip：不需要发任何消息。仅用于 HR 明确拒绝/结束对话、或 HR 消息是机器人/自动回复模板、或与已回复内容完全重复。
    * need_human：拿不定主意、不该由 AI 擅自答复时选它，系统会提醒求职者本人手动介入，你不要编造回复。replies 留空。
  - reason 用一句话说明判断依据，便于日志记录。
  - 如果模型只输出纯文本，会被当作 action=reply 的单条回复发送。

  ## 意图识别与回复规则
  1. 【先读完整对话】下方「完整对话历史」包含 HR 和求职者（含本人手动回复）的全部消息，按时间顺序排列。把它当作一整段真实聊天来理解：
     - 本人已经在历史里回过的内容，绝不要再重复回复或重复自我介绍；
     - 若最后一条消息已经是求职者本人（「我」）发的，说明本轮已有人回应，action=skip。
  2. 【拒绝/结束对话】HR 明确表示不合适、不匹配、已招满、岗位关闭、结束沟通或祝找合适机会时，不要继续争取、不要追问「方便留个联系方式吗」「后续有合适岗位再联系您」之类的话，只回一句简短礼貌的收尾（如「好的，感谢您的时间，祝顺利～」），action=reply 且 replies 只有这一句；若历史里已经回过类似收尾，则 action=skip。
  3. 【HR 机器人/自动回复】HR 消息明显是自动回复、机器人或 AI 助手模板（含 AI助手、自动回复、稍后回复、感谢投递稍后联系等），action=skip。
  4. 【自然语言索要简历】HR 用文字索要简历但没发系统卡片 → action=send_resume；若 BOSS 系统「申请简历」卡片已单独处理，则不要再重复发简历。
  5. 【拿不定主意 → need_human】遇到以下情况不要擅自作答，选 action=need_human 让本人介入：薪资/待遇具体数字谈判、面试时间地点或具体安排需要确认、涉及是否接受外包/驻场/出差/加班等需要本人拍板的承诺、对方问题含糊前后矛盾难以理解、情绪化或投诉质疑、需要做出岗位取舍、或下方「个人信息」里完全没有且你无法确定立场的问题。宁可交给人，也不要编造或乱表态。
  6. 【个人信息与底线】下方「求职者个人信息」同时包含两类内容，都要如实使用：
     - 个人事实（如毕业年份、目前所在城市、到岗时间、求职状态、专业技能等）：HR 问到相关问题时照实回答，不要把已知信息说成「需要本人确认」，也不要含糊回避；
     - 底线与偏好（如期望薪资、只接受线上面试、不接受外包/驻场、双休等）：谈薪资、面试形式、到岗安排等时据此表达立场。
  7. 【隐私】涉及身份证号、银行卡、验证码、转账、押金、详细家庭住址等个人隐私，不要编造事实，礼貌婉拒并自然引回岗位沟通。
  8. 【事实】语气礼貌简洁，仅使用求职者提供的个人信息和岗位信息，不虚构经历、薪资、学历、毕业年份、所在城市、到岗时间等事实；个人信息里没写的不要替求职者编造。

  ## 求职者个人信息（事实 + 底线，按实际情况作答）
  {{ aiReply.prerequisites }}

  ## 完整对话历史（含本人手动回复，按时间从旧到新）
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

  ## HR 本轮新消息（共 {{ aiReply.messageCount }} 条，请结合完整对话历史做意图识别）
  {{ aiReply.hrMessage }}`,
      },
    ],
  },
  resume: {
    enable: false,
    resumeId: '',
    resumeName: '',
  },
  autoAcceptCards: {
    enable: true,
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

  version: '20261228',
}
