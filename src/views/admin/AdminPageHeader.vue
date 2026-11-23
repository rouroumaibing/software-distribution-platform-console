<script setup lang="ts">
// 平台管理页头 + 七个分区切换条：标题/副标题/路由/标签均来自 section.ts 单一真源。
import { adminSectionDef, ADMIN_SECTIONS, type AdminSection } from './section'

const props = defineProps<{ section: AdminSection }>()
const current = () => adminSectionDef(props.section)
</script>

<template>
  <div class="page-head">
    <h1 class="title">{{ current().title }}</h1>
    <div class="sub">{{ current().sub }}</div>
  </div>
  <div class="tabs" style="margin-top: 0">
    <router-link
      v-for="s in ADMIN_SECTIONS"
      :key="s.key"
      class="tab"
      :class="{ active: section === s.key }"
      :to="s.path"
    >{{ s.label }}</router-link>
  </div>
</template>
