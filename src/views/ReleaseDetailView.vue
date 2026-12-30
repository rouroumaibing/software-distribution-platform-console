<script setup lang="ts">
// 发布/灰度详情(CONSOLE-LAYOUT §3.6)：步骤器 + 任务进度 + 控制按钮(G4 端点已接)。
// 灰度回流（RUNNER-REFLUX-SPEC §3）：percent 优先用 hub 落库的真实权重快照
// （runner 上报 CurrentWeight → rollout_runs），任务完成数只作无快照时的降级近似。
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import StatusBadge from '@/components/StatusBadge.vue'
import HighRiskConfirm from '@/components/HighRiskConfirm.vue'
import { runApi, streamReleaseSnapshots, type PipelineRun, type TaskRun } from '@/api/run'
import { releaseApi, type RolloutRun } from '@/api/release'
import { showToast } from '@/utils/toast'
import { apiErrorMessage } from '@/utils/httpError'

const route = useRoute()
const runId = route.params.id as string

const run = ref<PipelineRun>()
const tasks = ref<TaskRun[]>([])
const snapshots = ref<RolloutRun[]>([])
const loading = ref(true)
const controlling = ref(false)
let timer: ReturnType<typeof setInterval> | undefined
let snapshotStream: AbortController | undefined

async function pollOnce() {
  if (!run.value) return
  const p = await runApi.progress(runId)
  run.value.phase = p.phase
  tasks.value = p.tasks
  try {
    snapshots.value = await releaseApi.listByRun(runId)
  } catch {
    /* 快照读取失败不影响进度展示 */
  }
}

onMounted(async () => {
  run.value = await runApi.get(runId)
  tasks.value = await runApi.listTasks(runId)
  loading.value = false
  timer = setInterval(async () => {
    if (run.value && ['Running', 'Pending', 'WaitingApproval'].includes(run.value.phase)) {
      await pollOnce()
    }
  }, 3000)
  // 灰度快照 SSE（PERFORMANCE-100X P-1）：真实权重变化即时推送（步宽调节的
  // 反馈环延迟 3s → 事件到达即刷新）；3s 轮询兜底保留，SSE 失败静默。
  snapshotStream = streamReleaseSnapshots(runId, {
    onSnapshots: (rows) => {
      snapshots.value = rows as RolloutRun[]
    },
    onError: () => {
      /* SSE 失败静默：3s 轮询兜底仍在 */
    },
  })
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
  snapshotStream?.abort()
})

// Release 任务即发布单元。
const releaseTasks = computed(() => tasks.value.filter((t) => t.type === 'Release'))

// 灰度终态集合——与 hub 唯一定义对齐（runnerapi.IsRolloutTerminal：Healthy / Degraded /
// Failed / RolledBack）。RollingBack 是过渡态（已决定回退、金丝雀尚未缩到 0），不是终态；
// 这里多写或少写一个都会让「暂停」按钮在错误的时机可点/不可点。
const ROLLOUT_TERMINAL = ['Healthy', 'Degraded', 'Failed', 'RolledBack']

// 真实权重：该 run 的灰度快照里「进行中/最新」一行的 currentWeight；快照缺
// 席（旧 runner / 尚未上报）时退回任务完成数近似（原有行为）。
const snapshotWeight = computed(() => {
  if (snapshots.value.length === 0) return undefined
  const active = snapshots.value.find((s) => !ROLLOUT_TERMINAL.includes(s.phase))
  return (active ?? snapshots.value[0]).currentWeight
})

const doneCount = computed(() => tasks.value.filter((t) => t.phase === 'Succeeded').length)
const approxPercent = computed(() =>
  tasks.value.length === 0 ? 0 : Math.round((doneCount.value / tasks.value.length) * 100),
)
const percent = computed(() => snapshotWeight.value ?? approxPercent.value)

