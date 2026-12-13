<script setup lang="ts">
// 用户与平台权限域（ui-05 §7.16）：3 Tab 用户 / 用户组 / 角色与绑定。
// 权限审批、审计日志、认证设置均为左栏独立一级页，不在本页重复承载。
// hub 不存用户表（ACCOUNT-PERMISSION-MODEL §2.2），目录与授权候选来自 Keycloak 代理。
import { ref } from 'vue'
import AdminDirectoryView from './AdminDirectoryView.vue'
import AdminRolesView from './AdminRolesView.vue'
import AdminBindingsView from './AdminBindingsView.vue'

type TabKey = 'users' | 'groups' | 'roles'
const tab = ref<TabKey>('users')
const TABS: { key: TabKey; label: string }[] = [
  { key: 'users', label: '用户' },
  { key: 'groups', label: '用户组' },
  { key: 'roles', label: '角色与绑定' },
]
</script>

<template>
  <div>
    <div class="tabs">
      <div
        v-for="t in TABS"
        :key="t.key"
        class="tab"
        :class="{ active: tab === t.key }"
        @click="tab = t.key"
      >{{ t.label }}</div>
    </div>
    <AdminDirectoryView v-if="tab === 'users'" section="users" />
    <AdminDirectoryView v-else-if="tab === 'groups'" section="groups" />
    <template v-else>
      <AdminBindingsView />
      <!-- 角色定义是低频查看/维护内容：放页面最底部、默认折叠（原生 details 无 open）。 -->
      <details class="roles-fold">
        <summary>角色定义（平台角色 / 组件角色）</summary>
        <AdminRolesView />
      </details>
    </template>
  </div>
</template>

<style scoped>
.roles-fold {
  margin-top: 22px;
  border-top: 1px solid var(--hairline);
  padding-top: 14px;
}
.roles-fold > summary {
  cursor: pointer;
  list-style: none;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 15px;
  font-weight: 600;
  color: var(--ink);
}
.roles-fold > summary::-webkit-details-marker { display: none; }
.roles-fold > summary::before { content: '▸'; color: var(--sub); }
.roles-fold[open] > summary::before { content: '▾'; }
</style>
