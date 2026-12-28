<script lang="ts" setup>
import { computed, ref } from 'vue'

import { useConf } from '@/composables/conf'
import { useHelper } from '@/composables/useHelper'

import LLMPromptEdit from './AI/LLMPromptEdit.vue'

const conf = useConf()
const helper = useHelper()
const active = ref('aiGreeting')
const greetingEditor = ref<InstanceType<typeof LLMPromptEdit> | null>(null)
const filteringEditor = ref<InstanceType<typeof LLMPromptEdit> | null>(null)
const replyEditor = ref<InstanceType<typeof LLMPromptEdit> | null>(null)
const isDirty = computed(() =>
  Boolean(
    greetingEditor.value?.isDirty || filteringEditor.value?.isDirty || replyEditor.value?.isDirty,
  ),
)

async function save(options?: { silent?: boolean }): Promise<boolean> {
  for (const editor of [greetingEditor.value, filteringEditor.value, replyEditor.value]) {
    if (editor?.isDirty && !(await editor.save(options))) return false
  }
  return true
}

defineExpose({ save, isDirty })
const running = computed(() => helper.workflow?.status.value === 'running')
const items = [
  { label: '招呼语', value: 'aiGreeting', slot: 'greeting' as const },
  { label: '筛选', value: 'aiFiltering', slot: 'filtering' as const },
  { label: '自动回复 HR', value: 'aiReply', slot: 'reply' as const },
]

async function toggle(data: 'aiGreeting' | 'aiFiltering' | 'aiReply', enabled: boolean) {
  conf.formData[data].enable = enabled
}
</script>

<template>
  <div
    class="flex min-w-0 flex-col gap-4"
    data-help="AI 配置, 使用AI招呼语之前推荐禁用boss自带招呼语"
  >
    <p class="text-sm text-muted">
      先在提供商管理中配置模型，再分别设置招呼语、岗位筛选和自动回复 HR。 提示词支持变量渲染，详见
      <ULink
        to="https://github.com/bylxgodking/boss-helper-plus/blob/main/TEMPLATE_VARIABLES.md"
        target="_blank"
      >
        模板变量表 </ULink
      >。
    </p>
    <UTabs v-model="active" :items="items" :unmount-on-hide="false" class="w-full">
      <template #greeting>
        <div class="flex flex-col gap-4 pt-4">
          <USwitch
            :model-value="conf.formData.aiGreeting.enable"
            :disabled="running"
            label="启用 AI 招呼语"
            @update:model-value="toggle('aiGreeting', $event)"
          />
          <LLMPromptEdit ref="greetingEditor" data="aiGreeting" />
        </div>
      </template>
      <template #filtering>
        <div class="flex flex-col gap-4 pt-4">
          <USwitch
            :model-value="conf.formData.aiFiltering.enable"
            :disabled="running"
            label="启用 AI 岗位筛选"
            @update:model-value="toggle('aiFiltering', $event)"
          />
          <LLMPromptEdit ref="filteringEditor" data="aiFiltering" />
        </div>
      </template>
      <template #reply>
        <div class="flex flex-col gap-4 pt-4">
          <USwitch
            :model-value="conf.formData.aiReply.enable"
            label="启用 AI 自动回复 HR"
            @update:model-value="toggle('aiReply', $event)"
          />
          <p class="text-xs text-muted">
            HR
            发来的每条消息都会自动回复，支持多轮；在「个人信息与底线」里写明你的实际情况（毕业年份、所在城市、到岗时间等）和底线，AI
            会照实作答，按消息 ID 幂等处理。简历只在 HR
            索要时发送，请先在「简历投递配置」中选择要发送的简历。
          </p>
          <UFormField
            label="并行回复 Agent 数量"
            help="多个 Agent 同时回复不同 HR 以加快速度；也可在右下角「Agent 看板」直接增减，改后即时生效。"
          >
            <div class="flex items-center gap-2">
              <UInput
                v-model.number="conf.formData.autoReply.agentCount"
                type="number"
                min="1"
                max="8"
                class="w-24"
              />
              <span class="text-xs text-muted">1–8 个，默认 2</span>
            </div>
          </UFormField>
          <LLMPromptEdit ref="replyEditor" data="aiReply" />
        </div>
      </template>
    </UTabs>
  </div>
</template>