// 控制目标:第一个「仍在发布中」的 Release 任务(pause/promote/rollback 都打给它)。
// 灰度场景下 Release 任务的 Job 跑完即是 Succeeded，但发布并未结束——进度在
// rollout_runs 里（Progressing / Paused / RollingBack…）。所以判据是二者之一：
// 任务 phase 非终态，或该任务的灰度快照尚未进入终态。只看任务 phase 会让
// 「暂停」在灰度进行中就被禁用，等于 UI 永远发不出 pause。
const TASK_TERMINAL = ['Succeeded', 'Failed', 'Skipped']
const activeRolloutTaskIds = computed(
  () => new Set(snapshots.value.filter((s) => !ROLLOUT_TERMINAL.includes(s.phase)).map((s) => s.taskRunId)),
)
const controlTarget = computed(
  () =>
    releaseTasks.value.find(
      (t) => !TASK_TERMINAL.includes(t.phase) || activeRolloutTaskIds.value.has(t.id),
    ),
)

const ACTION_LABEL: Record<string, string> = { pause: '暂停', promote: '晋升', rollback: '回滚' }

// 高危确认（ui-12 §4.4）：promote/rollback 必须走 HighRiskConfirm（必填原因
// + 可选工单号，hub 落审计）；pause 非终态改动，保留直接下发。
const riskOpen = ref(false)
const riskAction = ref<'promote' | 'rollback'>('promote')

const RISK_DESC: Record<string, string> = {
  promote: '晋升会把金丝雀推进到下一步权重（生产流量占比上升）。此操作写入审计。',
  rollback: '回滚会把金丝雀流量回到 0%，该发布不可再晋升（终态 RolledBack）。此操作写入审计。',
}

function control(action: 'pause' | 'promote' | 'rollback') {
  const task = controlTarget.value
  if (!task) {
    showToast('没有进行中的发布任务可控制', 'error')
    return
  }
  if (action === 'pause') {
    void doControl(action)
    return
  }
  riskAction.value = action
  riskOpen.value = true
}

async function doControl(action: 'pause' | 'promote' | 'rollback', audit?: { reason?: string; ticket?: string }) {
  const task = controlTarget.value
  if (!task) {
    showToast('没有进行中的发布任务可控制', 'error')
    return
  }
  controlling.value = true
  try {
    await runApi.rollout(runId, task.taskName, action, audit)
    showToast(`已下发${ACTION_LABEL[action]}指令到 ${task.taskName}`, 'info')
    await pollOnce()
  } catch (e) {
    showToast(`${ACTION_LABEL[action]}指令下发失败：${apiErrorMessage(e)}`, 'error')
  } finally {
    controlling.value = false
  }
}

function onRiskConfirm(a: { reason: string; ticket: string }) {
  riskOpen.value = false
  void doControl(riskAction.value, a)
}

const steps = computed(() => {
  const p = percent.value
  return [
    { label: '10%', state: p >= 10 ? 'done' : p > 0 ? 'active' : 'todo' },
    { label: '50%', state: p >= 50 ? 'done' : p >= 10 ? 'active' : 'todo' },
    { label: '100%', state: p >= 100 ? 'done' : p >= 50 ? 'active' : 'todo' },
  ]
})
</script>

