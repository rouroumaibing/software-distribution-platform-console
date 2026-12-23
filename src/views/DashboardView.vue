<script setup lang="ts">
// F2 总览：待办三卡 + KPI + 异常 Runner 提示 + 最近运行(CONSOLE-LAYOUT §3.1)。
// 三卡契约（ui-04 §79 / 原型 todoCard / plans/ASSIGNEE-ME-PENDING-APPROVAL-2026-12-09.md
// §4.3）：数量取真实 total（不写死示意值）；深链指向真实生效的筛选；五态按
// CONSOLE-FRONTEND-FIVES-STATES —— 加载中 …、403/失败就地重试，不伪装成 0。
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import StatusBadge from '@/components/StatusBadge.vue'
import { targetApi, type Target } from '@/api/target'
import { orgApi } from '@/api/org'
import { catalogApi } from '@/api/catalog'
import { componentApi } from '@/api/component'
import { pipelineApi } from '@/api/pipeline'
import { runApi, type PipelineRun } from '@/api/run'
import { releaseApi } from '@/api/release'
import { environmentApi } from '@/api/environment'
import { isAxiosStatus } from '@/api/http'

const router = useRouter()
const targets = ref<Target[]>([])
const recentRuns = ref<PipelineRun[]>([])
const pipelineNameMap = ref<Record<string, string>>({})
const runCount = ref(0)
const envCount = ref(0)
const loading = ref(true)
const errorState = ref('')

const onlineTargets = () => targets.value.filter((c) => c.status === 'online').length

async function load() {
  errorState.value = ''
  loading.value = true
  recentRuns.value = []
  pipelineNameMap.value = {}
  runCount.value = 0
  envCount.value = 0
  try {
    const cp = await targetApi.list({ page: 1, pageSize: 100 })
    targets.value = cp.items

    // 沿 Org→Tree→Service→Component→Pipeline 取第一条流水线的最近运行做展示。
    const orgs = await orgApi.list({ page: 1, pageSize: 1 })
    if (orgs.items.length > 0) {
      const tree = await orgApi.getServiceTree(orgs.items[0].id)
      const services = await catalogApi.list({ serviceTreeId: tree.id, page: 1, pageSize: 20 })
      for (const s of services.items) {
        const comps = await componentApi.list({ serviceId: s.id, page: 1, pageSize: 20 })
        for (const c of comps.items) {
          const envs = await environmentApi.list({ componentId: c.id, page: 1, pageSize: 100 })
          envCount.value += envs.total
          const pls = await pipelineApi.list({ componentId: c.id, page: 1, pageSize: 20 })
          for (const p of pls.items) pipelineNameMap.value[p.id] = `${c.name} / ${p.name}`
          // 每个组件一次取回其全部运行（console#11：此前逐流水线各打一次 → N×M）。
          // runCount 用组件级 total（= 各流水线运行数之和）；总览只要全局最近 5 条，
          // 按时间取即可，不需要「每条流水线各 K 条」。
          // 403 就地呈现（ui-05 §7.9）：单请求豁免 http 拦截器的全局跳页。
          const runs = await runApi.listAll({ componentId: c.id, page: 1, pageSize: 100 }, { skip403Redirect: true })
          runCount.value += runs.total
          for (const r of runs.items) recentRuns.value.push(r)
        }
      }
      recentRuns.value.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
      recentRuns.value = recentRuns.value.slice(0, 5)
    }
  } catch (e) {
    // 错误态就地呈现，不回落空态（五态规范 §1；ui-05 §7.9「不伪装成无用户」）。
    errorState.value = isAxiosStatus(e, 403)
      ? '操作被拒绝（403）：没有查看运行的权限，请申请组件管理员角色。'
      : '加载失败：暂时无法获取运行数据，请重试。'
  } finally {
    loading.value = false
  }
}

// ---- 待办三卡：与主列表独立加载，单卡失败不拖垮整页 ----
// null = 加载中或失败（与 0 区分开，0 是真实空态）。
const todoPending = ref<number | null>(null) // 待我审批
const todoFailed = ref<number | null>(null) // 近 24h 失败运行
const todoPaused = ref<number | null>(null) // 暂停的灰度
const todoError = ref(false)

async function loadTodos() {
  todoError.value = false
  todoPending.value = null
  todoFailed.value = null
  todoPaused.value = null
  const dayAgo = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  // 三源并行、逐卡落值；skip403Redirect：总览页对 403 就地呈现（ui-05 §7.9）。
  const [pending, failed, paused] = await Promise.allSettled([
    runApi.listAll({ page: 1, pageSize: 1, phase: 'WaitingApproval', assignee: 'me' }, { skip403Redirect: true }),
    runApi.listAll({ page: 1, pageSize: 1, phase: 'Failed', createdAfter: dayAgo }, { skip403Redirect: true }),
    releaseApi.listGlobal({ state: 'paused', page: 1, pageSize: 1 }),
  ])
  todoPending.value = pending.status === 'fulfilled' ? pending.value.total : null
  todoFailed.value = failed.status === 'fulfilled' ? failed.value.total : null
  todoPaused.value = paused.status === 'fulfilled' ? paused.value.total : null
  todoError.value = [pending, failed, paused].some((r) => r.status === 'rejected')
}

