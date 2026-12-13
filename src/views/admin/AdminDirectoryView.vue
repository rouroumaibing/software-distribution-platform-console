<script setup lang="ts">
// M1 用户与组管理（ui-05 §7.14）：经 hub 代理 Keycloak Admin REST 的账号生命周期。
// 临时口令由 hub 生成、响应只返回一次；requiredActions=[UPDATE_PASSWORD] 首登强制改密。
import { computed, onMounted, reactive, ref } from 'vue'
import Modal from '@/components/Modal.vue'
import { directoryApi, type KCUser, type KCGroup } from '@/api/permission'
import { isAxiosStatus } from '@/api/http'
import { copyText } from '@/utils/runnerInstall'
import { apiErrorMessage } from '@/utils/httpError'
import { showToast } from '@/utils/toast'
import { isDefaultAdminGroup } from '@/utils/permission'
import { useAdminDirectory } from './useAdminDirectory'
import { orgApi, type Org } from '@/api/org'

// 权限页 Tab 化：宿主指定只渲染用户或用户组一块；独立使用时（无 prop）两块都渲染。
const props = defineProps<{ section?: 'users' | 'groups' }>()
const { dirUsers, dirGroups, dirAvailable, loadDirectory } = useAdminDirectory()

// 组织载体组（/{slug}、/{slug}/admins）由 hub 随组织自动维护，与用户组是不同维度：
// 按组织 slug 精确判定，避免把 /admin 这类普通用户组误标为系统管理；旧 /org: 前缀一并纳入。
const orgs = ref<Org[]>([])
const orgCarrierPaths = computed(() => {
  const paths = new Set<string>()
  for (const o of orgs.value) {
    paths.add(`/${o.slug}`)
    paths.add(`/${o.slug}/admins`)
  }
  return paths
})
const isOrgCarrier = (g: KCGroup) =>
  g.path.startsWith('/org:') || orgCarrierPaths.value.has(g.path)
async function loadOrgs() {
  try {
    const p = await orgApi.list({ page: 1, pageSize: 200 })
    orgs.value = p.items
  } catch {
    orgs.value = []
  }
}

// 硬删确认门：输入主体名与显示名逐字一致才放行（不可逆，且会连带清权限绑定/会话）。
// 用户与组共用一个弹窗，避免两份几乎相同的确认逻辑。
type DeleteTarget = { kind: 'user'; item: KCUser } | { kind: 'group'; item: KCGroup }
const deleteTarget = ref<DeleteTarget | null>(null)
const deleteModal = ref(false)
const deleteConfirmInput = ref('')
const deleteSaving = ref(false)
const deleteNameMatches = () => {
  const t = deleteTarget.value
  return !!t && deleteConfirmInput.value.trim() === (t.kind === 'user' ? t.item.username : t.item.name)
}
function openDelete(t: DeleteTarget) {
  if (t.kind === 'group' && isDefaultAdminGroup(t.item)) return
  deleteTarget.value = t
  deleteConfirmInput.value = ''
  deleteModal.value = true
}
async function confirmDelete() {
  const t = deleteTarget.value
  if (!t || !deleteNameMatches()) return
  const label = t.kind === 'user' ? t.item.username : t.item.name
  deleteSaving.value = true
  try {
    if (t.kind === 'user') await directoryApi.users.remove(t.item.id)
    else await directoryApi.groups.remove(t.item.id)
    deleteModal.value = false
    showToast(`已删除${t.kind === 'user' ? '用户' : '用户组'}「${label}」`, 'info')
    await loadDirectory()
  } catch (e) {
    // 已不存在 = 目标态已达成，按幂等成功处理；其余错误照常提示。
    if (isAxiosStatus(e, 404)) {
      deleteModal.value = false
      showToast(`「${label}」已不存在`, 'info')
      await loadDirectory()
    } else {
      showToast(apiErrorMessage(e), 'error')
    }
  } finally {
    deleteSaving.value = false
  }
}

const userModal = ref(false)
const userSaving = ref(false)
const userForm = reactive({ username: '', email: '' })
// 一次性口令展示：关掉就再也看不到（与 enroll-token 同语义）。
const pwShow = ref<{ title: string; username: string; password: string } | null>(null)

function openCreateUser() {
  userForm.username = ''
  userForm.email = ''
  userModal.value = true
}
async function saveUser() {
  if (!userForm.username.trim()) { showToast('请填写用户名', 'error'); return }
  userSaving.value = true
  try {
    const created = await directoryApi.users.create({
      username: userForm.username.trim(), email: userForm.email.trim() || undefined,
    })
    userModal.value = false
    pwShow.value = {
      title: '用户已创建', username: created?.username ?? userForm.username.trim(),
      password: created?.temporaryPassword ?? '',
    }
    await loadDirectory()
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  } finally {
    userSaving.value = false
  }
}
async function resetPassword(u: KCUser) {
  if (!window.confirm(`为用户「${u.username}」重置密码？将生成新的临时口令，旧口令立即失效。`)) return
  try {
    const r = await directoryApi.users.resetPassword(u.id)
    pwShow.value = { title: '密码已重置', username: u.username, password: r?.password ?? '' }
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  }
}
async function toggleUser(u: KCUser) {
  const verb = u.enabled ? '停用' : '启用'
  if (!window.confirm(`${verb}用户「${u.username}」？`)) return
  try {
    await directoryApi.users.update(u.id, { enabled: !u.enabled })
    showToast(`已${verb}`, 'info')
    await loadDirectory()
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  }
}

