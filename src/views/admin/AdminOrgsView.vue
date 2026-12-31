<script setup lang="ts">
// 组织管理：列表 / 新建 / 删除。组织是 L2 隔离边界 + 管理单元，**不是**服务树
// 的根——服务树的根是服务群（创建服务群时选择所属组织，一个组织可挂多个服务群，
// 见 shared/features/service-group.md）。组织与用户组也是不同维度：用户组是
// Keycloak 授权组。组织载体组（/{slug}、/{slug}/admins）由 hub 自动维护，只在
// 「用户与权限 → 组织管理」这里管理组织本体。
import { onMounted, reactive, ref } from 'vue'
import Modal from '@/components/Modal.vue'
import { orgApi, type Org } from '@/api/org'
import { apiErrorMessage } from '@/utils/httpError'
import { showToast } from '@/utils/toast'
import { isDefaultOrg } from '@/utils/permission'

const orgs = ref<Org[]>([])
const loading = ref(true)
async function load() {
  try {
    const p = await orgApi.list({ page: 1, pageSize: 200 })
    orgs.value = p.items
  } finally {
    loading.value = false
  }
}
onMounted(load)

// ---- 新建组织 ----
const createModal = ref(false)
const creating = ref(false)
const form = reactive({ name: '', slug: '' })
function openCreate() {
  form.name = ''
  form.slug = ''
  createModal.value = true
}
async function createOrg() {
  if (!form.name.trim() || !form.slug.trim()) {
    showToast('组织名称与标识（slug）均必填', 'error')
    return
  }
  creating.value = true
  try {
    const org = await orgApi.create({ name: form.name.trim(), slug: form.slug.trim() })
    showToast(`组织「${org.name}」已创建`, 'info')
    createModal.value = false
    await load()
  } catch (e: any) {
    showToast('创建失败：' + apiErrorMessage(e), 'error')
  } finally {
    creating.value = false
  }
}

// ---- 删除组织：确认门 + 不可逆提示 ----
const deleteTarget = ref<Org | null>(null)
const deleteConfirmInput = ref('')
const deleting = ref(false)
function openDelete(o: Org) {
  if (isDefaultOrg(o)) return
  deleteTarget.value = o
  deleteConfirmInput.value = ''
}
const deleteNameMatches = () => !!deleteTarget.value && deleteConfirmInput.value.trim() === deleteTarget.value.name
async function confirmDelete() {
  const o = deleteTarget.value
  if (!o || !deleteNameMatches()) return
  deleting.value = true
  try {
    await orgApi.remove(o.id)
    showToast(`已删除组织「${o.name}」`, 'info')
    deleteTarget.value = null
    await load()
  } catch (e: any) {
    showToast('删除失败：' + apiErrorMessage(e), 'error')
  } finally {
    deleting.value = false
  }
}
</script>

<template>
  <div>
    <div class="toolbar">
      <h2 class="h2" style="margin: 0">组织</h2>
      <div class="spacer"></div>
      <button class="btn btn-pearl" @click="openCreate">＋ 新建组织</button>
    </div>
    <div class="card flush">
      <div v-if="loading" class="loading">加载中…</div>
      <div v-else-if="orgs.length === 0" class="empty">暂无组织</div>
      <table v-else class="table">
        <thead>
          <tr><th>组织名</th><th>标识（slug）</th><th>创建时间</th><th></th></tr>
        </thead>
        <tbody>
          <tr v-for="o in orgs" :key="o.id">
            <td>{{ o.name }}</td>
            <td class="mono">{{ o.slug }}</td>
            <td class="mono">{{ new Date(o.createdAt).toLocaleString('zh-CN', { hour12: false }) }}</td>
            <td>
              <a href="#"
                v-if="!isDefaultOrg(o)"
                style="color: var(--failed-fg)"
                @click.prevent="openDelete(o)"
              >删除</a>
              <a
                v-else
                class="link-disabled"
                title="默认组织由系统管理，不可删除"
              >删除</a>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <Modal :open="createModal" title="新建组织" @close="createModal = false">
      <div class="field">
        <label>组织名称</label>
        <input v-model="form.name" class="input" type="text" placeholder="如 研发中心" />
      </div>
      <div class="field">
        <label>标识（slug）</label>
        <input v-model="form.slug" class="input" type="text" placeholder="如 rnd-center" />
        <p class="hint">组织载体组（/slug、/slug/admins）由系统自动创建。组织本身不带服务树：到「服务树」页创建服务群并选择所属组织。</p>
      </div>
      <template #foot>
        <button class="btn btn-pearl" @click="createModal = false">取消</button>
        <button class="btn btn-primary" :disabled="creating" @click="createOrg">创建</button>
      </template>
    </Modal>

    <Modal :open="!!deleteTarget" title="删除组织" @close="deleteTarget = null">
      <template v-if="deleteTarget">
        <p>删除组织 <b>{{ deleteTarget.name }}</b> 只软删组织本身（可由运维恢复），<b>不</b>级联删除其下的服务群 / 服务 / 组件；这些资源会失去所属组织，请先把它们迁到别的组织（编辑服务群的「所属组织」）或先行删除。</p>
        <p>确认请输入组织名称「{{ deleteTarget.name }}」：</p>
        <input v-model="deleteConfirmInput" class="input" type="text" />
      </template>
      <template #foot>
        <button class="btn btn-pearl" @click="deleteTarget = null">取消</button>
        <button class="btn btn-primary" :disabled="!deleteNameMatches() || deleting" @click="confirmDelete">删除</button>
      </template>
    </Modal>
  </div>
</template>
