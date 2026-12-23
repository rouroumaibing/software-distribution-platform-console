<script setup lang="ts">
import { computed, ref } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { profileApi } from '@/api/profile'
import { showToast } from '@/utils/toast'
import { apiErrorMessage } from '@/utils/httpError'

/**
 * 个人信息：姓名 / 邮箱可改，由 hub 代理写回 Keycloak；用户名 / sub / 平台角色只读。
 *
 * 不在本页提供「改用户名」：`preferred_username` 是登录名，自改会直接登不上。
 * 保存成功后重新拉 userinfo，让顶栏显示名同步——否则用户会以为没保存上。
 */
const auth = useAuthStore()

const p = computed(() => (auth.user?.profile ?? {}) as Record<string, unknown>)
const username = computed(() => (p.value.preferred_username as string) || '—')
const sub = computed(() => (p.value.sub as string) || '—')
const roles = computed(() => auth.roles)

const name = ref('')
const email = ref('')
const saving = ref(false)
const loaded = ref(false)

// 从 userinfo 初始化一次；userinfo 后续刷新不覆盖用户正在编辑的草稿。
function fillFromSession() {
  if (loaded.value) return
  name.value = (p.value.name as string) ?? ''
  email.value = (p.value.email as string) ?? ''
  loaded.value = true
}
fillFromSession()

async function save() {
  const n = name.value.trim()
  const e = email.value.trim()
  if (!n) {
    showToast('姓名不能为空', 'error')
    return
  }
  if (!e || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) {
    showToast('邮箱格式不正确', 'error')
    return
  }
  saving.value = true
  try {
    await profileApi.update({ name: n, email: e })
    // 写回 KC 成功 → 刷新会话身份，顶栏与审计 actor 立刻同步。
    await auth.loadUserinfo()
    showToast('个人信息已更新', 'info')
  } catch (err: unknown) {
    const e2 = err as { response?: { data?: { error?: string } }; message?: string }
    showToast('保存失败：' + (apiErrorMessage(e2)), 'error')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div>
    <div class="page-head">
      <div class="crumb">个人中心</div>
      <h1 class="title">个人信息</h1>
      <div class="sub">身份由 Keycloak 提供；此处修改会写回 Keycloak，影响登录邮箱与各页面显示的姓名。</div>
    </div>

    <div class="card">
      <div class="field">
        <label>姓名</label>
        <input v-model="name" class="input" placeholder="显示在顶栏与审计记录中" />
      </div>
      <div class="field">
        <label>邮箱</label>
        <input v-model="email" class="input mono" placeholder="name@corp.com" />
        <div class="hint">邮箱在 Keycloak 中必须唯一；已被占用时保存会被拒绝。</div>
      </div>

      <div class="sec">只读信息</div>
      <div class="field">
        <label>用户名（登录名）</label>
        <input class="input mono" :value="username" disabled />
        <div class="hint">登录名不可自行修改——改了会直接登不上。需要变更请联系平台管理员。</div>
      </div>
      <div class="field">
        <label>主体 ID（sub）</label>
        <input class="input mono" :value="sub" disabled />
      </div>
      <div class="field">
        <label>平台角色</label>
        <div class="roles">
          <template v-if="roles.length">
            <span v-for="r in roles" :key="r" class="chip">{{ r }}</span>
          </template>
          <span v-else class="muted">—</span>
        </div>
        <div class="hint">角色由平台管理员在「用户与权限」中分配，不在此页修改。</div>
      </div>

      <div class="actions">
        <button class="btn btn-primary" :disabled="saving" @click="save">
          {{ saving ? '保存中…' : '保存' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sec {
  font-size: 12px; font-weight: 700; color: var(--text-sub);
  border-top: 1px solid var(--hairline); padding-top: 14px; margin: 4px 0 12px;
}
.roles { display: flex; flex-wrap: wrap; gap: 6px; }
.muted { color: var(--text-sub); }
.actions { display: flex; gap: 8px; margin-top: 16px; }
</style>
