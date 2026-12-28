<script lang="ts" setup>
import { onMounted, ref } from 'vue'

import { useConf } from '@/composables/conf'
import { counter } from '@/message'

interface ResumeItem {
  resumeId: string
  showName: string
  fileName: string
  resumeSize: number
  suffixName: string
  cvId?: string
}

const conf = useConf()
const toast = useToast()
const resumes = ref<ResumeItem[]>([])
const loading = ref(false)

function formatSize(bytes: number): string {
  if (!bytes) return ''
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)}MB`
    : `${Math.round(bytes / 1024)}KB`
}

async function refresh() {
  loading.value = true
  try {
    resumes.value = await counter.getBossResumeList()
    // 已选简历不在最新列表里时清空，避免发送失效 resumeId
    if (
      conf.formData.resume.resumeId &&
      !resumes.value.some((r) => r.resumeId === conf.formData.resume.resumeId)
    ) {
      conf.formData.resume.resumeId = ''
      conf.formData.resume.resumeName = ''
    }
    if (!resumes.value.length) {
      toast.add({ title: '未获取到附件简历，请先在 BOSS 网页端上传附件简历', color: 'warning' })
    }
  } catch (e) {
    toast.add({ title: String(e), color: 'error' })
  } finally {
    loading.value = false
  }
}

function select(resumeId: string) {
  const found = resumes.value.find((r) => r.resumeId === resumeId)
  conf.formData.resume.resumeId = resumeId
  conf.formData.resume.resumeName = found?.showName ?? ''
}

onMounted(() => {
  void refresh()
})
</script>

<template>
  <div class="flex flex-col gap-3 w-full">
    <div class="flex items-center gap-2 flex-wrap">
      <UCheckbox v-model="conf.formData.autoAcceptCards.enable" label="自动同意 BOSS 系统卡片" />
      <UCheckbox v-model="conf.formData.resume.enable" label="启用自动发送简历" />
      <UButton
        label="刷新简历列表"
        icon="i-lucide-refresh-cw"
        color="neutral"
        variant="outline"
        size="xs"
        :loading="loading"
        @click="refresh"
      />
    </div>
    <p class="text-xs text-muted">
      「自动同意 BOSS
      系统卡片」开启后，收到请求简历、交换联系方式、交换微信、接受工作地点卡片时直接同意，
      无需大模型判断；请求简历卡片会发送下方选中的附件简历（未选则自动用第一份）。
    </p>
    <div v-if="resumes.length" class="flex flex-col gap-2">
      <UButton
        v-for="item in resumes"
        :key="item.resumeId"
        :color="conf.formData.resume.resumeId === item.resumeId ? 'primary' : 'neutral'"
        :variant="conf.formData.resume.resumeId === item.resumeId ? 'soft' : 'outline'"
        block
        @click="select(item.resumeId)"
      >
        <span class="truncate">{{ item.showName }}</span>
        <span class="text-xs text-muted ml-auto">
          {{ formatSize(item.resumeSize) }}{{ item.suffixName ? ` · ${item.suffixName}` : '' }}
        </span>
      </UButton>
    </div>
    <p v-else class="text-xs text-muted">
      点击「刷新简历列表」读取 BOSS 附件简历，选中一份后，HR 索要简历时会自动发送。
    </p>
  </div>
</template>
