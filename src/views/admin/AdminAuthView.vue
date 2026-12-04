<script setup lang="ts">
// 认证设置（AUTH-ARCHITECTURE §2 / §5）：协议层登录模式 + 身份提供商目录。
// 两者都经 realmsettings 端点，需平台级 user:manage；KC 未配置时端点缺失，
// loadAuthSettings 静默留空，不阻断页面。
import { onMounted, reactive, ref } from 'vue'
import Modal from '@/components/Modal.vue'
import { authApi, type IdentityProvider } from '@/api/auth'
import { apiErrorMessage } from '@/utils/httpError'
import { showToast } from '@/utils/toast'

const authLoginMode = ref<'default' | 'keycloak'>('default')
const authModeSaving = ref(false)
const authIdpTypes = ref<string[]>([])
const authIdps = ref<IdentityProvider[]>([])

async function loadAuthSettings() {
  try {
    const [cfg, types, idps] = await Promise.all([
      authApi.authConfig(),
      authApi.listIDPTypes(),
      authApi.listIDP(),
    ])
    authLoginMode.value = cfg.login
    authIdpTypes.value = types.types
    authIdps.value = idps.identityProviders ?? []
  } catch {
    // 端点缺失（KC 未配置）时留空
  }
}

async function saveLoginMode() {
  authModeSaving.value = true
  try {
    const saved = await authApi.setLoginMode(authLoginMode.value)
    authLoginMode.value = saved.login
    showToast(saved.login === 'keycloak' ? '已切换为单点登录（Keycloak）' : '已切换为自研账号登录', 'info')
    await loadAuthSettings()
  } catch (e) {
    const st = (e as { response?: { status?: number } })?.response?.status
    showToast(st === 409 ? '已有启用的身份提供商，无法切回自研账号登录（SSO 用户会失联）' : apiErrorMessage(e), 'error')
  } finally {
    authModeSaving.value = false
  }
}

// 身份提供商 CRUD：配置以 `key=value` 行编辑，提交时转 Record<string,string>。
const idpModal = ref(false)
const idpSaving = ref(false)
const idpEditAlias = ref<string | null>(null)
const idpForm = reactive<{ alias: string; displayName: string; providerId: string; enabled: boolean; trustEmail: boolean; configText: string }>({
  alias: '', displayName: '', providerId: '', enabled: true, trustEmail: false, configText: '',
})

function parseIdpConfig(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || !line.includes('=')) continue
    const i = line.indexOf('=')
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return out
}
function configToText(cfg?: Record<string, string>): string {
  if (!cfg) return ''
  return Object.entries(cfg).map(([k, v]) => `${k}=${v}`).join('\n')
}
function openCreateIdp() {
  idpEditAlias.value = null
  idpForm.alias = ''
  idpForm.displayName = ''
  idpForm.providerId = authIdpTypes.value[0] ?? 'oidc'
  idpForm.enabled = true
  idpForm.trustEmail = false
  idpForm.configText = ''
  idpModal.value = true
}
function openEditIdp(idp: IdentityProvider) {
  idpEditAlias.value = idp.alias
  idpForm.alias = idp.alias
  idpForm.displayName = idp.displayName ?? ''
  idpForm.providerId = idp.providerId
  idpForm.enabled = idp.enabled
  idpForm.trustEmail = idp.trustEmail ?? false
  idpForm.configText = configToText(idp.config)
  idpModal.value = true
}
async function saveIdp() {
  if (!idpForm.alias.trim()) { showToast('请填写别名（alias）', 'error'); return }
  if (!idpForm.providerId) { showToast('请选择提供商类型', 'error'); return }
  idpSaving.value = true
  try {
    const payload: IdentityProvider = {
      alias: idpForm.alias.trim(), displayName: idpForm.displayName.trim(),
      providerId: idpForm.providerId, enabled: idpForm.enabled,
      trustEmail: idpForm.trustEmail, config: parseIdpConfig(idpForm.configText),
    }
    if (idpEditAlias.value) await authApi.updateIDP(idpEditAlias.value, payload)
    else await authApi.createIDP(payload)
    showToast(idpEditAlias.value ? '已更新身份提供商' : '已创建身份提供商', 'info')
    idpModal.value = false
    await loadAuthSettings()
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  } finally {
    idpSaving.value = false
  }
}
async function deleteIdp(idp: IdentityProvider) {
  if (!window.confirm(`删除身份提供商「${idp.alias}」？已通过该 IdP 登录的用户将无法通过此入口登录。`)) return
  try {
    await authApi.deleteIDP(idp.alias)
    showToast('已删除身份提供商', 'info')
    await loadAuthSettings()
  } catch (e) {
    showToast(apiErrorMessage(e), 'error')
  }
}

