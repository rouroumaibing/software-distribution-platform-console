<script setup lang="ts">
// 审批策略 Tab（N4）：组件默认档 + 环境覆盖档的可视化编辑。
// hub 契约（internal/run/handler/approval_center.go）：
//   GET  /components/:id/approval-policies  —— list，需 component:read
//   PUT  /components/:id/approval-policies  —— upsert，需 component:manage（无独立 DELETE，
//        改动一律整条覆盖；环境覆盖档删除语义 = hub 侧未提供，此处不提供删除入口）
// 两档解析（ui-12 §5.1）：run 绑定环境且存在该环境覆盖档时用覆盖档，否则回退组件默认档。
// mode 语义：any = 任一审批人通过；all = 全部通过；n = 指定最少通过人数（minApprovals ≥ 1）。
import { computed, onMounted, reactive, ref } from 'vue'
import Modal from '@/components/Modal.vue'
import { approvalApi, parseAssignees, type ApprovalPolicy } from '@/api/approval'
import { environmentApi, type Environment } from '@/api/environment'
import { apiErrorMessage } from '@/utils/httpError'
import { showToast } from '@/utils/toast'

const props = defineProps<{ componentId: string }>()

const policies = ref<ApprovalPolicy[]>([])
const environments = ref<Environment[]>([])
const loading = ref(true)
const modal = ref(false)
const saving = ref(false)
const editing = ref<ApprovalPolicy | null>(null) // null = 新建

const form = reactive({
  environmentId: '',
  mode: 'any' as ApprovalPolicy['mode'],
  minApprovals: 1,
  assigneesInput: '', // 逗号/空格分隔 → JSON 数组字符串落库
  timeoutSeconds: 0,
})

const envNameById = computed(() => {
  const m = new Map<string, string>()
  for (const e of environments.value) m.set(e.id, e.name)
  return m
})

const scopeLabel = (p: ApprovalPolicy) =>
  p.environmentId ? (envNameById.value.get(p.environmentId) ?? p.environmentId.slice(0, 8)) : '组件默认'
const modeLabel = (p: ApprovalPolicy) =>
  p.mode === 'any' ? '任一审批人' : p.mode === 'all' ? '全部通过' : `至少 ${p.minApprovals} 人`
const timeoutLabel = (p: ApprovalPolicy) =>
  p.timeoutSeconds && p.timeoutSeconds > 0 ? `${Math.round(p.timeoutSeconds / 60)} 分钟` : '不限'

function openCreate() {
  editing.value = null
  form.environmentId = ''
  form.mode = 'any'
  form.minApprovals = 1
  form.assigneesInput = ''
  form.timeoutSeconds = 0
  modal.value = true
}

function openEdit(p: ApprovalPolicy) {
  editing.value = p
  form.environmentId = p.environmentId ?? ''
  form.mode = p.mode
  form.minApprovals = p.minApprovals && p.minApprovals > 0 ? p.minApprovals : 1
  form.assigneesInput = parseAssignees(p.assignees).join(', ')
  form.timeoutSeconds = p.timeoutSeconds ?? 0
  modal.value = true
}

async function load() {
  const [pol, envs] = await Promise.all([
    approvalApi.listPolicies(props.componentId),
    environmentApi.list({ componentId: props.componentId, page: 1, pageSize: 200 }),
  ])
  policies.value = pol
  environments.value = envs.items
}

async function save() {
  if (form.mode === 'n' && form.minApprovals < 1) {
    showToast('mode=n 时最少通过人数须 ≥ 1', 'error')
    return
  }
  const names = form.assigneesInput
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
  const dup = names.filter((n, i) => names.indexOf(n) !== i)
  if (dup.length > 0) {
    showToast(`审批人重复：${[...new Set(dup)].join('、')}`, 'error')
    return
  }
  saving.value = true
  try {
    await approvalApi.upsertPolicy(props.componentId, {
      componentId: props.componentId,
      environmentId: form.environmentId || null,
      mode: form.mode,
      minApprovals: form.mode === 'n' ? form.minApprovals : undefined,
      assignees: names.length > 0 ? JSON.stringify(names) : '',
      timeoutSeconds: form.timeoutSeconds > 0 ? form.timeoutSeconds : undefined,
    })
    showToast(editing.value ? '审批策略已更新' : '审批策略已创建', 'info')
    modal.value = false
    await load()
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  } finally {
    saving.value = false
  }
}

