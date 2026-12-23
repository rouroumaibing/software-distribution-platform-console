<script setup lang="ts">
// §7.2 平台角色 / §7.3 组件角色：角色表与写法不同的两类授予点。
// 两类都用勾选：候选集来自 hub 词汇表（平台角色）/ 组件子集（组件角色），不再让
// 用户手输动作字面量——hub 按字面量校验，手输拼错即 400 / 静默 403（console#6）。
import { computed, onMounted, reactive, ref } from 'vue'
import Modal from '@/components/Modal.vue'
import { permissionApi, type ActionVocabularyItem, type ComponentRole, type PlatformRole } from '@/api/permission'
import {
  COMPONENT_ROLE_ACTION_GROUPS, groupVocabulary, isBuiltinRole,
} from '@/utils/permission'
import { apiErrorMessage } from '@/utils/httpError'
import { showToast } from '@/utils/toast'
import { confirm } from '@/utils/confirm'

const roles = ref<PlatformRole[]>([])
const componentRoles = ref<ComponentRole[]>([])
const loading = ref(true)

async function loadRoles() { roles.value = await permissionApi.platformRoles.list() }
async function loadComponentRoles() { componentRoles.value = await permissionApi.componentRoles.list() }

// 平台角色候选集：hub 词汇表（真源）。加载失败时为空数组——表单会显示「词汇表
// 不可用」而不是退化回手输，否则又是一条绕过校验的路径。
const vocabulary = ref<ActionVocabularyItem[]>([])
const vocabularyError = ref('')
async function loadVocabulary() {
  vocabularyError.value = ''
  try {
    vocabulary.value = await permissionApi.actionVocabulary()
  } catch (e) {
    vocabulary.value = []
    vocabularyError.value = apiErrorMessage(e)
  }
}
const platformActionGroups = computed(() => groupVocabulary(vocabulary.value))
// 已选但不在词汇表里的动作：hub 对 `svc:res:*` 这类 scoped wildcard 也放行，词汇表只列
// 精确动作；编辑老角色时这些项必须可见、可移除，否则保存一次就把它们静默丢掉。
const extraActions = computed(() => {
  const known = new Set(vocabulary.value.map((v) => v.action))
  return roleForm.actions.filter((a) => !known.has(a))
})

onMounted(async () => {
  try {
    await Promise.all([loadRoles(), loadComponentRoles(), loadVocabulary()])
  } finally {
    loading.value = false
  }
})

// ---- 平台角色 CRUD ----
const roleModal = ref(false)
const roleSaving = ref(false)
const roleEditId = ref<string | null>(null)
const roleForm = reactive<{ name: string; description: string; actions: string[] }>({
  name: '', description: '', actions: [],
})
function openCreateRole() {
  roleEditId.value = null
  roleForm.name = ''
  roleForm.description = ''
  roleForm.actions = []
  roleModal.value = true
}
function openEditRole(r: PlatformRole) {
  if (isBuiltinRole(r)) return
  roleEditId.value = r.id
  roleForm.name = r.name
  roleForm.description = r.description ?? ''
  // 已有动作全部回显（包括词汇表之外的：老数据 / 通配形式），不因为词汇表没列就丢掉。
  roleForm.actions = [...(r.actions ?? [])]
  roleModal.value = true
}
function togglePlatformAction(action: string, checked: boolean) {
  const set = new Set(roleForm.actions)
  if (checked) set.add(action)
  else set.delete(action)
  roleForm.actions = [...set]
}
async function saveRole() {
  if (!roleForm.name.trim()) { showToast('请填写角色名', 'error'); return }
  if (roleForm.actions.length === 0) { showToast('请至少勾选一个权限点', 'error'); return }
  roleSaving.value = true
  try {
    const payload = {
      name: roleForm.name.trim(), description: roleForm.description.trim(),
      actions: roleForm.actions,
    }
    if (roleEditId.value) await permissionApi.platformRoles.update(roleEditId.value, payload)
    else await permissionApi.platformRoles.create(payload)
    showToast(roleEditId.value ? '已更新角色' : '已创建角色', 'info')
    roleModal.value = false
    await loadRoles()
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  } finally {
    roleSaving.value = false
  }
}
async function deleteRole(r: PlatformRole) {
  if (r.isSystem) return
  if (!(await confirm({ title: '删除平台角色', message: `删除平台角色「${r.name}」？被引用的角色会拒绝删除。`, danger: true, confirmLabel: '删除' }))) return
  try {
    await permissionApi.platformRoles.remove(r.id)
    showToast('已删除角色', 'info')
    await loadRoles()
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  }
}

