<script setup lang="ts">
// 全局 toast 的唯一渲染出口；由 App.vue 显式挂载，样式来自 styles/tokens.css。
import { toasts } from '@/utils/toast'
</script>

<template>
  <div class="toast-host">
    <div v-for="t in toasts" :key="t.id" class="toast" :class="{ error: t.kind === 'error' }">
      {{ t.text }}
    </div>
  </div>
</template>
