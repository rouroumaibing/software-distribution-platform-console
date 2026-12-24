<script setup lang="ts">
// 运行监控(CONSOLE-LAYOUT §3.5)：DAG 横向流 + 选中任务详情 + 审批决策 + 日志面板预留。
// Running 时 3s 轮询 /runs/:id/progress;失败/卡住可 redispatch。
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import Modal from '@/components/Modal.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import { runApi, streamRunLogs, streamRunProgress, type PipelineRun, type PipelineRunPhase, type TaskRun, type TaskRunAttempt, type TaskRunLog } from '@/api/run'
import { isRunCancellable, isRunTerminal, isTaskRerunnable } from '@/utils/run'
import { showToast } from '@/utils/toast'
import { apiErrorMessage } from '@/utils/httpError'
import { TASK_TYPE_META } from '@/constants/labels'

const route = useRoute()
const pipelineId = route.params.pipelineId as string
const runId = route.params.runId as string

const run = ref<PipelineRun>()
const tasks = ref<TaskRun[]>([])
const selected = ref<TaskRun>()
const loading = ref(true)

// 选中任务的历史代际（rerun 前的归档快照）；当前代仍在 selected 里。
const attempts = ref<TaskRunAttempt[]>([])
const attemptsLoading = ref(false)

// 日志面板(G2 后端端点):按选中任务拉取流式子日志,运行活跃时随轮询刷新。
const logs = ref<TaskRunLog[]>([])
// 已落地日志块的 id 集合：SSE 回放与 REST 初载重叠时按 id 去重（loadLogs 重置时重建）。
const logIds = new Set<string>()
const logLoading = ref(false)
// 折叠态（console P2）：长日志默认只显示尾部，避免一次渲染数万行卡 DOM。
const logExpanded = ref(false)
/** 折叠时保留的尾部字符数（约最近一屏多）。 */
const LOG_TAIL_CHARS = 8000

// 审批弹窗
const approvalModal = ref(false)
const approvalReason = ref('')
const approving = ref(false)

let timer: ReturnType<typeof setInterval> | undefined

onMounted(async () => {
  try {
    await refresh()
  } catch (e: any) {
    showToast('加载失败：' + (apiErrorMessage(e)), 'error')
  } finally {
    loading.value = false
  }
  timer = setInterval(async () => {
    if (run.value && ['Running', 'Pending', 'WaitingApproval'].includes(run.value.phase)) {
      await pollProgress()
    }
  }, 3000)
  // 运行级日志 SSE（ui-12 §5.5）：活跃时订阅增量，end/错误后静默 —— 轮询兜底不变。
  startLogStream()
  // 进度 SSE（PERFORMANCE-100X P-1）：变化推送（感知延迟 3s → 事件到达即刷新），
  // onEnd 后不再有增量；轮询兜底保留，SSE 失败静默。
  startProgressStream()
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
  logStream?.abort()
  progressStream?.abort()
})

let logStream: AbortController | undefined
let progressStream: AbortController | undefined

function startLogStream() {
  logStream = streamRunLogs(runId, {
    onLog: (chunk) => {
      // run 级流是全任务混流：只保留当前视图桶（__run__ = 无任务名块；选中任务 = 同名块）。
      const bucket = selected.value?.taskName ?? '__run__'
      const matches = bucket === '__run__' ? !chunk.taskName : chunk.taskName === bucket
      if (!matches) return
      // SSE 回放历史会与 REST 初载重叠：按日志块 id 去重，同一块只落地一次。
      if (chunk.id && logIds.has(chunk.id)) return
      if (chunk.id) logIds.add(chunk.id)
      logs.value.push(chunk)
    },
    onError: () => {
      /* SSE 失败静默：3s 轮询兜底仍在 */
    },
  })
}

function startProgressStream() {
  progressStream = streamRunProgress(runId, {
    onProgress: (p) => applyProgress(p),
    onError: () => {
      /* SSE 失败静默：3s 轮询兜底仍在 */
    },
  })
}

