<script setup lang="ts">
// 用户与平台权限域（ui-05 §7.16）：5 Tab 用户 / 用户组 / 组织管理 / 角色绑定 / 角色管理。
// 权限审批、审计日志、认证设置均为左栏独立一级页，不在本页重复承载。
// hub 不存用户表（ACCOUNT-PERMISSION-MODEL §2.2），目录与授权候选来自 Keycloak 代理。
import { ref } from 'vue'
import AdminDirectoryView from './AdminDirectoryView.vue'
import AdminRolesView from './AdminRolesView.vue'
import AdminBindingsView from './AdminBindingsView.vue'
import AdminOrgsView from './AdminOrgsView.vue'

type TabKey = 'users' | 'groups' | 'orgs' | 'bindings' | 'roles'
const tab = ref<TabKey>('users')
const TABS: { key: TabKey; label: string }[] = [
  { key: 'users', label: '用户' },
  { key: 'groups', label: '用户组' },
  { key: 'orgs', label: '组织管理' },
  { key: 'bindings', label: '角色绑定' },
  { key: 'roles', label: '角色管理' },
]
</script>

<template>
  <div>
    <div class="tabs">
      <div role="button" tabindex="0"
        v-for="t in TABS"
        :key="t.key"
        class="tab"
        :class="{ active: tab === t.key }"
        @click="tab = t.key" @keydown.enter="tab = t.key"
      >{{ t.label }}</div>
    </div>
    <AdminDirectoryView v-if="tab === 'users'" section="users" />
    <AdminDirectoryView v-else-if="tab === 'groups'" section="groups" />
    <AdminOrgsView v-else-if="tab === 'orgs'" />
    <AdminBindingsView v-else-if="tab === 'bindings'" />
    <AdminRolesView v-else />
  </div>
</template>