<template>
  <div>
    <div v-if="loading" class="loading">加载中…</div>
    <template v-else-if="run">
      <div class="page-head">
        <div class="crumb">发布 / <b>{{ run.crName || run.id.slice(0, 8) }}</b></div>
        <h1 class="title">灰度发布</h1>
        <div style="margin-top: 8px; display: flex; gap: 14px; align-items: center">
          <StatusBadge :phase="run.phase" />
          <span class="sub">策略：金丝雀 10% → 50% → 100%</span>
        </div>
      </div>

      <div class="card">
        <div class="steps">
          <div v-for="(s, i) in steps" :key="i" class="step" :class="s.state">
            <div class="circle">{{ s.state === 'done' ? '✓' : s.label.replace('%', '') }}</div>
            <div class="lbl">{{ s.label }}</div>
          </div>
        </div>
        <div class="progress"><i :style="{ width: percent + '%' }"></i></div>
        <div class="metrics">
          <div class="metric"><div class="ml">任务完成</div><div class="mv">{{ doneCount }} / {{ tasks.length }}</div></div>
          <div class="metric"><div class="ml">发布单元</div><div class="mv">{{ releaseTasks.length }}</div></div>
          <div class="metric">
            <div class="ml">失败任务</div>
            <div class="mv" :style="{ color: tasks.some((t) => t.phase === 'Failed') ? 'var(--failed-fg)' : 'var(--succeeded-fg)' }">
              {{ tasks.filter((t) => t.phase === 'Failed').length }}
            </div>
          </div>
        </div>
        <div class="toolbar" style="margin-top: 18px">
          <button
            class="btn btn-pearl"
            :disabled="controlling || !controlTarget"
            :title="controlTarget ? `暂停 ${controlTarget.taskName} 在当前权重` : '没有进行中的发布任务'"
            @click="control('pause')"
          >⏸ 暂停</button>
          <button
            class="btn btn-primary"
            :disabled="controlling || !controlTarget"
            :title="controlTarget ? `晋升 ${controlTarget.taskName} 到下一步` : '没有进行中的发布任务'"
            @click="control('promote')"
          >⤴ 晋升</button>
          <button
            class="btn btn-danger"
            :disabled="controlling || !controlTarget"
            :title="controlTarget ? `回滚 ${controlTarget.taskName}` : '没有进行中的发布任务'"
            @click="control('rollback')"
          >↩ 回滚</button>
          <span v-if="controlTarget" class="sub" style="margin-left: 8px">
            控制目标：<b>{{ controlTarget.taskName }}</b>
          </span>
          <span v-else class="sub" style="margin-left: 8px">当前没有进行中的 Release 任务</span>
        </div>
      </div>

      <HighRiskConfirm
        :open="riskOpen"
        :title="`${ACTION_LABEL[riskAction]} · ${controlTarget?.taskName ?? ''}`"
        :description="RISK_DESC[riskAction]"
        :confirm-label="`确认${ACTION_LABEL[riskAction]}`"
        @close="riskOpen = false"
        @confirm="onRiskConfirm"
      />

      <h2 class="h2">发布单元</h2>
      <div class="card flush">
        <div v-if="releaseTasks.length === 0" class="empty">本次运行没有 Release 类型任务</div>
        <table v-else class="table">
          <thead><tr><th>任务</th><th>阶段</th><th>状态</th><th>退出码</th></tr></thead>
          <tbody>
            <tr v-for="t in releaseTasks" :key="t.id">
              <td><b>{{ t.taskName }}</b></td>
              <td>{{ t.stageName }}</td>
              <td><StatusBadge :phase="t.phase" /></td>
              <td class="mono">{{ t.exitCode ?? '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>

<style scoped>
.steps { display: flex; align-items: center; margin-top: 10px; }
.step { flex: 1; text-align: center; position: relative; }
.step .circle {
  width: 30px; height: 30px; border-radius: 50%; margin: 0 auto 8px;
  display: grid; place-items: center; font-size: 13px; font-weight: 700;
  border: 2px solid var(--hairline); background: var(--surface); color: var(--sub);
}
.step.done .circle { background: var(--succeeded-bg); border-color: var(--succeeded-fg); color: var(--succeeded-fg); }
.step.active .circle { background: var(--running-bg); border-color: var(--action-blue); color: var(--action-blue); }
.step .lbl { font-size: 12px; color: var(--sub); }
.step.active .lbl { color: var(--action-blue); font-weight: 600; }
.step:not(:last-child)::after {
  content: ""; position: absolute; top: 15px; left: 50%; width: 100%; height: 2px;
  background: var(--hairline); z-index: -1;
}
.progress { height: 8px; border-radius: 9999px; background: var(--parchment); overflow: hidden; margin-top: 20px; }
.progress > i { display: block; height: 100%; background: var(--action-blue); border-radius: 9999px; transition: width 0.4s; }
.metrics { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; margin-top: 16px; }
.metric { background: var(--parchment); border-radius: 10px; padding: 14px; }
.metric .ml { font-size: 12px; color: var(--sub); }
.metric .mv { font-size: 22px; font-weight: 700; margin-top: 4px; }
</style>