const groupModal = ref(false)
const groupSaving = ref(false)
const groupForm = reactive({ name: '' })
function openCreateGroup() {
  groupForm.name = ''
  groupModal.value = true
}
// 与 hub validateRBACGroupName 对齐：名非空、不含 `/`、不得撞组织载体前缀。
function validateGroupName(name: string): string | null {
  if (!name.trim()) return '请填写组名'
  if (name.includes('/')) return '组名不能包含 /（不支持嵌套组）'
  if (name === 'org' || name.startsWith('org:')) return 'org: 前缀是组织载体组保留名（§2.3）'
  return null
}
async function saveGroup() {
  const invalid = validateGroupName(groupForm.name)
  if (invalid) { showToast(invalid, 'error'); return }
  groupSaving.value = true
  try {
    await directoryApi.groups.create(groupForm.name.trim())
    showToast('已创建用户组', 'info')
    groupModal.value = false
    await loadDirectory()
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  } finally {
    groupSaving.value = false
  }
}

// 成员管理弹窗：一个组一个弹窗，成员 = 目录用户子集。
const membersModal = ref(false)
const membersLoading = ref(false)
const membersGroup = ref<(typeof dirGroups.value)[number] | null>(null)
const members = ref<KCUser[]>([])
const memberToAdd = ref('')
async function openMembers(g: (typeof dirGroups.value)[number]) {
  membersGroup.value = g
  memberToAdd.value = ''
  membersModal.value = true
  membersLoading.value = true
  try {
    members.value = await directoryApi.groups.listMembers(g.id)
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
    members.value = []
  } finally {
    membersLoading.value = false
  }
}
async function addMember() {
  const g = membersGroup.value
  if (!g || !memberToAdd.value) { showToast('请选择要加入的用户', 'error'); return }
  try {
    await directoryApi.groups.addMember(g.id, memberToAdd.value)
    await openMembers(g)
    await loadDirectory()
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  }
}
async function removeMember(u: KCUser) {
  const g = membersGroup.value
  if (!g) return
  if (!window.confirm(`把「${u.username}」移出「${g.name}」？`)) return
  try {
    await directoryApi.groups.removeMember(g.id, u.id)
    await openMembers(g)
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  }
}
async function copyPw() {
  if (pwShow.value && (await copyText(pwShow.value.password))) showToast('已复制到剪贴板', 'info')
}

onMounted(() => {
  void loadDirectory()
  void loadOrgs()
})
</script>

