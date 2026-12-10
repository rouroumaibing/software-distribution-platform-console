<script setup lang="ts">
// 接入管理：目标注册（kubeconfig 结构预览）/ Runner 安装引导 / 平台运维只读聚合。
// kubeconfig 的权威校验在 hub 侧凭据体系，console 只做 POST /credentials/parse-kubeconfig
// 结构预览；注册成功展示一次性 enroll-token（关掉弹窗即不可见）。
import { computed, onMounted, reactive, ref } from 'vue'
import Modal from '@/components/Modal.vue'
import { http, type Envelope } from '@/api/http'
import { targetApi, type Target, type JoinBundle } from '@/api/target'
import { credentialApi, type KubeParseResult } from '@/api/credential'
import { agentOpApi } from '@/api/agentOp'
import { packageVersionApi } from '@/api/packageversion'
import { buildJoinCommand, copyText } from '@/utils/runnerInstall'
import { hasNewerRunnerVersion } from '@/utils/runnerVersion'
import { apiErrorMessage } from '@/utils/httpError'
import { showToast } from '@/utils/toast'

interface RunnerAgg {
  name: string
  status: string
  agentVersion?: string
  lastHeartbeatAt?: string
  online: boolean
  runs30d?: number
  runsTotal?: number
}
const targets = ref<Target[]>([])
const loading = ref(true)
const opsRunners = ref<RunnerAgg[]>([])
const opsOnline = ref(0)
const opsHealth = ref('')

// 期望态版本 = GET /package-versions.runner（hub 版本矩阵，人工维护的 channel head）。
// 观测态 = 每行 Target.agentVersion（runner 身份帧自报）。只有严格更新才开放升级。
const availableRunnerVersion = ref('')
const upgradingTargetId = ref('')

async function loadAvailableVersion() {
  try {
    const v = await packageVersionApi.get()
    availableRunnerVersion.value = v.runner || ''
  } catch {
    availableRunnerVersion.value = ''
  }
}

function upgradeAvailable(c: Target): boolean {
  return hasNewerRunnerVersion(c.agentVersion, availableRunnerVersion.value)
}

function upgradeHint(c: Target): string {
  if (!availableRunnerVersion.value) return '版本矩阵不可用（GET /package-versions）'
  if (!upgradeAvailable(c)) return `当前 ${c.agentVersion || '未知'} 已是最新版本`
  return `当前 ${c.agentVersion || '未知'} → 可升级至 ${availableRunnerVersion.value}`
}

async function upgradeRunner(c: Target) {
  if (!upgradeAvailable(c) || upgradingTargetId.value) return
  upgradingTargetId.value = c.id
  try {
    // 事务锁：已有在途升级（待审批 / 排队 / 执行中）时不重复申请。
    const p = await agentOpApi.listByTarget(c.id, { page: 1, pageSize: 50 })
    if (p.items.some((op) => op.opType === 'upgrade' && ['pending_approval', 'queued', 'dispatched', 'running'].includes(op.status))) {
      showToast('该目标已有升级申请在途，请到操作记录查看', 'info')
      return
    }
    await agentOpApi.upgrade(c.id)
    showToast(`升级申请已提交（目标 ${availableRunnerVersion.value}），待平台管理员审批`, 'info')
  } catch (e) {
    showToast('升级申请失败：' + apiErrorMessage(e), 'error')
  } finally {
    upgradingTargetId.value = ''
  }
}

async function loadTargets() {
  try {
    const c = await targetApi.list({ page: 1, pageSize: 100 })
    targets.value = c.items
  } finally {
    loading.value = false
  }
}

async function loadOps() {
  try {
    const [runners, quota, health] = await Promise.all([
      http.get<Envelope<{ items: RunnerAgg[]; online: number }>>('/ops/runners').then((r) => r.data.data),
      http.get<Envelope<{ items: Array<{ targetName: string; runs30d: number; runsTotal: number }> }>>('/ops/quota').then((r) => r.data.data).catch(() => ({ items: [] })),
      http.get<Envelope<{ status: string }>>('/ops/health').then((r) => r.data.data).catch(() => ({ status: 'unknown' })),
    ])
    const q = new Map(quota.items.map((q) => [q.targetName, q]))
    opsRunners.value = runners.items.map((r) => ({ ...r, ...(q.get(r.name) ?? {}) }))
    opsOnline.value = runners.online
    opsHealth.value = health.status
  } catch {
    // 运维聚合失败不打断接入管理页
  }
}

