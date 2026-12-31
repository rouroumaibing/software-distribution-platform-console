<script setup lang="ts">
// 变量与密钥 Tab（ui-12 §5.3，N-26）：环境覆盖变量（env config overrides 叶子，
// 触发时按 dotted path 作为 ${KEY} 注入）/ 共享变量组（服务群级 + 绑定）/ 密钥
// （credentials，AES-GCM，永不回明文）。触发时解析顺序：声明默认 < 变量组 <
// 环境覆盖 < 运行输入（hub triggerParams）。环境覆盖的数据源是每环境一份 values
// 文档（hub EnvironmentParams 同一展平规则）；secret 不进参数，走 secretRefs。
//
// 变量组归属服务群（service-group.md §2.4）：组件 → 服务 → 服务群，由 hub 端点
// `GET /components/:id/service-group` 解析，页面无组织下拉。
import { computed, onMounted, ref } from 'vue'
import { environmentApi, type Environment } from '@/api/environment'
import { credentialApi, type CredentialDTO } from '@/api/credential'
import { envConfigApi } from '@/api/envconfig'
import { flattenLeaves } from '@/utils/valuesdoc'
import {
  variableGroupApi,
  groupEntries,
  type VariableGroup,
  type VariableGroupBinding,
} from '@/api/variablegroup'
import { showToast } from '@/utils/toast'
import { apiErrorMessage } from '@/utils/httpError'
import { credentialTypeLabel } from '@/constants/labels'

const props = defineProps<{ componentId: string }>()

interface EnvVar {
  key: string
  value: string
  environmentId: string
}
const vars = ref<EnvVar[]>([])
const envs = ref<Environment[]>([])
const secrets = ref<CredentialDTO[]>([])
const serviceGroupId = ref('')
const groups = ref<VariableGroup[]>([])
const bindings = ref<VariableGroupBinding[]>([])
const loading = ref(true)

/** 环境覆盖 → 参数行：与 hub EnvironmentParams 同一规则（overrides 叶子按 dotted path 展平）。 */
function envVarsOf(envId: string, overrides: Record<string, unknown> | undefined): EnvVar[] {
  const flat = flattenLeaves(overrides ?? {})
  return Object.keys(flat)
    .sort()
    .map((key) => ({ key, value: String(flat[key]), environmentId: envId }))
}

onMounted(async () => {
  try {
    const envList = await environmentApi
      .list({ componentId: props.componentId, page: 1, pageSize: 100 })
      .catch(() => ({ items: [] as Environment[] }))
    envs.value = envList.items ?? []
    const [perEnv, cfgPerEnv] = await Promise.all([
      Promise.all(
        envs.value.map((e) =>
          credentialApi.list({ scope: 'environment', scopeId: e.id, page: 1, pageSize: 100 }).catch(() => ({ items: [] as CredentialDTO[] })),
        ),
      ),
      Promise.all(
        envs.value.map((e) =>
          envConfigApi.get(props.componentId, e.id).catch(() => null),
        ),
      ),
    ])
    secrets.value = perEnv.flatMap((r) => r.items)
    vars.value = cfgPerEnv.flatMap((cfg, i) => (cfg ? envVarsOf(envs.value[i].id, cfg.overrides) : []))
    try {
      // 组件 → 服务群由 hub 解析；解析不到（如可见域外）时变量组区降级为空态。
      const g = await variableGroupApi.serviceGroupOfComponent(props.componentId)
      serviceGroupId.value = g.serviceGroupId
    } catch {
      serviceGroupId.value = ''
    }
    await loadBindings()
    await loadGroups()
  } finally {
    loading.value = false
  }
})

// 两处列表都不再静默吞错：绑定关系 / 变量组加载失败时 UI 会显示为「未绑定任何组」，
// 与「真的没有绑定」不可区分，用户可能据此误以为变量未注入（console#31 P1）。
async function loadBindings() {
  try {
    bindings.value = await variableGroupApi.listBindings(props.componentId)
  } catch (e) {
    bindings.value = []
    showToast('绑定关系加载失败：' + apiErrorMessage(e), 'error')
  }
}

async function loadGroups() {
  if (!serviceGroupId.value) {
    groups.value = []
    return
  }
  try {
    groups.value = await variableGroupApi.listByServiceGroup(serviceGroupId.value)
  } catch (e) {
    groups.value = []
    showToast('变量组加载失败：' + apiErrorMessage(e), 'error')
  }
}

const boundIds = computed(() => new Set(bindings.value.map((b) => b.groupId)))
const bindingOf = (gid: string) => bindings.value.find((b) => b.groupId === gid)