async function refresh() {
  run.value = await runApi.get(runId)
  tasks.value = await runApi.listTasks(runId)
  if (!selected.value && tasks.value.length > 0) {
    selected.value = tasks.value.find((t) => t.phase === 'Running') ?? tasks.value[0]
  }
  await loadLogs()
}

// 拉取当前运行/选中任务的日志。run 级用 __run__ 桶,选中具体任务用其 taskName。
// 只在明确意图时调用（初载 / 切桶 / 手动刷新 / 运行转终态），活跃期增量交给 SSE，
// 不再随进度轮询整体重置 —— 避免滚动跳变与 SSE 增量重复落地。
//
// 竞态守卫：快速切换任务 A→B 会并发两个请求，若 A 的响应晚于 B 到达，无守卫时
// A 的日志会覆盖进 B 的视图。每次调用自增 logReqSeq，响应落地前校验自己仍是
// 最新一次请求且 taskName 仍是当前选中；过期响应直接丢弃，loading 也由最新
// 请求独占收尾。
let logReqSeq = 0
async function loadLogs() {
  if (!run.value) return
  const seq = ++logReqSeq
  const taskName = selected.value?.taskName ?? '__run__'
  logLoading.value = true
  try {
    const data = await runApi.logs(runId, taskName === '__run__' ? undefined : taskName, {
      page: 1,
      pageSize: 500,
    })
    if (seq !== logReqSeq || (selected.value?.taskName ?? '__run__') !== taskName) return
    logs.value = data.items
    logIds.clear()
    for (const l of data.items) if (l.id) logIds.add(l.id)
  } catch {
    // 端点未就绪或运行无日志时静默,页面显示占位
  } finally {
    if (seq === logReqSeq) logLoading.value = false
  }
}

// 应用一份进度快照（SSE 推送与轮询共用同一条落地路径）。
function applyProgress(p: { phase: PipelineRunPhase; tasks: TaskRun[] }) {
  const prevPhase = run.value?.phase
  if (run.value) run.value.phase = p.phase
  tasks.value = p.tasks
  if (selected.value) {
    selected.value = p.tasks.find((t) => t.taskName === selected.value?.taskName) ?? selected.value
  }
  // 运行由活跃转终态时做一次全量拉取，收尾兜底（活跃期增量由 SSE 负责）。
  // 「上一帧活跃」与「上一帧可取消」是同一集合（Pending / Running / WaitingApproval），
  // 直接复用 isRunCancellable，避免再抄一份相位清单漏掉 WaitingApproval（#13）。
  const wasActive = prevPhase !== undefined && isRunCancellable(prevPhase)
  if (wasActive && isRunTerminal(p.phase)) void loadLogs()
}

async function pollProgress() {
  try {
    applyProgress(await runApi.progress(runId))
  } catch {
    // 轮询失败静默,下个周期重试
  }
}

// 切换选中任务时重新加载对应日志。
watch(selected, () => {
  if (selected.value) {
    loadLogs()
    loadAttempts()
  } else {
    attempts.value = []
  }
})

// 历史代际按需加载：纯读端点，老 hub 无此路由时静默降级为空（不阻断主视图）。
// 与 loadLogs 同样的请求序号守卫：切任务并发时只让最新请求落地。
let attemptsReqSeq = 0
async function loadAttempts() {
  if (!selected.value) return
  const seq = ++attemptsReqSeq
  const taskName = selected.value.taskName
  attemptsLoading.value = true
  try {
    const data = await runApi.taskAttempts(runId, taskName)
    if (seq !== attemptsReqSeq || selected.value?.taskName !== taskName) return
    attempts.value = data
  } catch {
    if (seq === attemptsReqSeq) attempts.value = []
  } finally {
    if (seq === attemptsReqSeq) attemptsLoading.value = false
  }
}

