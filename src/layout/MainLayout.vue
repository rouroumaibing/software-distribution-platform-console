<script setup lang="ts">
// 全局骨架：左侧导航栏（268 → 64 折叠）+ 右列（顶栏 56 + 内容区）。
// 布局决策见设计文档 §7.1 全局骨架 / §5.1 左栏结构 / §9.2 令牌：
// https://github.com/rouroumaibing/software-distribution-platform-docs/blob/main/console/CONSOLE-UI-DESIGN.md
//
// 左栏对齐 §7.1 / §9.2 的两处约束：
//   ① 底色走 `--rail-bg`（light=surface / dark=#141720），不用硬编码海军蓝 `#001529` ——
//      §9.2 的 P4「消除海军蓝割裂」：内容与导航共用同一套令牌，light 全浅、dark 全深；
//      固定深蓝在暗色主题下是唯一"不跟着变"的一块，且与 light 相冲突。
//   ② 选中项不用 3px 竖条（§7.1 / §9.5 明令"不用 3px 竖条"），用
//      「圆角块 + --rail-active-bg 底 + --rail-active-fg 字」。
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { toggleGlass, toggleTheme, useTheme } from '@/composables/useTheme'
import { themeToggleLabel, themeToggleTitle } from '@/utils/theme'
import { openPalette } from '@/composables/useGlobalSearch'
import { notificationApi, streamNotifications, type Notification, type NotificationList } from '@/api/notification'
import { permissionApi } from '@/api/permission'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const { theme } = useTheme()

// 折叠状态持久化（刷新不丢）；窄屏（≤1024px）经 matchMedia 自动折叠。
// 手动折叠仍可用且会持久化——断点只在 resize 时刻驱动，手动选择优先。
const COLLAPSED_KEY = 'sdp.rail.collapsed'
const collapsed = ref(localStorage.getItem(COLLAPSED_KEY) === '1')
const narrowQuery = window.matchMedia('(max-width: 1024px)')
function toggleCollapsed() {
  collapsed.value = !collapsed.value
  localStorage.setItem(COLLAPSED_KEY, collapsed.value ? '1' : '0')
}
function applyNarrowCollapse() {
  if (narrowQuery.matches) collapsed.value = true
}

// ---- 通知中心（§2 #7）：铃铛消费待审批运行流 ----
// 30s 轮询：通知是待审批/失败运行的聚合视图，审批与运行状态随时变化，
// 一次拉取会立刻过期。
//
// 已读语义（STATUS #20，RUNNER-REFLUX-SPEC §6 两级实现）：
//   ① 服务端权威（2026-10-08 起）：hub read-mark + unreadCount（服务端时钟，
//      消除 skew）。打开面板 → markRead 推进 hub 游标；unread 直接取响应的
//      unreadCount。
//   ② localStorage 降级：旧 hub（无 read-mark）或服务端调用失败时，回退
//      客户端游标（按 token sub 隔离、60s skew 容忍）——原行为保留。
const notifications = ref<Notification[]>([])
const notifOpen = ref(false)
const serverUnread = ref<number | undefined>(undefined)
const NOTIF_SKEW_MS = 60_000

const notifCursorKey = computed(() => `sdp.notif.lastReadAt.${auth.user?.profile?.sub ?? 'anon'}`)
const lastReadAt = ref<number>(0)

function loadNotifCursor() {
  const v = Number(localStorage.getItem(notifCursorKey.value) ?? '0')
  lastReadAt.value = Number.isFinite(v) ? v : 0
}

function markNotifsRead() {
  lastReadAt.value = Date.now()
  localStorage.setItem(notifCursorKey.value, String(lastReadAt.value))
  // 服务端游标推进（best-effort；失败/旧 hub 静默，降级路径已在上面写盘）
  void notificationApi.markRead()
}

const unread = computed(() => {
  if (serverUnread.value !== undefined) return serverUnread.value
  return notifications.value.filter(
    (n) => new Date(n.createdAt).getTime() > lastReadAt.value + NOTIF_SKEW_MS,
  ).length
})

