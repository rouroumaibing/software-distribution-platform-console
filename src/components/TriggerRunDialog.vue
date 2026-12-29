<script setup lang="ts">
// 触发运行对话框(MOD-4)：选部署环境 + 参数注入(预置所选环境的覆盖键,值留空沿用环境配置)。
// hub#117：环境是部署单元 —— 命名空间由环境行决定，不再在对话框里手填。
import { computed, ref, watch } from 'vue'
import Modal from './Modal.vue'
import { runApi, type PipelineRun, type Param } from '@/api/run'
import { environmentApi, type Environment } from '@/api/environment'
import { envConfigApi } from '@/api/envconfig'
import { pipelineApi } from '@/api/pipeline'
import { artifactApi } from '@/api/artifact'
import { buildDeclaredRunParams, type ParamDecl } from '@/utils/pipeline'
import { flattenLeaves } from '@/utils/valuesdoc'
import { showToast } from '@/utils/toast'
import { readDeleteVerdict } from '@/utils/pipeline'
import { readError } from '@/utils/httpError'
import { platformApi, inChangeWindow } from '@/api/platform'
import { ENV_TYPE_LABEL, normalizeEnvType, environmentMatchesPipeline, type PipelineEnvType } from '@/utils/task-fields'

const props = defineProps<{
  open: boolean
  pipelineId: string
  componentId?: string
}>()
const emit = defineEmits<{ close: []; triggered: [run: PipelineRun] }>()

const envs = ref<Environment[]>([])
// N1 一次扇出多环境：环境多选。勾选 ≥1 个即按 environmentIds 扇出（hub 每环境
// 建一条独立 run，params 对全部 run 生效）。默认勾选第一个**类型匹配**的环境。
const selectedEnvs = ref<string[]>([])
// console#3：流水线的 envType 决定它能发往哪类环境（kubernetes 流水线 →
// kubeconfig 环境；vm 流水线 → ssh 环境）。类型不匹配的环境禁选并标注原因。
const pipelineEnv = ref<PipelineEnvType>('kubernetes')
function envMatches(e: Environment): boolean {
  return environmentMatchesPipeline(pipelineEnv.value, e)
}
const mismatchedSelected = computed(() =>
  selectedEnvs.value.filter((id) => {
    const e = envs.value.find((x) => x.id === id)
    return e ? !envMatches(e) : false
  }),
)
const params = ref<Param[]>([])
// 预置行的环境值提示（key → 该环境当前覆盖值）；只做 placeholder，不进请求。
const envParamHints = ref<Map<string, string>>(new Map())
const triggering = ref(false)
// B-20 最小版：制品库版本 picker。构建产物登记进 artifacts（G-2/G-14），
// 这里把该组件已登记的版本列出来供一键填入 VERSION 参数（不做制品→发布语义
// 联动，那属完整版 B-20 的产品裁定范围）。
const artifactVersions = ref<string[]>([])
const pickedVersion = ref('')
// 后端结构化拒绝（如 B-11 生产强审批的 409 + reasons）：**原样**渲染，前端不加工、
// 不推断影响面。与流水线删除的 verdict 走同一套读取逻辑。
const refusal = ref<{ message: string; reasons: string[] } | null>(null)
// §5.1 变更窗口预拦截：true = 当前在窗外，禁用触发按钮并展示横幅。
const changeWindowBlocked = ref(false)
// 运行时参数声明（ui-12 §5.3）：流水线编辑器里声明的 ParamDecl，
// 打开时拉取并按声明渲染表单；值合并进 run inputs（覆盖声明默认值）。
const decls = ref<ParamDecl[]>([])
const declValues = ref<Record<string, string>>({})
const declNames = computed(() => new Set(decls.value.map((d) => d.name)))

async function loadEnvs() {
  if (!props.componentId) {
    envs.value = []
    return
  }
  const r = await environmentApi.list({ componentId: props.componentId, page: 1, pageSize: 100 })
  envs.value = r.items ?? []
}

