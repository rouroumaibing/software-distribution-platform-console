<script setup lang="ts">
// 组件详情容器（IA v2）：全屏页面，页头 + Tab 导航（子路由）+ <router-view>。
// Tab 内容在 ./tabs/ 下，各自按 componentId 加载数据。
// 路由表见 router/index.ts /components/:id 子路由（CONSOLE-LAYOUT §3.3 v2）。
import { onMounted, ref, computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { componentApi, type Component } from '@/api/component'
import { capabilitiesApi } from '@/api/capabilities'
import { useAuthStore } from '@/stores/auth'
import { showToast } from '@/utils/toast'
import { apiErrorMessage } from '@/utils/httpError'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
// 路由复用实例时（组件 A → B 不换组件实例），id 随路由变化，须重新加载。
const componentId = ref(route.params.id as string)

const component = ref<Component>()
const loading = ref(true)

// UI 降级（PLANS #30）：caps 为 null = 不降级（认证旁路 dev 态 / 拉取失败时
// 保持全量展示，服务端 403 仍是墙）；数组 = 按有效动作集收敛展示。
const caps = ref<string[] | null>(null)
const can = (action: string) => caps.value === null || caps.value.includes(action)

async function load() {
  loading.value = true
  try {
    component.value = await componentApi.get(componentId.value)
    if (!auth.authDisabled) {
      try {
        caps.value = (await capabilitiesApi.get(componentId.value)).actions
      } catch {
        caps.value = null // UX 降级失败 ≠ 拒绝访问：回退全量展示
      }
    }
  } catch (e: any) {
    component.value = undefined
    showToast('加载失败：' + (apiErrorMessage(e)), 'error')
  } finally {
    loading.value = false
  }
}

onMounted(load)

// 组件 A → B 直跳时路由复用本实例，按新 id 重置加载。
watch(
  () => route.params.id,
  (id) => {
    if (!id || id === componentId.value) return
    componentId.value = id as string
    void load()
  },
)

// 服务树上溯链（面包屑用）：component → service → tree 由后端 M1 暂不回传，
// 先展示 repoUrl；树链后续由 ServiceTreeView 跳转时经 query 传入。
const crumb = computed(() => {
  const from = route.query.from as string
  return from || '服务树'
})

const allTabs = [
  { path: 'overview', label: '概览' },
  { path: 'config', label: '配置' },
  { path: 'pipelines', label: '流水线' },
  { path: 'runs', label: '运行' },
  { path: 'releases', label: '发布' },
  { path: 'artifacts', label: '制品' },
  { path: 'environments', label: '环境' },
  { path: 'approval-policies', label: '审批策略', action: 'component:component:manage' },
  { path: 'permissions', label: '权限', action: 'component:component:manage' },
  { path: 'audit', label: '审计' },
  { path: 'logs', label: '日志' },
  { path: 'vars', label: '变量与密钥' },
]
// 无 action 字段的 tab 人人可见；带 action 的按有效动作集收敛。
const tabs = computed(() => allTabs.filter((t) => !t.action || can(t.action)))

const activeTab = computed(() => (route.name as string)?.replace('component-', '') ?? 'overview')

// 直链越权兜底：动作收敛后当前 tab 不可见则回概览（服务端 403 仍是墙，
// 这里只是不让用户停在一个必然失败的页面上）。
watch(activeTab, (tab) => {
  const hit = allTabs.find((t) => t.path === tab)
  if (hit?.action && !can(hit.action)) router.replace(`/components/${componentId.value}/overview`)
})
</script>

<template>
  <div>
    <div v-if="loading" class="loading">加载中…</div>
    <template v-else-if="component">
      <div class="crumb">
        <a href="#" @click.prevent="router.push('/service-tree')">← {{ crumb }}</a>
        &nbsp;/&nbsp; <b>{{ component.name }}</b>
      </div>

      <div class="page-head">
        <h1 class="title">{{ component.name }}</h1>
        <div class="sub">
          <span class="mono">{{ component.repoUrl }}</span>
          <span v-if="component.language"> · {{ component.language }}</span>
          <span v-if="component.defaultBranch"> · 默认分支 <span class="mono">{{ component.defaultBranch }}</span></span>
        </div>
      </div>

      <div class="tabs">
        <router-link
          v-for="t in tabs"
          :key="t.path"
          class="tab"
          :class="{ active: activeTab === t.path }"
          :to="`/components/${componentId}/${t.path}`"
        >{{ t.label }}</router-link>
      </div>

      <router-view :component-id="componentId" />
    </template>
    <div v-else class="empty">组件不存在或已被删除</div>
  </div>
</template>
