<script setup lang="ts">
// 平台管理薄壳：按 props.section 选中一个管理域视图，页头/切换条由 AdminPageHeader 统一提供。
// 各域自行 onMounted 取数与维护状态，路由侧 L1 守卫（/admin/* 需 platform-admin）保持不变。
import type { AdminSection } from './admin/section'
import AdminPageHeader from './admin/AdminPageHeader.vue'
import AdminPermissionsView from './admin/AdminPermissionsView.vue'
import AdminPermissionApprovalsView from './admin/AdminPermissionApprovalsView.vue'
import AdminTargetsView from './admin/AdminTargetsView.vue'
import AdminCredentialsView from './admin/AdminCredentialsView.vue'
import AdminAuditView from './admin/AdminAuditView.vue'
import AdminSettingsView from './admin/AdminSettingsView.vue'
import AdminUpgradeApprovalsView from './admin/AdminUpgradeApprovalsView.vue'
import AdminAuthView from './admin/AdminAuthView.vue'

const props = defineProps<{ section: AdminSection }>()
</script>

<template>
  <div>
    <AdminPageHeader :section="props.section" />
    <AdminPermissionsView v-if="section === 'permissions'" />
    <AdminPermissionApprovalsView v-else-if="section === 'permission-approvals'" />
    <AdminTargetsView v-else-if="section === 'targets'" />
    <AdminCredentialsView v-else-if="section === 'credentials'" />
    <AdminAuditView v-else-if="section === 'audit'" />
    <AdminSettingsView v-else-if="section === 'settings'" />
    <AdminUpgradeApprovalsView v-else-if="section === 'upgrade-approvals'" />
    <AdminAuthView v-else-if="section === 'auth'" />
  </div>
</template>

<style src="./admin/admin-form.css"></style>