let notifTimer: ReturnType<typeof setInterval> | undefined
let notifStream: AbortController | undefined
async function loadNotifications() {
  try {
    applyNotifications(await notificationApi.list())
  } catch {
    notifications.value = []
    serverUnread.value = undefined
  }
}
// SSE 推送与轮询共用同一条落地路径（PERFORMANCE-100X P-1：感知延迟 30s → 事件到达即刷新）。
function applyNotifications(resp: NotificationList) {
  notifications.value = resp.data
  // 服务端给出 unreadCount 即视为权威；旧 hub 无该字段 → undefined → 降级
  serverUnread.value = resp.unreadCount
}
function startNotifPolling() {
  loadNotifCursor()
  void loadNotifications()
  // 待审批角标与通知同周期刷新：此前只在挂载时拉一次，审批动作发生后
  // 角标就停在旧值，与旁边实时刷新的通知角标形成不一致的观感。
  notifTimer = setInterval(() => {
    void loadNotifications()
    void loadPermApprovalCount()
  }, 30_000)
  // 通知 SSE：变化推送为主，30s 轮询降级为兜底（SSE 失败静默）。
  notifStream = streamNotifications({
    onNotifications: (list) => applyNotifications(list),
    onError: () => {
      /* SSE 失败静默：30s 轮询兜底仍在 */
    },
  })
}
function stopNotifPolling() {
  if (notifTimer !== undefined) clearInterval(notifTimer)
  notifStream?.abort()
}
function toggleNotif() {
  notifOpen.value = !notifOpen.value
  if (notifOpen.value) markNotifsRead()
}
function openNotif(n: Notification) {
  notifOpen.value = false
  markNotifsRead()
  // 告警类通知可能无深链（未知 alertname）：只收面板不跳转。
  if (!n.link) return
  router.push(n.link)
}
// 浮层关闭的最小完备集：点击面板外 / 按 Esc 收起通知面板与个人中心下拉。
// 此前只有按钮 toggle 一条路——用户点别处后面板悬空挂着，且无键盘逃逸。
const notifRoot = ref<HTMLElement | null>(null)
const profileRoot = ref<HTMLElement | null>(null)
function onDocPointerDown(e: PointerEvent) {
  const t = e.target as Node
  if (notifOpen.value && notifRoot.value && !notifRoot.value.contains(t)) notifOpen.value = false
  if (profileOpen.value && profileRoot.value && !profileRoot.value.contains(t)) profileOpen.value = false
}
function onDocKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    notifOpen.value = false
    profileOpen.value = false
  }
}
// 表镜控件追光（§9.7）：只写 CSS 自定义属性，不改 DOM 结构、不触发重排。
// --mx/--my 让玻璃只在指针实际停留处亮起，静止态保持近透明。
function trackGlassPointer(e: PointerEvent) {
  const el = (e.target as HTMLElement).closest?.('.lg-btn, .lg-rim') as HTMLElement | null
  if (!el) return
  const r = el.getBoundingClientRect()
  el.style.setProperty('--mx', `${(e.clientX - r.left).toFixed(1)}px`)
  el.style.setProperty('--my', `${(e.clientY - r.top).toFixed(1)}px`)
}
onMounted(() => {
  startNotifPolling()
  applyNarrowCollapse()
  narrowQuery.addEventListener('change', applyNarrowCollapse)
  document.addEventListener('pointerdown', onDocPointerDown)
  document.addEventListener('keydown', onDocKeydown)
  document.addEventListener('pointermove', trackGlassPointer)
})
onBeforeUnmount(() => {
  stopNotifPolling()
  narrowQuery.removeEventListener('change', applyNarrowCollapse)
  document.removeEventListener('pointerdown', onDocPointerDown)
  document.removeEventListener('keydown', onDocKeydown)
  document.removeEventListener('pointermove', trackGlassPointer)
})

// 权限审批待办角标（仅平台管理员可见/可查）；与通知铃铛的运行审批待办严格分区。
const permApprovalPending = ref(0)
async function loadPermApprovalCount() {
  if (!(auth.authDisabled || auth.roles.includes('admin'))) return
  try {
    const rows = await permissionApi.permissionRequests.list('Pending')
    permApprovalPending.value = rows.length
  } catch {
    permApprovalPending.value = 0
  }
}
void loadPermApprovalCount()

