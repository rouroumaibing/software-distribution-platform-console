<script setup lang="ts">
// 运行中心（IA v4.4；URL 形态裁决见 CONSOLE-UI-DESIGN.md 附 B，N-13）。
//
// 两视图共用一条 URL：/runs?view=runs|releases（+ &phase= &page=），
// 因为「运行 / 发布」是同一批数据的两个切面，不是子页面。
// （IA v4.4 无「流水线」顶层视图，其列表归属「组件详情 · 交付 · 流水线」。）
//
// 附 B B.6 的 5 条硬约束里，本文件负责 ①②③：
//   ① 缺省归一化 —— view 缺省/非法即 replace 成规范形态，地址栏只有一种形状；
//   ② 面包屑同源 —— 第二段中文名取自 RUN_VIEWS（constants/runCenter.ts），不另建映射表；
//   ③ 历史栈纪律 —— 视图切换 / 筛选 / 分页一律 replace，只有下钻详情才 push。
//
// 数据源（不臆想，按 hub 实际端点）：
//   · 运行视图 → GET /api/v1/runs?page=&pageSize=&phase=（服务端过滤）
//   · 发布视图 → GET /api/v1/releases?scope=global&state=（RolloutRun 灰度实体，服务端过滤+分页）。
//     与运行视图不再共用 PipelineRun 列表；state 语义键见 constants/runCenter.ts。
//     注意：/releases 不支持 componentId / triggeredBy / createdAfter，这三个筛选仅在
//     运行视图渲染，避免"点了没反应"的死控件。
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import StatusBadge from '@/components/StatusBadge.vue'
import PaginationBar from '@/components/PaginationBar.vue'
import { runApi, type PipelineRun } from '@/api/run'
import { releaseApi, type RolloutRun } from '@/api/release'
import { approvalApi, parseAssignees, type CenterApproval, type CenterView } from '@/api/approval'
import { showToast } from '@/utils/toast'
import { apiErrorMessage } from '@/utils/httpError'
import {
  buildResourceIndex,
  emptyResourceIndex,
  type ResourceIndex,
} from '@/composables/useResourceMap'
import {
  canonicalRunQuery,
  DEFAULT_RUN_VIEW,
  getRunView,
  runQueryParams,
  RUN_TIME_RANGES,
  RUN_VIEWS,
  sameQuery,
  timeToCreatedAfter,
  type RunViewKey,
} from '@/constants/runCenter'

const route = useRoute()
const router = useRouter()

const PAGE_SIZE = 20

const view = ref<RunViewKey>(DEFAULT_RUN_VIEW)
const phase = ref('')
const time = ref('') // 时间范围 key（'' = 全部），仅运行视图下推 createdAfter
const componentId = ref('') // 组件筛选（'' = 全部），仅运行视图
const triggeredBy = ref('') // 触发人筛选（'' = 全部），仅运行视图
const page = ref(1)
const total = ref(0)

const runRows = ref<PipelineRun[]>([]) // 运行视图
const releaseRows = ref<RolloutRun[]>([]) // 发布视图（RolloutRun 灰度实体）
const index = ref<ResourceIndex>(emptyResourceIndex())
const loading = ref(true)

const viewLabel = computed(() => getRunView(view.value).label)
const filters = computed(() => getRunView(view.value).filters)

// ---- 资源索引：全局共用一次（组件名 / 流水线名 / kind 都从这里取）----
let indexPromise: Promise<ResourceIndex> | undefined
function ensureIndex(): Promise<ResourceIndex> {
  indexPromise ??= buildResourceIndex().catch(() => emptyResourceIndex())
  return indexPromise
}

// ---- URL → 状态：唯一的写入口，所有交互都只改地址栏，状态由这里派生 ----
watch(() => route.query, syncRoute, { immediate: true })

async function syncRoute() {
  const q = canonicalRunQuery(route.query)
  if (!sameQuery(runQueryParams(q), currentQuery())) {
    // ① 归一化：/runs → /runs?view=runs；非法 view/phase 直接丢掉。
    // replace 会再次触发本 watcher，数据加载交给规范化后的那一轮。
    await router.replace({ path: '/runs', query: runQueryParams(q) })
    return
  }
  view.value = q.view
  phase.value = q.phase
  time.value = q.time
  componentId.value = q.componentId
  triggeredBy.value = q.triggeredBy
  page.value = q.page
  await load()
}

