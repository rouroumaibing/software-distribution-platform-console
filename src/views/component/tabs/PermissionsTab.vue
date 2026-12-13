<script setup lang="ts">
// 权限 Tab：组件级 RBAC（role-bindings），§7 主体模型。
// 主体支持 user / group 两种 subject_type；角色选择器使用 §7 component_roles
// （内置 viewer/editor/approver/admin + 组织自定义）。
//
// 主体候选 = Keycloak 用户/组目录（经 hub 代理）∪ 本组件已绑定主体；目录代理
// 不可用时退化为「已绑定主体 + 手输 sub」。平台级授权在「平台管理 → 用户与权限」。
import { computed, onMounted, reactive, ref } from 'vue'
import Modal from '@/components/Modal.vue'
import { permissionApi, type ComponentRole, type ComponentRoleBinding } from '@/api/permission'
import {
  normalizeSubjects,
  subjectInputHint,
  subjectLabel,
  validateSubjectInput,
  type SubjectType,
} from '@/utils/permission'
import { apiErrorMessage } from '@/utils/httpError'
import { showToast } from '@/utils/toast'
import { useAdminDirectory } from '@/views/admin/useAdminDirectory'

const props = defineProps<{ componentId: string }>()

const { dirUsers, dirGroups, loadDirectory } = useAdminDirectory()
const bindings = ref<ComponentRoleBinding[]>([])
const componentRoles = ref<ComponentRole[]>([]) // §7 角色
const loading = ref(true)
const modal = ref(false)
const saving = ref(false)

const form = reactive({
  subjectType: 'user' as SubjectType,
  subjectValue: '',
  componentRoleId: '',
})

// 下拉候选 = Keycloak 目录（用户 username / 组 path）∪ 本组件已绑定主体，按当前
// 主体类型过滤。它只是省事的候选，不是白名单 —— 手输任何合法主体都允许。目录代理
// 403/404（如组件管理员无平台 user:manage）时静默退化为「已绑定主体」。
const subjectOptions = computed(() => {
  const merged = new Map<string, { subjectType: SubjectType; subjectId: string; label: string }>()
  if (form.subjectType === 'user') {
    for (const u of dirUsers.value) {
      merged.set(u.id, { subjectType: 'user', subjectId: u.id, label: u.username })
    }
  } else {
    for (const g of dirGroups.value) {
      merged.set(g.path, { subjectType: 'group', subjectId: g.path, label: g.path })
    }
  }
  for (const s of normalizeSubjects(bindings.value)) {
    if (s.subjectType !== form.subjectType) continue
    if (!merged.has(s.subjectId)) merged.set(s.subjectId, { ...s, label: subjectLabel(s) })
  }
  return [...merged.values()]
})
const subjectHint = computed(() => subjectInputHint(form.subjectType, form.subjectValue))

function resetForm() {
  form.subjectType = 'user'
  form.subjectValue = ''
  form.componentRoleId = ''
}

onMounted(async () => {
  try {
    await Promise.all([
      permissionApi.componentRoles.list().then((r) => { componentRoles.value = r }),
      loadDirectory(),
      load(),
    ])
  } finally {
    loading.value = false
  }
})

async function load() {
  bindings.value = await permissionApi.bindings.listByComponent(props.componentId)
}

async function save() {
  const invalid = validateSubjectInput(form.subjectType, form.subjectValue)
  if (invalid) {
    showToast(invalid, 'error')
    return
  }
  if (!form.componentRoleId) {
    showToast('请选择组件角色', 'error')
    return
  }
  saving.value = true
  try {
    await permissionApi.bindings.create(props.componentId, {
      subjectType: form.subjectType,
      subjectId: form.subjectValue.trim(),
      componentRoleId: form.componentRoleId,
    })
    showToast('已添加绑定', 'info')
    modal.value = false
    resetForm()
    await load()
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  } finally {
    saving.value = false
  }
}

async function remove(id: string) {
  try {
    await permissionApi.bindings.remove(id)
    showToast('已解绑', 'info')
    await load()
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  }
}

const componentRoleById = (id?: string) => componentRoles.value.find((r) => r.id === id)
const roleLabel = (b: ComponentRoleBinding) =>
  b.componentRoleId ? (componentRoleById(b.componentRoleId)?.name ?? b.componentRoleId.slice(0, 8)) : '—'
const subjectTypeBadge = (b: ComponentRoleBinding) => (b.subjectType === 'group' ? '组' : '用户')
</script>