async function bind(g: VariableGroup) {
  try {
    await variableGroupApi.bind(props.componentId, g.id)
    showToast(`已绑定变量组「${g.name}」`, 'info')
    await loadBindings()
  } catch (e: any) {
    showToast('绑定失败：' + (apiErrorMessage(e)), 'error')
  }
}

async function unbind(g: VariableGroup) {
  const b = bindingOf(g.id)
  if (!b) return
  try {
    await variableGroupApi.unbind(b.id)
    showToast(`已解绑变量组「${g.name}」`, 'info')
    await loadBindings()
  } catch (e: any) {
    showToast('解绑失败：' + (apiErrorMessage(e)), 'error')
  }
}

const envName = (id?: string) => envs.value.find((e) => e.id === id)?.name ?? (id ? id.slice(0, 8) : '—')
</script>

<template>
  <div>
    <div v-if="loading" class="loading">加载中…</div>
    <template v-else>
      <!-- ① 环境覆盖变量 -->
      <h2 class="h2">环境覆盖变量</h2>
      <div class="sub" style="margin-bottom: 8px">
        各环境在「配置」Tab 显式覆盖的键（只读视图，此处不编辑）。触发时键名按 dotted path 作为
        <span class="mono">${image.tag}</span> 形式注入任务参数；未覆盖的键沿用 chart 默认值，不进参数。
      </div>
      <div class="card flush">
        <div v-if="vars.length === 0" class="empty">暂无环境覆盖。在「配置」Tab 为某个环境设置覆盖值后在此显示。</div>
        <table v-else class="table">
          <thead><tr><th>键</th><th>值</th><th>环境</th></tr></thead>
          <tbody>
            <tr v-for="v in vars" :key="v.environmentId + ':' + v.key">
              <td class="mono"><b>{{ v.key }}</b></td>
              <td class="mono">{{ v.value }}</td>
              <td>{{ envName(v.environmentId) }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- ② 变量组 -->
      <h2 class="h2">共享变量组</h2>
      <div class="sub" style="margin-bottom: 8px">
        服务群级共享变量，多组件复用；优先级低于组件变量。解析顺序：声明默认 &lt; 变量组 &lt; 组件变量 &lt; 运行输入。
      </div>
      <div class="toolbar" style="margin-bottom: 10px">
        <span class="sub">
          <template v-if="serviceGroupId">所属服务群下 {{ groups.length }} 个变量组 · 本组件已绑定 {{ bindings.length }} 个</template>
          <template v-else>无法确定本组件所属的服务群，变量组不可用。</template>
        </span>
      </div>
      <div class="card flush">
        <div v-if="groups.length === 0" class="empty">
          {{ serviceGroupId ? '所属服务群暂无变量组（在服务群详情页创建，或经 API：POST /variable-groups，body 带 serviceGroupId）。' : '—' }}
        </div>
        <table v-else class="table">
          <thead><tr><th>变量组</th><th>变量</th><th>状态</th><th></th></tr></thead>
          <tbody>
            <tr v-for="g in groups" :key="g.id">
              <td><b>{{ g.name }}</b><div class="sub">{{ g.description || '—' }}</div></td>
              <td class="mono sub">{{ groupEntries(g).map((e) => e.key).join('、') || '—' }}</td>
              <td>
                <span v-if="boundIds.has(g.id)" class="chip">已绑定 · 优先级 {{ bindingOf(g.id)?.priority }}</span>
                <span v-else class="sub">未绑定</span>
              </td>
              <td style="white-space: nowrap">
                <a href="#" v-if="!boundIds.has(g.id)" @click.prevent="bind(g)">绑定</a>
                <a href="#" v-else style="color: var(--failed-fg)" @click.prevent="unbind(g)">解绑</a>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- ③ 密钥 -->
      <h2 class="h2">密钥</h2>
      <div class="sub" style="margin-bottom: 8px">
        组件各环境绑定的凭据汇总；不回显明文，只显示「已设置」状态与引用名。密钥经
        <b>平台管理 → 凭据管理</b> 创建轮转。
      </div>
      <div class="card flush">
        <div v-if="secrets.length === 0" class="empty">该组件的环境暂无绑定凭据。</div>
        <table v-else class="table">
          <thead><tr><th>名称</th><th>类型</th><th>来源</th><th>值</th></tr></thead>
          <tbody>
            <tr v-for="s in secrets" :key="s.id">
              <td class="mono"><b>{{ s.name }}</b></td>
              <td>{{ credentialTypeLabel(s.type) }}</td>
              <td class="sub">凭据库（{{ s.scope === 'environment' ? envName(s.scopeId) : s.scope }}）</td>
              <td><span class="chip">已设置（不回明文）</span></td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>
