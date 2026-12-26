<script setup lang="ts">
// 子任务表单（MOD-3，§7.4 / 附 D.3）。
//
// 用户在顶部选**意图**（构建 / 测试 / 部署 / 审批），意图直接决定落库 `type`，并只展开该意图
// 对应的配置段。未选意图（新建未选 / 存量任务回填不出意图）时展开全部配置段，`type` 由
// 「填了哪组」派生兜底——老数据与版本 diff 因此不断裂。
//   ⚠️ `Build` / `Test` / `Release` / `Approval` 仍是内部派发码，表单与版本对比均不露原词。
// 保存 = POST /stages/:stageId/tasks（新建）或 PUT /tasks/:id（更新）。
import { computed, reactive, ref, watch } from 'vue'
import Drawer from './Drawer.vue'
import {
  pipelineApi,
  type PipelineTaskTemplate,
  type ReleaseConfig,
  type TaskResources,
} from '@/api/pipeline'
import { showToast } from '@/utils/toast'
import { apiErrorMessage } from '@/utils/httpError'
import {
  INTENT_TO_TYPE,
  TASK_INTENTS,
  TASK_INTENT_LABEL,
  deriveTaskType,
  isTaskIntent,
  natureFromTaskConfig,
  typeToIntent,
  type DerivedTaskType,
  type TaskDerivationInput,
  type TaskIntent,
} from '@/utils/pipeline'
import {
  fieldVisible,
  normalizeEnvType,
  stripMaskedTaskFields,
  type PipelineEnvType,
  type TaskField,
} from '@/utils/task-fields'

const props = defineProps<{
  open: boolean
  stageId: string
  task?: PipelineTaskTemplate | null
  /** 流水线环境作用域；缺省按 kubernetes（与 hub 旧数据默认值一致）。 */
  envType?: string
}>()
const emit = defineEmits<{ close: []; saved: [] }>()

const saving = ref(false)

/** 超时默认值（秒）：5 分钟。 */
const DEFAULT_TIMEOUT_SECONDS = 300

// 环境作用域 → 字段可见性单一真源（utils/task-fields.ts）。
const env = computed<PipelineEnvType>(() => normalizeEnvType(props.envType))
const visible = (f: TaskField) => fieldVisible(env.value, f)
const isVM = computed(() => env.value === 'vm')

// ---- 表单状态 ----
const form = reactive({
  name: '',
  // 用户所选意图：'' = 未选（展开全部、落库时走派生兜底）。
  intent: '' as TaskIntent | '',
  // 构建 / 运行任务
  image: '',
  commandLine: '', // 空格分隔，提交时拆成 command + args
  scriptPath: '',
  privileged: false, // G-4：特权模式（dind/cind 构建镜像）
  // task Job 资源配额（仅 kubernetes 作用域；四项全空 = 不下发，由执行器默认值兜底）
  cpuRequest: '',
  memoryRequest: '',
  cpuLimit: '',
  memoryLimit: '',
  timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
  maxRetries: 0,
  produces: '',
  consumes: '',
  // 发布任务（releaseConfig）
  chartRepo: '',
  chartName: '',
  chartVersion: '',
  values: [] as { key: string; value: string }[],
  manifest: '',
  // 人工审核阶段（approvalConfig）
  approvers: '',
  requiredApprovals: 1,
})