// 图标是**本地常量**的 SVG 片段（不含任何用户输入），故可安全用 v-html 注入；
// 路径照抄原型 CONSOLE-UI-prototype.html 的 ICON 表，线宽/圆角由 CSS 统一控制。
const ICON = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  layers: '<polygon points="12 3 21 8 12 13 3 8"/><polyline points="3 13 12 18 21 13"/>',
  play: '<polygon points="7 4.5 19.5 12 7 19.5 7 4.5"/>',
  shield: '<path d="M12 3l7 3v6c0 4.6-3 7.9-7 9-4-1.1-7-4.4-7-9V6z"/>',
  cloud: '<path d="M7 18h9.5a3.8 3.8 0 0 0 .3-7.6A5.2 5.2 0 0 0 7 9.4 3.6 3.6 0 0 0 7 18z"/>',
  check: '<path d="M20 6L9 17l-5-5"/>',
  list: '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M10.8 12.2L20 3m-4 4l3 3m-5 0l3 3"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M4.9 4.9l2.1 2.1m10 10l2.1 2.1m0-14.2L17 7M7 17l-2.1 2.1"/>',
  arrowup: '<path d="M12 20V4m-6 6l6-6 6 6"/>',
  lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  server: '<rect x="3" y="4" width="18" height="7" rx="1.5"/><rect x="3" y="13" width="18" height="7" rx="1.5"/><line x1="7" y1="7.5" x2="7" y2="7.5"/><line x1="7" y1="16.5" x2="7" y2="16.5"/>',
  search: '<circle cx="11" cy="11" r="7"/><line x1="16.5" y1="16.5" x2="21" y2="21"/>',
  sun: '<circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/><line x1="5" y1="5" x2="7" y2="7"/><line x1="17" y1="17" x2="19" y2="19"/><line x1="5" y1="19" x2="7" y2="17"/><line x1="17" y1="7" x2="19" y2="5"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  chevrons: '<polyline points="11 17 6 12 11 7"/><polyline points="18 17 13 12 18 7"/>',
} as const

interface MenuItem {
  path: string
  label: string
  icon: keyof typeof ICON
  disabled?: boolean
  badge?: number
}

interface MenuGroup {
  label?: string
  items: MenuItem[]
}

// 菜单由 userinfo 驱动（ACCESS-CONTROL §6：L1 → 平台级菜单树；L2 → 组织作用域菜单）。
// 左栏 4 组 12 项（2026-12-17 摘除 runner 升级审批后，由 13 项降为 12 项）：
// 工作台(总览/服务树/运行中心) · 权限与审计(用户与权限/权限审批/认证设置/审计日志) ·
// 接入与环境(接入管理/集群权限/凭据管理) · 平台运维(平台管理台/平台设置)。
// 平台管理面按 admin 条件渲染，组织工作台按 org_admin 条件渲染；资源树与"最近访问"
// 不进左栏（S5 不变量：条目数与资源规模解耦——12 是固定功能入口数，不是随资源增长的上限）。
const visibleGroups = computed<MenuGroup[]>(() => {
  const g: MenuGroup[] = [
    {
      label: '工作台',
      items: [
        { path: '/dashboard', label: '总览', icon: 'grid' },
        { path: '/service-tree', label: '服务树', icon: 'layers' },
        { path: '/runs', label: '运行中心', icon: 'play' },
      ],
    },
  ]
  // L1：仅 admin 见平台管理面（dev server 旁路下亦可见，见 auth.ts）。
  // 各组均为固定入口，不随资源或用户行为增长（S5）。
  if (auth.authDisabled || auth.roles.includes('admin')) {
    g.push({
      label: '权限与审计',
      items: [
        { path: '/admin/permissions', label: '用户与权限', icon: 'shield' },
        { path: '/admin/permission-approvals', label: '权限审批', icon: 'check', badge: permApprovalPending.value || undefined },
        { path: '/admin/auth', label: '认证设置', icon: 'key' },
        { path: '/admin/audit', label: '审计日志', icon: 'list' },
      ],
    })
    g.push({
      label: '接入与环境',
      items: [
        { path: '/admin/targets', label: '接入管理', icon: 'cloud' },
        { path: '/admin/cluster-permissions', label: '集群权限', icon: 'server' },
        { path: '/admin/credentials', label: '凭据管理', icon: 'lock' },
      ],
    })
    g.push({
      label: '平台运维',
      items: [
        { path: '/admin/dashboard', label: '平台管理台', icon: 'grid' },
        { path: '/admin/settings', label: '平台设置', icon: 'gear' },
      ],
    })
  }
  // L2：组织管理员见其管理下的组织入口（每个组织一个工作台链接）。
  if (auth.orgAdmins.length > 0) {
    g.push({
      label: '组织',
      items: auth.orgAdmins.map((o) => ({
        path: `/org/dashboard?org=${encodeURIComponent(o)}`,
        label: o,
        icon: 'layers' as const,
      })),
    })
  }
  return g
})