// ---- 组件角色 CRUD ----
const compRoleModal = ref(false)
const compRoleSaving = ref(false)
const compRoleEditId = ref<string | null>(null)
const compRoleForm = reactive<{ name: string; description: string; actions: string[] }>({
  name: '', description: '', actions: [],
})
function openCreateCompRole() {
  compRoleEditId.value = null
  compRoleForm.name = ''
  compRoleForm.description = ''
  compRoleForm.actions = []
  compRoleModal.value = true
}
function openEditCompRole(r: ComponentRole) {
  compRoleEditId.value = r.id
  compRoleForm.name = r.name
  compRoleForm.description = r.description ?? ''
  compRoleForm.actions = [...(r.actions ?? [])]
  compRoleModal.value = true
}
function toggleCompAction(value: string, checked: boolean) {
  if (checked) {
    if (!compRoleForm.actions.includes(value)) compRoleForm.actions.push(value)
  } else {
    compRoleForm.actions = compRoleForm.actions.filter((a) => a !== value)
  }
}
async function saveCompRole() {
  if (!compRoleForm.name.trim()) { showToast('请填写角色名', 'error'); return }
  if (compRoleForm.actions.length === 0) { showToast('请至少勾选一个权限点', 'error'); return }
  compRoleSaving.value = true
  try {
    const payload = {
      name: compRoleForm.name.trim(), description: compRoleForm.description.trim(),
      actions: [...compRoleForm.actions],
    }
    if (compRoleEditId.value) await permissionApi.componentRoles.update(compRoleEditId.value, payload)
    else await permissionApi.componentRoles.create(payload)
    showToast(compRoleEditId.value ? '已更新组件角色' : '已创建组件角色', 'info')
    compRoleModal.value = false
    await loadComponentRoles()
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  } finally {
    compRoleSaving.value = false
  }
}
async function deleteCompRole(r: ComponentRole) {
  if (r.isSystem) return
  if (!(await confirm({ title: '删除组件角色', message: `删除组件角色「${r.name}」？仍被绑定引用的角色会拒绝删除。`, danger: true, confirmLabel: '删除' }))) return
  try {
    await permissionApi.componentRoles.remove(r.id)
    showToast('已删除组件角色', 'info')
    await loadComponentRoles()
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  }
}
</script>

