<script setup lang="ts">
// 配置 Tab：每环境一份 values 文档。键表是单一真相源——行集合 = chart 默认叶子 ∪ 环境
// 覆盖叶子 ∪ secret 引用键；覆盖列空 = 用默认，保存时按类型列转换后组装 overrides 整
// 文档 PUT。导入填充键表、导出带默认值注释的 YAML；回滚 = 取旧版 overrides 填入编辑器。
import { computed, onMounted, ref, watch } from 'vue'
import Modal from '@/components/Modal.vue'
import ConfigVersionDrawer from '@/components/ConfigVersionDrawer.vue'
import { envConfigApi, type EffectiveConfig, type SecretRef } from '@/api/envconfig'
import { environmentApi, type Environment } from '@/api/environment'
import { showToast } from '@/utils/toast'
import {
  buildRows, inputOf, rowsToOverrides, validateSecretRef,
  type ScalarKind, type ValueRow, type ValuesDoc,
} from '@/utils/valuesdoc'
import { exportOverrides, parseValuesYAML } from '@/utils/valuesio'

const props = defineProps<{ componentId: string }>()

const envs = ref<Environment[]>([])
const envId = ref('')
const config = ref<EffectiveConfig | null>(null)
const loading = ref(true)
const saving = ref(false)
const dirty = ref(false)

// 编辑态：路径 → 输入框字符串；路径 → 类型（覆盖值类型，chart 无默认或用户改类型时）。
const inputs = ref<Record<string, string>>({})
const kinds = ref<Record<string, ScalarKind>>({})
const filter = ref('')
const showOnlyOverridden = ref(false)

const envName = (id?: string) => envs.value.find((e) => e.id === id)?.name ?? (id ? id.slice(0, 8) : '—')

const rows = computed<ValueRow[]>(() =>
  config.value
    ? buildRows(config.value.chartValues, config.value.overrides, config.value.secretRefs, config.value)
    : [],
)

const visibleRows = computed(() => {
  const q = filter.value.trim().toLowerCase()
  return rows.value.filter((r) => {
    if (showOnlyOverridden.value && !r.status.overridden && !r.isSecret && !r.status.isStale) return false
    if (q && !r.path.toLowerCase().includes(q)) return false
    return true
  })
})

const overriddenCount = computed(() => rows.value.filter((r) => r.status.overridden).length)
const secretCount = computed(() => rows.value.filter((r) => r.isSecret).length)

/** 从生效视图重置编辑态（加载 / 切环境 / 回滚后）。 */
function resetInputs(overrides: ValuesDoc, extraKinds: Record<string, ScalarKind> = {}) {
  const next: Record<string, string> = {}
  const nextKinds: Record<string, ScalarKind> = {}
  for (const r of buildRows(config.value?.chartValues ?? {}, overrides, config.value?.secretRefs ?? {}, config.value ?? {})) {
    if (r.overrideValue !== undefined) next[r.path] = inputOf(r.overrideValue)
    if (r.overrideKind && r.overrideKind !== 'null') nextKinds[r.path] = r.overrideKind
  }
  inputs.value = next
  kinds.value = { ...nextKinds, ...extraKinds }
  dirty.value = false
}

async function load() {
  loading.value = true
  try {
    if (!envs.value.length) {
      envs.value = (await environmentApi.list({ componentId: props.componentId, page: 1, pageSize: 100 }).catch(() => ({ items: [] }))).items
    }
    if (!envId.value && envs.value.length) envId.value = envs.value[0].id
    if (!envId.value) {
      config.value = null
      return
    }
    config.value = await envConfigApi.get(props.componentId, envId.value)
    resetInputs(config.value.overrides)
  } catch (e: any) {
    showToast('加载失败：' + (e?.response?.data?.error ?? e?.message ?? '未知错误'), 'error')
  } finally {
    loading.value = false
  }
}

onMounted(load)
watch(envId, () => { if (envId.value) load() })

function kindFor(r: ValueRow): ScalarKind {
  return kinds.value[r.path] ?? r.overrideKind ?? r.defaultKind ?? 'string'
}

function setKind(r: ValueRow, k: ScalarKind) {
  kinds.value = { ...kinds.value, [r.path]: k }
  dirty.value = true
}

function clearOverride(r: ValueRow) {
  const next = { ...inputs.value }
  delete next[r.path]
  inputs.value = next
  dirty.value = true
}

function resetToLoaded() {
  if (config.value) resetInputs(config.value.overrides)
}

/** 当前键表 → overrides 文档；类型转换失败时抛错给调用方。 */
function composeOverrides(): ValuesDoc {
  return rowsToOverrides(rows.value, inputs.value, kinds.value)
}