// 高亮映射：组件详情前缀归服务树；被收拢的管理路径归其宿主左栏项（方案 A）；
// org 工作台按 ?org= 精确匹配。
const activePath = computed(() => {
  const p = route.path
  if (p.startsWith('/components/')) return '/service-tree'
  if (p.startsWith('/admin/')) {
    // 2026-12-10 显性化后每个管理域都是左栏实项：前缀命中即自身，
    // 不再需要方案 A 的收拢归宿映射（auth→permissions 等）。
    const adminPaths = [
      '/admin/permission-approvals', '/admin/permissions',
      '/admin/auth', '/admin/audit', '/admin/targets', '/admin/cluster-permissions',
      '/admin/credentials', '/admin/dashboard', '/admin/settings',
    ]
    const hit = adminPaths.find((path) => p.startsWith(path))
    return hit ?? '/admin/dashboard'
  }
  if (p.startsWith('/org/dashboard')) {
    return `/org/dashboard?org=${String(route.query.org ?? '')}`
  }
  return '/' + (route.path.split('/')[1] ?? '')
})

const userName = computed(() => {
  const p = auth.user?.profile
  return (p?.name as string) || (p?.preferred_username as string) || '用户'
})

// ---- 个人中心（§7.1 顶栏账户区）：轻量下拉，展示当前会话的身份信息 ----
// 身份四字段（name/username/email/sub）遵循 OIDC 标准 profile 字段，由 userinfo 端点聚合返回，不经 oidc-client-ts；
// 授权相关展示（平台角色）来自 hub /api/userinfo（auth.userinfo），不读 token realm_access。
const profileOpen = ref(false)
const profile = computed(() => {
  const p = (auth.user?.profile ?? {}) as Record<string, unknown>
  return {
    name: (p.name as string) || (p.preferred_username as string) || '—',
    username: (p.preferred_username as string) || '—',
    email: (p.email as string) || '—',
    sub: (p.sub as string) || '—',
    roles: auth.roles,
  }
})

async function logout() {
  await auth.logout()
  // 路由守卫只在导航时校验认证（router/index.ts beforeEach），登出是纯状态
  // 变化、不触发守卫——须显式跳自有登录页（AUTH-ARCHITECTURE §9）；会话已在
  // 服务端清除，留在受保护页的后续请求只会拿到 401。
  router.push({ name: 'user-login' })
}
</script>

