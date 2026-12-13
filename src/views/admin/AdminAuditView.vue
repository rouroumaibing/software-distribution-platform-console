<script setup lang="ts">
// 平台审计日志（STATUS #19 消费端）：hub GET /audit-logs 的只读视图。
// hub 端点要求平台级 iam:user:manage，403 由 http 拦截器统一跳 Forbidden。
import { onMounted, reactive, ref } from 'vue'
import { auditApi, type AuditLog, type AuditLogFilter } from '@/api/audit'

const auditRows = ref<AuditLog[]>([])
const auditLoading = ref(false)
const auditFilter = reactive<AuditLogFilter>({ actionPrefix: '', subject: '', reason: '', ticket: '', limit: 200 })

async function loadAuditLogs() {
  auditLoading.value = true
  try {
    auditRows.value = await auditApi.list({
      actionPrefix: auditFilter.actionPrefix || undefined,
      subject: auditFilter.subject || undefined,
      reason: auditFilter.reason || undefined,
      ticket: auditFilter.ticket || undefined,
      limit: auditFilter.limit,
    })
  } finally {
    auditLoading.value = false
  }
}

function fmtAuditTime(s: string) {
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? s : d.toLocaleString('zh-CN', { hour12: false })
}

onMounted(loadAuditLogs)
</script>

<template>
  <div>
    <div class="toolbar" style="margin-top: 0">
      <input v-model="auditFilter.actionPrefix" class="input" style="max-width: 220px" type="text" placeholder="action 前缀，如 approval." @keyup.enter="loadAuditLogs" />
      <input v-model="auditFilter.subject" class="input" style="max-width: 220px" type="text" placeholder="主体（sub 或 /组路径）" @keyup.enter="loadAuditLogs" />
      <input v-model="auditFilter.reason" class="input" style="max-width: 200px" type="text" placeholder="原因关键词…" @keyup.enter="loadAuditLogs" />
      <input v-model="auditFilter.ticket" class="input" style="max-width: 160px" type="text" placeholder="变更单号…" @keyup.enter="loadAuditLogs" />
      <button class="btn btn-primary btn-sm" @click="loadAuditLogs">查询</button>
      <div class="spacer"></div>
      <span class="muted">共 {{ auditRows.length }} 条（最新优先，默认近 200 条）</span>
    </div>
    <div class="card flush" style="margin-top: 14px">
      <div v-if="auditLoading" class="loading">加载中…</div>
      <div v-else-if="auditRows.length === 0" class="empty">暂无审计记录（变更发生后这里会有留痕）</div>
      <table v-else class="table">
        <thead>
          <tr>
            <th>时间</th><th>主体</th><th>动作</th><th>资源</th>
            <th>结果</th><th>来源 IP</th><th>原因 / 单号</th><th>详情</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="a in auditRows" :key="a.id">
            <td class="mono">{{ fmtAuditTime(a.timestamp) }}</td>
            <td>
              <span class="chip">{{ a.subjectType === 'group' ? '组' : '用户' }}</span>
              <span class="mono">{{ a.subject }}</span>
            </td>
            <td class="mono">{{ a.action }}</td>
            <td>
              <template v-if="a.resourceType">
                <span class="mono">{{ a.resourceType }}</span>
                <span class="mono muted" v-if="a.resourceId"> / {{ a.resourceId.slice(0, 8) }}</span>
              </template>
              <span v-else class="muted">—</span>
            </td>
            <td>
              <span class="badge" :class="a.result === 'success' ? 'b-succ' : 'b-fail'">
                <span class="pt"></span>{{ a.result === 'success' ? `成功 ${a.statusCode}` : `失败 ${a.statusCode}` }}
              </span>
            </td>
            <td class="mono">{{ a.sourceIP || '—' }}</td>
            <td class="muted" style="max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
              <template v-if="a.reason || a.ticket">
                <span v-if="a.reason">{{ a.reason }}</span>
                <span v-if="a.ticket" class="mono" style="display: block">{{ a.ticket }}</span>
              </template>
              <span v-else>—</span>
            </td>
            <td class="muted" style="max-width: 280px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
              {{ a.detail || '—' }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