watch(
  () => [props.open, props.task],
  () => {
    if (!props.open) return
    const t = props.task
    form.name = t?.name ?? ''
    // 已落库的 type 能映射回意图就回填（Build/Release/Approval/Test 四值都能）；
    // 映射不出（历史脏值）保持 '' → 走派生兜底，不替用户猜意图。
    form.intent = t ? (typeToIntent(t.type) ?? '') : ''
    form.image = t?.image ?? ''
    form.commandLine = [...(t?.command ?? []), ...(t?.args ?? [])].join(' ')
    form.scriptPath = t?.scriptPath ?? ''
    form.privileged = t?.privileged ?? false
    form.cpuRequest = t?.resources?.requests?.cpu ?? ''
    form.memoryRequest = t?.resources?.requests?.memory ?? ''
    form.cpuLimit = t?.resources?.limits?.cpu ?? ''
    form.memoryLimit = t?.resources?.limits?.memory ?? ''
    // 0 是 hub 的列默认值（未设置），与「用户显式填 0」不可区分，按默认值回填。
    form.timeoutSeconds = t?.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS
    form.maxRetries = Number((t?.retryPolicy?.maxRetries as number) ?? 0)
    form.produces = (t?.produces ?? []).join(', ')
    form.consumes = (t?.consumes ?? []).join(', ')
    form.chartRepo = t?.releaseConfig?.chart?.repoURL ?? ''
    form.chartName = t?.releaseConfig?.chart?.name ?? ''
    form.chartVersion = t?.releaseConfig?.chart?.version ?? ''
    form.values = Object.entries(t?.releaseConfig?.values ?? {}).map(([key, value]) => ({
      key,
      value,
    }))
    form.manifest = t?.releaseConfig?.manifest?.content ?? ''
    const approvers = (t?.approvalConfig?.allowedApprovers as string[] | undefined) ?? []
    form.approvers = approvers.join(', ')
    form.requiredApprovals = Number((t?.approvalConfig?.requiredApprovals as number) ?? 1) || 1
  },
  { immediate: true },
)

const title = computed(() => (props.task ? `编辑子任务 · ${props.task.name}` : '新建子任务'))

// ---- 意图 → 配置段可见性 ----
// 未选意图时三段全开（派生心智）；选了只开对应段。vm 作用域本来就没有「部署」段。
const showCommand = computed(() => form.intent === '' || form.intent === 'build' || form.intent === 'test')
const showRelease = computed(() => visible('releaseConfig') && (form.intent === '' || form.intent === 'release'))
const showApproval = computed(() => form.intent === '' || form.intent === 'approval')
// vm 作用域不能选「部署」：选项直接不列，避免选了一个运行时必然忽略的意图。
const intentOptions = computed(() =>
  visible('releaseConfig') ? [...TASK_INTENTS] : TASK_INTENTS.filter((i) => i !== 'release'),
)

function pickIntent(i: TaskIntent) {
  form.intent = i
}

// ---- 派生（兜底路径） ----
// vm 作用域没有发布配置区块：任务只会在「构建 / 运行」与「人工审核」之间派生。
const hasReleaseConfig = computed(
  () => !isVM.value && !!(form.manifest.trim() || form.chartName.trim() || form.chartRepo.trim()),
)
const derivation = computed<TaskDerivationInput>(() => ({
  hasReleaseConfig: hasReleaseConfig.value,
  approvers: form.approvers,
}))
/** 落库 type：有意图按意图，否则派生。 */
const resolvedType = computed<DerivedTaskType>(() =>
  isTaskIntent(form.intent) ? INTENT_TO_TYPE[form.intent] : deriveTaskType(derivation.value),
)
const nature = computed(() =>
  isTaskIntent(form.intent) ? TASK_INTENT_LABEL[form.intent] : natureFromTaskConfig(derivation.value),
)
/** 两组都填的歧义只在「未选意图」的派生路径下存在；选了意图就不可能出现。 */
const bothFilled = computed(
  () => form.intent === '' && hasReleaseConfig.value && form.approvers.trim() !== '',
)

const previewCmd = computed(() => form.commandLine.trim() || '（未填写命令）')

function addValue() {
  form.values.push({ key: '', value: '' })
}

function splitCsv(s: string): string[] {
  return s
    .split(/[,，]/)
    .map((x) => x.trim())
    .filter(Boolean)
}