<template>
  <div class="app">
    <aside class="rail" :class="{ collapsed }">
      <div class="rail-head">
        <div class="brand">
          <span class="brand-dot"></span>
          <span v-if="!collapsed" class="nlabel">SDP Console</span>
        </div>
        <button
          class="collapse"
          :title="collapsed ? '展开菜单' : '折叠菜单'"
          :aria-label="collapsed ? '展开菜单' : '折叠菜单'"
          :aria-expanded="!collapsed"
          @click="toggleCollapsed()"
        >
          <span class="ci" v-html="`<svg viewBox='0 0 24 24'>${ICON.chevrons}</svg>`"></span>
        </button>
      </div>
      <nav class="rail-body">
        <template v-for="(g, gi) in visibleGroups" :key="gi">
          <div v-if="g.label" class="rgroup">{{ g.label }}</div>
          <router-link
            v-for="m in g.items"
            :key="m.path"
            :to="m.path"
            class="nav-item"
            :class="{ active: activePath === m.path }"
            :title="collapsed ? m.label : ''"
          >
            <!-- eslint-disable-next-line vue/no-v-html -- 内容是本地常量 ICON 表 -->
            <span class="ni" v-html="`<svg viewBox='0 0 24 24'>${ICON[m.icon]}</svg>`"></span>
            <span v-if="!collapsed" class="nlabel">{{ m.label }}</span>
            <span v-if="m.badge" class="nav-badge">{{ m.badge > 99 ? '99+' : m.badge }}</span>
          </router-link>
        </template>
      </nav>
    </aside>

    <div class="main">
      <header class="topbar">
        <div class="tb-right">
          <button class="search lg-rim lg-btn" title="全局搜索（⌘K）" @click="openPalette()">
            <span class="si" v-html="`<svg viewBox='0 0 24 24'>${ICON.search}</svg>`"></span>
            <span class="stext">搜索组件 / 流水线…</span>
            <span class="kbd">⌘K</span>
          </button>
          <button class="tbtn lg-rim lg-btn" :title="themeToggleTitle(theme.theme)" @click="toggleTheme()">
            <span
              class="si"
              v-html="`<svg viewBox='0 0 24 24'>${theme.theme === 'dark' ? ICON.sun : ICON.moon}</svg>`"
            ></span>
            {{ themeToggleLabel(theme.theme) }}
          </button>
          <div class="notif" ref="notifRoot">
            <button
              class="tbtn notif-btn lg-rim lg-btn"
              title="通知中心"
              aria-haspopup="true"
              :aria-expanded="notifOpen"
              @click="toggleNotif()"
            >
              <span
                class="si"
                v-html="`<svg viewBox='0 0 24 24'><path d='M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9'/><path d='M13.7 21a2 2 0 0 1-3.4 0'/></svg>`"
              ></span>
              <span v-if="unread > 0" class="badge">{{ unread > 99 ? '99+' : unread }}</span>
            </button>
            <div v-if="notifOpen" class="notif-pop">
              <div class="np-head">
                <span>通知</span>
                <span class="sub">{{ unread }} 条待办</span>
              </div>
              <div v-if="notifications.length === 0" class="np-empty">暂无通知</div>
              <ul v-else class="np-list">
                <li v-for="n in notifications" :key="n.id" @click="openNotif(n)">
                  <div class="np-title">{{ n.title }}</div>
                  <div class="np-body">{{ n.body }}</div>
                </li>
              </ul>
              <div class="np-foot">
                <RouterLink class="np-settings" to="/notifications/settings" @click="notifOpen = false">通知设置（邮件订阅）</RouterLink>
              </div>
            </div>
          </div>
          <div class="user-chip" ref="profileRoot">
            <button
              class="chip-btn"
              :class="{ open: profileOpen }"
              title="个人中心"
              aria-haspopup="true"
              :aria-expanded="profileOpen"
              @click="profileOpen = !profileOpen"
            >
              <span class="avatar">{{ userName.slice(0, 2).toUpperCase() }}</span>
              <span class="uname">{{ userName }}</span>
            </button>
            <button class="logout" title="退出登录" @click="logout" aria-label="退出登录">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v9"/><path d="M6.3 6.3a8 8 0 1 0 11.4 0"/></svg>
            </button>
            <div v-if="profileOpen" class="profile-pop">
              <div class="pf-row"><span>姓名</span><b>{{ profile.name }}</b></div>
              <div class="pf-row"><span>用户名</span><span class="mono">{{ profile.username }}</span></div>
              <div class="pf-row"><span>邮箱</span><span class="mono">{{ profile.email }}</span></div>
              <div class="pf-row"><span>sub</span><span class="mono pf-sub" :title="profile.sub">{{ profile.sub }}</span></div>
              <div class="pf-roles">
                <span class="pf-roles-label">平台角色</span>
                <template v-if="profile.roles.length">
                  <span v-for="r in profile.roles" :key="r" class="chip">{{ r }}</span>
                </template>
                <span v-else class="muted">—</span>
              </div>
              <p class="pf-hint">身份由 Keycloak 提供；平台/组件权限在各管理页按绑定展示（hub 不存用户表）。</p>
              <button
                class="pf-toggle"
                role="switch"
                :aria-checked="!theme.glassOff"
                @click="toggleGlass()"
              >
                <span>玻璃透明效果</span>
                <span class="pf-switch" :class="{ on: !theme.glassOff }" aria-hidden="true"><i></i></span>
              </button>
              <router-link class="pf-link" to="/me/profile" @click="profileOpen = false">个人信息</router-link>
              <router-link class="pf-link" to="/me/tokens" @click="profileOpen = false">访问令牌（PAT）</router-link>
              <router-link class="pf-link" to="/notifications/settings" @click="profileOpen = false">通知订阅（邮件）</router-link>
            </div>
          </div>
        </div>
      </header>
      <main class="content">
        <router-view />
      </main>
    </div>
  </div>
</template>

<style scoped>
.app { display: flex; height: 100dvh; overflow: hidden; }

/* ---------- 左栏（§5.1 / §7.1 / §9.2 / §9.7）----------
   Z2 连续毛玻璃：从顶到底一整片，blur(36px) + 内联微噪点；
   实底 var(--rail-bg) 写在前面，作 Reduce Transparency / 老浏览器回退。
   图标锁死 20×20 槽，所有文字左缘钉在同一垂线（单轴左齐）。 */
