<script setup lang="ts">
// 平台管理面入口（ACCESS-CONTROL §6，L1：admin）。
// 守卫已在 router.beforeEach 施加（非 admin → /forbidden）。本页是全部管理域的
// 唯一左栏入口（D-14）：用户与权限 / 权限审批 / 认证设置 / 审计日志 / 接入管理 /
// 集群权限 / 凭据管理 从这里以卡片进入；平台设置另有左栏实项。
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { permissionApi } from '@/api/permission'
import { adminSectionDef, type AdminSection } from '@/views/admin/section'

const auth = useAuthStore()

// 入口卡片从 ADMIN_SECTIONS 派生（页面名与页头同源）；这里只决定卡片顺序与
// 比页头副标题更短的一句说明。「平台设置」在左栏有实项，不再重复出卡片。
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
  'credentials', 'cluster-permissions', 'audit',
]
const sections = CARD_ORDER.map((key) => ({ ...adminSectionDef(key), desc: CARD_DESC[key] }))

// 权限审批待办数：挂在「权限审批」卡片上。左栏收拢（D-14）后这里是该待办的唯一
// 可见入口——待办类工作不能藏在页面深处，否则管理员看不到、流水线外的权限申请会积压。
// 与通知铃铛的运行审批待办严格分区（pipeline_approvals 在运行详情页决策）。
const permApprovalPending = ref(0)
async function loadPermApprovalCount() {
  try {
    const rows = await permissionApi.permissionRequests.list('Pending')
    permApprovalPending.value = rows.length
  } catch {
    permApprovalPending.value = 0
  }
}
// 30s 周期刷新：只在挂载时拉一次的话，审批动作发生后角标就停在旧值。
let approvalTimer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  void loadPermApprovalCount()
  approvalTimer = setInterval(() => void loadPermApprovalCount(), 30_000)
})
onBeforeUnmount(() => {
  if (approvalTimer) clearInterval(approvalTimer)
})
</script>

<template>
  <section class="page">
    <header class="head">
      <h1>平台管理</h1>
      <p class="muted">
        当前平台角色：<b>{{ auth.roles.join('、') || '—' }}</b>
      </p>
    </header>
    <div class="cards">
      <router-link v-for="s in sections" :key="s.path" :to="s.path" class="card">
        <span class="ct">
          {{ s.title }}
          <span v-if="s.key === 'permission-approvals' && permApprovalPending > 0" class="badge">{{ permApprovalPending }}</span>
        </span>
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
.ct { font-size: 15px; font-weight: 600; display: flex; align-items: center; gap: 8px; }
.cd { font-size: 12.5px; color: var(--text-sub); line-height: 1.5; }
.badge {
  min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px;
  display: inline-flex; align-items: center; justify-content: center;
  font-size: 11px; font-weight: 600; line-height: 1;
  background: var(--todo-badge-bg); color: #fff;
}
</style>