function currentQuery(): Record<string, string> {
  const q: Record<string, string> = {}
  for (const [k, val] of Object.entries(route.query)) {
    if (typeof val === 'string') q[k] = val
  }
  return q
}

// ---- 交互 → URL（全部 replace，见约束 ③）----
// query 组装统一走这里：切视图 = 换一批数据，筛选与页码一并回到默认；
// 其余动作只改自己那一维，其他维度（phase / time / page）原样保留。
function buildQuery(overrides: Record<string, string | undefined>): Record<string, string> {
  const q: Record<string, string> = { view: view.value }
  if (phase.value) q.phase = phase.value
  if (time.value) q.time = time.value
  if (componentId.value) q.componentId = componentId.value
  if (triggeredBy.value) q.triggeredBy = triggeredBy.value
  if (page.value > 1) q.page = String(page.value)
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined || v === '') delete q[k]
    else q[k] = v
  }
  return q
}

function setView(v: RunViewKey) {
  if (v === view.value) return
  void router.replace({ path: '/runs', query: { view: v } })
}

function setPhase(f: string) {
  void router.replace({ path: '/runs', query: buildQuery({ phase: f, page: '1' }) })
}

function setTime(t: string) {
  void router.replace({ path: '/runs', query: buildQuery({ time: t, page: '1' }) })
}

function setComponent(id: string) {
  void router.replace({ path: '/runs', query: buildQuery({ componentId: id, page: '1' }) })
}

function setTriggeredBy(v: string) {
  void router.replace({ path: '/runs', query: buildQuery({ triggeredBy: v.trim(), page: '1' }) })
}

function setPage(p: number) {
  void router.replace({ path: '/runs', query: buildQuery({ page: p > 1 ? String(p) : '' }) })
}

// ---- 加载 ----
let token = 0

async function load() {
  const t = ++token
  loading.value = true
  try {
    const idx = await ensureIndex()
    if (t !== token) return
    index.value = idx

    if (view.value === 'approvals') {
      // 审批中心（ui-12 §5.1）：GET /approvals 三视图，主体=登录态由后端解析。
      // 失败不得伪装成「没有待审批」：审批人会据此漏掉待办，流水线卡在
      // WaitingApproval，而 UI 上与「真的没有待办」完全一样（console#31 P1）。
      let items: Awaited<ReturnType<typeof approvalApi.center>> = []
      try {
        items = await approvalApi.center(approvalSubView.value)
      } catch (e) {
        if (t === token) showToast('审批中心加载失败：' + apiErrorMessage(e), 'error')
      }
      if (t !== token) return
      approvalRows.value = items
      total.value = items.length
      return
    }

    if (view.value === 'releases') {
      // 发布 = RolloutRun 灰度实体，直接取 hub GET /releases（服务端 state 过滤 + 分页）。
      const snap = await releaseApi.listGlobal({
        state: phase.value || 'all',
        page: page.value,
        pageSize: PAGE_SIZE,
      })
      if (t !== token) return
      releaseRows.value = snap.items
      total.value = snap.total
      return
    }

    // 运行视图：phase / createdAfter / componentId / triggeredBy 下推服务端。
    // 「待我审批」下推 assignee=me（N-2 收口）：不再是"所有人的 WaitingApproval"，
    // 而是按审批中心同一身份谓词筛"待我决策"的运行；URL 契约不变（身份由登录态解析，
    // 不进 URL）。hub 旧版不识别该参数时静默忽略 → 退化为旧语义（发布说明标注版本前置）。
    const p = await runApi.listAll({
      page: page.value,
      pageSize: PAGE_SIZE,
      phase: phase.value || undefined,
      createdAfter: timeToCreatedAfter(time.value),
      componentId: componentId.value || undefined,
      triggeredBy: triggeredBy.value || undefined,
      assignee: phase.value === 'WaitingApproval' ? 'me' : undefined,
    })
    if (t !== token) return
    runRows.value = p.items
    total.value = p.total
  } finally {
    if (t === token) loading.value = false
  }
}

// ---- 展示辅助 ----
const ref_ = (r: PipelineRun) => index.value.byPipelineId.get(r.pipelineId)