// 打开时把组件参数管理里的 key 预置为本次运行参数(值可改)。
watch(
  () => props.open,
  async (open) => {
    if (!open) return
    params.value = []
    artifactVersions.value = []
    pickedVersion.value = ''
    // 声明参数：拉取失败不阻塞触发（退化为纯自由注入）。
    decls.value = []
    declValues.value = {}
    await loadEnvs()
    try {
      const p = await pipelineApi.get(props.pipelineId)
      decls.value = p.params ?? []
      // console#3：拿到流水线作用域后，剔除已勾选但类型不匹配的环境；若剔空
      // 则回落到第一个匹配环境（避免用户面对空选择却不知原因）。
      pipelineEnv.value = normalizeEnvType(p.envType)
      const kept = selectedEnvs.value.filter((id) => {
        const e = envs.value.find((x) => x.id === id)
        return e ? envMatches(e) : true
      })
      if (kept.length === 0) {
        const first = envs.value.find((e) => envMatches(e))
        kept.push(...(first ? [first.id] : []))
      }
      selectedEnvs.value = kept
      // 初始值**不**预填声明 default：default 只做 placeholder / 下拉首项提示，
      // 未填就不发送，让服务端按「运行输入 > 组件变量 > 变量组 > 声明默认值」解析
      // （预填会把 default 拔高成 run input 最高优先级，压过变量组）。
      const init: Record<string, string> = {}
      for (const d of decls.value) init[d.name] = ''
      declValues.value = init
    } catch {
      // 无声明 → 表单区隐藏
    }
    if (!props.componentId) return
    const componentId = props.componentId
    // 预置参数行 = 所选环境的覆盖键（hub EnvironmentParams 同一展平规则）。
    // 值留空、环境值只做 placeholder：预填会把环境层拔高成 run input（最高优先级），
    // 与声明参数不预填 default 同理；留空 = 让 hub 按环境层解析。
    try {
      const envsForSelection = selectedEnvs.value
        .map((id) => envs.value.find((e) => e.id === id))
        .filter((e): e is Environment => !!e)
      const cfgs = await Promise.all(
        envsForSelection.map((e) => envConfigApi.get(componentId, e.id).catch(() => null)),
      )
      const hint = new Map<string, string>()
      for (const cfg of cfgs) {
        if (!cfg) continue
        const flat = flattenLeaves(cfg.overrides ?? {})
        for (const k of Object.keys(flat).sort()) {
          if (!hint.has(k)) hint.set(k, String(flat[k]))
        }
      }
      envParamHints.value = hint
      params.value = [...hint.keys()].map((name) => ({ name, value: '' }))
    } catch {
      // 参数预置失败不阻塞触发
    }
    // 同批拉已登记制品版本（B-20 最小版）；失败仅隐藏 picker，不阻塞触发。
    try {
      const arts = await artifactApi.list({ componentId: props.componentId, page: 1, pageSize: 50 })
      artifactVersions.value = [...new Set(arts.items.map((a) => a.version).filter(Boolean))]
    } catch {
      // 版本列表失败不阻塞触发
    }
    // §5.1 变更窗口预拦截：开启且当前在窗外 → 横幅 + 禁用触发按钮。
    // 旧 hub 无端点（404）= 未启用，静默放行。hub 侧 Trigger 入口仍强校验。
    changeWindowBlocked.value = false
    try {
      const cw = await platformApi.getChangeWindow()
      changeWindowBlocked.value = cw.enabled && !inChangeWindow(cw, new Date())
    } catch {
      /* 未启用或不可达 → 不拦截 */
    }
  },
)

// 选中版本 → 填入（或新增）名为 VERSION 的参数行；其余参数不动。
function applyVersion(v: string) {
  pickedVersion.value = v
  if (!v) return
  const row = params.value.find((p) => p.name === 'VERSION')
  if (row) row.value = v
  else params.value.unshift({ name: 'VERSION', value: v })
}

function addParam() {
  params.value.push({ name: '', value: '' })
}

