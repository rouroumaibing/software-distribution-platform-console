<script setup lang="ts">
// 用户与平台权限域：目录 / 角色 / 绑定三块各自维护状态，组合在同一路由下。
// hub 不存用户表（ACCOUNT-PERMISSION-MODEL §2.2），目录与授权候选来自 Keycloak 代理。
import AdminDirectoryView from './AdminDirectoryView.vue'
import AdminRolesView from './AdminRolesView.vue'
import AdminBindingsView from './AdminBindingsView.vue'
</script>

<template>
  <div>
    <AdminDirectoryView />
    <AdminRolesView />
    <AdminBindingsView />
  </div>
</template>
