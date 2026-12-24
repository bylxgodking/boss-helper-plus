<script lang="ts" setup>
import { computed, onMounted } from 'vue'

import {
  autoReplyLogs,
  clearAutoReplyLogs,
  loadAutoReplyLogs,
} from '@/entrypoints/boss/autoReplyLog'

const entries = computed(() => [...autoReplyLogs.value].reverse())

onMounted(() => {
  void loadAutoReplyLogs()
})
</script>

<template>
  <div class="bh-ar-tab">
    <div class="bh-ar-tab-head">
      <span>自动回复日志（最近 {{ entries.length }} 条，最多保留 200 条）</span>
      <button type="button" class="bh-ar-tab-clear" @click="clearAutoReplyLogs">清空</button>
    </div>
    <div v-if="!entries.length" class="bh-ar-tab-empty">暂无自动回复日志</div>
    <div v-else class="bh-ar-tab-list">
      <div v-for="e in entries" :key="e.id" class="bh-ar-tab-item" :class="`level-${e.level}`">
        <div class="bh-ar-tab-meta">{{ e.time }} · {{ e.action }}</div>
        <div class="bh-ar-tab-msg">{{ e.message }}</div>
        <div v-if="e.detail" class="bh-ar-tab-detail">{{ e.detail }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.bh-ar-tab {
  margin-bottom: 12px;
  border: 1px solid var(--ui-border, #e5e7eb);
  border-radius: 6px;
  overflow: hidden;
  font-size: 12px;
}
.bh-ar-tab-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 10px;
  font-weight: 600;
  background: var(--ui-bg-muted, #f3f4f6);
}
.bh-ar-tab-clear {
  border: 0;
  border-radius: 4px;
  padding: 2px 8px;
  cursor: pointer;
  background: var(--ui-bg-elevated, #e5e7eb);
}
.bh-ar-tab-empty {
  padding: 12px;
  text-align: center;
  opacity: 0.6;
}
.bh-ar-tab-list {
  max-height: 300px;
  overflow-y: auto;
  padding: 4px 10px;
}
.bh-ar-tab-item {
  padding: 4px 0;
  border-bottom: 1px solid var(--ui-border, #e5e7eb);
  word-break: break-all;
}
.bh-ar-tab-item:last-child {
  border-bottom: 0;
}
.bh-ar-tab-meta {
  opacity: 0.6;
  font-size: 11px;
}
.bh-ar-tab-msg {
  margin-top: 2px;
}
.bh-ar-tab-detail {
  margin-top: 2px;
  opacity: 0.65;
  font-size: 11px;
  white-space: pre-wrap;
}
.level-warn .bh-ar-tab-msg {
  color: #d97706;
}
.level-error .bh-ar-tab-msg {
  color: #dc2626;
}
</style>
