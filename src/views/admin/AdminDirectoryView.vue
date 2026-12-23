<script setup lang="ts">
// M1 用户与组管理（ui-05 §7.14）：经 hub 代理 Keycloak Admin REST 的账号生命周期。
// 临时口令由 hub 生成、响应只返回一次；requiredActions=[UPDATE_PASSWORD] 首登强制改密。
import { computed, onMounted, reactive, ref } from 'vue'
import Modal from '@/components/Modal.vue'
import { directoryApi, type KCUser, type KCGroup } from '@/api/permission'
import { isAxiosStatus } from '@/api/http'
import { copyText } from '@/utils/clipboard'
import { apiErrorMessage } from '@/utils/httpError'
import { showToast } from '@/utils/toast'
import { confirm } from '@/utils/confirm'
import { isAllOrgMembership, isDefaultAdminGroup, isDefaultAdminMembership } from '@/utils/permission'
import { useAdminDirectory } from './useAdminDirectory'
import { orgApi, orgMembershipApi, type Org, type OrgMembership } from '@/api/org'

// 权限页 Tab 化：宿主指定只渲染用户或用户组一块；独立使用时（无 prop）两块都渲染。
const props = defineProps<{ section?: 'users' | 'groups' }>()
const { dirUsers, dirGroups, dirAvailable, loadDirectory } = useAdminDirectory()

// 组织归属关系在 hub 侧（org_members，ACCESS-CONTROL §3）：创建用户/组时不
// 携带组织，归属由下面弹窗显式落库。组织载体组已不再由 hub 建 Keycloak 组，
// 仅存量 legacy /org: 前缀组保留只读保护。
const orgs = ref<Org[]>([])
const memberships = ref<OrgMembership[]>([])
async function loadOrgs() {
  try {
    const p = await orgApi.list({ page: 1, pageSize: 200 })
    orgs.value = p.items
  } catch {
    orgs.value = []
  }
}
async function loadMemberships() {
  try {
    memberships.value = await orgMembershipApi.list()
  } catch {
    memberships.value = []
  }
}
const isOrgCarrier = (g: KCGroup) => g.path.startsWith('/org:')

// 创建弹窗的组织默认值：默认组织 default。列表未加载完时为空串，由下拉的
// 「选择组织…」空选项兜底（提交时仍会校验非空）。
const defaultOrgId = computed(() => orgs.value.find((o) => o.slug === 'default')?.id ?? '')

// subjectOrgs 返回某主体的归属行（用户按 sub、组按路径匹配）。
function subjectOrgs(kind: 'user' | 'group', id: string): OrgMembership[] {
  return memberships.value.filter((m) => m.subjectType === kind && m.subjectId === id)
}