async function trigger() {
  // 声明参数先走一遍归并：必填缺失就地阻断（不发起请求）；
  // 空值声明不发送 —— 留空 = 让 hub 按声明默认值/变量组/组件变量解析。
  const { params: declared, missing } = buildDeclaredRunParams(decls.value, declValues.value)
  if (missing.length > 0) {
    showToast(`必填参数未填写：${missing.join('、')}`, 'error')
    return
  }
  if (selectedEnvs.value.length === 0) {
    showToast('请至少选择一个部署环境', 'error')
    return
  }
  // console#3 兜底：UI 已禁选不匹配环境，但选择可能早于 pipeline 到达 ——
  // 这里再拦一次，不让不一致的请求打到 hub（hub 仍会以 400 拒绝）。
  if (mismatchedSelected.value.length > 0) {
    const names = mismatchedSelected.value
      .map((id) => envs.value.find((e) => e.id === id)?.name ?? id)
      .join('、')
    showToast(`环境接入方式与流水线不匹配：${names}（流水线作用域为「${ENV_TYPE_LABEL[pipelineEnv.value]}」）`, 'error')
    return
  }
  triggering.value = true
  refusal.value = null
  try {
    // 扇出统一走 environmentIds（hub 契约：EnvironmentIDs 优先）——
    // 单选即长度为 1 的扇出，与多选共用同一条请求路径。命名空间由环境行决定。
    const runs = await runApi.trigger(props.pipelineId, {
      environmentIds: selectedEnvs.value,
      params: [...declared, ...params.value.filter((p) => p.name.trim() && p.value.trim() !== '' && !declNames.value.has(p.name.trim()))],
    })
    const run = runs[0]
    if (!run) {
      showToast('触发请求已受理，但后端未返回运行记录', 'error')
      return
    }
    showToast(
      runs.length > 1 ? `已扇出触发 ${runs.length} 条运行（每环境一条）` : `已触发运行 ${run.crName || run.id}`,
      'info',
    )
    emit('triggered', run)
    emit('close')
  } catch (e: unknown) {
    const { status, body, message } = readError(e)
    // 带 reasons 的拒绝（409 等）是**策略**拒绝，不是故障：在对话框里留住 reasons，
    // 否则用户只会看到一句 toast，不知道"为什么不能触发、该怎么改"。
    const verdict = readDeleteVerdict(status, body)
    if (verdict.blocked) {
      refusal.value = { message: verdict.message, reasons: verdict.reasons }
      return
    }
    showToast('触发失败：' + message, 'error')
  } finally {
    triggering.value = false
  }
}
</script>

