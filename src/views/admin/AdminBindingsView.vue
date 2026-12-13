<script setup lang="ts">
// 平台权限绑定（C-10）：主体（user sub / Keycloak 组路径）↔ PlatformRole。
// 候选 = 目录 ∪ 已绑定主体；目录不可用时在表单里手输主体即可。
import { computed, onMounted, reactive, ref } from 'vue'
import Modal from '@/components/Modal.vue'
import { permissionApi, type PlatformRole, type PlatformRoleBinding } from '@/api/permission'
import {
  formatExpiryISO, normalizeSubjects, subjectInputHint, subjectLabel,
  validateSubjectInput, type SubjectType,
} from '@/utils/permission'
import { apiErrorMessage } from '@/utils/httpError'
import { showToast } from '@/utils/toast'
import { isDefaultPlatformBinding } from '@/utils/permission'
import { useAdminDirectory } from './useAdminDirectory'

const { dirUsers, dirGroups } = useAdminDirectory()
const bindings = ref<PlatformRoleBinding[]>([])
const roles = ref<PlatformRole[]>([])
const loading = ref(true)

async function loadBindings() { bindings.value = await permissionApi.platformBindings.list() }
onMounted(async () => {
  try {
    await Promise.all([loadBindings(), permissionApi.platformRoles.list().then((r) => { roles.value = r })])
  } finally {
    loading.value = false
  }
})

const roleById = (id?: string) => roles.value.find((r) => r.id === id)

const bindModal = ref(false)
const bindSaving = ref(false)
const bindForm = reactive({
  subjectType: 'user' as SubjectType,
  subjectValue: '',
  platformRoleId: '',
  expiresAt: '',
})

const subjectOptions = computed(() => {
  const known = normalizeSubjects(bindings.value).filter((s) => s.subjectType === bindForm.subjectType)
  const merged = new Map<string, string>()
  if (bindForm.subjectType === 'user') {
    for (const u of dirUsers.value) merged.set(u.id, u.username)
  } else {
    for (const g of dirGroups.value) merged.set(g.path, g.path)
  }
  for (const s of known) if (!merged.has(s.subjectId)) merged.set(s.subjectId, s.subjectId)
  return [...merged].map(([subjectId, label]) => ({ subjectType: bindForm.subjectType, subjectId, label }))
})
const subjectHint = computed(() => subjectInputHint(bindForm.subjectType, bindForm.subjectValue))
// 「已绑定主体」只读清单：这就是「用户与平台权限」页的全部人员可见性。
const boundSubjects = computed(() => normalizeSubjects(bindings.value))
const roleCountFor = (subjectId: string, subjectType: string) =>
  bindings.value.filter((b) => b.subjectId === subjectId && b.subjectType === subjectType).length

function resetBindForm() {
  bindForm.subjectType = 'user'
  bindForm.subjectValue = ''
  bindForm.platformRoleId = ''
  bindForm.expiresAt = ''
}
function openCreateBinding() {
  resetBindForm()
  bindModal.value = true
}
async function saveBinding() {
  const invalid = validateSubjectInput(bindForm.subjectType, bindForm.subjectValue)
  if (invalid) { showToast(invalid, 'error'); return }
  if (!bindForm.platformRoleId) { showToast('请选择平台角色', 'error'); return }
  const expiresAt = formatExpiryISO(bindForm.expiresAt)
  const payload = {
    subjectType: bindForm.subjectType,
    subjectId: bindForm.subjectValue.trim(),
    platformRoleId: bindForm.platformRoleId,
    ...(expiresAt ? { expiresAt } : {}),
  }
  bindSaving.value = true
  try {
    await permissionApi.platformBindings.create(payload)
    showToast('已添加平台绑定', 'info')
    bindModal.value = false
    await loadBindings()
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  } finally {
    bindSaving.value = false
  }
}
async function removeBinding(id: string) {
  const target = bindings.value.find((b) => b.id === id)
  if (target && isDefaultPlatformBinding(target)) return
  try {
    await permissionApi.platformBindings.remove(id)
    showToast('已解绑', 'info')
    await loadBindings()
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  }
}
</script>