.rail {
  width: 268px; flex: 0 0 268px;
  background: var(--rail-bg);
  background-color: var(--glass-rail-bg);
  background-image: var(--glass-noise);
  border-right: 1px solid var(--glass-card-border);
  display: flex; flex-direction: column; overflow: hidden;
  backdrop-filter: blur(var(--glass-rail-blur)) saturate(160%);
  -webkit-backdrop-filter: blur(var(--glass-rail-blur)) saturate(160%);
  transition: width 0.18s ease, background-color 0.15s ease, border-color 0.15s ease;
}
.rail.collapsed { width: 64px; flex-basis: 64px; }
.rail-head {
  height: 56px; flex: 0 0 56px; display: flex; align-items: center; gap: var(--sp-2);
  padding: 0 var(--sp-4); border-bottom: 1px solid var(--glass-card-border);
}
.brand { display: flex; align-items: center; gap: var(--sp-2); font-weight: 700; font-size: 15px; white-space: nowrap; color: var(--text); }
.brand-dot { width: var(--shell-icon); height: var(--shell-icon); border-radius: 6px; background: var(--accent); flex: 0 0 var(--shell-icon); }
.collapse {
  margin-left: auto; border: none; background: none; color: var(--text-sub);
  cursor: pointer; padding: var(--sp-1); border-radius: 8px; display: inline-flex;
}
.collapse:hover { background: var(--rail-hover); }
/* 折叠后箭头镜像，指向「展开」；图标槽与导航图标同宽，保证二者共用一条垂线 */
.collapse .ci { width: var(--shell-icon); height: var(--shell-icon); display: inline-flex; transition: transform 0.18s ease; }
.collapse .ci :deep(svg) { width: 18px; height: 18px; stroke: currentColor; fill: none; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.rail.collapsed .collapse .ci { transform: scaleX(-1); }
.rail-body { flex: 1; overflow-y: auto; overflow-x: hidden; padding: var(--sp-2) var(--sp-2) var(--sp-4); }
.rgroup {
  font-size: 11px; letter-spacing: 0.06em; text-transform: uppercase;
  color: var(--rail-group); font-weight: 600; margin: var(--sp-3) var(--sp-2) var(--sp-1); white-space: nowrap;
}
.nav-item {
  position: relative;
  display: flex; align-items: center; gap: var(--sp-3); padding: var(--sp-2) var(--sp-3);
  min-height: var(--shell-row);
  border-radius: 999px;
  color: var(--rail-item); font-size: 14px; white-space: nowrap;
  transition: background 0.15s, color 0.15s;
}
.nav-item:hover { background: var(--rail-hover); }
/* 选中态 = 胶囊高亮 + accent-soft 底 + accent 字；**不用 3px 竖条**（§7.1 / §9.5） */
.nav-item.active { background: var(--rail-active-bg); color: var(--rail-active-fg); font-weight: 600; }
.nav-item .ni { width: var(--shell-icon); height: var(--shell-icon); flex: 0 0 var(--shell-icon); display: grid; place-items: center; }
.nav-item .nav-badge {
  margin-left: auto; min-width: 16px; height: 16px; padding: 0 var(--sp-1); border-radius: 8px;
  background: var(--todo-badge-bg); color: #fff; font-size: 10px; font-weight: 700;
  line-height: 16px; text-align: center;
}
.rail.collapsed .nav-badge {
  position: absolute; top: 2px; right: 2px; margin: 0; min-width: 14px; height: 14px;
  padding: 0 3px; line-height: 14px;
}
.nav-item .ni :deep(svg) {
  width: 18px; height: 18px; stroke: currentColor; fill: none;
  stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round;
}
.rail.collapsed .nlabel, .rail.collapsed .rgroup { display: none; }
.rail.collapsed .nav-item { justify-content: center; padding: var(--sp-2) 0; }

/* ---------- 顶栏（§7.1 + §9.7：56px 视觉收口，blur(64px)）---------- */
.main { flex: 1; display: flex; flex-direction: column; min-width: 0; }
.topbar {
  height: 56px; flex: 0 0 56px;
  background: var(--surface);
  background-color: var(--glass-topbar-bg);
  border-bottom: 1px solid var(--glass-card-border);
  backdrop-filter: blur(var(--glass-topbar-blur)) saturate(180%);
  -webkit-backdrop-filter: blur(var(--glass-topbar-blur)) saturate(180%);
  display: flex; align-items: center; gap: var(--sp-3); padding: 0 var(--sp-5);
  transition: background-color 0.15s ease, border-color 0.15s ease;
}
.tb-right { margin-left: auto; display: flex; align-items: center; gap: var(--sp-2); }
/* Z3 表镜控件：亮棱由 .lg-rim 切出、追光由 .lg-btn 提供；
   顶栏本身已是 Z2 毛玻璃，控件内不再叠第二层 backdrop-filter（禁玻璃叠玻璃）。
   前景走 --glass-ctl-fg：亮底静止用次级色，暗底升到一级色，保证亮棱与文字同时可辨。 */
.topbar .lg-btn { backdrop-filter: none; -webkit-backdrop-filter: none; color: var(--glass-ctl-fg); }
.search {
  display: flex; align-items: center; gap: var(--sp-2);
  background: var(--glass-ctl-bg);
  border: 1px solid transparent; border-radius: 999px;
  padding: var(--sp-2) var(--sp-3);
  color: var(--glass-ctl-fg); font-size: 13px; min-width: 210px; cursor: pointer;
  font-family: var(--font);
  transition: color 0.15s ease, border-color 0.15s ease;
}
.search:hover { color: var(--text); }
.search .kbd {
  margin-left: auto; font-family: var(--mono); font-size: 11px;
  border: 1px solid var(--glass-card-border); border-radius: 5px; padding: 1px var(--sp-1);
  color: var(--glass-ctl-fg);
}
.tbtn {
  border: 1px solid transparent;
  border-radius: 999px; padding: var(--sp-2) var(--sp-3);
  color: var(--glass-ctl-fg);
  cursor: pointer; font-size: 12.5px;
  display: inline-flex; align-items: center; gap: var(--sp-2); font-family: var(--font);
  transition: color 0.15s ease, border-color 0.15s ease;
}
.tbtn:hover { color: var(--text); }
.tbtn.on { background: var(--accent-soft); color: var(--accent); border-color: transparent; }
.si { display: inline-flex; }
.si :deep(svg) { width: 15px; height: 15px; stroke: currentColor; fill: none; stroke-width: 1.8; }

.pf-link { display: block; font-size: 13px; color: var(--accent); text-decoration: none; margin-top: var(--sp-2); }
.pf-link:hover { text-decoration: underline; }
.user-chip { display: flex; align-items: center; gap: var(--sp-2); margin-left: var(--sp-1); position: relative; }
.chip-btn {
  display: flex; align-items: center; gap: var(--sp-2); background: none; border: none;
  cursor: pointer; padding: 2px var(--sp-1); border-radius: 8px; font-family: var(--font);
}
.chip-btn:hover, .chip-btn.open { background: var(--surface-2); }

/* 个人中心下拉（与通知面板同形态，Z2 毛玻璃托底） */
.profile-pop {
  position: absolute; top: calc(100% + 8px); right: 0; width: 300px; z-index: 50;
  background: var(--surface);
  background-color: var(--glass-pop-bg);
  border: 1px solid var(--glass-card-border); border-radius: 12px;
  backdrop-filter: blur(var(--glass-pop-blur)) saturate(160%);
  -webkit-backdrop-filter: blur(var(--glass-pop-blur)) saturate(160%);
  box-shadow: var(--shadow-pop); padding: var(--sp-3) var(--sp-4);
}
.pf-row {
  display: flex; justify-content: space-between; align-items: baseline; gap: var(--sp-2);
  font-size: 13px; padding: 2px 0;
}
.pf-row > span:first-child { color: var(--text-sub); flex: 0 0 auto; }
.pf-sub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 170px; display: inline-block; }
.pf-roles {
  display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-1);
  border-top: 1px solid var(--hairline-2); margin-top: var(--sp-2); padding-top: var(--sp-2); font-size: 12px;
}
.pf-roles-label { color: var(--text-sub); width: 100%; }
.pf-hint { margin: var(--sp-2) 0 0; font-size: 11.5px; color: var(--text-sub); line-height: 1.5; }
.muted { color: var(--text-sub); }