async function save(comment?: string) {
  if (!envId.value) return
  saving.value = true
  try {
    const overrides = composeOverrides()
    config.value = await envConfigApi.save(props.componentId, envId.value, {
      overrides,
      secretRefs: config.value?.secretRefs ?? {},
      comment,
    })
    resetInputs(config.value.overrides)
    showToast('配置已保存', 'info')
  } catch (e: any) {
    showToast('保存失败：' + (e?.response?.data?.error ?? e?.message ?? '未知错误'), 'error')
  } finally {
    saving.value = false
  }
}

// ---------- 新增覆盖键 ----------
const addOpen = ref(false)
const addForm = ref({ path: '', value: '', kind: 'string' as ScalarKind })

function openAdd() {
  addForm.value = { path: '', value: '', kind: 'string' }
  addOpen.value = true
}

function confirmAdd() {
  const p = addForm.value.path.trim()
  if (!p || /\s/.test(p) || p.startsWith('.') || p.endsWith('.') || p.includes('..')) {
    showToast('键路径不合法（点分隔，不含空格）', 'error')
    return
  }
  if (rows.value.some((r) => r.path === p)) {
    showToast('该键已在表中，直接编辑覆盖列即可', 'error')
    return
  }
  inputs.value = { ...inputs.value, [p]: addForm.value.value }
  kinds.value = { ...kinds.value, [p]: addForm.value.kind }
  dirty.value = true
  addOpen.value = false
}

// ---------- 引用 Secret（本地暂存，随「保存」一并提交 secretRefs） ----------
const refOpen = ref(false)
const refForm = ref({ path: '', ref: '', secret: '', key: '' })

function openRef() {
  refForm.value = { path: '', ref: '', secret: '', key: '' }
  refOpen.value = true
}

function confirmRef() {
  const f = refForm.value
  const overridePaths = rows.value.filter((r) => !r.isSecret).map((r) => r.path)
  const secretPaths = rows.value.filter((r) => r.isSecret).map((r) => r.path)
  // inputs 里暂存但还没进 rows 的「新增键」也属于 override，一并纳入互斥检查。
  const staged = Object.keys(inputs.value).filter((p) => inputs.value[p]?.trim() !== '')
  const err = validateSecretRef(f, new Set([...overridePaths, ...staged]), secretPaths)
  if (err) {
    showToast(err, 'error')
    return
  }
  const p = f.path.trim()
  const refs: Record<string, SecretRef> = { ...(config.value?.secretRefs ?? {}) }
  refs[p] = { ref: f.ref.trim(), secret: f.secret.trim(), key: f.key.trim() }
  config.value = { ...config.value!, secretRefs: refs }
  // 该键从现在起走 secretRefs：清掉可能的暂存输入，避免 rowsToOverrides 把它写回 overrides。
  const nextInputs = { ...inputs.value }
  const nextKinds = { ...kinds.value }
  delete nextInputs[p]
  delete nextKinds[p]
  inputs.value = nextInputs
  kinds.value = nextKinds
  dirty.value = true
  refOpen.value = false
}

// ---------- 导入 / 导出 ----------
const importOpen = ref(false)
const importText = ref('')