<template>
  <div>
    <div class="toolbar">
      <h2 class="h2" style="margin: 0">平台权限绑定</h2>
      <div class="spacer"></div>
      <button class="btn btn-pearl" @click="openCreateBinding">＋ 添加绑定</button>
    </div>
    <div class="card flush">
      <div v-if="loading" class="loading">加载中…</div>
      <div v-else-if="bindings.length === 0" class="empty">暂无平台绑定（开启鉴权前任何人都没有平台权限）</div>
      <table v-else class="table">
        <thead><tr><th>类型</th><th>主体</th><th>平台角色</th><th>过期</th><th>授权时间</th><th></th></tr></thead>
        <tbody>
          <tr v-for="b in bindings" :key="b.id">
            <td><span class="badge">{{ b.subjectType === 'group' ? '组' : '用户' }}</span></td>
            <td class="mono" :title="subjectLabel(b)">{{ subjectLabel(b) }}</td>
            <td><span class="chip">{{ roleById(b.platformRoleId)?.name ?? b.platformRoleId.slice(0, 8) }}</span></td>
            <td class="mono">{{ b.expiresAt ? new Date(b.expiresAt).toLocaleString('zh-CN', { hour12: false }) : '永久' }}</td>
            <td class="mono">{{ new Date(b.createdAt).toLocaleString('zh-CN', { hour12: false }) }}</td>
            <td>
              <a
                v-if="!isDefaultPlatformBinding(b)"
                style="color: var(--failed-fg)"
                @click="removeBinding(b.id)"
              >解绑</a>
              <a
                v-else
                class="link-disabled"
                title="默认 admin 平台绑定由系统管理，不可解绑"
              >解绑</a>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <h2 class="h2">已绑定主体</h2>
    <div class="card flush">
      <div v-if="loading" class="loading">加载中…</div>
      <div v-else-if="boundSubjects.length === 0" class="empty">暂无已绑定主体</div>
      <table v-else class="table">
        <thead><tr><th>类型</th><th>主体</th><th>平台角色数</th></tr></thead>
        <tbody>
          <tr v-for="s in boundSubjects" :key="s.subjectType + ':' + s.subjectId">
            <td><span class="badge">{{ s.subjectType === 'group' ? '组' : '用户' }}</span></td>
            <td class="mono" :title="s.subjectId">{{ s.subjectId }}</td>
            <td class="mono">{{ roleCountFor(s.subjectId, s.subjectType) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <p class="muted" style="margin-top: 8px">
      hub 不保存用户表（规范 §2.2）：用户与组来自 Keycloak 目录（经 hub 代理），
      绑定主体 = 用户 sub / 组路径。目录不可用时在「添加绑定」里手输即可——不需要对方先登录一次。
    </p>

    <Modal :open="bindModal" title="添加平台绑定" @close="bindModal = false">
      <div class="field">
        <label>主体类型</label>
        <div class="seg">
          <label :class="{ active: bindForm.subjectType === 'user' }"><input type="radio" value="user" v-model="bindForm.subjectType" /> 用户</label>
          <label :class="{ active: bindForm.subjectType === 'group' }"><input type="radio" value="group" v-model="bindForm.subjectType" /> 用户组</label>
        </div>
      </div>
      <div class="field" v-if="bindForm.subjectType === 'user'">
        <label>用户 sub</label>
        <input v-model="bindForm.subjectValue" class="input" type="text" list="platform-subject-options" placeholder="Keycloak 用户详情里的 sub（uuid），不是用户名" />
        <datalist id="platform-subject-options">
          <option v-for="s in subjectOptions" :key="s.subjectId" :value="s.subjectId">{{ s.label }}</option>
        </datalist>
        <p class="hint" v-if="subjectHint">{{ subjectHint }}</p>
        <p class="hint" v-else>候选来自用户目录与已绑定主体；新主体直接粘贴 sub 即可。</p>
      </div>
      <div class="field" v-else>
        <label>用户组路径</label>
        <input v-model="bindForm.subjectValue" class="input" type="text" list="platform-subject-options" placeholder="带前导斜杠，如 /admin" />
        <datalist id="platform-subject-options">
          <option v-for="s in subjectOptions" :key="s.subjectId" :value="s.subjectId">{{ s.label }}</option>
        </datalist>
        <p class="hint" v-if="subjectHint">{{ subjectHint }}</p>
        <p class="hint" v-else>组主体须带前导斜杠（realm groups mapper 为 full.path）；候选来自组目录与已绑定主体，/org:* 为平台托管只读组。</p>
      </div>
      <div class="field">
        <label>平台角色</label>
        <select v-model="bindForm.platformRoleId" class="select">
          <option value="">选择平台角色</option>
          <option v-for="r in roles" :key="r.id" :value="r.id">{{ r.name }}{{ r.isSystem ? '（内置）' : '（自定义）' }}</option>
        </select>
      </div>
      <div class="field">
        <label>过期时间（可选）</label>
        <input v-model="bindForm.expiresAt" class="input" type="datetime-local" />
        <p class="hint">留空 = 永久授权。</p>
      </div>
      <template #foot>
        <button class="btn btn-pearl" @click="bindModal = false">取消</button>
        <button class="btn btn-primary" :disabled="bindSaving" @click="saveBinding">{{ bindSaving ? '保存中…' : '保存' }}</button>
      </template>
    </Modal>
  </div>
</template>
