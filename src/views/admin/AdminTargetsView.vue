<script setup lang="ts">
// 接入管理：目标注册（kubeconfig 结构预览）+ 接入目标列表。
// 2026-12-17 S5：runner 出站回连通道整体退役（gateway/WS/claim/enroll 已删），
// 本页不再有 Runner 安装引导 / enroll-token / 升级审批 / 心跳聚合 —— 目标只作连接登记，
// 执行由 hub exec 调度（底座 Job 连目标侧一次性 task Job / ssh 脚本）。
// kubeconfig 的权威校验在 hub 侧凭据体系，console 只做 POST /credentials/parse-kubeconfig 结构预览。
import { onMounted, reactive, ref, watch } from 'vue'
import Modal from '@/components/Modal.vue'
import { targetApi, type Target, type TargetAccessMode } from '@/api/target'
import { credentialApi, type KubeParseResult } from '@/api/credential'
import { apiErrorMessage } from '@/utils/httpError'
import { showToast } from '@/utils/toast'

const targets = ref<Target[]>([])
const loading = ref(true)

async function loadTargets() {
  try {
    const c = await targetApi.list({ page: 1, pageSize: 100 })
    targets.value = c.items
  } finally {
    loading.value = false
  }
}

// ---- 注册目标 ----
const targetModal = ref(false)
const targetSaving = ref(false)
type TargetForm = {
  name: string; vendor: string; region: string
  envType: 'kubernetes' | 'vm'
  accessMode: TargetAccessMode
  /** 粘贴的 kubeconfig 全文；登记时先创建凭据再引用，不落进 target 行。 */
  kubeconfig: string
  /** 已有凭据的 id（用户选择复用而非粘贴新 kubeconfig 时）。 */
  credentialId: string
}
const targetForm = reactive<TargetForm>({
  name: '', vendor: '', region: '', envType: 'kubernetes', accessMode: 'kubeconfig', kubeconfig: '', credentialId: '',
})
/** 当前用户可选的已有 kubeconfig 凭据（登记时复用，避免重复粘贴）。 */
const existingCreds = ref<{ id: string; name: string }[]>([])
const kubeParse = ref<KubeParseResult | null>(null)
const kubeParseErr = ref('')

function openRegisterTarget() {
  Object.assign(targetForm, { name: '', vendor: '', region: '', envType: 'kubernetes', accessMode: 'kubeconfig', kubeconfig: '', credentialId: '' })
  kubeParse.value = null
  kubeParseErr.value = ''
  targetModal.value = true
  void loadExistingCreds()
}
async function loadExistingCreds() {
  try {
    // hub /credentials 不按 type 过滤，本地筛 kubeconfig 类型。
    const c = await credentialApi.list({ page: 1, pageSize: 200 })
    existingCreds.value = c.items.filter((x) => x.type === 'kubeconfig').map((x) => ({ id: x.id, name: x.name }))
  } catch {
    existingCreds.value = []
  }
}
/** 目标类型切换时接入方式跟着走：k8s 目标用 kubeconfig，主机用 ssh。 */
watch(() => targetForm.envType, (t) => { targetForm.accessMode = t === 'vm' ? 'ssh' : 'kubeconfig' })
async function previewKubeconfig() {
  if (targetForm.envType !== 'kubernetes' || !targetForm.kubeconfig.trim()) return
  kubeParseErr.value = ''
  try {
    kubeParse.value = await credentialApi.parseKubeconfig(targetForm.kubeconfig)
    const errs = kubeParse.value.errors || []
    if (errs.length) kubeParseErr.value = errs.join('；')
  } catch (e) {
    kubeParseErr.value = apiErrorMessage(e)
    kubeParse.value = null
  }
}
async function saveTarget() {
  if (!targetForm.name.trim()) { showToast('请填写目标名称', 'error'); return }
  if (!targetForm.vendor.trim() || !targetForm.region.trim()) { showToast('请填写厂商与区域', 'error'); return }
  if (targetForm.envType === 'kubernetes' && !targetForm.credentialId && !targetForm.kubeconfig.trim()) {
    showToast('请粘贴 kubeconfig 或选择一个已有凭据', 'error'); return
  }
  targetSaving.value = true
  try {
    // 先凭据后目标：hub validateAccessMode 要求 credentialRef 非空，
    // 且 exec 连接器按 credentialRef 取解密凭据。粘贴了新 kubeconfig 就
    // 新建凭据，否则复用用户选中的已有凭据。
    let credentialRef = targetForm.credentialId
    if (!credentialRef) {
      const cred = await credentialApi.create({
        name: `${targetForm.name.trim()}-kubeconfig`, type: 'kubeconfig', value: targetForm.kubeconfig,
      })
      credentialRef = cred.id
    }
    await targetApi.create({
      name: targetForm.name.trim(), vendor: targetForm.vendor.trim(),
      region: targetForm.region.trim(), envType: targetForm.envType,
      accessMode: targetForm.accessMode, credentialRef,
    })
    showToast('已登记接入目标', 'info')
    targetModal.value = false
    await loadTargets()
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  } finally {
    targetSaving.value = false
  }
}