onMounted(async () => {
  try {
    await load()
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <div>
    <div class="policy-note">
      审批策略决定运行进入 <b>Approval</b> 任务时谁来批、几人批：组件默认档兜底，
      <b>环境覆盖档</b>在该环境的运行上优先生效（ui-12 §5.1）。任务级
      <code>allowedApprovers</code> 仍是最直接的白名单，此处是组件/环境级的统一配置。
    </div>
    <div class="policy-note">
      保存即整条覆盖（upsert）；hub 未提供删除端点，不需要的策略用新值覆盖即可。
    </div>

    <div class="toolbar">
      <div class="spacer"></div>
      <button class="btn btn-pearl" @click="openCreate">＋ 新建策略</button>
    </div>

    <div class="card flush">
      <div v-if="loading" class="loading">加载中…</div>
      <div v-else-if="policies.length === 0" class="empty">
        尚未配置审批策略 —— 不配置时 Approval 任务对<b>任意有审批权的人</b>开放。
      </div>
      <table v-else class="table">
        <thead>
          <tr>
            <th>生效范围</th>
            <th>通过条件</th>
            <th>审批人</th>
            <th>审批超时</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="p in policies" :key="p.id ?? p.environmentId ?? 'default'">
            <td><span class="badge" :class="{ env: !!p.environmentId }">{{ scopeLabel(p) }}</span></td>
            <td>{{ modeLabel(p) }}</td>
            <td class="mono">{{ parseAssignees(p.assignees).join('、') || '不限' }}</td>
            <td>{{ timeoutLabel(p) }}</td>
            <td><a @click="openEdit(p)">编辑</a></td>
          </tr>
        </tbody>
      </table>
    </div>

    <Modal :open="modal" :title="editing ? '编辑审批策略' : '新建审批策略'" @close="modal = false">
      <div class="field">
        <label>生效范围</label>
        <select v-model="form.environmentId" class="select" :disabled="!!editing?.environmentId">
          <option value="">组件默认档</option>
          <option v-for="e in environments" :key="e.id" :value="e.id">{{ e.name }}（环境覆盖档）</option>
        </select>
        <p v-if="editing" class="hint">已存在的策略档位不可改范围 —— 改范围请另建一条（upsert 按 scope 匹配）。</p>
      </div>
      <div class="field">
        <label>通过条件</label>
        <select v-model="form.mode" class="select">
          <option value="any">任一审批人通过</option>
          <option value="all">全部审批人通过</option>
          <option value="n">指定最少通过人数</option>
        </select>
      </div>
      <div class="field" v-if="form.mode === 'n'">
        <label>最少通过人数</label>
        <input v-model.number="form.minApprovals" class="input" type="number" min="1" />
      </div>
      <div class="field">
        <label>审批人（可选）</label>
        <input
          v-model="form.assigneesInput"
          class="input"
          type="text"
          placeholder="逗号分隔用户名/组名，留空 = 不限"
        />
        <p class="hint">留空 = 任意有审批权的人；填写后仅名单内主体可决策。</p>
      </div>
      <div class="field">
        <label>审批超时（秒，0 = 不限）</label>
        <input v-model.number="form.timeoutSeconds" class="input" type="number" min="0" />
        <p class="hint">超时语义以 hub 运行治理（O-39 sweep）实际行为为准。</p>
      </div>
      <template #foot>
        <button class="btn btn-pearl" @click="modal = false">取消</button>
        <button class="btn btn-primary" :disabled="saving" @click="save">
          {{ saving ? '保存中…' : '保存' }}
        </button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.policy-note {
  background: var(--accent-soft);
  border-radius: var(--radius-card);
  padding: 10px 14px;
  font-size: 13px;
  margin-bottom: 4px;
}
.policy-note code {
  background: var(--hairline);
  border-radius: 4px;
  padding: 0 4px;
}
.badge {
  display: inline-block;
  padding: 1px 8px;
  border-radius: 10px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 12px;
}
.badge.env {
  background: var(--warning-bg);
  color: var(--warning-fg);
}
.hint {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-sub);
}
.input {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  border: 1px solid var(--hairline);
  border-radius: var(--radius-card);
  font-size: 13px;
}
</style>
