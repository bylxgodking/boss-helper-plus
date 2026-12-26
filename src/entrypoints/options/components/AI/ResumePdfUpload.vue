<script lang="ts" setup>
import { computed, ref } from 'vue'

import { useHelper } from '@/composables/useHelper'
import { RESUME_MAX_CHARS } from '@/utils/ai'
import { logger } from '@/utils/logger'
import { extractPdfText } from '@/utils/pdf'

const props = defineProps<{
  model?: string
}>()

const fileName = defineModel<string>('fileName', { default: '' })
const text = defineModel<string>('text', { default: '' })
const summary = defineModel<string>('summary', { default: '' })

const RESUME_PARSE_SYSTEM_PROMPT = `你是简历解析助手。请从 PDF 提取的简历原文中整理出用于「岗位匹配」的简历摘要。

要求：
1. 输出简洁中文纯文本，不要 Markdown 代码块，不要输出 JSON。
2. 尽量包含以下小节（没有的项可省略）：
   - 求职意向 / 目标岗位
   - 教育背景（学校、专业、学历、时间）
   - 工作 / 实习经历（公司、岗位、时间、核心职责与成果）
   - 项目经历（项目名、角色、技术栈、成果）
   - 核心技能
   - 优势亮点
3. 只保留简历中出现的事实，禁止编造或夸大；优先保留与求职方向相关的内容。
4. 总长度控制在 800 字以内。`

const RESUME_PARSE_USER_PROMPT = `以下是简历原文：
{{ aiFiltering.resume }}`

const toast = useToast()
const helper = useHelper()
const fileInput = ref<HTMLInputElement>()
const extracting = ref(false)
const parsing = ref(false)
const pageCount = ref(0)

const hasResume = computed(() =>
  Boolean(text.value.trim() || summary.value.trim() || fileName.value),
)
const charCount = computed(() => text.value.trim().length)

function pickFile() {
  fileInput.value?.click()
}

async function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
    toast.add({ title: '仅支持 PDF 格式的简历', color: 'warning' })
    return
  }
  if (file.size > 20 * 1024 * 1024) {
    toast.add({ title: 'PDF 文件超过 20MB，请压缩后再上传', color: 'warning' })
    return
  }
  extracting.value = true
  try {
    const result = await extractPdfText(file)
    if (!result.text) {
      toast.add({
        title: '未从 PDF 提取到文字，可能是扫描件/图片型简历，请改用文字版 PDF 或手动填写简历摘要',
        color: 'warning',
        timeout: 6000,
      })
      return
    }
    fileName.value = file.name
    text.value = result.text
    summary.value = ''
    pageCount.value = result.pages
    toast.add({
      title: `已提取 ${result.pages} 页简历文字（${result.text.length} 字），接下来可点击「AI 解析简历」`,
      color: 'success',
    })
  } catch (err) {
    logger.error('PDF简历解析失败', err)
    toast.add({ title: `PDF 解析失败: ${errorHandle(err)}`, color: 'error' })
  } finally {
    extracting.value = false
  }
}

async function parseWithAI() {
  const source = text.value.trim()
  if (!source) {
    toast.add({ title: '请先上传 PDF 简历', color: 'warning' })
    return
  }
  if (!props.model) {
    toast.add({ title: '请先在上方选择模型，再解析简历', color: 'warning' })
    return
  }
  parsing.value = true
  try {
    const created = helper.chatModel.createAgent(
      {
        prompt: [
          { role: 'system', content: RESUME_PARSE_SYSTEM_PROMPT },
          { role: 'user', content: RESUME_PARSE_USER_PROMPT },
        ],
        model: props.model,
        enable: true,
      },
      'filtering',
      { json: false },
    )
    if (!created) {
      throw new Error('AI模型未配置，请先在提供商管理中创建并保存模型')
    }
    const stream = await helper.chatModel.chat(
      'filtering',
      {
        jobData: { key: 'resume-parse', jobName: '简历解析', brand: {}, boss: {} },
        rawData: null,
        state: {},
        aiFiltering: { resume: source.slice(0, RESUME_MAX_CHARS) },
      } as any,
      { disableMessages: true },
    )
    const result = (await stream.text).trim()
    if (!result) {
      throw new Error('AI 未返回解析内容，请检查模型配置或提供商响应')
    }
    summary.value = result
    toast.add({ title: '简历解析完成，可继续手动修改摘要', color: 'success' })
  } catch (err) {
    logger.error('简历AI解析失败', err)
    toast.add({ title: `简历解析失败: ${errorHandle(err)}`, color: 'error' })
  } finally {
    parsing.value = false
  }
}

function clearResume() {
  fileName.value = ''
  text.value = ''
  summary.value = ''
  pageCount.value = 0
}
</script>

<template>
  <div class="flex flex-col gap-3 rounded-lg border border-default p-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="min-w-0">
        <p class="text-sm font-medium">简历匹配（PDF）</p>
        <p class="text-xs text-muted">
          上传文字版 PDF 简历后由 AI 解析摘要；筛选岗位时 AI
          会结合简历判断是否匹配，不匹配直接跳过，匹配才打招呼（不会向 HR 发送附件简历）
        </p>
      </div>
      <div class="flex flex-wrap gap-2">
        <input
          ref="fileInput"
          type="file"
          accept="application/pdf,.pdf"
          class="hidden"
          @change="onFileChange"
        />
        <UButton
          icon="i-lucide-upload"
          color="primary"
          variant="soft"
          size="xs"
          :loading="extracting"
          @click="pickFile"
        >
          {{ hasResume ? '重新上传 PDF' : '上传 PDF 简历' }}
        </UButton>
        <UButton
          icon="i-lucide-sparkles"
          color="info"
          variant="soft"
          size="xs"
          :loading="parsing"
          :disabled="!text.trim() || extracting"
          @click="parseWithAI"
        >
          AI 解析简历
        </UButton>
        <UButton
          v-if="hasResume"
          icon="i-lucide-trash-2"
          color="error"
          variant="ghost"
          size="xs"
          :disabled="extracting || parsing"
          @click="clearResume"
        >
          清除
        </UButton>
      </div>
    </div>

    <p v-if="fileName" class="text-xs text-muted break-all">
      已上传：{{ fileName }}
      <span v-if="pageCount">（{{ pageCount }} 页）</span>
      <span v-if="charCount">· 提取 {{ charCount }} 字</span>
      <span v-if="summary.trim()">· 已生成解析摘要（匹配时优先使用）</span>
      <span v-else-if="text.trim()">· 尚未 AI 解析（匹配时使用原文）</span>
    </p>

    <UFormField
      v-if="text.trim() || summary.trim()"
      label="简历摘要（用于岗位匹配，可手动修改）"
      help="点击「AI 解析简历」自动生成，也可以直接粘贴/编辑；为空时使用下方 PDF 原文"
    >
      <UTextarea
        v-model="summary"
        :rows="5"
        autoresize
        :maxrows="14"
        placeholder="点击「AI 解析简历」生成，或手动填写：求职意向、技能、工作/项目经历、教育背景、优势等"
        class="w-full"
      />
    </UFormField>

    <details v-if="text.trim()" class="text-xs">
      <summary class="cursor-pointer text-muted select-none">查看 / 编辑 PDF 原文</summary>
      <UTextarea v-model="text" :rows="6" autoresize :maxrows="16" class="mt-2 w-full" />
    </details>
  </div>
</template>