<template>
  <template v-if="dirAvailable">
    <template v-if="!props.section || props.section === 'users'">
      <div class="toolbar">
        <h2 class="h2" style="margin: 0">用户</h2>
        <div class="spacer"></div>
        <button class="btn btn-pearl" @click="openCreateUser">＋ 新建用户</button>
      </div>
      <div class="card flush">
        <div v-if="dirUsers.length === 0" class="empty">目录中没有用户</div>
        <table v-else class="table">
          <thead><tr><th>用户名</th><th>邮箱</th><th>状态</th><th></th></tr></thead>
          <tbody>
            <tr v-for="u in dirUsers" :key="u.id">
              <td class="mono" :title="u.id">{{ u.username }}</td>
              <td>{{ u.email || '—' }}</td>
              <td>
                <span class="badge" :style="u.enabled ? '' : 'background: var(--failed-fg)'">{{ u.enabled ? '启用' : '停用' }}</span>
                <span v-if="(u.requiredActions ?? []).includes('UPDATE_PASSWORD')" class="chip" style="margin-left: 6px">待改密</span>
              </td>
              <td class="row-actions">
                <a @click="resetPassword(u)">重置密码</a>
                <a @click="toggleUser(u)">{{ u.enabled ? '停用' : '启用' }}</a>
                <a style="color: var(--failed-fg)" @click="openDelete({ kind: 'user', item: u })">删除</a>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <template v-if="!props.section || props.section === 'groups'">
      <div class="toolbar">
        <h2 class="h2" style="margin: 0">用户组</h2>
        <div class="spacer"></div>
        <button class="btn btn-pearl" @click="openCreateGroup">＋ 新建用户组</button>
      </div>
      <div class="card flush">
        <div v-if="dirGroups.length === 0" class="empty">目录中没有用户组</div>
        <table v-else class="table">
          <thead><tr><th>组名</th><th>路径</th><th></th></tr></thead>
          <tbody>
            <tr v-for="g in dirGroups" :key="g.id">
              <td>{{ g.name }}</td>
              <td class="mono">{{ g.path }}</td>
              <td class="row-actions">
                <a @click="openMembers(g)">成员</a>
                <a
                  v-if="!isOrgCarrier(g) && !isDefaultAdminGroup(g)"
                  style="color: var(--failed-fg)"
                  @click="openDelete({ kind: 'group', item: g })"
                >删除</a>
                <a
                  v-else-if="isDefaultAdminGroup(g)"
                  class="link-disabled"
                  title="默认 admin 组由系统管理，不可删除"
                >删除</a>
                <span v-if="isOrgCarrier(g)" class="muted" title="组织载体组由系统自动管理，请在「组织管理」页维护组织">系统管理</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </template>

  <Modal :open="userModal" title="新建用户" @close="userModal = false">
    <div class="field"><label>用户名</label><input v-model="userForm.username" class="input" type="text" placeholder="如 zhang.san" /></div>
    <div class="field"><label>邮箱</label><input v-model="userForm.email" class="input" type="email" placeholder="可选" /></div>
    <p class="hint">创建成功后展示一次性临时口令，首登强制修改（UPDATE_PASSWORD）；口令只显示这一次。</p>
    <template #foot>
      <button class="btn btn-pearl" @click="userModal = false">取消</button>
      <button class="btn btn-primary" :disabled="userSaving" @click="saveUser">{{ userSaving ? '创建中…' : '创建' }}</button>
    </template>
  </Modal>

  <Modal :open="!!pwShow" :title="pwShow?.title ?? ''" @close="pwShow = null">
    <template v-if="pwShow">
      <p>用户 <b>{{ pwShow.username }}</b> 的临时口令（仅展示这一次）：</p>
      <div class="pw-row"><code class="mono">{{ pwShow.password }}</code><button class="btn btn-pearl" @click="copyPw">复制</button></div>
      <p class="hint">请通过带外渠道交付；用户首次登录时会被要求修改密码。</p>
    </template>
    <template #foot><button class="btn btn-primary" @click="pwShow = null">我已保存</button></template>
  </Modal>

  <Modal :open="groupModal" title="新建用户组" @close="groupModal = false">
    <div class="field">
      <label>组名</label>
      <input v-model="groupForm.name" class="input" type="text" placeholder="如 admin / team-deployer" />
      <p class="hint">不能包含 /（不支持嵌套）；org: 前缀是组织载体组保留名。</p>
    </div>
    <template #foot>
      <button class="btn btn-pearl" @click="groupModal = false">取消</button>
      <button class="btn btn-primary" :disabled="groupSaving" @click="saveGroup">{{ groupSaving ? '创建中…' : '创建' }}</button>
    </template>
  </Modal>

  <Modal :open="membersModal" :title="`成员管理 · ${membersGroup?.name ?? ''}`" @close="membersModal = false">
    <div class="field">
      <label>添加成员</label>
      <div class="pw-row">
        <select v-model="memberToAdd" class="input">
          <option value="">选择用户…</option>
          <option v-for="u in dirUsers" :key="u.id" :value="u.id">{{ u.username }}</option>
        </select>
        <button class="btn btn-pearl" @click="addMember">添加</button>
      </div>
    </div>
    <div class="card flush">
      <div v-if="membersLoading" class="loading">加载中…</div>
      <div v-else-if="members.length === 0" class="empty">暂无成员</div>
      <table v-else class="table">
        <thead><tr><th>用户名</th><th>邮箱</th><th></th></tr></thead>
        <tbody>
          <tr v-for="u in members" :key="u.id">
            <td class="mono" :title="u.id">{{ u.username }}</td>
            <td>{{ u.email || '—' }}</td>
            <td><a style="color: var(--failed-fg)" @click="removeMember(u)">移出</a></td>
          </tr>
        </tbody>
      </table>
    </div>
    <template #foot><button class="btn btn-primary" @click="membersModal = false">完成</button></template>
  </Modal>

  <Modal :open="deleteModal" :title="`删除${deleteTarget?.kind === 'user' ? '用户' : '用户组'}`" @close="deleteModal = false">
    <p>
      将永久删除<strong>{{ deleteTarget?.kind === 'user' ? '用户' : '用户组' }}「{{ deleteTarget?.kind === 'user' ? deleteTarget.item.username : deleteTarget?.item.name }}」</strong>，
      其权限绑定与登录会话一并清除，操作不可撤销。
    </p>
    <div class="field">
      <label>输入名称「{{ deleteTarget?.kind === 'user' ? deleteTarget.item.username : deleteTarget?.item.name }}」确认</label>
      <input v-model="deleteConfirmInput" class="input" type="text" />
    </div>
    <template #foot>
      <button class="btn btn-pearl" @click="deleteModal = false">取消</button>
      <button class="btn btn-primary" :disabled="!deleteNameMatches() || deleteSaving" @click="confirmDelete">
        {{ deleteSaving ? '删除中…' : '确认删除' }}
      </button>
    </template>
  </Modal>
</template>