// 组织归属弹窗：用户与组共用；绑定 = 选组织 + 角色，移除 = 删关系行。
const memberModal = ref(false)
const memberTarget = ref<{ kind: 'user' | 'group'; id: string; label: string } | null>(null)
const memberOrgId = ref('')
const memberRole = ref<'member' | 'admin'>('member')
const memberSaving = ref(false)
const targetMemberships = computed(() =>
  memberTarget.value ? subjectOrgs(memberTarget.value.kind, memberTarget.value.id) : [],
)
function openOrgBinding(kind: 'user' | 'group', id: string, label: string) {
  memberTarget.value = { kind, id, label }
  memberOrgId.value = ''
  memberRole.value = 'member'
  memberModal.value = true
}
async function saveOrgBinding() {
  const t = memberTarget.value
  if (!t) return
  if (!memberOrgId.value) { showToast('请选择组织', 'error'); return }
  memberSaving.value = true
  try {
    await orgMembershipApi.bind({
      orgId: memberOrgId.value, subjectType: t.kind, subjectId: t.id, role: memberRole.value,
    })
    showToast('已绑定组织', 'info')
    memberModal.value = false
    await loadMemberships()
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  } finally {
    memberSaving.value = false
  }
}
async function removeOrgBinding(m: OrgMembership) {
  if (isDefaultAdminMembership(m)) return
  if (!(await confirm({ title: '移除归属关系', message: `移除「${m.orgName}」的归属关系？`, danger: true, confirmLabel: '移除' }))) return
  try {
    await orgMembershipApi.unbind(m.id)
    showToast('已移除归属', 'info')
    await loadMemberships()
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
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
// orgId：创建即落组织归属（默认 default），避免新用户停在「未绑定」状态。
const userForm = reactive({ username: '', email: '', orgId: '' })
// 一次性口令展示：关掉就再也看不到（与 enroll-token 同语义）。
const pwShow = ref<{ title: string; username: string; password: string } | null>(null)

function openCreateUser() {
  userForm.username = ''
  userForm.email = ''
  userForm.orgId = defaultOrgId.value
  userModal.value = true
}
async function saveUser() {
  if (!userForm.username.trim()) { showToast('请填写用户名', 'error'); return }
  userSaving.value = true
  try {
    const created = await directoryApi.users.create({
      username: userForm.username.trim(), email: userForm.email.trim() || undefined,
    })
    if (userForm.orgId && created?.id) {
      try {
        await orgMembershipApi.bind({
          orgId: userForm.orgId, subjectType: 'user', subjectId: created.id, role: 'member',
        })
      } catch (e) {
        // 归属绑定失败不回滚创建（用户已存在）：提示后在「组织」弹窗补绑。
        showToast('组织归属绑定失败，可在「组织」中补绑：' + apiErrorMessage(e), 'error')
      }
    }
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
  if (!(await confirm({ title: '重置密码', message: `为用户「${u.username}」重置密码？将生成新的临时口令，旧口令立即失效。`, danger: true, confirmLabel: '重置' }))) return
  try {
    const r = await directoryApi.users.resetPassword(u.id)
    pwShow.value = { title: '密码已重置', username: u.username, password: r?.password ?? '' }
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  }
}
async function toggleUser(u: KCUser) {
  const verb = u.enabled ? '停用' : '启用'
  if (!(await confirm({ title: `${verb}用户`, message: `${verb}用户「${u.username}」？`, danger: u.enabled, confirmLabel: verb }))) return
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
const groupForm = reactive({ name: '', orgId: '' })
function openCreateGroup() {
  groupForm.name = ''
  groupForm.orgId = defaultOrgId.value
  groupModal.value = true
}
// 与 hub validateRBACGroupName 对齐：名非空、不含 `/`、不得撞组织载体前缀。
function validateGroupName(name: string): string | null {
  if (!name.trim()) return '请填写组名'
  if (name.includes('/')) return '组名不能包含 /（不支持嵌套组）'
  if (name === 'org' || name.startsWith('org:')) return 'org: 前缀是组织保留名，不可用于新建用户组'
  return null
}
async function saveGroup() {
  const invalid = validateGroupName(groupForm.name)
  if (invalid) { showToast(invalid, 'error'); return }
  groupSaving.value = true
  try {
    const created = await directoryApi.groups.create(groupForm.name.trim())
    if (groupForm.orgId && created?.path) {
      try {
        await orgMembershipApi.bind({
          orgId: groupForm.orgId, subjectType: 'group', subjectId: created.path, role: 'member',
        })
      } catch (e) {
        showToast('组织归属绑定失败，可在「组织」中补绑：' + apiErrorMessage(e), 'error')
      }
    }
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
  if (!g || isDefaultAdminGroup(g)) return
  if (!(await confirm({ title: '移出用户组', message: `把「${u.username}」移出「${g.name}」？`, danger: true, confirmLabel: '移出' }))) return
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
  void loadMemberships()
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
          <thead><tr><th>用户名</th><th>邮箱</th><th>所属组织</th><th>状态</th><th></th></tr></thead>
          <tbody>
            <tr v-for="u in dirUsers" :key="u.id">
              <td class="mono" :title="u.id">{{ u.username }}</td>
              <td>{{ u.email || '—' }}</td>
              <td>
                <template v-if="subjectOrgs('user', u.id).length">
                  <span v-for="m in subjectOrgs('user', u.id)" :key="m.id" class="chip" style="margin-right: 4px">
                    {{ isAllOrgMembership(m) ? 'All（全部组织）' : m.orgName }}<template v-if="m.role === 'admin'"> · 管理员</template>
                  </span>
                </template>
                <span v-else class="muted">未绑定</span>
              </td>
              <td>
                <span class="badge" :style="u.enabled ? '' : 'background: var(--failed-fg)'">{{ u.enabled ? '启用' : '停用' }}</span>
                <span v-if="(u.requiredActions ?? []).includes('UPDATE_PASSWORD')" class="chip" style="margin-left: 6px">待改密</span>
              </td>
              <td class="row-actions">
                <a href="#" @click.prevent="openOrgBinding('user', u.id, u.username)">组织</a>
                <a href="#" @click.prevent="resetPassword(u)">重置密码</a>
                <a href="#" @click.prevent="toggleUser(u)">{{ u.enabled ? '停用' : '启用' }}</a>
                <a href="#" style="color: var(--failed-fg)" @click.prevent="openDelete({ kind: 'user', item: u })">删除</a>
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
          <thead><tr><th>组名</th><th>路径</th><th>所属组织</th><th></th></tr></thead>
          <tbody>
            <tr v-for="g in dirGroups" :key="g.id">
              <td>{{ g.name }}</td>
              <td class="mono">{{ g.path }}</td>
              <td>
                <template v-if="subjectOrgs('group', g.path).length">
                  <span v-for="m in subjectOrgs('group', g.path)" :key="m.id" class="chip" style="margin-right: 4px">
                    {{ isAllOrgMembership(m) ? 'All（全部组织）' : m.orgName }}<template v-if="m.role === 'admin'"> · 管理员</template>
                  </span>
                </template>
                <span v-else class="muted">未绑定</span>
              </td>
              <td class="row-actions">
                <a href="#" @click.prevent="openMembers(g)">成员</a>
                <a href="#" @click.prevent="openOrgBinding('group', g.path, g.name)">组织</a>
                <a href="#"
                  v-if="!isOrgCarrier(g) && !isDefaultAdminGroup(g)"
                  style="color: var(--failed-fg)"
                  @click.prevent="openDelete({ kind: 'group', item: g })"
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
    <div class="field">
      <label>所属组织</label>
      <select v-model="userForm.orgId" class="input">
        <option value="">选择组织…</option>
        <option v-for="o in orgs" :key="o.id" :value="o.id">{{ o.name }}（{{ o.slug }}）</option>
      </select>
      <p class="hint">默认组织为 default；创建后自动建立组织归属，稍后可在「组织」中调整。</p>
    </div>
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
    <div class="field">
      <label>所属组织</label>
      <select v-model="groupForm.orgId" class="input">
        <option value="">选择组织…</option>
        <option v-for="o in orgs" :key="o.id" :value="o.id">{{ o.name }}（{{ o.slug }}）</option>
      </select>
      <p class="hint">默认组织为 default；创建后自动建立组织归属，稍后可在「组织」中调整。</p>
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
            <td>
              <a href="#" v-if="!isDefaultAdminGroup(membersGroup!)" style="color: var(--failed-fg)" @click.prevent="removeMember(u)">移出</a>
              <span v-else class="link-disabled" title="默认 admin 组成员由系统管理，不可移出">移出</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <template #foot><button class="btn btn-primary" @click="membersModal = false">完成</button></template>
  </Modal>

  <Modal :open="memberModal" :title="`组织归属 · ${memberTarget?.label ?? ''}`" @close="memberModal = false">
    <div class="field">
      <label>加入组织</label>
      <div class="pw-row">
        <select v-model="memberOrgId" class="input">
          <option value="">选择组织…</option>
          <option v-for="o in orgs" :key="o.id" :value="o.id">{{ o.name }}（{{ o.slug }}）</option>
        </select>
        <select v-model="memberRole" class="input" style="max-width: 120px">
          <option value="member">成员</option>
          <option value="admin">管理员</option>
        </select>
        <button class="btn btn-pearl" :disabled="memberSaving" @click="saveOrgBinding">绑定</button>
      </div>
    </div>
    <div class="card flush">
      <div v-if="targetMemberships.length === 0" class="empty">暂无组织归属</div>
      <table v-else class="table">
        <thead><tr><th>组织</th><th>角色</th><th></th></tr></thead>
        <tbody>
          <tr v-for="m in targetMemberships" :key="m.id">
            <td>{{ isAllOrgMembership(m) ? 'All（全部组织）' : `${m.orgName}（${m.orgSlug}）` }}</td>
            <td>{{ m.role === 'admin' ? '管理员' : '成员' }}</td>
            <td>
              <a href="#" v-if="!isDefaultAdminMembership(m)" style="color: var(--failed-fg)" @click.prevent="removeOrgBinding(m)">移除</a>
              <span v-else class="link-disabled" title="默认管理员归属由系统管理，不可移除">移除</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p class="hint">归属关系保存在平台数据库；组织管理员决定组织工作台的可见性。</p>
    <template #foot><button class="btn btn-primary" @click="memberModal = false">完成</button></template>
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
