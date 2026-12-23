<script setup lang="ts">
// 平台管理面入口（ACCESS-CONTROL §6，L1：admin）。
// 守卫已在 router.beforeEach 施加（非 admin → /forbidden）。本页只做平台级
// 入口聚合：展示当前平台角色并链接到既有管理子页（权限/接入/凭据/审计/设置/审批）。
import { useAuthStore } from '@/stores/auth'
import { adminSectionDef, type AdminSection } from '@/views/admin/section'

const auth = useAuthStore()

// 入口卡片从 ADMIN_SECTIONS 派生（页面名与左栏 / 页头同源）；这里只决定卡片顺序与
// 比页头副标题更短的一句说明。
const CARD_DESC: Record<AdminSection, string> = {
  permissions: '用户 / 用户组 / 组织与平台角色绑定',
  auth: '登录模式与身份提供商',
  'permission-approvals': '权限申请待审与历史',
  targets: '目标集群 / 主机 / 凭据 / 集群权限',
  credentials: '平台级凭据存储',
  'cluster-permissions': '集群角色绑定与 kubeconfig 管理',
  audit: '平台操作审计',
  settings: '平台全局配置',
}
const CARD_ORDER: AdminSection[] = [
  'permissions', 'auth', 'permission-approvals', 'targets',
  'credentials', 'cluster-permissions', 'audit', 'settings',
]
const sections = CARD_ORDER.map((key) => ({ ...adminSectionDef(key), desc: CARD_DESC[key] }))
</script>

<template>
  <section class="page">
    <header class="head">
      <h1>平台管理台</h1>
      <p class="muted">
        当前平台角色：<b>{{ auth.roles.join('、') || '—' }}</b>
      </p>
    </header>
    <div class="cards">
      <router-link v-for="s in sections" :key="s.path" :to="s.path" class="card">
        <span class="ct">{{ s.title }}</span>
        <span class="cd">{{ s.desc }}</span>
      </router-link>
    </div>
  </section>
</template>

<style scoped>
.page { display: flex; flex-direction: column; gap: 20px; }
.head h1 { font-size: 22px; margin: 0 0 6px; color: var(--text); }
.muted { color: var(--text-sub); font-size: 13px; margin: 0; }
.muted code { font-family: var(--mono); background: var(--surface-3); padding: 1px 6px; border-radius: 5px; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 14px; }
.card {
  display: flex; flex-direction: column; gap: 6px; padding: 16px;
  border: 1px solid var(--hairline); border-radius: 12px; text-decoration: none;
  background: var(--surface); color: var(--text); transition: border-color 0.13s, background 0.13s;
}
.card:hover { border-color: var(--accent); background: var(--accent-soft); }
.ct { font-size: 15px; font-weight: 600; }
.cd { font-size: 12.5px; color: var(--text-sub); line-height: 1.5; }
</style>