function doExport() {
  if (!config.value) return
  const header = `SDP env-config overrides · ${props.componentId}/${envName(envId.value)} · v${config.value.version}`
  const y = exportOverrides(composeOverrides(), config.value.chartValues, header)
  const blob = new Blob([y], { type: 'application/yaml' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `env-config-${envName(envId.value)}.yaml`
  a.click()
  URL.revokeObjectURL(a.href)
}

function openImport() {
  importText.value = ''
  importOpen.value = true
}

function onImportFile(ev: Event) {
  const f = (ev.target as HTMLInputElement).files?.[0]
  if (!f) return
  f.text().then((t) => { importText.value = t })
}

/** 导入 = 解析后合并进键表（同名键以导入为准），不直写 hub。 */
function confirmImport() {
  try {
    const imp = parseValuesYAML(importText.value)
    inputs.value = { ...inputs.value, ...imp.inputs }
    kinds.value = { ...kinds.value, ...imp.kinds }
    dirty.value = true
    importOpen.value = false
    const n = Object.keys(imp.leaves).length
    showToast(`已导入 ${n} 个键，请核对后保存`, 'info')
  } catch (e: any) {
    showToast(String(e?.message ?? e), 'error')
  }
}

// ---------- 回滚（前端编排：取旧版 overrides 填入编辑器） ----------
async function onRollback(v: number) {
  try {
    const old = await envConfigApi.getVersion(props.componentId, envId.value, v)
    resetInputs(old.overrides)
    dirty.value = true
    showToast(`已载入 v${v} 的覆盖，请核对后保存为新版本`, 'info')
  } catch (e: any) {
    showToast('载入版本失败：' + (e?.response?.data?.error ?? e?.message ?? '未知错误'), 'error')
  }
}

// ---------- secret 引用移除（立即保存，与「移除引用」链接的即时反馈一致） ----------
async function removeSecretRef(path: string) {
  if (!config.value || !envId.value) return
  const refs = { ...config.value.secretRefs }
  delete refs[path]
  saving.value = true
  try {
    config.value = await envConfigApi.save(props.componentId, envId.value, {
      overrides: composeOverrides(), secretRefs: refs,
    })
    resetInputs(config.value.overrides)
    showToast('已移除 secret 引用', 'info')
  } catch (e: any) {
    showToast('移除失败：' + (e?.response?.data?.error ?? e?.message ?? '未知错误'), 'error')
  } finally {
    saving.value = false
  }
}

const cvOpen = ref(false)
const fmt = (v: unknown) => (v === undefined ? '—' : Array.isArray(v) ? v.join(',') : v === null ? 'null' : String(v))
</script>

<template>
  <div>
    <div class="toolbar">
      <select v-model="envId" class="select" style="width: auto">
        <option v-for="e in envs" :key="e.id" :value="e.id">{{ e.name }}</option>
      </select>
      <input v-model="filter" class="input" style="width: 200px" placeholder="筛选键路径" />
      <label class="cfg-toggle">
        <input v-model="showOnlyOverridden" type="checkbox" /> 只看已覆盖/失效
      </label>
      <div class="spacer"></div>
      <button class="btn btn-pearl" @click="openImport">导入</button>
      <button class="btn btn-pearl" :disabled="!config" @click="doExport">导出</button>
      <button class="btn btn-pearl" title="版本历史 + diff + 载入旧版" @click="cvOpen = true">⟳ 版本历史</button>
      <button class="btn btn-pearl" @click="openAdd">＋ 新增键</button>
      <button class="btn btn-pearl" @click="openRef">＋ 引用 Secret</button>
      <button class="btn btn-primary" :disabled="!dirty || saving || !envId" @click="save()">保存</button>
    </div>

    <div v-if="!envs.length" class="card flush empty">
      该组件还没有环境。配置按环境保存，请先在「环境」页签创建一个环境。
    </div>
    <div v-else-if="loading" class="card flush loading">加载中…</div>
    <div v-else-if="!config" class="card flush empty">请选择环境。</div>
    <div v-else class="card flush">
      <div class="cfg-meta">
        <span>版本 <b>v{{ config.version }}</b></span>
        <span>已覆盖 <b>{{ overriddenCount }}</b></span>
        <span>chart 新增待处理 <b>{{ config.newKeys?.length ?? 0 }}</b></span>
        <span v-if="config.staleKeys?.length" class="cfg-stale">失效覆盖 <b>{{ config.staleKeys.length }}</b></span>
        <span v-if="secretCount">secret 引用 <b>{{ secretCount }}</b></span>
        <span v-if="dirty" class="badge b-warn">有未保存修改</span>
        <a v-if="dirty" class="link-btn" @click="resetToLoaded">还原</a>
        <span v-if="config.comment" class="cfg-comment">备注：{{ config.comment }}</span>
      </div>
      <div v-if="!config.version && !rows.length" class="empty">
        尚无配置。chart 默认值会在首次成功构建后出现；现在也可以直接「新增键」或「导入」。
      </div>
      <table v-else class="table cfg-table">
        <thead>
          <tr>
            <th>键</th>
            <th>默认值（chart）</th>
            <th>类型</th>
            <th>覆盖值</th>
            <th>状态</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in visibleRows" :key="r.path">
            <td class="mono" :style="{ paddingLeft: `${8 + r.depth * 16}px` }"><b>{{ r.path.split('.').pop() }}</b></td>
            <td class="mono cfg-default">{{ fmt(r.defaultValue) }}</td>
            <td>
              <select class="select select-sm" :value="kindFor(r)" @change="setKind(r, ($event.target as HTMLSelectElement).value as ScalarKind)">
                <option v-for="k in ['string', 'number', 'boolean', 'list', 'null']" :key="k" :value="k">{{ k }}</option>
              </select>
            </td>
            <td>
              <template v-if="r.isSecret">
                <span class="chip">🔒 {{ config.secretRefs[r.path]?.secret }} / {{ config.secretRefs[r.path]?.key }}</span>
              </template>
              <input
                v-else
                class="input mono"
                :placeholder="r.defaultValue !== undefined ? `默认：${fmt(r.defaultValue)}` : '（无默认）'"
                :value="inputs[r.path] ?? ''"
                @input="inputs = { ...inputs, [r.path]: ($event.target as HTMLInputElement).value }; dirty = true"
              />
            </td>
            <td style="white-space: nowrap">
              <span v-if="r.isSecret" class="badge b-pend">secret</span>
              <span v-if="r.status.overridden" class="badge b-run">已覆盖</span>
              <span v-if="r.status.isNew" class="badge b-warn" title="chart 自上次保存后新增的键，当前使用默认值">新增</span>
              <span v-if="r.status.isStale" class="badge b-fail" title="覆盖的键在当前 chart 中已不存在">失效</span>
              <span v-if="r.overrideKind === 'null'" class="badge b-pend" title="显式移除该子树">null（移除）</span>
            </td>
            <td style="white-space: nowrap">
              <a v-if="r.isSecret" style="color: var(--failed-fg)" @click="removeSecretRef(r.path)">移除引用</a>
              <a v-else-if="inputs[r.path] !== undefined" @click="clearOverride(r)">清除覆盖</a>
            </td>
          </tr>
          <tr v-if="!visibleRows.length">
            <td colspan="6" class="empty" style="text-align: left">没有匹配的键。</td>
          </tr>
        </tbody>
      </table>
    </div>

    <ConfigVersionDrawer
      :open="cvOpen"
      :component-id="componentId"
      :env-id="envId"
      :current-version="config?.version ?? 0"
      @close="cvOpen = false"
      @rollback="onRollback"
    />

    <Modal :open="addOpen" title="新增覆盖键" @close="addOpen = false">
      <div class="field">
        <label>键路径（点分隔，如 image.tag）</label>
        <input v-model="addForm.path" class="input mono" placeholder="image.tag" />
      </div>
      <div class="two">
        <div class="field">
          <label>类型</label>
          <select v-model="addForm.kind" class="select">
            <option v-for="k in ['string', 'number', 'boolean', 'list']" :key="k" :value="k">{{ k }}</option>
          </select>
        </div>
        <div class="field">
          <label>值</label>
          <input v-model="addForm.value" class="input mono" />
        </div>
      </div>
      <template #foot>
        <button class="btn btn-pearl" @click="addOpen = false">取消</button>
        <button class="btn btn-primary" @click="confirmAdd">加入键表</button>
      </template>
    </Modal>

    <Modal :open="refOpen" title="引用 Secret" @close="refOpen = false">
      <div class="field">
        <label>键路径（点分隔，如 image.tag）</label>
        <input v-model="refForm.path" class="input mono" placeholder="image.tag" />
      </div>
      <div class="field">
        <label>凭据引用名（ref）</label>
        <input v-model="refForm.ref" class="input mono" placeholder="target-credential" />
        <small class="hint">hub 凭据的引用名；与 secret / key 一起写入 secretRefs。</small>
      </div>
      <div class="two">
        <div class="field">
          <label>Secret 名（目标集群）</label>
          <input v-model="refForm.secret" class="input mono" placeholder="my-app-secret" />
        </div>
        <div class="field">
          <label>Secret 键</label>
          <input v-model="refForm.key" class="input mono" placeholder="password" />
        </div>
      </div>
      <small class="hint">同一键不能同时有覆盖值；加入后以 🔒 行呈现，随「保存」一并提交。</small>
      <template #foot>
        <button class="btn btn-pearl" @click="refOpen = false">取消</button>
        <button class="btn btn-primary" @click="confirmRef">加入键表</button>
      </template>
    </Modal>

    <Modal :open="importOpen" title="导入 values YAML" @close="importOpen = false">
      <div class="field">
        <label>选择文件</label>
        <input type="file" accept=".yaml,.yml,.txt" class="input" @change="onImportFile" />
      </div>
      <div class="field">
        <label>或粘贴 YAML（导入后合并进键表，核对后再保存）</label>
        <textarea v-model="importText" class="input mono" rows="12" spellcheck="false"></textarea>
      </div>
      <template #foot>
        <button class="btn btn-pearl" @click="importOpen = false">取消</button>
        <button class="btn btn-primary" @click="confirmImport">合并进键表</button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.cfg-meta { display: flex; flex-wrap: wrap; gap: 16px; align-items: center; padding: 10px 14px; font-size: 12px; color: var(--fg-dim, #5f6368); border-bottom: 1px solid var(--line, #e0e0e0); }
.cfg-meta b { color: inherit; }
.cfg-stale b { color: var(--failed-fg); }
.cfg-comment { margin-left: auto; opacity: .8; }
.cfg-toggle { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--fg-dim, #5f6368); white-space: nowrap; }
.cfg-toggle input { width: auto; }
.cfg-table td, .cfg-table th { vertical-align: middle; }
.cfg-default { color: var(--pending-fg); }
.select-sm { width: auto; padding: 2px 6px; font-size: 12px; }
textarea.input { font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: 12px; line-height: 1.5; }
</style>