onMounted(loadAuthSettings)
</script>

<template>
  <div>
    <div class="card" style="max-width: 720px">
      <h2 class="h2" style="margin: 0 0 10px">登录模式</h2>
      <p class="muted" style="margin-top: 0">
        协议层登录入口：<strong>自研账号登录</strong>（default）= 平台自持用户名/密码表单，无 SSO；
        <strong>单点登录</strong>（keycloak）= 跳转 Keycloak 走 OIDC，带企业 SSO。两者互斥；
        身份存储层恒为 Keycloak（用户目录不迁移）。
      </p>
      <div class="field" style="margin-bottom: 12px">
        <div class="seg">
          <label :class="{ active: authLoginMode === 'default' }">
            <input type="radio" value="default" v-model="authLoginMode" /> 自研账号登录
          </label>
          <label :class="{ active: authLoginMode === 'keycloak' }">
            <input type="radio" value="keycloak" v-model="authLoginMode" /> 单点登录（Keycloak）
          </label>
        </div>
      </div>
      <p class="muted" v-if="authLoginMode === 'default'">
        切回自研账号前需先停用全部身份提供商，否则已通过 SSO 登录的用户会失联。
      </p>
      <button class="btn btn-primary" :disabled="authModeSaving" @click="saveLoginMode">
        {{ authModeSaving ? '保存中…' : '保存登录模式' }}
      </button>
    </div>

    <div class="toolbar" style="margin-top: 22px">
      <h2 class="h2" style="margin: 0">身份提供商（SSO）</h2>
      <div class="spacer"></div>
      <button class="btn btn-pearl" @click="openCreateIdp">＋ 新建身份提供商</button>
    </div>
    <div class="card flush">
      <div v-if="authIdps.length === 0" class="empty">暂无身份提供商（未配置 SSO）</div>
      <table v-else class="table">
        <thead><tr><th>别名</th><th>显示名</th><th>类型</th><th>状态</th><th></th></tr></thead>
        <tbody>
          <tr v-for="idp in authIdps" :key="idp.alias">
            <td class="mono">{{ idp.alias }}</td>
            <td>{{ idp.displayName || '—' }}</td>
            <td><span class="chip">{{ idp.providerId }}</span></td>
            <td>
              <span class="badge" :class="idp.enabled ? 'b-succ' : 'b-pend'">
                <span class="pt"></span>{{ idp.enabled ? '启用' : '停用' }}
              </span>
            </td>
            <td class="row-actions">
              <a @click="openEditIdp(idp)">编辑</a>
              <a style="color: var(--failed-fg)" @click="deleteIdp(idp)">删除</a>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <Modal :open="idpModal" :title="idpEditAlias ? '编辑身份提供商' : '新建身份提供商'" :width="640" @close="idpModal = false">
      <div class="field">
        <label>别名（alias）</label>
        <input v-model="idpForm.alias" class="input" type="text" placeholder="如 oidc-corp / saml-adfs" :disabled="!!idpEditAlias" />
        <p class="hint">创建后不可修改；用于登录回调与 KC realm 内唯一标识。</p>
      </div>
      <div class="field">
        <label>显示名</label>
        <input v-model="idpForm.displayName" class="input" type="text" placeholder="可选，如 企业微信 / 微软 AD" />
      </div>
      <div class="field">
        <label>提供商类型</label>
        <select v-model="idpForm.providerId" class="select">
          <option v-for="t in authIdpTypes" :key="t" :value="t">{{ t }}</option>
        </select>
        <p class="hint" v-if="authIdpTypes.length === 0">未取到 KC 支持的提供商类型列表，可手填常见值（oidc / saml / cas）。</p>
      </div>
      <div class="field">
        <label class="chk"><input type="checkbox" v-model="idpForm.enabled" /> 启用</label>
        <label class="chk"><input type="checkbox" v-model="idpForm.trustEmail" /> 信任该 IdP 的邮箱（Trust Email）</label>
      </div>
      <div class="field">
        <label>配置（每行 <code>key=value</code>）</label>
        <textarea v-model="idpForm.configText" class="input" rows="7" placeholder="clientId=xxx&#10;clientSecret=yyy&#10;baseUrl=https://idp.example.com"></textarea>
        <p class="hint">透传 Keycloak 的 IdP config（oidc/saml/cas 各自的字段各异）；hub 不重解释，原样回写 KC。</p>
      </div>
      <template #foot>
        <button class="btn btn-pearl" @click="idpModal = false">取消</button>
        <button class="btn btn-primary" :disabled="idpSaving" @click="saveIdp">{{ idpSaving ? '保存中…' : '保存' }}</button>
      </template>
    </Modal>
  </div>
</template>
