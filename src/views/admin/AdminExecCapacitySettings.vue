<script setup lang="ts">
// 执行容量（hub#106）：底座集群同时运行的 exec Job 上限。管理员可在线调整，
// 无需重新部署；下调不会终止正在运行的任务，只是不再领取新的，直到在跑数
// 自然降到上限以下。未保存过时显示部署默认值。
import { onMounted, ref } from 'vue'
import { platformApi, type ExecCapacity } from '@/api/platform'
import { apiErrorMessage } from '@/utils/httpError'
import { showToast } from '@/utils/toast'

const MIN_JOBS = 1
const MAX_JOBS = 500
/** 加载失败/端点缺失时的占位：与 hub 部署默认一致，仅为让输入框有合理初值。 */
const FALLBACK_JOBS = 8

const maxConcurrentJobs = ref<number>(FALLBACK_JOBS)
const savedValue = ref<number | null>(null)
const loading = ref(false)
const saving = ref(false)

const dirty = ref(false)

function clamp(v: number): number {
  if (!Number.isFinite(v)) return MIN_JOBS
  return Math.min(MAX_JOBS, Math.max(MIN_JOBS, Math.round(v)))
}

async function load() {
  loading.value = true
  try {
    const c = await platformApi.getExecCapacity()
    maxConcurrentJobs.value = clamp(Number(c.maxConcurrentJobs))
    savedValue.value = maxConcurrentJobs.value
  } catch {
    // 端点缺失或无权限时保留占位值；保存会被服务端再校验一次。
    maxConcurrentJobs.value = FALLBACK_JOBS
    savedValue.value = null
  } finally {
    loading.value = false
  }
}

function onInput(e: Event) {
  const v = Number((e.target as HTMLInputElement).value)
  maxConcurrentJobs.value = Number.isFinite(v) ? v : MIN_JOBS
  dirty.value = true
}

async function save() {
  const n = clamp(maxConcurrentJobs.value)
  maxConcurrentJobs.value = n
  saving.value = true
  try {
    const saved: ExecCapacity = await platformApi.updateExecCapacity({ maxConcurrentJobs: n })
    maxConcurrentJobs.value = clamp(Number(saved.maxConcurrentJobs))
    savedValue.value = maxConcurrentJobs.value
    dirty.value = false
    showToast('执行容量已保存并生效', 'info')
  } catch (e) {
    showToast(`保存失败：${apiErrorMessage(e)}`, 'error')
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="card" style="max-width: 640px">
    <h2 class="h2" style="margin: 0 0 10px">执行容量</h2>
    <p class="muted" style="margin-top: 0">
      平台在同一时间最多运行这么多任务执行单元。调大可让排队任务更快开始，调小可为集群上的其他服务留出资源。
      <strong>调小不会中断正在运行的任务</strong>，只是暂停领取新任务，直到运行中的数量降到新上限以内。
    </p>
    <div class="field" style="margin-bottom: 12px">
      <label>同时运行上限</label>
      <input
        class="input"
        type="number"
        :min="MIN_JOBS"
        :max="MAX_JOBS"
        step="1"
        :value="maxConcurrentJobs"
        :disabled="loading || saving"
        @input="onInput"
      />
      <p class="muted" style="margin: 4px 0 0">可填 {{ MIN_JOBS }}–{{ MAX_JOBS }}。</p>
    </div>
    <div style="display: flex; align-items: center; gap: 12px">
      <button class="btn btn-primary" :disabled="saving || loading || !dirty" @click="save">
        {{ saving ? '保存中…' : '保存执行容量' }}
      </button>
      <span v-if="savedValue !== null" class="muted">当前生效：{{ savedValue }}</span>
    </div>
  </div>
</template>
