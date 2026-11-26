<script setup lang="ts">
// 权限审批一级页：hub /permission-requests 的待审 + 历史视图。
// 与运行审批（pipeline_approvals）严格分区；批准写 hub 绑定并带有效期。
import { onMounted, ref } from 'vue'
import { permissionApi, type PermissionRequest } from '@/api/permission'
import { showToast } from '@/utils/toast'

const pending = ref<PermissionRequest[]>([])
const decided = ref<PermissionRequest[]>([])
const loading = ref(false)

async function load() {
  loading.value = true
  try {
    const all = await permissionApi.permissionRequests.list()
    pending.value = all.filter((r) => r.status === 'Pending')
    decided.value = all.filter((r) => r.status !== 'Pending')
  } finally {
    loading.value = false
  }
}

async function approve(r: PermissionRequest) {
  if (!window.confirm(`批准 ${r.requester} 的 ${r.requestedRoleKind} 角色申请？`)) return
  try {
    await permissionApi.permissionRequests.approve(r.id)
    showToast('已批准，hub 已写入绑定', 'info')
    await load()
  } catch (e) {
    showToast(`批准失败：${e instanceof Error ? e.message : String(e)}`, 'error')
  }
}

async function reject(r: PermissionRequest) {
  const reason = window.prompt('驳回理由')
  if (!reason) return
  try {
    await permissionApi.permissionRequests.reject(r.id, reason)
    showToast('已驳回', 'info')
    await load()
  } catch (e) {
    showToast(`驳回失败：${e instanceof Error ? e.message : String(e)}`, 'error')
  }
}

const fmt = (s?: string) => (s ? new Date(s).toLocaleString('zh-CN', { hour12: false }) : '—')

onMounted(load)
</script>

<template>
  <div>
    <div class="toolbar" style="margin-top: 0">
      <span class="h2" style="margin: 0">待审批</span>
      <span class="muted">permission_requests · 批准后 hub 自动写绑定并带有效期</span>
      <div class="spacer"></div>
      <button class="btn btn-sm" @click="load">刷新</button>
    </div>
    <div class="card flush" style="margin-top: 14px">
      <div v-if="loading" class="loading">加载中…</div>
      <div v-else-if="pending.length === 0" class="empty">暂无待审申请</div>
      <table v-else class="table">
        <thead>
          <tr><th>申请人</th><th>申请角色</th><th>目标</th><th>理由</th><th>有效期</th><th>申请时间</th><th></th></tr>
        </thead>
        <tbody>
          <tr v-for="r in pending" :key="r.id">
            <td class="mono">{{ r.requester }}</td>
            <td><span class="chip mono">{{ r.requestedRoleKind }}</span> <span class="mono muted">{{ r.requestedRoleId.slice(0, 8) }}</span></td>
            <td class="mono">{{ r.requestedResourceType || 'platform' }}<span v-if="r.requestedResourceId"> / {{ r.requestedResourceId.slice(0, 8) }}</span></td>
            <td class="muted" style="white-space: normal">{{ r.reason }}</td>
            <td class="mono">{{ fmt(r.expiresAt) }}</td>
            <td class="mono muted">{{ fmt(r.createdAt) }}</td>
            <td style="text-align: right">
              <button class="link" @click="approve(r)">批准</button>
              <button class="link" style="color: var(--fail-fg)" @click="reject(r)">驳回</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="h2" style="margin-top: 18px">已处理</div>
    <div class="card flush">
      <div v-if="decided.length === 0" class="empty">暂无历史记录</div>
      <table v-else class="table">
        <thead>
          <tr><th>申请人</th><th>申请角色</th><th>目标</th><th>理由</th><th>申请时间</th><th>结论</th></tr>
        </thead>
        <tbody>
          <tr v-for="r in decided" :key="r.id">
            <td class="mono">{{ r.requester }}</td>
            <td class="mono">{{ r.requestedRoleKind }}</td>
            <td class="mono">{{ r.requestedResourceType || 'platform' }}</td>
            <td class="muted">{{ r.reason }}</td>
            <td class="mono muted">{{ fmt(r.createdAt) }}</td>
            <td>
              <span class="badge" :class="r.status === 'Approved' ? 'b-succ' : 'b-fail'">
                <span class="pt"></span>{{ r.status === 'Approved' ? '已批准' : '已驳回' }}
              </span>
              <span class="muted"> {{ fmt(r.decidedAt) }}</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="infobar" style="margin-top: 14px">
      <div class="infobar-h">审批是流程，决策是规则</div>
      <div class="infobar-b">本页处理权限申请（<span class="mono">permission_requests</span>）；运行卡点审批（<span class="mono">pipeline_approvals</span>）在运行详情页处理，两者严格分区。批准 / 驳回写审计；申请人本人不可自审由 hub 判定。</div>
    </div>
  </div>
</template>