<template>
  <div>
    <div class="toolbar">
      <h2 class="h2" style="margin: 0">平台角色</h2>
      <div class="spacer"></div>
      <button class="btn btn-pearl" @click="openCreateRole">＋ 新建角色</button>
    </div>
    <div class="card flush">
      <div v-if="loading" class="loading">加载中…</div>
      <div v-else-if="roles.length === 0" class="empty">暂无平台角色</div>
      <table v-else class="table">
        <thead><tr><th>角色</th><th>权限点</th><th>类型</th><th></th></tr></thead>
        <tbody>
          <tr v-for="r in roles" :key="r.id">
            <td><b>{{ r.name }}</b><div class="muted" v-if="r.description">{{ r.description }}</div></td>
            <td>
              <span v-for="a in r.actions" :key="a" class="chip" style="margin-right: 6px">{{ a }}</span>
              <span class="muted" v-if="!r.actions || r.actions.length === 0">—</span>
            </td>
            <td>{{ r.isSystem ? '系统内置' : '自定义' }}</td>
            <td class="row-actions">
              <a href="#" v-if="!isBuiltinRole(r)" @click.prevent="openEditRole(r)">编辑</a>
              <span v-else class="link-disabled" title="内置角色由系统管理，不可编辑">编辑</span>
              <a href="#" v-if="!r.isSystem" style="color: var(--failed-fg)" @click.prevent="deleteRole(r)">删除</a>
              <span v-else class="muted">内置</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="toolbar">
      <h2 class="h2" style="margin: 0">组件角色</h2>
      <div class="spacer"></div>
      <button class="btn btn-pearl" @click="openCreateCompRole">＋ 新建组件角色</button>
    </div>
    <div class="card flush">
      <div v-if="loading" class="loading">加载中…</div>
      <div v-else-if="componentRoles.length === 0" class="empty">暂无组件角色</div>
      <table v-else class="table">
        <thead><tr><th>角色</th><th>权限点</th><th>类型</th><th></th></tr></thead>
        <tbody>
          <tr v-for="r in componentRoles" :key="r.id">
            <td><b>{{ r.name }}</b><div class="muted" v-if="r.description">{{ r.description }}</div></td>
            <td>
              <span v-for="a in r.actions" :key="a" class="chip" style="margin-right: 6px">{{ a }}</span>
              <span class="muted" v-if="!r.actions || r.actions.length === 0">—</span>
            </td>
            <td>{{ r.isSystem ? '系统内置' : '自定义' }}</td>
            <td class="row-actions">
              <a href="#" v-if="!r.isSystem" @click.prevent="openEditCompRole(r)">编辑</a>
              <a href="#" v-if="!r.isSystem" style="color: var(--failed-fg)" @click.prevent="deleteCompRole(r)">删除</a>
              <span v-else class="muted">内置</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <Modal :open="roleModal" :title="roleEditId ? '编辑平台角色' : '新建平台角色'" @close="roleModal = false">
      <div class="field"><label>角色名</label><input v-model="roleForm.name" class="input" type="text" placeholder="如 admin" /></div>
      <div class="field"><label>描述</label><input v-model="roleForm.description" class="input" type="text" placeholder="可选" /></div>
      <div class="field">
        <label>权限点（勾选）</label>
        <div v-if="vocabularyError" class="muted">动作词汇表加载失败：{{ vocabularyError }}（请刷新重试）</div>
        <div v-else-if="platformActionGroups.length === 0" class="muted">动作词汇表为空</div>
        <div v-else class="action-groups">
          <div v-for="g in platformActionGroups" :key="g.label" class="action-group">
            <div class="action-group-title">{{ g.label }}</div>
            <label v-for="a in g.actions" :key="a.value" class="action-check">
              <input type="checkbox" :value="a.value" :checked="roleForm.actions.includes(a.value)" @change="togglePlatformAction(a.value, ($event.target as HTMLInputElement).checked)" />
              <span><code>{{ a.value }}</code><span v-if="a.label" class="muted"> · {{ a.label }}</span></span>
            </label>
          </div>
        </div>
        <!-- 词汇表之外的已选动作（老数据 / 通配形式 `svc:res:*`）：只读列出，可单独移除，不提供新增入口。 -->
        <div v-if="extraActions.length" class="action-group" style="margin-top: 8px">
          <div class="action-group-title">词汇表之外的已选项</div>
          <label v-for="a in extraActions" :key="a" class="action-check">
            <input type="checkbox" :checked="true" @change="togglePlatformAction(a, false)" />
            <span><code>{{ a }}</code><span class="muted"> · 不在当前词汇表内</span></span>
          </label>
        </div>
      </div>
      <template #foot>
        <button class="btn btn-pearl" @click="roleModal = false">取消</button>
        <button class="btn btn-primary" :disabled="roleSaving" @click="saveRole">{{ roleSaving ? '保存中…' : '保存' }}</button>
      </template>
    </Modal>

    <Modal :open="compRoleModal" :title="compRoleEditId ? '编辑组件角色' : '新建组件角色'" @close="compRoleModal = false">
      <div class="field"><label>角色名</label><input v-model="compRoleForm.name" class="input" type="text" placeholder="如 team-deployer" /></div>
      <div class="field"><label>描述</label><input v-model="compRoleForm.description" class="input" type="text" placeholder="可选" /></div>
      <div class="field">
        <label>权限点（勾选）</label>
        <div class="action-groups">
          <div v-for="g in COMPONENT_ROLE_ACTION_GROUPS" :key="g.label" class="action-group">
            <div class="action-group-title">{{ g.label }}</div>
            <label v-for="a in g.actions" :key="a.value" class="action-check">
              <input type="checkbox" :value="a.value" :checked="compRoleForm.actions.includes(a.value)" @change="toggleCompAction(a.value, ($event.target as HTMLInputElement).checked)" />
              <span><code>{{ a.value }}</code><span class="muted"> · {{ a.label }}</span></span>
            </label>
          </div>
        </div>
        <p class="hint">角色至少授予一个权限点；授予空的角色后端会拒绝。</p>
      </div>
      <template #foot>
        <button class="btn btn-pearl" @click="compRoleModal = false">取消</button>
        <button class="btn btn-primary" :disabled="compRoleSaving" @click="saveCompRole">{{ compRoleSaving ? '保存中…' : '保存' }}</button>
      </template>
    </Modal>
  </div>
</template>