// 审批中心子视图（待我审批/我发起的/已处理）。组件自持不进 URL：
// 三张子表同源同权，深链进审批中心默认「待我审批」即可定位工作。
const approvalSubView = ref<CenterView>('pending')
const approvalRows = ref<CenterApproval[]>([])
const APPROVAL_SUB_TABS: { key: CenterView; label: string }[] = [
  { key: 'pending', label: '待我审批' },
  { key: 'initiated', label: '我发起的' },
  { key: 'decided', label: '已处理' },
]

function switchApprovalSub(k: CenterView) {
  approvalSubView.value = k
  void load()
}

const approvalStatusText: Record<string, string> = {
  Pending: '待审批',
  Approved: '已通过',
  Rejected: '已驳回',
  Cancelled: '已取消',
}

function approvalRunRoute(a: CenterApproval): string | undefined {
  return a.pipelineId ? `/pipelines/${a.pipelineId}/runs/${a.runId}` : undefined
}

function fmtDuration(r: PipelineRun) {
  if (!r.startTime) return '—'
  const end = r.completionTime ? new Date(r.completionTime).getTime() : Date.now()
  const sec = Math.max(0, Math.round((end - new Date(r.startTime).getTime()) / 1000))
  return `${Math.floor(sec / 60)}m${sec % 60}s`
}

function fmtTime(s?: string) {
  return s ? new Date(s).toLocaleString('zh-CN', { hour12: false }) : '—'
}

// ---- 下钻：这里才 push（约束 ③）----
function openRun(r: PipelineRun) {
  router.push(`/pipelines/${r.pipelineId}/runs/${r.id}`)
}

function openRelease(r: RolloutRun) {
  // RolloutRun 自身只有 taskRunId；hub 在 List 时从 task_runs 回填 pipelineRunId。
  if (!r.pipelineRunId) return
  router.push(`/releases/${r.pipelineRunId}`)
}

function openComponent(componentId: string) {
  router.push(`/components/${componentId}/overview`)
}
</script>