/**
 * 把四个资源输入组装成 TaskResources；四项全空返回 undefined（不下发键，执行器默认值兜底）。
 * 只组装用户填了的项，不把空串写成 "cpu": ""（k8s Quantity 解析会失败）。
 */
function collectResources(): TaskResources | undefined {
  const requests: { cpu?: string; memory?: string } = {}
  const limits: { cpu?: string; memory?: string } = {}
  if (form.cpuRequest.trim()) requests.cpu = form.cpuRequest.trim()
  if (form.memoryRequest.trim()) requests.memory = form.memoryRequest.trim()
  if (form.cpuLimit.trim()) limits.cpu = form.cpuLimit.trim()
  if (form.memoryLimit.trim()) limits.memory = form.memoryLimit.trim()
  if (!Object.keys(requests).length && !Object.keys(limits).length) return undefined
  return {
    requests: Object.keys(requests).length ? requests : undefined,
    limits: Object.keys(limits).length ? limits : undefined,
  }
}

async function save() {
  if (!form.name.trim()) {
    showToast('请填写子任务名称', 'error')
    return
  }
  const type = resolvedType.value
  const payload: Partial<PipelineTaskTemplate> = {
    name: form.name.trim(),
    type,
    timeoutSeconds: Number(form.timeoutSeconds) || 0,
  }

  if (type === 'Release') {
    // 选了「部署」意图但没填任何发布来源：派生路径下不可能出现这种状态（没填就不会派生成
    // Release），选项路径下会出现——必须在这里拦住，否则会落一条 runner 无法执行的 Release 任务。
    if (!form.manifest.trim() && !form.chartName.trim() && !form.chartRepo.trim()) {
      showToast('「部署」任务需要填写 Chart 源或 Manifest 之一', 'error')
      return
    }
    const values: Record<string, string> = {}
    for (const kv of form.values) if (kv.key.trim()) values[kv.key.trim()] = kv.value
    const rc: ReleaseConfig = { values }
    if (form.manifest.trim()) {
      // G-12：runner ManifestSource 要求 {content} 包装，裸 string 无法反序列化。
      rc.manifest = { content: form.manifest }
    } else {
      rc.chart = {
        repoURL: form.chartRepo.trim() || undefined,
        name: form.chartName.trim() || undefined,
        version: form.chartVersion.trim() || undefined,
      }
    }
    payload.releaseConfig = rc
    payload.image = form.image.trim() || undefined
    payload.resources = collectResources()
    // 切到 Release 时清掉 approvalConfig，避免两组配置并存于一行（后端按 type 取用，
    // 但留着会让人误以为两者都生效）。
    payload.approvalConfig = undefined
  } else if (type === 'Approval') {
    payload.approvalConfig = {
      requiredApprovals: Math.max(1, Number(form.requiredApprovals) || 1),
      allowedApprovers: splitCsv(form.approvers),
    }
    payload.releaseConfig = undefined
  } else {
    const parts = form.commandLine.trim().split(/\s+/).filter(Boolean)
    if (parts.length === 0 && !form.scriptPath.trim()) {
      const what = type === 'Test' ? '「测试」任务' : '「构建 / 运行」任务'
      showToast(isVM.value ? `主机流水线的${what}需要填写要在目标机执行的 shell 命令（或脚本路径）` : `${what}需要填写命令（或使用脚本逃生通道）`, 'error')
      return
    }
    payload.image = form.image.trim() || undefined
    payload.command = parts.length > 0 ? [parts[0]] : []
    payload.args = parts.slice(1)
    payload.scriptPath = form.scriptPath.trim() || undefined
    payload.privileged = form.privileged || undefined
    payload.resources = collectResources()
    payload.produces = splitCsv(form.produces)
    payload.consumes = splitCsv(form.consumes)
    payload.retryPolicy = { maxRetries: Number(form.maxRetries) || 0 }
    payload.releaseConfig = undefined
    payload.approvalConfig = undefined
  }
  // 按环境清单剔除无语义字段：vm 任务的 image / privileged / releaseConfig 不进 payload。
  const cleaned = stripMaskedTaskFields(env.value, payload)

  saving.value = true
  try {
    if (props.task) {
      await pipelineApi.updateTask(props.task.id, cleaned)
    } else {
      await pipelineApi.createTask(props.stageId, cleaned)
    }
    showToast('子任务已保存', 'info')
    emit('saved')
    emit('close')
  } catch (e: any) {
    showToast('保存失败：' + (apiErrorMessage(e)), 'error')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <Drawer :open="open" :title="title" :width="520" @close="emit('close')">
    <!-- 意图选项：决定落库 type 并切换下方配置段。不选 = 展开全部、按填写内容派生。 -->
    <div class="intent-row">
      <span class="intent-label">这一步做什么</span>
      <div class="intent-opts" role="radiogroup" aria-label="任务意图">
        <button
          v-for="i in intentOptions"
          :key="i"
          type="button"
          class="intent-btn"
          :class="{ on: form.intent === i }"
          role="radio"
          :aria-checked="form.intent === i"
          @click="pickIntent(i)"
        >
          {{ TASK_INTENT_LABEL[i] }}
        </button>
      </div>
    </div>
    <div class="nature-row">
      <span class="chip">{{ nature }}</span>
      <span v-if="form.intent === ''" class="nature-hint">未选择时按下方填写内容自动识别</span>
      <span v-else-if="form.intent === 'test'" class="nature-hint">执行方式与构建相同（以命令退出码定成败），仅用于在列表、版本对比与审计中区分测试步骤</span>
      <span v-else class="nature-hint">已按所选意图展开对应配置</span>
    </div>
    <div v-if="bothFilled" class="nature-warn">
      同时填了发布配置与审批人 —— 按「发布任务」处理（发布优先），审批人字段将被忽略。
    </div>

    <div class="field">
      <label>子任务名称</label>
      <input v-model="form.name" class="input" placeholder="如 go build / pytest / 上线审批" />
    </div>

    <!-- 一、运行环境与命令（构建 / 测试共用；审批不需要） -->
    <template v-if="showCommand">
    <div class="sec">一、{{ isVM ? '目标机命令' : '运行环境与命令' }}</div>
    <div v-if="visible('image')" class="field">
      <label>工具镜像 Image</label>
      <input v-model="form.image" class="input" placeholder="如 golang:1.27 / node:22" />
      <div class="hint">命令在该镜像内执行，无需把脚本上传到代码仓库。</div>
    </div>
    <div v-else class="hint vm-note">
      主机流水线：命令以 shell 在目标机上执行，退出码 0 = 成功、非 0 = 失败。
      目标机缺工具会直接失败，平台不补全、不兜底。
    </div>
    <div class="field">
      <label>{{ isVM ? 'Shell 命令（在目标机执行）' : '命令（空格分隔，首个词为 command，其余为 args）' }}</label>
      <input v-model="form.commandLine" class="input mono" :placeholder="isVM ? '如 make test 或 bash scripts/deploy.sh' : '如 go build ./... 或 pytest -q'" />
      <div class="hint">预览：<span class="chip">{{ previewCmd }}</span></div>
      <div class="hint">支持 ${参数key} 占位（触发时由 hub 用运行参数替换）；也可在命令里引用 $参数名（注入为{{ isVM ? '目标机' : '容器' }}环境变量）。</div>
      <div class="hint">{{ isVM ? '平台仅确认命令正常退出（退出码 0 = 成功），不解析输出内容。' : 'runner 仅确认正常退出（退出码 0 = 成功），不解析输出内容。' }}</div>
    </div>
    <div class="two">
      <div class="field">
        <label>超时（秒）</label>
        <input v-model.number="form.timeoutSeconds" type="number" class="input" />
      </div>
      <div class="field">
        <label>最大重试</label>
        <input v-model.number="form.maxRetries" type="number" class="input" />
      </div>
    </div>
    <div class="two">
      <div class="field">
        <label>产出 produces</label>
        <input v-model="form.produces" class="input" placeholder="逗号分隔" />
      </div>
      <div class="field">
        <label>消费 consumes</label>
        <input v-model="form.consumes" class="input" placeholder="逗号分隔" />
      </div>
    </div>
    <div class="hint" style="margin-bottom: 12px">
      produces/consumes 即产物交接：上游任务把文件上传到对应 key（POST /artifacts/upload-url），
      下游任务自动从制品库拉取同名文件到工作目录。任务成功后 key 会自动登记进制品 Tab。
    </div>
    <label v-if="visible('privileged')" class="check-row">
      <input v-model="form.privileged" type="checkbox" />
      <span>特权模式（docker in docker / containerd in containerd 构建镜像需要）</span>
    </label>
    <!-- task Job 资源配额：四项全空 = 不下发，目标集群按执行器默认值（chart execJob.taskResources）兜底 -->
    <template v-if="visible('resources')">
      <div class="sec">资源配额 <span class="sec-note">四项全空 = 全部使用平台默认值</span></div>
      <div class="hint" style="margin-bottom: 8px">
        request 与 limit 各自整体生效：填了任一 request 就以你填的为准，未填的另一项 request 不会再补默认值（limit 同理）。要保留某项默认值请一并填写。
      </div>
      <div class="two">
        <div class="field">
          <label>CPU 申请（request）</label>
          <input v-model="form.cpuRequest" class="input mono" placeholder="如 500m" />
        </div>
        <div class="field">
          <label>内存申请（request）</label>
          <input v-model="form.memoryRequest" class="input mono" placeholder="如 512Mi" />
        </div>
      </div>
      <div class="two">
        <div class="field">
          <label>CPU 上限（limit）</label>
          <input v-model="form.cpuLimit" class="input mono" placeholder="如 2" />
        </div>
        <div class="field">
          <label>内存上限（limit）</label>
          <input v-model="form.memoryLimit" class="input mono" placeholder="如 2Gi" />
        </div>
      </div>
    </template>
    <details class="hint" style="margin-bottom: 16px">
      <summary style="cursor: pointer">{{ isVM ? '脚本路径（可选，ssh 到目标机后执行）' : '脚本逃生通道（可选）' }}</summary>
      <div class="field" style="margin-top: 10px">
        <label>Script Path</label>
        <input v-model="form.scriptPath" class="input" :placeholder="isVM ? '目标机上的脚本路径，如 /opt/app/scripts/deploy.sh' : '如 scripts/build.sh（留空则用上方命令）'" />
      </div>
    </details>
    </template>

    <!-- 二、部署配置（仅 kubernetes 作用域；构建 / 测试共用命令段，部署走这里） -->
    <template v-if="showRelease">
    <div class="sec">二、部署配置 <span class="sec-note">{{ form.intent === 'release' ? 'Chart 源与 Manifest 二选一，必填其一' : '填了即识别为「部署」' }}</span></div>
    <div class="field">
      <label>Chart 源</label>
      <div class="kv-row">
        <input v-model="form.chartRepo" class="input" placeholder="repoURL（helm repo URL）" />
        <input v-model="form.chartName" class="input" placeholder="name" />
      </div>
      <div class="kv-row">
        <input v-model="form.chartVersion" class="input" placeholder="version，可写 ${参数key}" />
      </div>
    </div>
    <div class="field">
      <label>Values（来自参数管理注入）</label>
      <div v-for="(kv, i) in form.values" :key="i" class="kv-row">
        <input v-model="kv.key" class="input" placeholder="key，如 image.tag" />
        <input v-model="kv.value" class="input" placeholder="value 或 ${参数key}" />
        <button class="kv-del" @click="form.values.splice(i, 1)">×</button>
      </div>
      <button class="link-btn" @click="addValue">＋ 添加 value（可引用参数管理 key）</button>
      <div class="hint">触发时由 hub 把参数管理的值以 --set 注入 chart。</div>
    </div>
    <div class="field">
      <label>Manifest（可选，填写后改为 kubectl apply）</label>
      <textarea v-model="form.manifest" class="input" placeholder="YAML 内容；留空则走 helm chart"></textarea>
    </div>
    </template>

    <!-- 三、人工审核 -->
    <template v-if="showApproval">
    <div class="sec">{{ showRelease ? '三、' : '二、' }}审批配置 <span class="sec-note">{{ form.intent === 'approval' ? '留空审批人 = 有项目权限者均可审批' : '填了审批人即识别为「审批」' }}</span></div>
    <div class="two">
      <div class="field">
        <label>审批人（逗号分隔，留空 = 有项目权限者均可审批）</label>
        <input v-model="form.approvers" class="input mono" placeholder="如 alice@corp.com, bob@corp.com" />
      </div>
      <div class="field">
        <label>需要几人通过</label>
        <input v-model.number="form.requiredApprovals" type="number" min="1" class="input" />
      </div>
    </div>
    <div class="hint" style="margin-bottom: 4px">
      审批节点运行时流水线暂停，等待 hub 收到 decision 后继续。
    </div>
    </template>

    <template #foot>
      <button class="btn btn-pearl" @click="emit('close')">取消</button>
      <button class="btn btn-primary" :disabled="saving" @click="save">
        {{ saving ? '保存中…' : '保存子任务' }}
      </button>
    </template>
  </Drawer>
</template>

<style scoped>
.intent-row { display: flex; flex-direction: column; gap: 6px; margin-bottom: 12px; }
.intent-label { font-size: 12px; color: var(--text-sub); }
.intent-opts { display: flex; gap: 8px; flex-wrap: wrap; }
.intent-btn {
  flex: 0 0 auto; padding: 5px 14px; border: 1px solid var(--hairline);
  background: var(--surface); border-radius: 8px; cursor: pointer; font-size: 12px;
  font-weight: 600; color: var(--text-sub); font-family: var(--font);
}
.intent-btn:hover:not(.on) { border-color: var(--accent); color: var(--accent); }
.intent-btn.on { border-color: var(--accent); background: var(--action-blue-soft); color: var(--accent); }
.nature-row { display: flex; align-items: center; gap: 10px; margin-bottom: 16px; }
.nature-hint { font-size: 12px; color: var(--text-sub); }
.vm-note {
  font-size: 12px; line-height: 1.6; color: var(--text-sub);
  background: var(--bg-elevated, var(--bg-sub, rgba(0,0,0,0.03))); border-radius: 8px; padding: 8px 12px; margin-bottom: 12px;
}
.nature-warn {
  font-size: 12px; line-height: 1.6; color: var(--warning-fg);
  background: var(--warning-bg); border-radius: 8px; padding: 8px 12px; margin-bottom: 16px;
}
.check-row {
  display: flex; align-items: center; gap: 8px; font-size: 13px;
  margin: 4px 0 16px; cursor: pointer; color: var(--text-fg, inherit);
}
.check-row input { accent-color: var(--accent, #2456d9); }
.sec {
  font-size: 12px; font-weight: 700; color: var(--text-sub);
  text-transform: none; letter-spacing: 0.02em;
  border-top: 1px solid var(--hairline); padding-top: 14px; margin: 4px 0 12px;
}
.sec-note { font-weight: 400; color: var(--text-sub); margin-left: 6px; }
.kv-del {
  flex: 0 0 auto; background: none; border: none; color: var(--text-sub);
  cursor: pointer; font-size: 16px; padding: 0 4px;
}
.kv-del:hover { color: var(--failed-fg); }
</style>
