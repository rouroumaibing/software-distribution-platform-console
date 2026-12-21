<script setup lang="ts">
// 配置版本历史抽屉：版本列表 → 详情 / 两版 diff → 载入旧版。scope 由父组件
// 决定（单个环境）；载入旧版只把该版本的 overrides 填入编辑器，不直写 hub，
// 保存时才追加新版本，历史只追加不改写。
import { computed, ref, watch } from 'vue'
import Drawer from '@/components/Drawer.vue'
import {
  envConfigApi,
  type EffectiveConfig,
  type EnvConfigDiff,
  type EnvConfigVersionSummary,
} from '@/api/envconfig'
import { showToast } from '@/utils/toast'

const props = defineProps<{
  open: boolean
  componentId: string
  envId: string
  currentVersion: number
}>()
const emit = defineEmits<{ close: []; rollback: [version: number] }>()

const versions = ref<EnvConfigVersionSummary[]>([])
const loading = ref(false)
const view = ref<'list' | 'detail' | 'diff'>('list')
const detail = ref<EffectiveConfig | null>(null)
const diffA = ref(0)
const diffB = ref(0)
const diff = ref<EnvConfigDiff | null>(null)

function resetView() {
  view.value = 'list'
  detail.value = null
  diff.value = null
  diffA.value = 0
  diffB.value = 0
}

async function load() {
  loading.value = true
  try {
    versions.value = await envConfigApi.listVersions(props.componentId, props.envId)
  } catch (e: any) {
    showToast('版本列表加载失败：' + (e?.response?.data?.error ?? e?.message ?? '未知错误'), 'error')
  } finally {
    loading.value = false
  }
}

watch(
  () => props.open,
  (v) => {
    if (v) {
      resetView()
      if (props.envId) void load()
    }
  },
)

watch(
  () => props.envId,
  (v) => {
    if (props.open && v) {
      resetView()
      void load()
    }
  },
)

async function openDetail(v: EnvConfigVersionSummary) {
  loading.value = true
  try {
    detail.value = await envConfigApi.getVersion(props.componentId, props.envId, v.version)
    view.value = 'detail'
  } catch (e: any) {
    showToast('版本详情加载失败：' + (e?.response?.data?.error ?? e?.message ?? ''), 'error')
  } finally {
    loading.value = false
  }
}

function openDiff() {
  if (!diffA.value || !diffB.value || diffA.value === diffB.value) {
    showToast('请选择两个不同版本', 'error')
    return
  }
  void runDiff()
}

async function runDiff() {
  loading.value = true
  try {
    diff.value = await envConfigApi.diff(props.componentId, props.envId, diffA.value, diffB.value)
    view.value = 'diff'
  } catch (e: any) {
    showToast('diff 加载失败：' + (e?.response?.data?.error ?? e?.message ?? ''), 'error')
  } finally {
    loading.value = false
  }
}

/** 载入旧版 = 交给父组件把 overrides 填入编辑器；用户核对后保存才产生新版本。 */
function loadVersion(v: number) {
  emit('rollback', v)
  emit('close')
}

/** 旧版 detail 以叶子路径平铺，secret 键只显示引用。 */
const detailLeaves = computed(() => {
  const d = detail.value
  if (!d) return []
  const out: Array<{ path: string; value: string; secret?: string }> = []
  const walk = (doc: Record<string, unknown>, prefix: string) => {
    for (const [k, v] of Object.entries(doc)) {
      const path = prefix ? `${prefix}.${k}` : k
      if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
        walk(v as Record<string, unknown>, path)
        continue
      }
      out.push({ path, value: Array.isArray(v) ? v.join(',') : v === null ? 'null' : String(v) })
    }
  }
  walk(d.merged, '')
  for (const p of Object.keys(d.secretRefs ?? {})) {
    if (!out.some((r) => r.path === p)) out.push({ path: p, value: '', secret: `${d.secretRefs[p].secret} / ${d.secretRefs[p].key}` })
  }
  return out.sort((a, b) => a.path.localeCompare(b.path))
})

const fmtTime = (s?: string) => (s ? new Date(s).toLocaleString() : '—')
const changeLabel = (c: EnvConfigDiff['keys'][number]['change']) =>
  c === 'added' ? '新增' : c === 'removed' ? '删除' : '修改'
</script>

