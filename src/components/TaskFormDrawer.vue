<script setup lang="ts">
// 子任务表单（MOD-3，§7.4 / 附 D.3）。
//
// ⚠️ 这里**不露** `Build` / `Release` / `Approval` 原词 —— 它们是内部派发码，不是用户
// 可选的分类。表单只呈现三组**配置**，`type` 由「填了哪组」派生：
//   填了发布配置（chart / manifest）→ 发布任务
//   填了审批人                      → 人工审核阶段
//   否则                            → 构建 / 运行任务
// 派生规则在 utils/pipeline.ts 的 deriveTaskType()（纯逻辑，有契约断言）。
// 保存 = POST /stages/:stageId/tasks（新建）或 PUT /tasks/:id（更新）。
import { computed, reactive, ref, watch } from 'vue'
import Drawer from './Drawer.vue'
import {
  pipelineApi,
  type PipelineTaskTemplate,
  type ReleaseConfig,
} from '@/api/pipeline'
import { showToast } from '@/utils/toast'
import { deriveTaskType, natureFromTaskConfig, type TaskDerivationInput } from '@/utils/pipeline'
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

// 环境作用域 → 字段可见性单一真源（utils/task-fields.ts）。
const env = computed<PipelineEnvType>(() => normalizeEnvType(props.envType))
const visible = (f: TaskField) => fieldVisible(env.value, f)
const isVM = computed(() => env.value === 'vm')

// ---- 表单状态 ----
const form = reactive({
  name: '',
  // 构建 / 运行任务
  image: '',
  commandLine: '', // 空格分隔，提交时拆成 command + args
  scriptPath: '',
  privileged: false, // G-4：特权模式（dind/cind 构建镜像）
  timeoutSeconds: 600,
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
    form.image = t?.image ?? ''
    form.commandLine = [...(t?.command ?? []), ...(t?.args ?? [])].join(' ')
    form.scriptPath = t?.scriptPath ?? ''
    form.privileged = t?.privileged ?? false
    form.timeoutSeconds = t?.timeoutSeconds ?? 600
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

// ---- 派生 ----
// vm 作用域没有发布配置区块：任务只会在「构建 / 运行」与「人工审核」之间派生。
const hasReleaseConfig = computed(
  () => !isVM.value && !!(form.manifest.trim() || form.chartName.trim() || form.chartRepo.trim()),
)
const derivation = computed<TaskDerivationInput>(() => ({
  hasReleaseConfig: hasReleaseConfig.value,
  approvers: form.approvers,
}))
const nature = computed(() => natureFromTaskConfig(derivation.value))
/** Release 优先级高于 Approval：两组都填时如实说明，而不是静默丢弃一组。 */
const bothFilled = computed(() => hasReleaseConfig.value && form.approvers.trim() !== '')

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

async function save() {
  if (!form.name.trim()) {
    showToast('请填写子任务名称', 'error')
    return
  }
  const type = deriveTaskType(derivation.value)
  const payload: Partial<PipelineTaskTemplate> = {
    name: form.name.trim(),
    type,
    timeoutSeconds: Number(form.timeoutSeconds) || 0,
  }

  if (type === 'Release') {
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
      showToast(isVM.value ? '主机任务需要填写要在目标机执行的 shell 命令（或脚本路径）' : '「构建 / 运行任务」需要填写命令（或使用脚本逃生通道）', 'error')
      return
    }
    payload.image = form.image.trim() || undefined
    payload.command = parts.length > 0 ? [parts[0]] : []
    payload.args = parts.slice(1)
    payload.scriptPath = form.scriptPath.trim() || undefined
    payload.privileged = form.privileged || undefined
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
    showToast('保存失败：' + (e?.response?.data?.error ?? e?.message ?? '未知错误'), 'error')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <Drawer :open="open" :title="title" :width="520" @close="emit('close')">
    <!-- 派生出的产品语言：只读展示，明确说明"不是类别选择" -->
    <div class="nature-row">
      <span class="chip">{{ nature }}</span>
      <span class="nature-hint">由填写内容自动识别，非类别选择</span>
    </div>
    <div v-if="bothFilled" class="nature-warn">
      同时填了发布配置与审批人 —— 按「发布任务」处理（发布优先），审批人字段将被忽略。
    </div>

    <div class="field">
      <label>子任务名称</label>
      <input v-model="form.name" class="input" placeholder="如 go build / 上线审批" />
    </div>

    <!-- 一、运行环境与命令 -->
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
    <details class="hint" style="margin-bottom: 16px">
      <summary style="cursor: pointer">{{ isVM ? '脚本路径（可选，ssh 到目标机后执行）' : '脚本逃生通道（可选）' }}</summary>
      <div class="field" style="margin-top: 10px">
        <label>Script Path</label>
        <input v-model="form.scriptPath" class="input" :placeholder="isVM ? '目标机上的脚本路径，如 /opt/app/scripts/deploy.sh' : '如 scripts/build.sh（留空则用上方命令）'" />
      </div>
    </details>

    <!-- 二、发布配置（仅 kubernetes 作用域） -->
    <template v-if="visible('releaseConfig')">
    <div class="sec">二、发布配置 <span class="sec-note">填了即识别为「发布任务」</span></div>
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
    <div class="sec">{{ visible('releaseConfig') ? '三、' : '二、' }}人工审核 <span class="sec-note">填了审批人即识别为「人工审核阶段」</span></div>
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

    <template #foot>
      <button class="btn btn-pearl" @click="emit('close')">取消</button>
      <button class="btn btn-primary" :disabled="saving" @click="save">
        {{ saving ? '保存中…' : '保存子任务' }}
      </button>
    </template>
  </Drawer>
</template>

<style scoped>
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