<template>
  <div>
    <div class="page-head">
      <div class="crumb">SDP / 运行中心 / <b>{{ viewLabel }}</b></div>
      <h1 class="title">运行中心</h1>
      <div class="sub">跨组件巡视 · 运行 / 发布</div>
    </div>

    <div class="tabs">
      <div role="button" tabindex="0"
        v-for="v in RUN_VIEWS"
        :key="v.key"
        class="tab"
        :class="{ active: v.key === view }"
        @click="setView(v.key)" @keydown.enter="setView(v.key)"
      >{{ v.label }}</div>
    </div>

    <div v-if="view !== 'approvals'" class="toolbar" style="margin-top: 0">
      <button
        v-for="f in filters"
        :key="f.value"
        class="btn btn-sm"
        :class="phase === f.value ? 'btn-dark' : 'btn-pearl'"
        @click="setPhase(f.value)"
      >{{ f.label }}</button>
      <!-- /releases 不支持 createdAfter / componentId / triggeredBy，发布视图不渲染死控件。 -->
      <template v-if="view === 'runs'">
        <span style="width: 1px; height: 16px; background: var(--hairline); margin: 0 6px"></span>
        <button
          v-for="t in RUN_TIME_RANGES"
          :key="t.value"
          class="btn btn-sm"
          :class="time === t.value ? 'btn-dark' : 'btn-pearl'"
          @click="setTime(t.value)"
        >{{ t.label }}</button>
        <span style="width: 1px; height: 16px; background: var(--hairline); margin: 0 6px"></span>
        <select class="select" :value="componentId" @change="setComponent(($event.target as HTMLSelectElement).value)">
          <option value="">全部组件</option>
          <option v-for="c in index.components" :key="c.componentId" :value="c.componentId">
            {{ c.componentName }}
          </option>
        </select>
        <input
          class="input"
          style="width: 130px"
          placeholder="触发人…"
          :value="triggeredBy"
          @change="setTriggeredBy(($event.target as HTMLInputElement).value)"
        />
      </template>
      <div class="spacer"></div>
      <span class="sub">共 {{ total }} 条</span>
    </div>

    <div class="card flush">
      <div v-if="loading" class="loading">加载中…</div>

      <!-- 审批中心（ui-12 §5.1）：三子视图；决策动作在运行详情（含自审门 + 评论）。 -->
      <template v-else-if="view === 'approvals'">
        <div class="toolbar" style="margin: 8px 12px 0">
          <button
            v-for="t in APPROVAL_SUB_TABS"
            :key="t.key"
            class="btn btn-sm"
            :class="approvalSubView === t.key ? 'btn-dark' : 'btn-pearl'"
            @click="switchApprovalSub(t.key)"
          >{{ t.label }}</button>
        </div>
        <div v-if="approvalRows.length === 0" class="empty">
          {{ approvalSubView === 'pending' ? '没有等待你决策的审批' : approvalSubView === 'initiated' ? '你尚未发起过需审批的运行' : '你尚未处理过审批' }}
        </div>
        <table v-else class="table">
          <thead><tr><th>运行</th><th>发起人</th><th>待决人</th><th>状态</th><th>发起时间</th><th>决策时间</th><th></th></tr></thead>
          <tbody>
            <tr v-for="a in approvalRows" :key="a.id">
              <td class="mono">{{ a.runId.slice(0, 8) }}</td>
              <!-- 发起人列：展示名优先（可空），空时兜底身份快照，两者皆空 = 自动触发 -->
              <td>{{ a.requestedBy || a.requestedBySub || '系统触发' }}</td>
              <td>{{ parseAssignees(a.assignee).join('、') || '任意审批人' }}</td>
              <td>{{ approvalStatusText[a.status] ?? a.status }}</td>
              <td class="mono">{{ fmtTime(a.createdAt) }}</td>
              <td class="mono">{{ fmtTime(a.decidedAt) }}</td>
              <td>
                <router-link v-if="approvalRunRoute(a)" class="link-btn" :to="approvalRunRoute(a)!">去处理 →</router-link>
                <span v-else class="sub">（旧数据缺 pipelineId）</span>
              </td>
            </tr>
          </tbody>
        </table>
      </template>

      <!-- 发布视图：RolloutRun 灰度实体，与运行视图的 PipelineRun 列表彻底分开 -->
      <div v-else-if="view === 'releases' && releaseRows.length === 0" class="empty">暂无发布记录</div>
      <table v-else-if="view === 'releases'" class="table">
        <thead><tr><th>工作负载</th><th>灰度状态</th><th>权重</th><th>步骤</th><th>开始时间</th><th></th></tr></thead>
        <tbody>
          <tr tabindex="0" v-for="r in releaseRows" :key="r.id" style="cursor: pointer" @click="openRelease(r)" @keydown.enter="openRelease(r)">
            <td class="mono">{{ r.workloadRef }}</td>
            <td><StatusBadge :phase="r.phase" /></td>
            <td class="mono">{{ r.currentWeight }}%</td>
            <td class="mono">{{ r.currentStepIndex }}</td>
            <td class="mono">{{ fmtTime(r.startTime) }}</td>
            <td><a>灰度详情 →</a></td>
          </tr>
        </tbody>
      </table>

      <!-- 运行视图（默认） -->
      <div v-else-if="runRows.length === 0" class="empty">暂无运行记录</div>
      <table v-else class="table">
        <thead><tr><th>状态</th><th>组件</th><th>流水线</th><th>触发人</th><th>开始时间</th><th>耗时</th><th></th></tr></thead>
        <tbody>
          <tr tabindex="0" v-for="r in runRows" :key="r.id" style="cursor: pointer" @click="openRun(r)" @keydown.enter="openRun(r)">
            <td><StatusBadge :phase="r.phase" /></td>
            <td>
              <a href="#" v-if="ref_(r)" @click.prevent.stop="openComponent(ref_(r)!.componentId)">{{ ref_(r)!.componentName }}</a>
              <span v-else class="mono">{{ r.pipelineId.slice(0, 8) }}</span>
            </td>
            <td>{{ ref_(r)?.pipelineName ?? r.pipelineId.slice(0, 8) }}</td>
            <td>{{ r.triggeredBy || '—' }}</td>
            <td class="mono">{{ fmtTime(r.startTime) }}</td>
            <td class="mono">{{ fmtDuration(r) }}</td>
            <td><a>监控 →</a></td>
          </tr>
        </tbody>
      </table>
    </div>

    <PaginationBar :total="total" :page="page" :page-size="PAGE_SIZE" @change="setPage" />
  </div>
</template>