<template>
  <Drawer :open="open" title="配置版本历史" :width="640" @close="emit('close')">
    <div v-if="!envId" class="empty">请先选择环境。</div>
    <template v-else>
      <div class="cv-toolbar">
        <span class="sub">当前 v{{ currentVersion }} · 历史只追加</span>
        <template v-if="view === 'list'">
          <select v-model="diffA" class="select cv-pick">
            <option :value="0" disabled>对比 A</option>
            <option v-for="v in versions" :key="v.id" :value="v.version">v{{ v.version }}</option>
          </select>
          <span class="sub">→</span>
          <select v-model="diffB" class="select cv-pick">
            <option :value="0" disabled>对比 B</option>
            <option v-for="v in versions" :key="v.id" :value="v.version">v{{ v.version }}</option>
          </select>
          <button class="btn btn-pearl" @click="openDiff">diff</button>
        </template>
        <button v-else class="btn btn-pearl" @click="view = 'list'">← 返回列表</button>
      </div>

      <div v-if="loading" class="loading">加载中…</div>

      <!-- 版本列表 -->
      <template v-else-if="view === 'list'">
        <div v-if="versions.length === 0" class="empty">
          该环境尚无版本。首次保存配置后会出现 v1。
        </div>
        <table v-else class="table">
          <thead>
            <tr><th>版本</th><th>说明</th><th>操作人</th><th>时间</th><th></th></tr>
          </thead>
          <tbody>
            <tr v-for="v in versions" :key="v.id">
              <td class="mono"><b>v{{ v.version }}</b><span v-if="v.version === currentVersion" class="badge b-run cv-cur">当前</span></td>
              <td>{{ v.comment || '—' }}</td>
              <td class="mono sub">{{ v.createdBy?.slice(0, 12) ?? '—' }}</td>
              <td class="sub">{{ fmtTime(v.createdAt) }}</td>
              <td style="white-space: nowrap">
                <a @click="openDetail(v)">详情</a>
                <template v-if="v.version !== currentVersion">
                  · <a @click="loadVersion(v.version)">载入到编辑器</a>
                </template>
              </td>
            </tr>
          </tbody>
        </table>
      </template>

      <!-- 版本详情（merged 视图；secret 只显示引用） -->
      <template v-else-if="view === 'detail' && detail">
        <div class="sub" style="margin-bottom: 10px">
          v{{ detail.version }} · {{ detail.comment || '（无说明）' }} · 已覆盖 {{ detail.overridden.length }}
        </div>
        <table class="table">
          <thead>
            <tr><th>键</th><th>值</th><th>状态</th></tr>
          </thead>
          <tbody>
            <tr v-for="r in detailLeaves" :key="r.path">
              <td class="mono"><b>{{ r.path }}</b></td>
              <td class="mono">
                <template v-if="r.secret">🔒 {{ r.secret }}</template>
                <template v-else>{{ r.value }}</template>
              </td>
              <td>
                <span v-if="r.secret" class="badge b-pend">secret</span>
                <span v-else-if="detail.overridden.includes(r.path)" class="badge b-run">已覆盖</span>
                <span v-else class="sub">默认</span>
              </td>
            </tr>
          </tbody>
        </table>
      </template>

      <!-- 两版 diff -->
      <template v-else-if="view === 'diff' && diff">
        <div class="sub" style="margin-bottom: 10px">
          v{{ diff.fromVersion }} → v{{ diff.toVersion }}
          <span v-if="diff.identical"> · 两版完全一致</span>
          <span v-else>
            · 新增 <b>{{ diff.summary.added }}</b> / 删除 <b>{{ diff.summary.removed }}</b> / 修改
            <b>{{ diff.summary.modified }}</b>
          </span>
        </div>
        <table v-if="diff.keys.length" class="table">
          <thead>
            <tr><th>键</th><th>变更</th><th>v{{ diff.fromVersion }}</th><th>v{{ diff.toVersion }}</th></tr>
          </thead>
          <tbody>
            <tr v-for="k in diff.keys" :key="k.key">
              <td class="mono"><b>{{ k.key }}</b></td>
              <td><span :class="'diff-' + k.change">{{ changeLabel(k.change) }}</span></td>
              <td class="mono">{{ k.fromValue ?? '—' }}</td>
              <td class="mono">{{ k.toValue ?? '—' }}</td>
            </tr>
          </tbody>
        </table>
      </template>
    </template>
  </Drawer>
</template>

<style scoped>
.cv-toolbar {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-bottom: 14px;
  flex-wrap: wrap;
}
.cv-pick { width: auto; }
.cv-cur { margin-left: 6px; }
.diff-added {
  color: var(--succeeded-fg, #2f9e44);
  font-weight: 600;
}
.diff-removed {
  color: var(--failed-fg, #c0392b);
  font-weight: 600;
}
.diff-modified {
  color: var(--warning-fg, #b7791f);
  font-weight: 600;
}
</style>