onMounted(() => { void loadTargets() })
</script>

<template>
  <div>
    <div class="toolbar">
      <h2 class="h2" style="margin: 0">接入目标</h2>
      <div class="spacer"></div>
      <button class="btn btn-pearl" @click="openRegisterTarget">＋ 登记目标</button>
    </div>

    <div class="card flush">
      <div v-if="loading" class="loading">加载中…</div>
      <div v-else-if="targets.length === 0" class="empty">暂无接入目标。登记目标后即可在环境中引用。</div>
      <table v-else class="table">
        <thead><tr><th>名称</th><th>类型</th><th>接入方式</th><th>厂商</th><th>区域</th><th>状态</th><th></th></tr></thead>
        <tbody>
          <tr v-for="c in targets" :key="c.id">
            <td><b>{{ c.name }}</b></td>
            <td><span class="chip">{{ c.envType === 'vm' ? '主机' : 'K8s' }}</span></td>
            <td>{{ c.accessMode || '—' }}</td>
            <td>{{ c.vendor || '—' }}</td>
            <td>{{ c.region || '—' }}</td>
            <td><span class="badge" :class="c.status === 'online' ? 'b-succ' : 'b-pend'"><span class="pt"></span>{{ c.status === 'online' ? '在线' : '离线' }}</span></td>
            <td class="row-actions"><span class="hint">连接登记 · 执行由 hub 调度</span></td>
          </tr>
        </tbody>
      </table>
    </div>

    <Modal :open="targetModal" title="登记接入目标" @close="targetModal = false">
      <div class="field">
          <label>目标类型</label>
          <div class="seg">
            <label :class="{ active: targetForm.envType === 'kubernetes' }"><input type="radio" value="kubernetes" v-model="targetForm.envType" /> Kubernetes 集群</label>
            <label :class="{ active: targetForm.envType === 'vm' }"><input type="radio" value="vm" v-model="targetForm.envType" /> 主机</label>
          </div>
        </div>
        <div class="field"><label>名称</label><input v-model="targetForm.name" class="input" type="text" placeholder="如 tx-staging-bj（唯一）" /></div>
        <div style="display: flex; gap: 10px">
          <div class="field" style="flex: 1"><label>厂商</label><input v-model="targetForm.vendor" class="input" type="text" placeholder="如 tencent" /></div>
          <div class="field" style="flex: 1"><label>区域</label><input v-model="targetForm.region" class="input" type="text" placeholder="如 ap-beijing" /></div>
        </div>
        <div class="field" v-if="targetForm.envType === 'kubernetes'">
          <label>接入凭据（kubeconfig）</label>
          <div class="seg" style="margin-bottom: 8px">
            <label :class="{ active: !targetForm.credentialId }"><input type="radio" value="" v-model="targetForm.credentialId" /> 粘贴新 kubeconfig</label>
            <label :class="{ active: !!targetForm.credentialId }"><input type="radio" :value="existingCreds[0]?.id || ''" v-model="targetForm.credentialId" :disabled="!existingCreds.length" /> 复用已有凭据</label>
          </div>
          <select v-if="targetForm.credentialId" v-model="targetForm.credentialId" class="input">
            <option v-for="c in existingCreds" :key="c.id" :value="c.id">{{ c.name }}</option>
          </select>
          <template v-else>
            <textarea v-model="targetForm.kubeconfig" class="input" rows="5" placeholder="粘贴 kubeconfig 全文，点击「预检解析」查看结构"></textarea>
            <button class="btn btn-pearl btn-sm" type="button" :disabled="!targetForm.kubeconfig.trim()" @click="previewKubeconfig">预检解析</button>
            <p class="hint">登记时自动创建为 kubeconfig 类型凭据并以 credentialRef 关联；kubeconfig 本体只进凭据库（hub 侧 AES-GCM 加密），不进目标行。</p>
          </template>
          <div v-if="kubeParse && !targetForm.credentialId" class="kube-parse">
            <div><span>Server</span><code>{{ kubeParse.server || '—' }}</code></div>
            <div><span>认证方式</span><code>{{ kubeParse.authMethod }}</code></div>
            <div><span>当前上下文</span><code>{{ kubeParse.currentContext || '—' }}</code></div>
            <div><span>默认命名空间</span><code>{{ kubeParse.defaultNamespace || '—' }}</code></div>
          </div>
          <p v-if="kubeParseErr" class="parse-err">{{ kubeParseErr }}</p>
        </div>
      <template #foot>
        <button class="btn btn-pearl" @click="targetModal = false">取消</button>
        <button class="btn btn-primary" :disabled="targetSaving" @click="saveTarget">{{ targetSaving ? '登记中…' : '登记' }}</button>
      </template>
    </Modal>
  </div>
</template>