<template>
  <div>
    <div class="perm-note">
      这里管理<b>对这个组件</b>的授权（role-bindings）；平台级权限在左侧
      <b>平台管理 → 用户与平台权限</b>。
    </div>
    <div class="perm-note">
      主体按 Keycloak 的 <b>`sub`</b> 标识（用户组按组路径）。下拉候选来自用户/组目录与
      本组件<b>已绑定过</b>的主体；目录不可用或无权限时，请直接填 `sub` / 组路径
      （在 Keycloak 用户详情里复制）。
    </div>
    <div class="perm-note warn">
      <b>审批人配置：</b>组件审批人持有 <code>approval:approve</code>（内置
      <code>component-approver</code> / <code>component-admin</code>）。合法审批人
      <b>可以审批自己发起的运行</b>（自审放行，审计侧按
      <code>requested_by_sub == approver</code> 留痕，plans/INITIATED-BY-ME §4.4 拍板）。
      推荐用组绑定，避免单人阻塞。
    </div>

    <div class="toolbar">
      <div class="spacer"></div>
      <button class="btn btn-pearl" @click="modal = true">＋ 添加绑定</button>
    </div>

    <div class="card flush">
      <div v-if="loading" class="loading">加载中…</div>
      <div v-else-if="bindings.length === 0" class="empty">暂无角色绑定</div>
      <table v-else class="table">
        <thead>
          <tr>
            <th>类型</th>
            <th>主体</th>
            <th>组件角色</th>
            <th>授权时间</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="b in bindings" :key="b.id">
            <td><span class="badge">{{ subjectTypeBadge(b) }}</span></td>
            <td class="mono" :title="subjectLabel(b)">{{ subjectLabel(b) }}</td>
            <td><span class="chip">{{ roleLabel(b) }}</span></td>
            <td class="mono">{{ new Date(b.grantedAt).toLocaleString('zh-CN', { hour12: false }) }}</td>
            <td><a style="color: var(--failed-fg)" @click="remove(b.id)">解绑</a></td>
          </tr>
        </tbody>
      </table>
    </div>

    <Modal :open="modal" title="添加角色绑定" @close="modal = false">
      <div class="field">
        <label>主体类型</label>
        <div class="seg">
          <label :class="{ active: form.subjectType === 'user' }">
            <input type="radio" value="user" v-model="form.subjectType" /> 用户
          </label>
          <label :class="{ active: form.subjectType === 'group' }">
            <input type="radio" value="group" v-model="form.subjectType" /> 用户组
          </label>
        </div>
      </div>

      <div class="field" v-if="form.subjectType === 'user'">
        <label>用户 sub</label>
        <input
          v-model="form.subjectValue"
          class="input"
          type="text"
          list="component-subject-options"
          placeholder="Keycloak 用户详情里的 sub（uuid），不是用户名"
        />
        <datalist id="component-subject-options">
          <option v-for="s in subjectOptions" :key="s.subjectId" :value="s.subjectId">{{ s.label }}</option>
        </datalist>
        <p class="hint" v-if="subjectHint">{{ subjectHint }}</p>
        <p class="hint" v-else-if="subjectOptions.length === 0">
          目录里没有可选用户，直接粘贴 `sub` 即可。
        </p>
        <p class="hint" v-else>候选来自 Keycloak 用户目录与已绑定主体；也可直接粘贴 `sub`。</p>
      </div>

      <div class="field" v-else>
        <label>用户组路径</label>
        <input
          v-model="form.subjectValue"
          class="input"
          type="text"
          list="component-subject-options"
          placeholder="带前导斜杠，如 /admin"
        />
        <datalist id="component-subject-options">
          <option v-for="s in subjectOptions" :key="s.subjectId" :value="s.subjectId">{{ s.label }}</option>
        </datalist>
        <p class="hint" v-if="subjectHint">{{ subjectHint }}</p>
        <p class="hint" v-else>组值取自 token 的 groups claim，本 realm 为 `full.path` ⇒ 必须带前导斜杠。</p>
      </div>

      <div class="field">
        <label>组件角色（§7）</label>
        <select v-model="form.componentRoleId" class="select">
          <option value="">选择组件角色</option>
          <option v-for="r in componentRoles" :key="r.id" :value="r.id">
            {{ r.name }}{{ r.isSystem ? '（内置）' : '（自定义）' }}
          </option>
        </select>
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
/* 本块原先引用了三个**从未定义**的令牌（--border / --primary / --muted-fg）——
   无效声明会被整条丢弃，等于边框/文字色静默失效。本轮统一到 §9.2 权威名。 */
.perm-note {
  background: var(--accent-soft);
  border: 1px solid transparent;
  border-radius: var(--radius-card);
  padding: 10px 14px;
  font-size: 13px;
  margin-bottom: 4px;
}
.perm-note.warn {
  background: var(--warning-bg);
  border-color: transparent;
}
.field .hint {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-sub);
}
.seg {
  display: flex;
  gap: 8px;
}
.seg label {
  border: 1px solid var(--hairline);
  border-radius: var(--radius-card);
  padding: 6px 14px;
  cursor: pointer;
  font-size: 13px;
}
.seg label.active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
}
.input {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  border: 1px solid var(--hairline);
  border-radius: var(--radius-card);
  font-size: 13px;
}
.badge {
  display: inline-block;
  padding: 1px 8px;
  border-radius: 10px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 12px;
}
</style>
