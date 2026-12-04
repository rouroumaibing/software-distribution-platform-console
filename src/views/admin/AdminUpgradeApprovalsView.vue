<script setup lang="ts">
// B4 平台自升级审批流：列出待审批的 Runner 升级 op，批准/驳回。
import { onMounted, ref } from 'vue'
import { agentOpApi, agentOpStatusLabel, agentOpTypeLabel, type AgentOp } from '@/api/agentOp'
import { apiErrorMessage } from '@/utils/httpError'
import { showToast } from '@/utils/toast'

const pendingUpgrades = ref<AgentOp[]>([])
const upgradeLoading = ref(false)
const actingOpId = ref('')

async function loadUpgradeApprovals() {
  upgradeLoading.value = true
  try {
    // 平台级台账按状态过滤：只拉待审批的升级 op（跨全部目标）。
    const p = await agentOpApi.list('pending_approval')
    pendingUpgrades.value = p.items
  } catch {
    // 无审批权限或端点缺失时留空
  } finally {
    upgradeLoading.value = false
  }
}

async function approveUpgrade(op: AgentOp) {
  actingOpId.value = op.id
  try {
    await agentOpApi.approve(op.id)
    showToast('已批准升级，开始派发到目标 Runner', 'info')
    await loadUpgradeApprovals()
  } catch (e) {
    showToast('批准失败：' + apiErrorMessage(e), 'error')
  } finally {
    actingOpId.value = ''
  }
}

async function rejectUpgrade(op: AgentOp) {
  const reason = window.prompt('驳回理由（可选）：')
  if (reason === null) return
  actingOpId.value = op.id
  try {
    await agentOpApi.reject(op.id, reason || undefined)
    showToast('已驳回升级', 'info')
    await loadUpgradeApprovals()
  } catch (e) {
    showToast('驳回失败：' + apiErrorMessage(e), 'error')
  } finally {
    actingOpId.value = ''
  }
}

onMounted(loadUpgradeApprovals)
</script>

<template>
  <div>
    <div class="toolbar" style="margin-top: 0">
      <h2 class="h2" style="margin: 0">待审批的 Runner 升级</h2>
      <div class="spacer"></div>
      <button class="btn btn-pearl btn-sm" :disabled="upgradeLoading" @click="loadUpgradeApprovals">刷新</button>
    </div>
    <div class="card flush" style="margin-top: 14px">
      <div v-if="upgradeLoading" class="loading">加载中…</div>
      <div v-else-if="pendingUpgrades.length === 0" class="empty">暂无待审批的升级（所有升级已审批 / 驳回）</div>
      <table v-else class="table">
        <thead>
          <tr><th>目标</th><th>类型</th><th>目标版本</th><th>状态</th><th>申请时间</th><th></th></tr>
        </thead>
        <tbody>
          <tr v-for="op in pendingUpgrades" :key="op.id">
            <td><b>{{ op.targetId.slice(0, 8) }}</b></td>
            <td><span class="chip">{{ agentOpTypeLabel(op.opType) }}</span></td>
            <td class="mono">{{ op.detail || '—' }}</td>
            <td><span class="badge" :class="op.status === 'pending_approval' ? 'b-pend' : ''">{{ agentOpStatusLabel(op.status) }}</span></td>
            <td class="mono">{{ new Date(op.createdAt).toLocaleString('zh-CN', { hour12: false }) }}</td>
            <td class="row-actions">
              <a @click="approveUpgrade(op)" :class="{ disabled: actingOpId === op.id }">批准</a>
              <a style="color: var(--failed-fg)" @click="rejectUpgrade(op)" :class="{ disabled: actingOpId === op.id }">驳回</a>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p class="muted" style="margin-top: 8px">
      批准即把升级 op 置为可派发并下发给目标 Runner；驳回直接关闭且不派发。超过 24 小时无人处理的待审批项会被定时任务自动驳回。
    </p>
  </div>
</template>