<template>
  <Modal :open="open" title="触发运行" :width="560" @close="emit('close')">
    <div class="field">
      <label>部署环境（可多选，一次扇出多环境）</label>
      <div v-if="envs.length === 0" class="hint">（该组件暂无环境，请先在组件「环境」页配置对接）</div>
      <div v-else class="target-list">
        <label
          v-for="e in envs"
          :key="e.id"
          class="target-row"
          :class="{ 'is-mismatch': !envMatches(e) }"
          :title="envMatches(e) ? `${e.name} · ${e.namespace}` : `接入方式不匹配：流水线作用域为「${ENV_TYPE_LABEL[pipelineEnv]}」`"
        >
          <input v-model="selectedEnvs" type="checkbox" :value="e.id" class="target-check" :disabled="!envMatches(e)" />
          <span class="target-name">{{ e.name }}</span>
          <span class="target-ns">{{ e.namespace || '—' }}</span>
          <span v-if="!envMatches(e)" class="target-env is-mismatch">接入方式不匹配</span>
          <span v-else class="target-status" :class="e.status === 'verified' ? 'is-online' : 'is-offline'">
            {{ e.status === 'verified' ? '已验证' : e.status === 'failed' ? '验证失败' : '未验证' }}
          </span>
        </label>
      </div>
      <div class="hint">
        流水线作用域：<b>{{ ENV_TYPE_LABEL[pipelineEnv] }}</b>。每个环境生成一条独立运行；同一版本包发多环境，构建一次、晋级多处。命名空间取自环境配置。
      </div>
    </div>
    <div v-if="decls.length" class="field">
      <label>声明的运行参数</label>
      <div v-for="d in decls" :key="d.name" class="decl-row">
        <label class="decl-label" :title="d.description">
          {{ d.name }}<span v-if="d.required" class="req">*</span>
        </label>
        <select v-if="d.type === 'choice'" v-model="declValues[d.name]" class="select">
          <option value="">（默认{{ d.default ? `：${d.default}` : '空' }}）</option>
          <option v-for="o in d.options" :key="o" :value="o">{{ o }}</option>
        </select>
        <select v-else-if="d.type === 'boolean'" v-model="declValues[d.name]" class="select">
          <option value="">（默认{{ d.default ? `：${d.default}` : '空' }}）</option>
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
        <input
          v-else
          v-model="declValues[d.name]"
          class="input"
          :type="d.type === 'number' ? 'number' : 'text'"
          :placeholder="d.default ? `默认 ${d.default}` : ''"
        />
      </div>
      <div class="hint">留空使用声明默认值 / 变量组 / 组件变量；覆盖时输入运行值。</div>
    </div>
    <div class="field">
      <label>运行参数（注入任务 command/args/env）</label>
      <div v-if="artifactVersions.length" class="ver-row">
        <span class="ver-label">从制品库选版本：</span>
        <select class="select" :value="pickedVersion" @change="applyVersion(($event.target as HTMLSelectElement).value)">
          <option value="">（手动输入）</option>
          <option v-for="v in artifactVersions" :key="v" :value="v">{{ v }}</option>
        </select>
      </div>
      <div v-for="(p, i) in params" :key="i" class="kv-row">
        <input v-model="p.name" class="input" placeholder="name" />
        <input v-model="p.value" class="input" :placeholder="envParamHints.get(p.name.trim()) ? `环境值 ${envParamHints.get(p.name.trim())}（留空则用环境值）` : 'value'" />
        <button class="kv-del" @click="params.splice(i, 1)">×</button>
      </div>
      <button class="link-btn" @click="addParam">＋ 添加参数</button>
      <div class="hint">已预置所选环境的覆盖键；留空 = 沿用环境配置（由 hub 按环境层解析），填写则作为运行输入覆盖。</div>
    </div>
    <div v-if="changeWindowBlocked" class="refusal cw-banner">
      <b>变更窗口拦截</b>
      <div>当前不在平台变更窗口内，触发已被暂停。请等待窗口开启，或联系平台管理员调整「平台设置 → 变更窗口」。</div>
    </div>
    <div v-if="refusal" class="refusal">
      <b>{{ refusal.message }}</b>
      <ul v-if="refusal.reasons.length" class="reasons">
        <li v-for="(r, i) in refusal.reasons" :key="i">{{ r }}</li>
      </ul>
    </div>
    <template #foot>
      <button class="btn btn-pearl" @click="emit('close')">取消</button>
      <button class="btn btn-primary" :disabled="triggering || selectedEnvs.length === 0 || changeWindowBlocked" @click="trigger">
        {{ triggering ? '触发中…' : '▶ 触发' }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
/* 声明参数行（ui-12 §5.3）：标签 + 控件成行，必填星标。 */
.decl-row { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.decl-row .decl-label { flex: 0 0 140px; font-size: 13px; color: var(--text-sub); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.decl-row .select, .decl-row .input { flex: 1; min-width: 0; }
.decl-row .req { color: var(--failed-fg); margin-left: 2px; }
/* 「策略拒绝」用 warning 语义色，而非 failed —— 它是"规则不允许"，不是"系统坏了"，
   与 PipelineEditorView 里删除 verdict 的观感区分开（§8.1 三通道：图标 + 文字 + 色）。 */
.refusal {
  background: var(--warning-bg); color: var(--warning-fg);
  border-radius: 8px; padding: 10px 14px; font-size: 13px; margin-top: 4px;
}
.refusal .reasons { margin: 6px 0 0; padding-left: 20px; line-height: 1.8; }
.cw-banner { margin-bottom: 10px; }
.ver-row { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.ver-label { font-size: 13px; color: var(--text-secondary, #666); white-space: nowrap; }
.ver-row .select { flex: 1; }
/* 目标多选列表（N1 一次扇出）：勾选行 + 在线状态徽标，纵向滚动防目标过多撑爆弹窗。 */
.target-list {
  display: flex; flex-direction: column; gap: 2px;
  max-height: 180px; overflow-y: auto;
  border: 1px solid var(--border, #ddd); border-radius: 8px; padding: 6px 8px;
}
.target-row { display: flex; align-items: center; gap: 8px; cursor: pointer; padding: 3px 2px; }
.target-row .target-check { flex: 0 0 auto; }
.target-row .target-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
.target-row .target-status { flex: 0 0 auto; font-size: 12px; }
.target-row .target-status.is-online { color: var(--success-fg, #2e7d32); }
.target-row .target-status.is-offline { color: var(--text-secondary, #999); }
/* 类型不匹配的目标（console#3）：禁选 + 灰化 + 明确徽标，用户能看见"为什么不能选"而非"凭空少了"。 */
.target-row.is-mismatch { cursor: not-allowed; opacity: 0.55; }
.target-row .target-env.is-mismatch { flex: 0 0 auto; font-size: 12px; color: var(--warning-fg, #b26a00); }
</style>
