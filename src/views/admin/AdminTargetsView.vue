<script setup lang="ts">
// 接入管理：目标注册（kubeconfig 结构预览）+ 接入目标列表。
// 2026-12-17 S5：runner 出站回连通道整体退役（gateway/WS/claim/enroll 已删），
// 本页不再有 Runner 安装引导 / enroll-token / 升级审批 / 心跳聚合 —— 目标只作连接登记，
// 执行由 hub exec 调度（底座 Job 连目标侧一次性 task Job / ssh 脚本）。
// kubeconfig 的权威校验在 hub 侧凭据体系，console 只做 POST /credentials/parse-kubeconfig 结构预览。
import { onMounted, reactive, ref } from 'vue'
import Modal from '@/components/Modal.vue'
import { targetApi, type Target } from '@/api/target'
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
const targetForm = reactive<{ name: string; vendor: string; region: string; envType: 'kubernetes' | 'vm'; kubeconfig: string }>({
  name: '', vendor: '', region: '', envType: 'kubernetes', kubeconfig: '',
})
const kubeParse = ref<KubeParseResult | null>(null)
const kubeParseErr = ref('')

function openRegisterTarget() {
  Object.assign(targetForm, { name: '', vendor: '', region: '', envType: 'kubernetes', kubeconfig: '' })
  kubeParse.value = null
  kubeParseErr.value = ''
  targetModal.value = true
}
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
  targetSaving.value = true
  try {
    await targetApi.create({
      name: targetForm.name.trim(), vendor: targetForm.vendor.trim(),
      region: targetForm.region.trim(), envType: targetForm.envType,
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
        <thead><tr><th>名称</th><th>类型</th><th>厂商</th><th>区域</th><th>状态</th><th></th></tr></thead>
        <tbody>
          <tr v-for="c in targets" :key="c.id">
            <td><b>{{ c.name }}</b></td>
            <td><span class="chip">{{ c.envType === 'vm' ? '主机' : 'K8s' }}</span></td>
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
          <label>kubeconfig（仅预检，不随目标保存）</label>
          <textarea v-model="targetForm.kubeconfig" class="input" rows="5" placeholder="粘贴 kubeconfig 全文，点击「预检解析」查看结构"></textarea>
          <button class="btn btn-pearl btn-sm" type="button" :disabled="!targetForm.kubeconfig.trim()" @click="previewKubeconfig">预检解析</button>
          <p class="hint">预检只做结构解析。kubeconfig 本体不存进目标 —— 请在「凭据管理」创建 kubeconfig 类型凭据并按作用域关联。</p>
          <div v-if="kubeParse" class="kube-parse">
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
