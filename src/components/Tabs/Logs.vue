<script lang="tsx" setup>
import { DevLoggerUI } from 'devlog-ui'

import AutoReplyLogs from './AutoReplyLogs.vue'

const logsRef = useTemplateRef('logsRef')
onMounted(() => {
  if (logsRef.value) {
    DevLoggerUI.init({ body: logsRef.value })
  }
})
</script>

<template>
  <div>
    <AutoReplyLogs />
    <div ref="logsRef"></div>
  </div>
</template>