// ---- 注册目标 ----
const targetModal = ref(false)
const targetSaving = ref(false)
const targetForm = reactive<{ name: string; vendor: string; region: string; targetKind: 'k8s' | 'host'; kubeconfig: string }>({
  name: '', vendor: '', region: '', targetKind: 'k8s', kubeconfig: '',
})
const kubeParse = ref<KubeParseResult | null>(null)
const kubeParseErr = ref('')
const enrollInfo = ref<{ token: string; expiresIn: string } | null>(null)

function openRegisterTarget() {
  Object.assign(targetForm, { name: '', vendor: '', region: '', targetKind: 'k8s', kubeconfig: '' })
  kubeParse.value = null
  kubeParseErr.value = ''
  enrollInfo.value = null
  targetModal.value = true
}
async function previewKubeconfig() {
  if (targetForm.targetKind !== 'k8s' || !targetForm.kubeconfig.trim()) return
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
    const t = await targetApi.create({
      name: targetForm.name.trim(), vendor: targetForm.vendor.trim(),
      region: targetForm.region.trim(), targetKind: targetForm.targetKind,
    })
    try {
      const et = await targetApi.enrollToken(t.id)
      enrollInfo.value = { token: et.enrollToken, expiresIn: et.expiresIn }
    } catch {
      enrollInfo.value = null
    }
    showToast('已注册接入目标', 'info')
    await loadTargets()
    if (!enrollInfo.value) targetModal.value = false
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  } finally {
    targetSaving.value = false
  }
}
function fmtHeartbeat(s?: string) {
  if (!s) return '—'
  const sec = Math.round((Date.now() - new Date(s).getTime()) / 1000)
  if (sec < 60) return `${sec}s 前`
  if (sec < 3600) return `${Math.floor(sec / 60)}m 前`
  return `${Math.floor(sec / 3600)}h 前`
}

// ---- Runner 安装命令（ADR-0002 join-bundle）----
const joinModal = ref(false)
const joinLoading = ref(false)
const joinBundle = ref<JoinBundle | null>(null)
const joinErr = ref('')
const joinCopied = ref('')
const joinCmd = computed(() => (joinBundle.value ? buildJoinCommand(joinBundle.value) : null))
const joinFullScript = computed(() =>
  joinCmd.value ? [joinCmd.value.caScript, '', joinCmd.value.envFile].join('\n') : '',
)
async function openJoinBundle(c: Target) {
  joinBundle.value = null
  joinErr.value = ''
  joinCopied.value = ''
  joinModal.value = true
  joinLoading.value = true
  try {
    joinBundle.value = await targetApi.joinBundle(c.id)
  } catch (e) {
    const st = (e as { response?: { status?: number } })?.response?.status
    joinErr.value = st === 501
      ? 'hub 未配置对外地址（publicUrl）或 TLS CA，无法生成安装命令（ADR-0002）'
      : apiErrorMessage(e)
  } finally {
    joinLoading.value = false
  }
}
async function copyJoin(part: 'script' | 'env') {
  const text = part === 'script' ? joinFullScript.value : (joinCmd.value?.envFile ?? '')
  if (!text) return
  if (await copyText(text)) joinCopied.value = part
  else showToast('复制失败，请手动选择文本复制', 'error')
}

onMounted(() => { void loadTargets(); void loadOps(); void loadAvailableVersion() })
</script>

