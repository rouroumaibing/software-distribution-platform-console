<script setup lang="ts">
// 触发运行对话框(MOD-4)：选接入目标 + 参数注入(预置所选目标环境的覆盖键,值留空沿用环境配置)。
import { computed, onMounted, ref, watch } from 'vue'
import Modal from './Modal.vue'
import { runApi, type PipelineRun, type Param } from '@/api/run'
import { targetApi, type Target } from '@/api/target'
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
import { ENV_TYPE_LABEL, normalizeEnvType, targetMatchesPipeline, type PipelineEnvType } from '@/utils/task-fields'

const props = defineProps<{
  open: boolean
  pipelineId: string
  componentId?: string
}>()
const emit = defineEmits<{ close: []; triggered: [run: PipelineRun] }>()

const targets = ref<Target[]>([])
// N1 一次扇出多环境：目标改为多选。勾选 ≥1 个即按 targetIds 扇出（hub 每目标
// 建一条独立 run，targetNamespace/params 对全部 run 生效；目标只需存在，离线
// 目标由持久派发队列在 Runner 重连后补投）。默认勾选第一个**类型匹配**的
// 目标，单环境用户行为不变。
const selectedTargets = ref<string[]>([])
// console#3：流水线的 envType 决定它能发往哪类 target（kubernetes 流水线 →
// 集群目标；vm 流水线 → 主机目标）。类型不匹配的目标在列表里禁选并标注原因，
// 触发前再兜底拦截一次 —— 与 hub Trigger 入口的 assertTargetsMatchEnvType
// 同一条规则，前端拦在请求前，后端仍是权威。
const pipelineEnv = ref<PipelineEnvType>('kubernetes')
function targetMatches(c: Target): boolean {
  return targetMatchesPipeline(pipelineEnv.value, c)
}
const mismatchedSelected = computed(() =>
  selectedTargets.value.filter((id) => {
    const c = targets.value.find((t) => t.id === id)
    return c ? !targetMatches(c) : false
  }),
)
const namespace = ref('')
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

onMounted(async () => {
  const p = await targetApi.list({ page: 1, pageSize: 100 })
  targets.value = p.items
  // 首次打开时 pipeline 可能已先到（watch 与 onMounted 并行）：以当前已知
  // 的 pipelineEnv 挑第一个匹配目标；pipeline 晚到时由 watch 再纠正选择。
  const first = p.items.find((c) => targetMatches(c)) ?? p.items[0]
  if (first) selectedTargets.value = [first.id]
})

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
    try {
      const p = await pipelineApi.get(props.pipelineId)
      decls.value = p.params ?? []
      // console#3：拿到流水线作用域后，剔除已勾选但类型不匹配的目标；若剔空
      // 则回落到第一个匹配目标（避免用户面对空选择却不知原因）。
      pipelineEnv.value = normalizeEnvType(p.envType)
      const kept = selectedTargets.value.filter((id) => {
        const c = targets.value.find((t) => t.id === id)
        return c ? targetMatches(c) : true
      })
      if (kept.length === 0) {
        const first = targets.value.find((c) => targetMatches(c))
        kept.push(...(first ? [first.id] : []))
      }
      selectedTargets.value = kept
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
    // 预置参数行 = 所选目标对应环境的覆盖键（hub EnvironmentParams 同一展平规则）。
    // 值留空、环境值只做 placeholder：预填会把环境层拔高成 run input（最高优先级），
    // 与声明参数不预填 default 同理；留空 = 让 hub 按环境层解析。
    try {
      const envList = await environmentApi
        .list({ componentId, page: 1, pageSize: 100 })
        .catch(() => ({ items: [] as Environment[] }))
      const envByTarget = new Map<string, Environment>()
      for (const e of envList.items ?? []) if (e.targetId) envByTarget.set(e.targetId, e)
      const envsForSelection = selectedTargets.value
        .map((id) => envByTarget.get(id))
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
  // console#3 兜底：UI 已禁选不匹配目标，但选择可能早于 pipeline 到达 ——

  // 这里再拦一次，不让不一致的请求打到 hub（hub 仍会以 400 seq 1 拒绝）。
  if (mismatchedSelected.value.length > 0) {
    const names = mismatchedSelected.value
      .map((id) => targets.value.find((t) => t.id === id)?.name ?? id)
      .join('、')
    showToast(`目标类型与流水线不匹配：${names}（流水线作用域为「${ENV_TYPE_LABEL[pipelineEnv.value]}」）`, 'error')
    return
  }
  triggering.value = true
  refusal.value = null
  try {
    // 扇出统一走 targetIds（hub 契约：TargetIDs 优先，TargetID 被忽略）——
    // 单选即长度为 1 的扇出，与多选共用同一条请求路径。
    const runs = await runApi.trigger(props.pipelineId, {
      targetIds: selectedTargets.value.length ? selectedTargets.value : undefined,
      targetNamespace: namespace.value || undefined,
      params: [...declared, ...params.value.filter((p) => p.name.trim() && p.value.trim() !== '' && !declNames.value.has(p.name.trim()))],
    })
    const run = runs[0]
    if (!run) {
      showToast('触发请求已受理，但后端未返回运行记录', 'error')
      return
    }
    showToast(
      runs.length > 1 ? `已扇出触发 ${runs.length} 条运行（每目标一条）` : `已触发运行 ${run.crName || run.id}`,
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
      <label>接入目标（可多选，一次扇出多环境）</label>
      <div v-if="targets.length === 0" class="hint">（无可用目标）</div>
      <div v-else class="target-list">
        <label
          v-for="c in targets"
          :key="c.id"
          class="target-row"
          :class="{ 'is-mismatch': !targetMatches(c) }"
          :title="targetMatches(c) ? c.id : `类型不匹配：流水线作用域为「${ENV_TYPE_LABEL[pipelineEnv]}」`"
        >
          <input v-model="selectedTargets" type="checkbox" :value="c.id" class="target-check" :disabled="!targetMatches(c)" />
          <span class="target-name">{{ c.name }}</span>
          <span v-if="!targetMatches(c)" class="target-env is-mismatch">类型不匹配</span>
          <span v-else class="target-status" :class="c.status === 'online' ? 'is-online' : 'is-offline'">
            {{ c.status === 'online' ? '在线' : '离线（重连后补投）' }}
          </span>
        </label>
      </div>
      <div class="hint">
        流水线作用域：<b>{{ ENV_TYPE_LABEL[pipelineEnv] }}</b>。每个目标生成一条独立运行；同一版本包发多环境，构建一次、晋级多处。
      </div>
    </div>
    <div class="field">
      <label>目标命名空间（可选）</label>
      <input v-model="namespace" class="input" placeholder="留空使用流水线默认" />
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
      <div class="hint">已预置所选目标环境的覆盖键；留空 = 沿用环境配置（由 hub 按环境层解析），填写则作为运行输入覆盖。</div>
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
      <button class="btn btn-primary" :disabled="triggering || selectedTargets.length === 0 || changeWindowBlocked" @click="trigger">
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