const isActive = computed(() => run.value && ['Running', 'Pending'].includes(run.value.phase))
const waitingApproval = computed(() => run.value?.phase === 'WaitingApproval')

// ---- 日志展示（console P2：下载 / 折叠 / 流式指示）----
const logText = computed(() => logs.value.map((l) => l.chunk).join(''))

const logTruncated = computed(() => logText.value.length > LOG_TAIL_CHARS)

/** 折叠态只渲染尾部 LOG_TAIL_CHARS 字符（前端聚合窗口内已拉 500 块，够近一屏）。 */
const displayLogText = computed(() => {
  if (logExpanded.value || !logTruncated.value) return logText.value
  return '…（前段已折叠，展开或下载查看全部）\n' + logText.value.slice(-LOG_TAIL_CHARS)
})

function toggleLog() {
  logExpanded.value = !logExpanded.value
}

/** 本地导出当前 (run, task) 日志为 .log 文本文件。 */
function downloadLog() {
  if (!logs.value.length) return
  const blob = new Blob([logText.value], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${runId}-${selected.value?.taskName ?? 'run'}.log`
  a.click()
  URL.revokeObjectURL(url)
}

function nodeClass(t: TaskRun): string {
  switch (t.phase) {
    case 'Succeeded':
      return 'succ'
    case 'Running':
      return 'run'
    case 'Failed':
      return 'fail'
    default:
      return 'pend'
  }
}

function typeIcon(t: TaskRun): string {
  return t.type === 'Build' ? '⌘' : t.type === 'Release' ? '⬇' : '✓'
}

// 按 stage 分组保序展示(stageName 相同的连续任务在同一列)。
const stageGroups = computed(() => {
  const groups: { stage: string; tasks: TaskRun[] }[] = []
  for (const t of tasks.value) {
    const last = groups[groups.length - 1]
    if (last && last.stage === t.stageName) last.tasks.push(t)
    else groups.push({ stage: t.stageName || '任务', tasks: [t] })
  }
  return groups
})

async function redispatch() {
  try {
    await runApi.redispatch(runId)
    showToast('已重新投递', 'info')
    await refresh()
  } catch (e: any) {
    showToast('重新投递失败：' + (apiErrorMessage(e)), 'error')
  }
}

// 可取消的运行：仍在推进（Pending/Running/WaitingApproval）才允许取消；
// 终态 run 后端会返回 409，这里也提前隐藏按钮。相位策略在 utils/run.ts
//（由 scripts/run-control-smoke.mjs 钉住），与后端 CancelRun 的 switch 对齐。
const canCancel = computed(() => !!run.value && isRunCancellable(run.value.phase))

// 取消运行：两段式内联确认——按钮原地变为「再次点击确认」，不打断用户对日志的阅读。
// 全仓其他不可逆操作走 utils/confirm 的弹窗确认（同样不依赖 window.confirm：原生
// confirm 在 Electron 内嵌预览等宿主下不可靠，且承载不了产品文案与危险样式）。
const confirmingCancel = ref(false)
const cancelling = ref(false)

async function cancelRun() {
  if (!confirmingCancel.value) {
    confirmingCancel.value = true
    return
  }
  confirmingCancel.value = false
  cancelling.value = true
  try {
    await runApi.cancel(runId)
    showToast('已发送取消请求', 'info')
    await refresh()
  } catch (e: any) {
    showToast('取消失败：' + (apiErrorMessage(e)), 'error')
  } finally {
    cancelling.value = false
  }
}

// 单任务重跑：只重跑该任务及其下游，后端转发给 Runner（C-07）。
async function rerunTask(t: TaskRun) {
  try {
    await runApi.rerunTask(runId, t.taskName)
    showToast(`已请求重跑 ${t.taskName}（含下游，新代际将换发运行令牌）`, 'info')
    await refresh()
    // rerun 端点已把旧代归档到历史表，立即刷新，不等下一次选中变化。
    await loadAttempts()
  } catch (e: any) {
    showToast('重跑失败：' + (apiErrorMessage(e)), 'error')
  }
}

function openApproval(t: TaskRun) {
  selected.value = t
  approvalReason.value = ''
  approvalModal.value = true
}

async function decide(approved: boolean) {
  if (!selected.value) return
  approving.value = true
  try {
    await runApi.approve(pipelineId, runId, selected.value.taskName, {
      approved,
      reason: approvalReason.value || undefined,
    })
    showToast(approved ? '已批准' : '已拒绝', 'info')
    approvalModal.value = false
    await refresh()
  } catch (e: any) {
    showToast('提交失败：' + (apiErrorMessage(e)), 'error')
  } finally {
    approving.value = false
  }
}

function fmtTime(s?: string) {
  return s ? new Date(s).toLocaleString('zh-CN', { hour12: false }) : '—'
}

function duration(t: TaskRun) {
  if (!t.startTime) return '—'
  const end = t.completionTime ? new Date(t.completionTime).getTime() : Date.now()
  const sec = Math.max(0, Math.round((end - new Date(t.startTime).getTime()) / 1000))
  return `${Math.floor(sec / 60)}m${sec % 60}s`
}
</script>

<template>
  <div>
    <div v-if="loading" class="loading">加载中…</div>
    <template v-else-if="run">
      <div class="page-head">
        <div class="crumb">运行 / <b>{{ run.crName || run.id.slice(0, 8) }}</b></div>
        <h1 class="title">{{ run.crName || 'PipelineRun' }}</h1>
        <div style="margin-top: 8px; display: flex; gap: 14px; align-items: center">
          <StatusBadge :phase="run.phase" />
          <span class="sub">触发人 {{ run.triggeredBy || '—' }} · 开始 {{ fmtTime(run.startTime) }}</span>
          <span v-if="isActive" class="sub">● 每 3s 自动刷新</span>
          <div class="spacer" style="flex: 1"></div>
          <button
            v-if="run.phase === 'Failed' || run.message"
            class="btn btn-pearl btn-sm"
            title="运行级：整条流水线重新投递（复用同名 PipelineRun CR，换发新的运行令牌）。只需重跑单个任务时请在 DAG 中选中该任务，用「重跑任务（含下游）」。"
            @click="redispatch"
          >↻ 重新投递</button>
          <template v-if="canCancel">
            <button
              v-if="!confirmingCancel"
              class="btn btn-danger btn-sm"
              :disabled="cancelling"
              @click="cancelRun"
            >
              取消运行
            </button>
            <template v-else>
              <button class="btn btn-danger btn-sm" :disabled="cancelling" @click="cancelRun">
                {{ cancelling ? '取消中…' : '确认取消？' }}
              </button>
              <button class="btn btn-pearl btn-sm" :disabled="cancelling" @click="confirmingCancel = false">
                返回
              </button>
            </template>
          </template>
        </div>
        <div v-if="run.message" class="err-box" style="margin-top: 10px">{{ run.message }}</div>
      </div>

      <!-- DAG 横向流 -->
      <h2 class="h2">DAG 执行图</h2>
      <div class="card">
        <div class="legend">
          <span><i class="dot succ"></i>成功</span>
          <span><i class="dot run"></i>运行中</span>
          <span><i class="dot pend"></i>待执行</span>
          <span><i class="dot fail"></i>失败</span>
        </div>
        <div class="dag">
          <template v-for="(g, gi) in stageGroups" :key="gi">
            <div class="stage-col">
              <div class="stage-label">{{ g.stage }}</div>
              <div role="button" tabindex="0"
                v-for="t in g.tasks"
                :key="t.id"
                class="node"
                :class="[nodeClass(t), { sel: selected?.id === t.id }]"
                @click="selected = t" @keydown.enter="selected = t"
              >
                <div class="nname"><span class="nico">{{ typeIcon(t) }}</span>{{ t.taskName }}</div>
                <div class="nstatus"><StatusBadge :phase="t.phase" /></div>
              </div>
            </div>
            <div v-if="gi < stageGroups.length - 1" class="arrow" :class="{ done: g.tasks.every((t) => t.phase === 'Succeeded') }">→</div>
          </template>
        </div>
      </div>

      <!-- 选中任务详情 + 日志面板 -->
      <h2 class="h2">任务详情</h2>
      <div class="detail-grid">
        <div class="card">
          <template v-if="selected">
            <div style="display: flex; justify-content: space-between; align-items: center">
              <b>{{ selected.taskName }}</b>
              <StatusBadge :phase="selected.phase" />
            </div>
            <div class="kv-list">
              <div class="row"><span>类型</span><span><span class="chip">{{ TASK_TYPE_META[selected.type]?.nature ?? selected.type }}</span></span></div>
              <div class="row"><span>阶段</span><span>{{ selected.stageName }}</span></div>
              <div class="row"><span>耗时</span><span>{{ duration(selected) }}</span></div>
              <div class="row"><span>重试次数</span><span>{{ selected.retryCount }}</span></div>
              <div class="row">
                <span>退出码</span>
                <span class="mono" :style="{ color: selected.exitCode === 0 ? 'var(--succeeded-fg)' : selected.exitCode ? 'var(--failed-fg)' : 'inherit' }">
                  {{ selected.exitCode ?? '—' }}
                </span>
              </div>
              <div class="row"><span>开始</span><span class="mono">{{ fmtTime(selected.startTime) }}</span></div>
              <div class="row"><span>结束</span><span class="mono">{{ fmtTime(selected.completionTime) }}</span></div>
            </div>
            <div v-if="selected.message" class="err-box">{{ selected.message }}</div>
            <div v-if="selected.type === 'Approval' && (waitingApproval || selected.phase === 'Running')" class="toolbar">
              <button class="btn btn-primary btn-sm" @click="openApproval(selected)">审批决策</button>
            </div>
            <div v-if="isTaskRerunnable(selected.phase)" class="toolbar">
              <button
                class="btn btn-pearl btn-sm"
                title="任务级：只重跑该任务及其下游任务，重建 TaskRun 产生新代际并换发新的运行令牌；其他并行任务不受影响。"
                @click="rerunTask(selected)"
              >↻ 重跑任务（含下游）</button>
            </div>
            <!-- 执行历史：每次 rerun 前的终态代际归档；当前代在上面 TaskRun 详情里。 -->
            <div class="attempts-head">
              <b>执行历史</b>
              <span class="sub mono">{{ attempts.length ? `当前第 ${attempts.length + 1} 代 · 历史 ${attempts.length} 代` : '暂无重跑记录' }}</span>
            </div>
            <div v-if="attemptsLoading" class="empty">加载中…</div>
            <div v-else-if="attempts.length" class="attempts">
              <div v-for="(a, i) in attempts" :key="a.id" class="attempt-row">
                <span class="mono">第 {{ i + 1 }} 次</span>
                <StatusBadge :phase="a.phase" />
                <span class="sub mono">{{ fmtTime(a.startTime) }}</span>
                <span v-if="a.message" class="attempt-msg" :title="a.message">{{ a.message }}</span>
              </div>
            </div>
          </template>
          <div v-else class="empty">点击 DAG 节点查看详情</div>
        </div>

        <div class="card log-panel">
          <div class="log-head">
            <b>日志</b>
            <span v-if="isActive && logs.length" class="live-dot" title="运行活跃，日志随轮询实时刷新">● 实时</span>
            <span class="sub mono">{{ selected ? selected.taskName : '运行级' }}</span>
            <span style="flex: 1"></span>
            <button v-if="logTruncated" class="btn btn-pearl btn-sm" @click="toggleLog">
              {{ logExpanded ? '折叠' : '展开全部' }}
            </button>
            <button class="btn btn-pearl btn-sm" :disabled="!logs.length" @click="downloadLog">下载</button>
            <button class="btn btn-pearl btn-sm" :disabled="logLoading" @click="loadLogs">刷新</button>
          </div>
          <pre v-if="logs.length" class="log-out">{{ displayLogText }}</pre>
          <div v-else-if="logLoading" class="empty">加载中…</div>
          <div v-else class="empty">
            {{ isActive ? '任务运行中，日志流实时回传中…' : '暂无日志' }}
          </div>
        </div>
      </div>
    </template>

    <!-- 审批弹窗 -->
    <Modal :open="approvalModal" :title="`审批 · ${selected?.taskName ?? ''}`" @close="approvalModal = false">
      <div class="field">
        <label>审批意见</label>
        <textarea v-model="approvalReason" class="input" placeholder="可选"></textarea>
      </div>
      <template #foot>
        <button class="btn btn-danger" :disabled="approving" @click="decide(false)">拒绝</button>
        <button class="btn btn-primary" :disabled="approving" @click="decide(true)">✓ 批准</button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.legend { display: flex; gap: 16px; font-size: 12px; color: var(--sub); margin-bottom: 14px; }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }
.dot.succ { background: var(--succeeded-fg); }
.dot.run { background: var(--running-fg); }
.dot.pend { background: var(--pending-fg); }
.dot.fail { background: var(--failed-fg); }
.dag { display: flex; align-items: flex-start; overflow-x: auto; padding-bottom: 4px; }
.stage-col { flex: 0 0 190px; }
.stage-label { font-size: 12px; color: var(--sub); font-weight: 600; margin-bottom: 8px; }
.node {
  border-radius: 10px; padding: 12px; background: var(--surface); cursor: pointer;
  border: 1.5px solid var(--hairline); margin-bottom: 8px; transition: 0.15s;
}
.node.sel { box-shadow: 0 0 0 3px var(--action-blue-soft); }
.node.succ { border-color: var(--succeeded-fg); }
.node.run { border: 2px solid var(--action-blue); }
.node.pend { border: 1px dashed var(--pending-fg); }
.node.fail { border-color: var(--failed-fg); }
.nname { font-weight: 600; font-size: 13px; display: flex; align-items: center; gap: 6px; margin-bottom: 6px; }
.nico { font-size: 12px; }
.arrow {
  flex: 0 0 36px; display: flex; align-items: center; justify-content: center;
  color: var(--sub); font-size: 18px; padding-top: 60px;
}
.arrow.done { color: var(--succeeded-fg); }
.detail-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; align-items: start; }
.kv-list { margin-top: 12px; }
.kv-list .row {
  display: flex; justify-content: space-between; gap: 16px;
  padding: 8px 0; border-bottom: 1px solid var(--sub-hairline); font-size: 13px;
}
.kv-list .row span:first-child { color: var(--sub); }
.attempts-head {
  display: flex; justify-content: space-between; align-items: center;
  margin-top: 18px; padding-top: 12px; border-top: 1px solid var(--sub-hairline);
}
.attempts { margin-top: 6px; }
.attempt-row {
  display: flex; align-items: center; gap: 8px;
  padding: 7px 0; border-bottom: 1px solid var(--sub-hairline); font-size: 12px;
}
.attempt-msg {
  flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: var(--failed-fg);
}
.log-panel { min-height: 220px; }
.log-head { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
.live-dot { color: var(--running-fg, #1673ff); font-size: 12px; animation: log-pulse 1.6s ease-in-out infinite; }
@keyframes log-pulse { 50% { opacity: 0.35; } }
.log-out {
  margin: 0;
  padding: 12px;
  background: var(--term-bg);
  color: var(--term-fg);
  border-radius: 8px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 360px;
  overflow: auto;
}
</style>
