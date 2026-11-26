<script setup lang="ts">
// 平台管理页头：标题/副标题取自 section.ts 单一真源。
// 管理域切换由左栏承担，页内不再枚举导航项。
import { adminSectionDef, type AdminSection } from './section'

const props = defineProps<{ section: AdminSection }>()
const current = () => adminSectionDef(props.section)
</script>

<template>
  <div class="page-head">
    <h1 class="title">{{ current().title }}</h1>
    <div class="sub">{{ current().sub }}</div>
  </div>
</template>