/* 降低透明度开关（§9.7 安全底座的用户入口）：整行可点的开关行 + 右侧拨杆。
   关闭后 <html> 落 data-glass="off"，玻璃令牌回退实底（规则在 tokens.css）。 */
.pf-toggle {
  display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3);
  width: 100%; margin-top: var(--sp-2); padding: var(--sp-2) 0;
  border: none; border-top: 1px solid var(--hairline-2); background: none;
  color: var(--text); font-size: 13px; font-family: var(--font); cursor: pointer; text-align: left;
}
.pf-toggle:hover .pf-switch { border-color: var(--accent); }
.pf-switch {
  position: relative; flex: 0 0 36px; width: 36px; height: 20px; border-radius: 999px;
  background: var(--surface-3); border: 1px solid var(--hairline);
  transition: background-color 0.15s ease, border-color 0.15s ease;
}
.pf-switch i {
  position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%;
  background: var(--surface); box-shadow: var(--shadow); transition: transform 0.15s ease;
}
.pf-switch.on { background: var(--accent); border-color: var(--accent); }
.pf-switch.on i { transform: translateX(16px); }

/* ---------- 通知中心（§2 #7） ---------- */
.notif { position: relative; }
.notif-btn { position: relative; }
.notif-btn .badge {
  position: absolute; top: -4px; right: -4px; min-width: 16px; height: 16px;
  padding: 0 4px; border-radius: 9px; background: var(--todo-badge-bg); color: #fff;
  font-size: 10px; font-weight: 700; line-height: 16px; text-align: center;
}
.notif-pop {
  position: absolute; top: calc(100% + 8px); right: 0; width: 320px; z-index: 50;
  background: var(--surface);
  background-color: var(--glass-pop-bg);
  border: 1px solid var(--glass-card-border); border-radius: 12px;
  backdrop-filter: blur(var(--glass-pop-blur)) saturate(160%);
  -webkit-backdrop-filter: blur(var(--glass-pop-blur)) saturate(160%);
  box-shadow: var(--shadow-pop); overflow: hidden;
}
.np-head {
  display: flex; align-items: baseline; gap: var(--sp-2); padding: var(--sp-3) var(--sp-4);
  border-bottom: 1px solid var(--glass-card-border); font-weight: 600; font-size: 14px;
}
.np-head .sub { font-size: 12px; color: var(--text-sub); font-weight: 400; }
.np-empty { padding: var(--sp-5) var(--sp-4); text-align: center; color: var(--text-sub); font-size: 13px; }
.np-foot { border-top: 1px solid var(--glass-card-border); padding: var(--sp-2) var(--sp-4); }
.np-settings { font-size: 12px; color: var(--accent); text-decoration: none; }
.np-settings:hover { text-decoration: underline; }
.np-list { list-style: none; margin: 0; padding: 0; max-height: 340px; overflow-y: auto; }
.np-list li { padding: var(--sp-2) var(--sp-4); border-bottom: 1px solid var(--hairline-2); cursor: pointer; }
.np-list li:last-child { border-bottom: none; }
.np-list li:hover { background: var(--surface-2); }
.np-title { font-size: 13px; font-weight: 600; color: var(--text); }
.np-body { font-size: 12px; color: var(--text-sub); margin-top: 3px; line-height: 1.5; }
.avatar {
  width: 30px; height: 30px; border-radius: 50%; background: var(--accent);
  color: #fff; display: grid; place-items: center; font-size: 12px; font-weight: 700;
}
.uname { font-size: 13px; color: var(--text); }
.logout { background: none; border: none; cursor: pointer; color: var(--text-sub); padding: 4px; display: inline-flex; }
.logout svg { width: 16px; height: 16px; stroke: currentColor; fill: none; stroke-width: 1.8; stroke-linecap: round; }
.logout:hover { color: var(--failed-fg); }