onMounted(() => {
  void load()
  void loadTodos()
})

function fmtTime(s?: string) {
  return s ? new Date(s).toLocaleString('zh-CN', { hour12: false }) : '—'
}

function duration(r: PipelineRun) {
  if (!r.startTime) return '—'
  const end = r.completionTime ? new Date(r.completionTime).getTime() : Date.now()
  const sec = Math.max(0, Math.round((end - new Date(r.startTime).getTime()) / 1000))
  return `${Math.floor(sec / 60)}m${sec % 60}s`
}
</script>

<template>
  <div>
    <div class="page-head">
      <h1 class="title">总览</h1>
      <div class="sub">跨目标运行态势</div>
    </div>

    <div v-if="targets.length > 0 && onlineTargets() < targets.length" class="err-box">
      ⚠ {{ targets.length - onlineTargets() }} 个目标离线，Runner 重连后将自动重放 Pending 任务。
    </div>

    <div class="todo-grid">
      <div role="button" tabindex="0" class="card todo" style="cursor: pointer" @click="router.push('/runs?view=runs&phase=WaitingApproval')" @keydown.enter="router.push('/runs?view=runs&phase=WaitingApproval')">
        <div class="label">待我审批</div>
        <div class="num">{{ todoPending === null ? '…' : todoPending }}</div>
      </div>
      <div role="button" tabindex="0" class="card todo" style="cursor: pointer" @click="router.push('/runs?view=runs&phase=Failed&time=24h')" @keydown.enter="router.push('/runs?view=runs&phase=Failed&time=24h')">
        <div class="label">失败运行（近 24h）</div>
        <div class="num" :style="{ color: (todoFailed ?? 0) > 0 ? 'var(--failed-fg)' : '' }">{{ todoFailed === null ? '…' : todoFailed }}</div>
      </div>
      <div role="button" tabindex="0" class="card todo" style="cursor: pointer" @click="router.push('/runs?view=releases&phase=paused')" @keydown.enter="router.push('/runs?view=releases&phase=paused')">
        <div class="label">暂停的灰度</div>
        <div class="num">{{ todoPaused === null ? '…' : todoPaused }}</div>
      </div>
    </div>
    <div v-if="todoError" class="err-box">
      ⚠ 待办数据加载失败 <button class="link-btn" @click="loadTodos">重试</button>
    </div>

    <div class="kpi-grid">
      <div class="card kpi">
        <div class="label">流水线运行（累计）</div>
        <div class="num">{{ loading ? '…' : runCount }}</div>
      </div>
      <div class="card kpi">
        <div class="label">活跃环境</div>
        <div class="num">{{ loading ? '…' : envCount }}</div>
      </div>
      <div class="card kpi">
        <div class="label">注册目标</div>
        <div class="num">{{ targets.length }}</div>
      </div>
      <div class="card kpi">
        <div class="label">在线目标</div>
        <div class="num" :style="{ color: onlineTargets() === targets.length ? 'var(--succeeded-fg)' : 'var(--failed-fg)' }">
          {{ onlineTargets() }}
        </div>
      </div>
    </div>

    <h2 class="h2">最近运行</h2>
    <div class="card flush">
      <div v-if="errorState" class="err-box">
        ⚠ {{ errorState }} <button class="link-btn" @click="load">重试</button>
      </div>
      <div v-else-if="loading" class="loading">加载中…</div>
      <div v-else-if="recentRuns.length === 0" class="empty">暂无运行记录。到流水线页触发第一次运行。</div>
      <table v-else class="table">
        <thead>
          <tr><th>运行</th><th>流水线</th><th>触发人</th><th>状态</th><th>耗时</th><th>开始时间</th></tr>
        </thead>
        <tbody>
          <tr tabindex="0" v-for="r in recentRuns" :key="r.id" style="cursor: pointer" @click="router.push(`/pipelines/${r.pipelineId}/runs/${r.id}`)" @keydown.enter="router.push(`/pipelines/${r.pipelineId}/runs/${r.id}`)">
            <td class="mono">{{ r.crName || r.id.slice(0, 8) }}</td>
            <td>{{ pipelineNameMap[r.pipelineId] || r.pipelineId.slice(0, 8) }}</td>
            <td>{{ r.triggeredBy || '—' }}</td>
            <td><StatusBadge :phase="r.phase" /></td>
            <td>{{ duration(r) }}</td>
            <td class="mono">{{ fmtTime(r.startTime) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.todo-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-top: 18px; }
.todo .label { font-size: 13px; color: var(--sub); }
.todo .num { font-size: 28px; font-weight: 700; margin-top: 6px; }
.kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; margin-top: 18px; }
.kpi .label { font-size: 13px; color: var(--sub); }
/* 主角数字：32px 落在 §9.3 字号阶的 display 档；字重 400 而非 700——
   玻璃质感靠字号与留白建立层级，粗字重会把 KPI 卡压成一块黑块。 */
.kpi .num {
  font-size: 32px; font-weight: 400; line-height: 1.02; margin-top: 6px;
  margin-left: -2px; letter-spacing: -0.03em;
}
</style>
