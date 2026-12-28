<script setup lang="ts">
// 应用外壳：router-view + 全局 toast / confirm。
import ToastHost from '@/components/ToastHost.vue'
import ConfirmHost from '@/components/ConfirmHost.vue'
</script>

<template>
  <router-view />
  <ToastHost />
  <ConfirmHost />
</template>