/* ---------- 内容区（§7.1：padding 24 · max-width 1280） ---------- */
.content { flex: 1; overflow-y: auto; padding: var(--sp-6) var(--sp-6); }
.content > * { max-width: 1280px; margin: 0 auto; }
/* 满宽白名单：运行监控 / 编排画布等天然横向铺满的视图，
   给直接子元素加 .full-bleed 即可逃出 1280 限宽，其余页面不受影响。 */
.content > .full-bleed { max-width: none; }

/* ---------- 窄屏响应（布局壳层；表格/卡片侧在 tokens.css） ---------- */
/* 断点与 tokens.css 的 768px 对齐：窄屏收掉搜索文案与快捷键标签、
   收紧顶栏与内容区内边距；rail 的自动折叠由脚本侧 matchMedia(≤1024px) 驱动。 */
@media (max-width: 768px) {
  .topbar { padding: 0 var(--sp-4); gap: var(--sp-2); }
  .search { min-width: 0; padding: var(--sp-2); }
  .search .stext, .search .kbd { display: none; }
  .content { padding: var(--sp-4); }
}
/* 降低透明度（系统偏好与用户开关）的壳层回退规则统一在 tokens.css 的全局层：
   scoped 选择器无法匹配不带 data-v 属性的 <html>，须与 :root / @media 规则同处。 */
</style>