<template>
  <div>
    <div class="toolbar">
      <h2 class="h2" style="margin: 0">接入目标</h2>
      <div class="spacer"></div>
      <button class="btn btn-pearl" @click="openRegisterTarget">＋ 注册目标</button>
    </div>
    <div class="card flush">
      <div v-if="loading" class="loading">加载中…</div>
      <div v-else-if="targets.length === 0" class="empty">暂无接入目标。可手动注册，Runner 上线后也会自动注册。</div>
      <table v-else class="table">
        <thead><tr><th>名称</th><th>类型</th><th>厂商</th><th>区域</th><th>状态</th><th>Agent 版本</th><th>OS / 架构</th><th>最近心跳</th><th></th></tr></thead>
        <tbody>
          <tr v-for="c in targets" :key="c.id">
            <td><b>{{ c.name }}</b></td>
            <td><span class="chip">{{ c.targetKind === 'host' ? '主机' : 'K8s' }}</span></td>
            <td>{{ c.vendor || '—' }}</td>
            <td>{{ c.region || '—' }}</td>
            <td><span class="badge" :class="c.status === 'online' ? 'b-succ' : 'b-pend'"><span class="pt"></span>{{ c.status === 'online' ? '在线' : '离线' }}</span></td>
            <td class="mono">{{ c.agentVersion || '—' }}<span v-if="upgradeAvailable(c)" class="chip chip-warn" style="margin-left: 6px">可升级</span></td>
            <!-- runner 探测上报的运行事实，只读展示（不自表单配置，避免手填漂移） -->
            <td class="mono">{{ c.agentOs && c.agentArch ? `${c.agentOs}/${c.agentArch}` : '—' }}</td>
            <td class="mono">{{ fmtHeartbeat(c.lastHeartbeatAt) }}</td>
            <td class="row-actions">
              <a href="javascript:void(0)" @click="openJoinBundle(c)">安装命令</a>
              <router-link :to="`/admin/targets/${c.id}/agent-ops`">操作记录</router-link>
              <button
                class="btn btn-pearl btn-sm"
                :disabled="!upgradeAvailable(c) || upgradingTargetId === c.id"
                :title="upgradeHint(c)"
                @click="upgradeRunner(c)"
              >{{ upgradingTargetId === c.id ? '提交中…' : '升级' }}</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="toolbar" style="margin-top: 18px">
      <h2 class="h2" style="margin: 0">平台运维</h2>
      <div class="spacer"></div>
      <span class="chip" :class="opsHealth === 'healthy' ? 'chip-ok' : 'chip-warn'">平台：{{ opsHealth === 'healthy' ? '健康' : '降级' }}</span>
      <span class="chip">Runner 在线 {{ opsOnline }}/{{ opsRunners.length }}</span>
      <button class="btn btn-pearl btn-sm" @click="loadOps">刷新</button>
    </div>
    <div class="card flush">
      <table class="table">
        <thead><tr><th>目标</th><th>状态</th><th>Agent 版本</th><th>心跳</th><th>近 30 天运行</th><th>累计运行</th></tr></thead>
        <tbody>
          <tr v-if="opsRunners.length === 0"><td colspan="6" class="empty">无数据</td></tr>
          <tr v-for="r in opsRunners" :key="r.name">
            <td><b>{{ r.name }}</b></td>
            <td>{{ r.online ? '在线' : '离线' }}</td>
            <td class="mono">{{ r.agentVersion || '—' }}</td>
            <td class="mono">{{ fmtHeartbeat(r.lastHeartbeatAt) }}</td>
            <td>{{ r.runs30d ?? 0 }}</td>
            <td>{{ r.runsTotal ?? 0 }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <Modal :open="targetModal" title="注册接入目标" @close="targetModal = false">
      <template v-if="!enrollInfo">
        <div class="field">
          <label>目标类型</label>
          <div class="seg">
            <label :class="{ active: targetForm.targetKind === 'k8s' }"><input type="radio" value="k8s" v-model="targetForm.targetKind" /> Kubernetes 集群</label>
            <label :class="{ active: targetForm.targetKind === 'host' }"><input type="radio" value="host" v-model="targetForm.targetKind" /> 主机</label>
          </div>
        </div>
        <div class="field"><label>名称</label><input v-model="targetForm.name" class="input" type="text" placeholder="如 tx-staging-bj（唯一）" /></div>
        <div style="display: flex; gap: 10px">
          <div class="field" style="flex: 1"><label>厂商</label><input v-model="targetForm.vendor" class="input" type="text" placeholder="如 tencent" /></div>
          <div class="field" style="flex: 1"><label>区域</label><input v-model="targetForm.region" class="input" type="text" placeholder="如 ap-beijing" /></div>
        </div>
        <div class="field" v-if="targetForm.targetKind === 'k8s'">
          <label>kubeconfig（仅预检，不随目标保存）</label>
          <textarea v-model="targetForm.kubeconfig" class="input" rows="5" placeholder="粘贴 kubeconfig 全文，点击「预检解析」查看结构"></textarea>
          <button class="btn btn-pearl btn-sm" type="button" :disabled="!targetForm.kubeconfig.trim()" @click="previewKubeconfig">预检解析</button>
          <p class="hint">预检只做结构解析（hub 无 client-go，权威校验在连接时进行）。kubeconfig 本体不存进目标 —— 请在「凭据管理」创建 kubeconfig 类型凭据并按作用域关联。</p>
          <div v-if="kubeParse" class="kube-parse">
            <div><span>Server</span><code>{{ kubeParse.server || '—' }}</code></div>
            <div><span>认证方式</span><code>{{ kubeParse.authMethod }}</code></div>
            <div><span>当前上下文</span><code>{{ kubeParse.currentContext || '—' }}</code></div>
            <div><span>默认命名空间</span><code>{{ kubeParse.defaultNamespace || '—' }}</code></div>
          </div>
          <p v-if="kubeParseErr" class="parse-err">{{ kubeParseErr }}</p>
        </div>
      </template>
      <template v-else>
        <div class="enroll-ok">
          <b>✓ 目标已注册</b>
          <p>在目标机器上安装 Runner Agent 时使用下面的一次性注册令牌（{{ enrollInfo.expiresIn }} 内有效，仅可使用一次）：</p>
          <pre class="enroll-token mono">{{ enrollInfo.token }}</pre>
          <p class="hint">关闭本弹窗后令牌不再展示；如遗失，可在 Runner 接入流程中重新申请（旧令牌随即作废）。</p>
        </div>
      </template>
      <template #foot>
        <template v-if="!enrollInfo">
          <button class="btn btn-pearl" @click="targetModal = false">取消</button>
          <button class="btn btn-primary" :disabled="targetSaving" @click="saveTarget">{{ targetSaving ? '注册中…' : '注册' }}</button>
        </template>
        <button v-else class="btn btn-primary" @click="targetModal = false">完成</button>
      </template>
    </Modal>

    <Modal :open="joinModal" :title="`Runner 安装命令 — ${joinBundle?.targetName ?? ''}`" :width="720" @close="joinModal = false">
      <div v-if="joinLoading" class="loading">生成中…</div>
      <div v-else-if="joinErr" class="empty">{{ joinErr }}</div>
      <template v-else-if="joinBundle && joinCmd">
        <p class="hint">网关 <code class="mono">{{ joinBundle.gatewayUrl }}</code> · CA 指纹 <code class="mono">{{ joinBundle.caFingerprint }}</code> · enroll token {{ joinBundle.expiresIn }} 内有效（per-target 一次性）</p>
        <div class="field">
          <label>自举脚本（目标机上以 root 执行）
            <button class="btn btn-pearl btn-sm" style="margin-left: 8px" @click="copyJoin('script')">{{ joinCopied === 'script' ? '✓ 已复制' : '复制脚本' }}</button>
          </label>
          <pre class="enroll-token mono">{{ joinFullScript }}</pre>
        </div>
        <div class="field">
          <label>环境文件（/etc/sdp-runner/sdp-runner.env）
            <button class="btn btn-pearl btn-sm" style="margin-left: 8px" @click="copyJoin('env')">{{ joinCopied === 'env' ? '✓ 已复制' : '复制 env' }}</button>
          </label>
          <pre class="enroll-token mono">{{ joinCmd.envFile }}</pre>
        </div>
        <p class="hint">{{ joinCmd.verifyCommand }}；unattended 场景把本弹窗脚本内嵌进 cloud-init userdata（ADR-0002 §2）。</p>
      </template>
      <template #foot><button class="btn btn-primary" @click="joinModal = false">关闭</button></template>
    </Modal>
  </div>
</template>
