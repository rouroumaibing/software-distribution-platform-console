<script setup lang="ts">
// 服务树页（CONSOLE-UI-DESIGN.md §3.2 master-detail + §4.1 R-8 规模化）：
// 页内树面板 + 右侧详情。层级：**服务群 → Service → Component**（服务树顶层是服务群，
// 服务群经 orgId 归属组织——shared/features/service-group.md §0 / §6.1）。
//
// R-8 落地的四件事：
//   1) **懒加载** —— 展开才请求：挂载时只拉服务群（1 次），展开服务群才拉它的服务
//      （`GET /service-groups/:id/services`），展开服务才拉组件（`GET /services/:id/components`）。
//      改动前是"一次拉全树"：根 1 次 + 服务列表 1 次 + **每个服务各 1 次**组件列表。
//   2) **服务端搜索** —— 输入即查 `GET /search`（附 A N-8），结果行带所属路径，
//      **不需要展开树**。这是与"在已加载节点里 filter"的本质区别：后者搜不到
//      还没展开的深层节点。
//   3) **虚拟滚动** —— 可见行 ≥200 时只渲染窗口内的行（行高常量与窗口计算同源，
//      见 utils/tree.ts，避免 CSS 与 JS 各写一个高度导致错位）。
//   4) **独立滚动容器** —— 树面板自身滚动，页面不随树变长（§4.1）。
//
// 创建主干（「树 + 节点添加对话框」模式）：无服务群 → 创建服务群（选所属组织）；
// 选中服务群 → 添加服务；选中服务 → 添加组件。服务群下的资源都经服务群继承组织，
// 创建服务 / 组件无需选组织（§2.6）。
//
// 管理员授权（§5.3 / §6.1）：服务群 / 服务详情卡显示管理员列表，可增删；
// 「＋ 添加管理员 / 编辑 / 删除」入口只对有管理权的节点显示（utils/serviceGroup.canManageNode），
// 服务端 403 兜底。
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Modal from '@/components/Modal.vue'
import { useAuthStore } from '@/stores/auth'
import { orgApi, type Org } from '@/api/org'
import { serviceGroupApi, type ServiceGroupView } from '@/api/serviceGroup'
import { catalogApi, type Service } from '@/api/catalog'
import { componentApi, type Component } from '@/api/component'
import { searchApi } from '@/api/search'
import {
  permissionApi,
  type ServiceBindingResourceType,
  type ServiceRoleBinding,
} from '@/api/permission'
import {
  SEARCH_DEBOUNCE_MS,
  SEARCH_KIND_LABEL,
  SEARCH_LIMIT,
  moveIndex,
  searchHitRoute,
  type SearchHit,
} from '@/utils/search'
import {
  TREE_ROW_HEIGHT,
  computeWindow,
  ensureVisible,
  expandAction,
  flattenVisible,
  lazyHintLabel,
  shouldVirtualize,
  type LazyState,
  type TreeRowLike,
} from '@/utils/tree'
import { canManageNode, expiryLabel, orgOptionsFor } from '@/utils/serviceGroup'
import { readDeleteVerdict } from '@/utils/pipeline'
import { apiErrorMessage } from '@/utils/httpError'
import { showToast } from '@/utils/toast'
import { formatExpiryISO, subjectLabel, validateSubjectInput, type SubjectType } from '@/utils/permission'
import { useAdminDirectory } from '@/views/admin/useAdminDirectory'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()

/** 单层拉取上限。超过时行尾显示「已加载 N/M」——不静默截断。 */
const PAGE = { page: 1, pageSize: 100 }

interface TreeNode extends TreeRowLike {
  id: string
  name: string
  kind: 'group' | 'service' | 'component'
  state: LazyState
  children: TreeNode[]
  /** 折叠后记住的已知子节点数：懒加载下"提前知道 N"的唯一合法来源。 */
  knownCount?: number
  /** 服务端报告的**总**条数。大于 children.length 说明被 PAGE 上限截断。 */
  total?: number
  error?: string
  group?: ServiceGroupView
  service?: Service
  component?: Component
}

const groups = ref<ServiceGroupView[]>([])
const roots = ref<TreeNode[]>([])
const loading = ref(false)
const loadError = ref('')
const selected = ref<TreeNode>()

// 「＋ 创建服务群」的组织候选：平台管理员全量，其余只列本人管理的组织（§6.1）。
const orgs = ref<Org[]>([])
const orgOptions = computed(() => orgOptionsFor(auth.user ?? { roles: [], orgAdmins: [] }, orgs.value))

// ---- 服务端搜索状态 ----
const query = ref('')
const hits = ref<SearchHit[]>([])
const searching = ref(false)
const searchError = ref('')

// ---- 滚动 / 虚拟窗口 ----
const scrollEl = ref<HTMLElement>()
const scrollTop = ref(0)
const viewportHeight = ref(0)
let resizeObserver: ResizeObserver | undefined

// ---- 创建 / 编辑对话框状态 ----
const groupDialog = ref(false)
const groupSaving = ref(false)
/** editingGroup 非空 = 编辑态（名称 / 所属组织 / 描述都可改；改组织触发服务端级联 §3.5）。 */
const editingGroup = ref<TreeNode>()
const groupForm = reactive({ name: '', orgId: '', description: '' })

const serviceDialog = ref(false)
const serviceCreating = ref(false)
const serviceForm = reactive({ key: '', name: '', ownerTeam: '', description: '' })

const compDialog = ref(false)
const compCreating = ref(false)
const compForm = reactive({ key: '', name: '', repoUrl: '', defaultBranch: 'main', language: '', description: '' })

const selectedId = computed(() => selected.value?.id ?? '')

// ---------------------------------------------------------------------------
// 管理员授权（服务群 / 服务两级，§2.3）
// ---------------------------------------------------------------------------
const { dirUsers, dirGroups, loadDirectory } = useAdminDirectory()
const bindings = ref<ServiceRoleBinding[]>([])
const bindingsLoading = ref(false)
const adminDialog = ref(false)
const adminSaving = ref(false)
const adminForm = reactive({ subjectType: 'user' as SubjectType, subjectValue: '', expiresAt: '' })

/** 当前节点对应的服务群 id（服务群 = 自己；服务 = 所属服务群）。 */
const selectedGroupId = computed(() => {
  const n = selected.value
  if (!n) return undefined
  if (n.kind === 'group') return n.id
  return n.service?.serviceGroupId
})

/** 当前节点所属组织 slug（组织管理员按 slug 匹配 userinfo.orgAdmins）。 */
const selectedOrgSlug = computed(() => {
  const gid = selectedGroupId.value
  const orgId = groups.value.find((g) => g.id === gid)?.orgId
  return orgs.value.find((o) => o.id === orgId)?.slug
})

/** 服务节点所属服务群的显示名（详情卡「所属服务群」行）。 */
const selectedGroupName = computed(() => {
  const n = selected.value
  if (!n) return ''
  return groups.value.find((g) => g.id === selectedGroupId.value)?.name ?? ''
})

/** 是否显示「＋ 添加管理员 / 编辑 / 删除」等管理入口（纯显示判定，服务端兜底）。 */
const canManageSelected = computed(() => {
  const n = selected.value
  if (!n || n.kind === 'component') return false
  return canManageNode({
    viewer: auth.user ?? { roles: [], orgAdmins: [] },
    subject: auth.user?.subject ?? '',
    groups: auth.user?.groups ?? [],
    kind: n.kind,
    orgSlug: selectedOrgSlug.value,
    groupId: selectedGroupId.value,
    serviceId: n.kind === 'service' ? n.id : undefined,
    bindings: bindings.value,
  })
})

/** 管理员候选 = 目录（用户 / 组）∪ 已授权主体；目录不可用时退化为手输。 */
const adminSubjectOptions = computed(() => {
  const merged = new Map<string, { subjectId: string; label: string }>()
  if (adminForm.subjectType === 'user') {
    for (const u of dirUsers.value) merged.set(u.id, { subjectId: u.id, label: u.username })
  } else {
    for (const g of dirGroups.value) merged.set(g.path, { subjectId: g.path, label: g.path })
  }
  for (const b of bindings.value) {
    if (b.subjectType !== adminForm.subjectType) continue
    if (!merged.has(b.subjectId)) merged.set(b.subjectId, { subjectId: b.subjectId, label: subjectLabel(b) })
  }
  return [...merged.values()]
})

/**
 * 节点的管理员授权列表。服务节点同时带所属服务群的授权：服务群管理员对该群下
 * 的服务有管理权（hub IsParentAdmin 同口径），前端显示判定需要看到这些行。
 */
async function loadBindingsFor(n: { kind: 'group' | 'service'; id: string }): Promise<ServiceRoleBinding[]> {
  const own = await permissionApi.serviceRoleBindings.list(n.kind === 'group' ? 'service_group' : 'service', n.id)
  if (n.kind === 'group') return own
  const gid = selectedGroupId.value
  if (!gid) return own
  const inherited = await permissionApi.serviceRoleBindings.list('service_group', gid)
  return [...own, ...inherited]
}

async function loadBindings() {
  const n = selected.value
  bindings.value = []
  if (!n || n.kind === 'component') return
  bindingsLoading.value = true
  try {
    bindings.value = await loadBindingsFor(n as { kind: 'group' | 'service'; id: string })
  } catch (e) {
    // 读失败 ≠ 没有管理员：提示但不伪装成空列表（否则用户会以为没人管）。
    showToast('管理员列表加载失败：' + apiErrorMessage(e), 'error')
  } finally {
    bindingsLoading.value = false
  }
}

function openAdminDialog() {
  adminForm.subjectType = 'user'
  adminForm.subjectValue = ''
  adminForm.expiresAt = ''
  adminDialog.value = true
}

async function addAdmin() {
  const n = selected.value
  if (!n || n.kind === 'component') return
  const invalid = validateSubjectInput(adminForm.subjectType, adminForm.subjectValue)
  if (invalid) {
    showToast(invalid, 'error')
    return
  }
  adminSaving.value = true
  try {
    const type: ServiceBindingResourceType = n.kind === 'group' ? 'service_group' : 'service'
    await permissionApi.serviceRoleBindings.create(type, n.id, {
      subjectType: adminForm.subjectType,
      subjectId: adminForm.subjectValue.trim(),
      expiresAt: formatExpiryISO(adminForm.expiresAt),
    })
    showToast('已添加管理员', 'info')
    adminDialog.value = false
    await loadBindings()
  } catch (e) {
    showToast('添加失败：' + apiErrorMessage(e), 'error')
  } finally {
    adminSaving.value = false
  }
}

async function removeAdmin(b: ServiceRoleBinding) {
  try {
    await permissionApi.serviceRoleBindings.remove(b.id)
    showToast('已移除管理员', 'info')
    await loadBindings()
  } catch (e) {
    showToast('移除失败：' + apiErrorMessage(e), 'error')
  }
}

// ---------------------------------------------------------------------------
// 树渲染：扁平化 → 虚拟窗口
// ---------------------------------------------------------------------------
const flat = computed(() => flattenVisible(roots.value))
const totalHeight = computed(() => flat.value.length * TREE_ROW_HEIGHT)
const virtualized = computed(() => shouldVirtualize(flat.value.length))
const win = computed(() =>
  computeWindow(scrollTop.value, flat.value.length, { viewportHeight: viewportHeight.value }),
)
/** 窗口化时只渲染 `[start,end)`；否则全渲染（小树没必要付切片的代价）。 */
const rowsToRender = computed(() =>
  virtualized.value ? flat.value.slice(win.value.start, win.value.end) : flat.value,
)

// ---------------------------------------------------------------------------
// 加载（懒加载：每次展开都是一次请求，且是唯一来源）
// ---------------------------------------------------------------------------
function toServiceNode(s: Service): TreeNode {
  return { id: s.id, name: s.name, kind: 'service', state: 'collapsed', children: [], service: s }
}

function toGroupNode(g: ServiceGroupView): TreeNode {
  return { id: g.id, name: g.name, kind: 'group', state: 'collapsed', children: [], group: g }
}

/** 只拉服务群。**不**顺带拉服务/组件 —— 那是展开时才做的事。 */
async function loadGroups() {
  groups.value = await serviceGroupApi.list()
  roots.value = groups.value.map(toGroupNode)
}

/** 展开一个节点（load / retry / collapse 的规则由 utils/tree.expandAction 定）。 */
async function toggleNode(node: TreeNode) {
  // 组件是叶子：没有子层可加载，也**不能折叠** —— 折叠会让它从列表里消失。
  if (node.kind === 'component') return
  const action = expandAction(node.state)
  if (action === 'ignore') return
  if (action === 'collapse') {
    // 折叠**不回收**已加载的子节点：再展开不该重取（顺便记住计数，让折回去的
    // 节点能显示「N 项 · 点开时加载」，见 lazyHintLabel 的差异说明）。
    node.state = 'collapsed'
    node.knownCount = node.children.length
    return
  }
  node.state = 'loading'
  node.error = undefined
  try {
    if (node.kind === 'group') {
      const page = await catalogApi.list({ ...PAGE, serviceGroupId: node.id })
      node.children = page.items.map(toServiceNode)
      node.total = page.total
    } else {
      const page = await componentApi.list({ ...PAGE, serviceId: node.id })
      node.children = page.items.map((c) => ({
        id: c.id,
        name: c.name,
        kind: 'component' as const,
        state: 'expanded' as const, // 叶子：expanded 表示"无需再加载"
        children: [] as TreeNode[],
        component: c,
      }))
      node.total = page.total
    }
    node.state = 'expanded'
  } catch (e: any) {
    node.state = 'error'
    node.error = apiErrorMessage(e)
  }
}

/**
 * 选中并确保可见。
 * 用**对象引用**而不是 id 做选中态：虚拟滚动会销毁/重建行，但节点对象是稳定的；
 * 而且折叠父节点后子节点会从扁平列表里消失 —— 那时仍应能显示它的详情。
 */
function selectRow(node: TreeNode) {
  selected.value = node
  void loadBindings()
  scrollRowIntoView(node)
}

function scrollRowIntoView(node: TreeNode) {
  const el = scrollEl.value
  if (!el) return
  const row = flat.value.find((r) => r.node.id === node.id)
  if (!row) return
  const next = ensureVisible(row.index, el.scrollTop, el.clientHeight)
  if (next !== el.scrollTop) {
    el.scrollTop = next
    scrollTop.value = next
  }
}

/** 点击行体 = 选中；marker = 展开/折叠（分开绑，避免"想选中却触发展开"）。 */
function select(node: TreeNode) {
  selectRow(node)
}

function onMarker(node: TreeNode) {
  void toggleNode(node)
}

/** 双击：组件直接进详情，其余等同点 marker。 */
function activate(node: TreeNode) {
  if (node.kind === 'component' && node.component) goComponent(node.component)
  else void toggleNode(node)
}

function moveSelection(delta: number) {
  const rows = flat.value
  if (rows.length === 0) return
  const current = rows.findIndex((r) => r.node.id === selectedId.value)
  const next = moveIndex(current, delta, rows.length)
  if (next < 0) return
  selectRow(rows[next].node)
}

function onKeydown(e: KeyboardEvent) {
  const node = selected.value
  switch (e.key) {
    case 'ArrowDown':
      e.preventDefault()
      moveSelection(1)
      break
    case 'ArrowUp':
      e.preventDefault()
      moveSelection(-1)
      break
    case 'ArrowRight':
      if (node && node.state === 'collapsed') {
        e.preventDefault()
        void toggleNode(node)
      }
      break
    case 'ArrowLeft':
      if (node && node.state === 'expanded' && node.kind !== 'component') {
        e.preventDefault()
        void toggleNode(node)
      }
      break
    case 'Enter':
      if (node) {
        e.preventDefault()
        activate(node)
      }
      break
  }
}

function onScroll(e: Event) {
  scrollTop.value = (e.target as HTMLElement).scrollTop
}

// ---------------------------------------------------------------------------
// 服务端搜索（§4.1：输入即查，不需要展开树）
// ---------------------------------------------------------------------------
let searchTimer: ReturnType<typeof setTimeout> | undefined
/**
 * 请求序号，用于**丢弃过期响应**：打字比网络快时，先发的请求可能后到，
 * 把新关键词的结果覆盖成旧关键词的（表现为"结果和输入框对不上"）。
 */
let searchSeq = 0

function resetSearch() {
  if (searchTimer) clearTimeout(searchTimer)
  searchSeq++
  hits.value = []
  searchError.value = ''
  searching.value = false
}

watch(query, (v) => {
  if (searchTimer) clearTimeout(searchTimer)
  const q = v.trim()
  if (!q) {
    resetSearch()
    return
  }
  searching.value = true
  searchTimer = setTimeout(() => void runSearch(q), SEARCH_DEBOUNCE_MS)
})

async function runSearch(q: string) {
  const seq = ++searchSeq
  try {
    const found = await searchApi.query({ q, limit: SEARCH_LIMIT })
    if (seq !== searchSeq) return
    hits.value = found
    searchError.value = ''
  } catch (e: any) {
    if (seq !== searchSeq) return
    hits.value = []
    searchError.value = '搜索失败：' + apiErrorMessage(e)
  } finally {
    if (seq === searchSeq) searching.value = false
  }
}

/** 打开一条命中：组件/流水线跳走；Service 落回本页并定位（§5.3）。 */
function openHit(hit: SearchHit) {
  const to = searchHitRoute(hit)
  if (hit.kind !== 'service') {
    void router.push(to)
    return
  }
  // Service 命中留在本页：先清空搜索框，否则用户只看到"搜索面板还在"，
  // 会以为自己没点中（定位结果被搜索面板盖住了）。
  query.value = ''
  resetSearch()
  const sameNode = route.query.node === to.query?.node
  const sameGroup = (route.query.group ?? '') === (to.query?.group ?? '')
  if (route.path === to.path && sameNode && sameGroup) void locateFromRoute()
  else void router.push(to)
}

// ---------------------------------------------------------------------------
// 深链定位 ?node=<serviceId>&group=<groupName>
// ---------------------------------------------------------------------------
/** 只在**已加载**的分支里深度优先找（懒加载下"没展开"就等于"还不知道"）。 */
function findNode(nodes: TreeNode[], id: string): TreeNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n
    const hit = findNode(n.children, id)
    if (hit) return hit
  }
  return undefined
}

function groupNodeById(id: string): TreeNode | undefined {
  return roots.value.find((n) => n.id === id)
}

/**
 * 定位到 `?node=` 指定的 Service 并选中。
 *
 * `?node=` 只承载 **Service id**：组件命中跳组件详情页、流水线命中跳编辑器
 * （见 utils/search.ts searchHitRoute），所以这里只需到 Service 这一层。
 *
 * 三级策略（快 → 慢）：
 *   ① 已加载的树里直接找 —— 页内点击命中时零请求；
 *   ② 服务群名提示（`?group=`）→ 直接切到那个服务群再找 —— 1 次请求；
 *   ③ 兜底逐个服务群扫描 —— 服务群数量少时可接受。
 */
async function locateFromRoute() {
  const id = typeof route.query.node === 'string' ? route.query.node : ''
  if (!id) return
  const groupHint = typeof route.query.group === 'string' ? route.query.group : ''

  const current = findNode(roots.value, id)
  if (current) {
    selectRow(current)
    return
  }

  const hinted = groupHint ? groups.value.find((g) => g.name === groupHint) : undefined
  const ordered = hinted
    ? [hinted, ...groups.value.filter((g) => g.id !== hinted.id)]
    : groups.value
  for (const g of ordered) {
    const node = groupNodeById(g.id)
    if (!node) continue
    const wasExpanded = node.state === 'expanded'
    if (!wasExpanded) await toggleNode(node)
    const hit = findNode(node.children, id)
    if (hit) {
      selectRow(hit)
      return
    }
    // 扫过但不是目标的服务群折回去：一次定位不该留下"所有服务群都展开了"的副作用。
    if (!wasExpanded) node.state = 'collapsed'
  }
}

// ---------------------------------------------------------------------------
// 生命周期
// ---------------------------------------------------------------------------
onMounted(async () => {
  await boot()
  await locateFromRoute()
})

/** 同路由换 query 不会重挂组件，必须 watch（⌘K 再次命中 Service 时走这条）。 */
watch(
  () => route.query.node,
  () => {
    void locateFromRoute()
  },
)

// 虚拟窗口要用**实时视口高度**：用 ResizeObserver 而不是 window.resize，
// 因为面板高度会被布局变化（主题切换、侧栏折叠、内容增减）影响而窗口尺寸没变。
onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  if (searchTimer) clearTimeout(searchTimer)
})

async function boot() {
  loading.value = true
  loadError.value = ''
  try {
    // 组织列表只给「创建 / 编辑服务群」的所属组织下拉用；拉不到不影响树本身。
    orgApi.list({ page: 1, pageSize: 200 }).then((p) => { orgs.value = p.items }).catch(() => { orgs.value = [] })
    void loadDirectory()
    await loadGroups()
    if (groups.value.length > 0) {
      const first = groups.value[0]
      // 自动展开第一个服务群：1 次请求，换来"打开页面就能看见服务"。
      const node = groupNodeById(first.id)
      if (node) {
        selected.value = node
        await toggleNode(node)
        void loadBindings()
      }
    }
  } catch (e: any) {
    loadError.value = '加载失败：' + apiErrorMessage(e)
  } finally {
    loading.value = false
    await measureViewport()
  }
}

/** 首屏测量要等一帧：数据渲染前面板高度还没撑开，测出来是 0（窗口会退化成空）。 */
async function measureViewport() {
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  const el = scrollEl.value
  if (!el) return
  viewportHeight.value = el.clientHeight
  if (!resizeObserver && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      if (scrollEl.value) viewportHeight.value = scrollEl.value.clientHeight
    })
    resizeObserver.observe(el)
  }
}

// ---------------------------------------------------------------------------
// 服务群创建 / 编辑
// ---------------------------------------------------------------------------
function openCreateGroup() {
  editingGroup.value = undefined
  groupForm.name = ''
  groupForm.orgId = orgOptions.value[0]?.id ?? ''
  groupForm.description = ''
  groupDialog.value = true
}

function openEditGroup(node: TreeNode) {
  if (!node.group) return
  editingGroup.value = node
  groupForm.name = node.group.name
  groupForm.orgId = node.group.orgId
  groupForm.description = node.group.description ?? ''
  groupDialog.value = true
}

async function saveGroup() {
  const name = groupForm.name.trim()
  if (!name || !groupForm.orgId) {
    showToast('服务群名称与所属组织必填', 'error')
    return
  }
  groupSaving.value = true
  try {
    if (editingGroup.value?.group) {
      // 部分更新：只传改动的字段（改 orgId 时 hub 同事务级联冗余 org_id，§3.5）。
      const cur = editingGroup.value.group
      const body: { name?: string; orgId?: string; description?: string } = {}
      if (name !== cur.name) body.name = name
      if (groupForm.orgId !== cur.orgId) body.orgId = groupForm.orgId
      const desc = groupForm.description.trim()
      if (desc !== (cur.description ?? '')) body.description = desc
      if (Object.keys(body).length === 0) {
        groupDialog.value = false
        return
      }
      await serviceGroupApi.update(cur.id, body)
      showToast(`服务群「${name}」已更新`, 'info')
      groupDialog.value = false
      await loadGroups()
      const node = findNode(roots.value, cur.id)
      if (node) selectRow(node)
    } else {
      const g = await serviceGroupApi.create({
        name,
        orgId: groupForm.orgId,
        description: groupForm.description.trim() || undefined,
      })
      showToast(`服务群「${g.name}」已创建`, 'info')
      groupDialog.value = false
      await loadGroups()
      const node = findNode(roots.value, g.id)
      if (node) selectRow(node)
    }
  } catch (e: any) {
    showToast('保存失败：' + apiErrorMessage(e), 'error')
  } finally {
    groupSaving.value = false
  }
}

// ---------------------------------------------------------------------------
// 服务 / 组件创建
// ---------------------------------------------------------------------------
function openServiceDialog() {
  if (selected.value?.kind !== 'group') return
  serviceDialog.value = true
}

async function createService() {
  const group = selected.value?.group
  if (!group) return
  if (!serviceForm.key.trim() || !serviceForm.name.trim()) {
    showToast('服务 Key 与名称必填', 'error')
    return
  }
  serviceCreating.value = true
  try {
    // 服务经服务群继承组织，创建时无需选组织（§2.6）。
    const s = await catalogApi.create({
      serviceGroupId: group.id,
      key: serviceForm.key.trim(),
      name: serviceForm.name.trim(),
      ownerTeam: serviceForm.ownerTeam.trim() || undefined,
      description: serviceForm.description.trim() || undefined,
    })
    showToast(`服务「${s.name}」已创建`, 'info')
    serviceDialog.value = false
    serviceForm.key = serviceForm.name = serviceForm.ownerTeam = serviceForm.description = ''
    await reloadGroupServices(group.id)
    const node = findNode(roots.value, s.id)
    if (node) selectRow(node)
  } catch (e: any) {
    showToast('创建失败：' + apiErrorMessage(e), 'error')
  } finally {
    serviceCreating.value = false
  }
}

async function createComponent() {
  const svc = selected.value?.service
  if (!svc) return
  if (!compForm.key.trim() || !compForm.name.trim() || !compForm.repoUrl.trim()) {
    showToast('组件 Key、名称与仓库地址必填', 'error')
    return
  }
  compCreating.value = true
  try {
    const c = await componentApi.create({
      serviceId: svc.id,
      key: compForm.key.trim(),
      name: compForm.name.trim(),
      repoUrl: compForm.repoUrl.trim(),
      defaultBranch: compForm.defaultBranch.trim() || 'main',
      language: compForm.language.trim() || undefined,
      description: compForm.description.trim() || undefined,
    })
    showToast(`组件「${c.name}」已创建`, 'info')
    compDialog.value = false
    // 只重取受影响的那一个服务，而不是整棵树。
    const node = findNode(roots.value, svc.id)
    if (node) {
      node.state = 'collapsed'
      await toggleNode(node)
      const created = findNode(node.children, c.id)
      if (created) selectRow(created)
    }
  } catch (e: any) {
    showToast('创建失败：' + apiErrorMessage(e), 'error')
  } finally {
    compCreating.value = false
  }
}

/** 强制重取某服务群的服务列表（创建后刷新，绕过"已展开就跳过"的懒加载短路）。 */
async function reloadGroupServices(groupId: string) {
  const node = groupNodeById(groupId)
  if (!node) return
  node.state = 'collapsed'
  await toggleNode(node)
}

function goComponent(c: Component) {
  router.push(`/components/${c.id}`)
}

// ---------------------------------------------------------------------------
// 删除流程（STATUS §2 #13：服务树删除入口 UI）
// 服务群删除契约（service-group.md §2.2）：下仍有服务 → 409 + {reasons}，不级联；
// 服务 / 组件沿用 DELETE-CONTRACT §1.3。前端只负责「确认 + 展示拒绝原因」。
// ---------------------------------------------------------------------------
const deleteTarget = ref<TreeNode>()
const deleteBusy = ref(false)
const deleteBlockedReasons = ref<string[]>([])

/** 打开删除确认框；先清空上一次的拒绝原因。 */
function openDelete(node: TreeNode) {
  deleteTarget.value = node
  deleteBlockedReasons.value = []
}

/** 从内存树里移除一个节点（成功删除后调用，避免再打一次全量刷新）。 */
function removeNodeFromTree(node: TreeNode) {
  if (node.kind === 'group') {
    roots.value = roots.value.filter((n) => n.id !== node.id)
    return
  }
  if (node.kind === 'service') {
    const parent = roots.value.find((g) => g.children.some((c) => c.id === node.id))
    if (parent) parent.children = parent.children.filter((c) => c.id !== node.id)
    return
  }
  // component：找到它所属的服务节点，从 children 里摘掉。
  for (const g of roots.value) {
    for (const s of g.children) {
      if (s.children.some((c) => c.id === node.id)) {
        s.children = s.children.filter((c) => c.id !== node.id)
        return
      }
    }
  }
}

async function confirmDelete() {
  const node = deleteTarget.value
  if (!node) return
  deleteBusy.value = true
  deleteBlockedReasons.value = []
  try {
    if (node.kind === 'group') await serviceGroupApi.remove(node.id)
    else if (node.kind === 'service') await catalogApi.remove(node.id)
    else await componentApi.remove(node.id)

    removeNodeFromTree(node)
    if (selected.value?.id === node.id) selected.value = undefined
    showToast(`已删除${kindLabel(node.kind)}「${node.name}」`, 'info')
    deleteTarget.value = undefined
  } catch (e: any) {
    // 删除判定只走 readDeleteVerdict 这一份（§7.4「唯一的判定点」）：
    // 409 或任何带结构化 reasons 的响应都算阻塞，与 readDeleteVerdict 的防御口径一致。
    const verdict = readDeleteVerdict(e?.response?.status, e?.response?.data)
    if (verdict.blocked) {
      // 服务群下仍有服务等硬规则拒绝：把 reasons 留在确认框里，让用户看清为什么不能删。
      deleteBlockedReasons.value = verdict.reasons.length ? verdict.reasons : [verdict.message]
    } else {
      showToast('删除失败：' + apiErrorMessage(e), 'error')
      deleteTarget.value = undefined
    }
  } finally {
    deleteBusy.value = false
  }
}

function kindLabel(kind: TreeNode['kind']): string {
  return kind === 'group' ? '服务群' : kind === 'service' ? '服务' : '组件'
}

const showDeleteConfirm = computed(() => deleteTarget.value !== undefined)

// ---------------------------------------------------------------------------
// 展示辅助
// ---------------------------------------------------------------------------
/** 行标签：服务群显示「名称 · 组织名」，与原型的 `label · org` 一致（§6.3）。 */
function rowLabel(node: TreeNode): string {
  if (node.kind === 'group' && node.group?.orgName) return `${node.name} · ${node.group.orgName}`
  return node.name
}

/** 行首标记：展开态 ▾ / 折叠态 ▸ / 加载中 ⋯ / 失败 ⚠ / 叶子 ◦。 */
function marker(node: TreeNode): string {
  if (node.kind === 'component') return '◦'
  switch (node.state) {
    case 'expanded':
      return '▾'
    case 'loading':
      return '⋯'
    case 'error':
      return '⚠'
    default:
      return '▸'
  }
}

/** 行尾提示：懒加载提示 / 子节点数 / 「已加载 N/M」（被 PAGE 截断时不静默）。 */
function rowHint(node: TreeNode): string {
  if (node.state === 'error') return node.error ?? '加载失败'
  if (node.kind === 'component') return ''
  if (node.state === 'expanded') {
    if (node.total !== undefined && node.total > node.children.length) {
      return `${node.children.length}/${node.total}`
    }
    return String(node.children.length)
  }
  return lazyHintLabel(node.state, node.knownCount)
}
</script>

<template>
  <div>
    <div class="page-head">
      <div class="crumb"><b>服务树</b></div>
      <div class="toolbar" style="margin-top: 0">
        <button class="btn btn-pearl btn-sm" @click="openCreateGroup">＋ 创建服务群</button>
      </div>
    </div>

    <!-- 加载中先别画"还没有服务群"：否则用户可能在数据到达前就点「创建第一个服务群」，
         随后撞上同组织重名冲突。 -->
    <div v-if="loading && groups.length === 0" class="card empty" style="padding: 48px 0">加载中…</div>

    <div v-else-if="groups.length === 0" class="card empty" style="padding: 48px 0">
      <p style="margin-bottom: 16px">还没有服务群。服务群是服务树的根，创建时选择所属组织。</p>
      <button class="btn btn-primary" @click="openCreateGroup">＋ 创建第一个服务群</button>
    </div>

    <div v-else class="md">
      <!-- 树面板：自身滚动（§4.1 独立滚动容器）；搜索时切换为结果面板 -->
      <div class="card tree-panel">
        <input v-model="query" class="input" placeholder="🔍 搜索服务 / 组件 / 流水线（不需要展开树）" />

        <!-- 服务端搜索结果（§4.1）：结果行带所属路径以区分同名资源 -->
        <div v-if="query.trim()" class="tree-scroll hit-list">
          <div v-if="searching" class="loading">搜索中…</div>
          <div v-else-if="searchError" class="empty">{{ searchError }}</div>
          <div v-else-if="hits.length === 0" class="empty">无匹配结果</div>
          <template v-else>
            <div role="button" tabindex="0" v-for="h in hits" :key="`${h.kind}:${h.id}`" class="hit" @click="openHit(h)" @keydown.enter="openHit(h)">
              <div class="hit-line">
                <span class="hit-name">{{ h.name }}</span>
                <span class="hit-kind">{{ SEARCH_KIND_LABEL[h.kind] }}</span>
              </div>
              <div class="hit-path">{{ h.path || '—' }}</div>
            </div>
          </template>
        </div>

        <!-- 树：懒加载 + 虚拟滚动 -->
        <div v-else ref="scrollEl" class="tree-scroll" tabindex="0" @scroll="onScroll" @keydown="onKeydown">
          <div v-if="loading" class="loading">加载中…</div>
          <div v-else-if="loadError" class="empty">{{ loadError }}</div>
          <div v-else-if="flat.length === 0" class="empty">暂无服务数据</div>
          <div v-else class="tree-body" :style="{ height: totalHeight + 'px' }">
            <div role="button" tabindex="0"
              v-for="row in rowsToRender"
              :key="row.node.id"
              class="tnode"
              :class="[`l${row.depth}`, { sel: row.node.id === selectedId }]"
              :style="{ top: row.index * TREE_ROW_HEIGHT + 'px', height: TREE_ROW_HEIGHT + 'px' }"
              :title="row.node.kind === 'component' ? '点击选中，双击进入组件详情' : '点击选中，双击展开/折叠'"
              @click="select(row.node)" @keydown.enter="select(row.node)"
              @dblclick="activate(row.node)"
            >
              <span role="button" tabindex="0" class="marker" @click.stop="onMarker(row.node)" @keydown.enter.stop="onMarker(row.node)">{{ marker(row.node) }}</span>
              <span class="tname">{{ rowLabel(row.node) }}</span>
              <span v-if="rowHint(row.node)" class="hint" :class="{ err: row.node.state === 'error' }">
                {{ rowHint(row.node) }}
              </span>
            </div>
          </div>
        </div>
      </div>

      <!-- 详情面板 -->
      <div class="card detail-panel">
        <template v-if="selected">
          <h3 style="font-size: 17px; margin-bottom: 12px">{{ selected.name }} 详情</h3>
          <template v-if="selected.kind === 'group' && selected.group">
            <div class="kv-list">
              <div class="row"><span>类型</span><span>服务群（服务树根）</span></div>
              <div class="row"><span>所属组织</span><span>{{ selected.group.orgName || '—' }}</span></div>
              <div class="row"><span>ID</span><span class="mono">{{ selected.id }}</span></div>
              <div class="row">
                <span>服务数</span>
                <span>{{ selected.state === 'expanded' ? selected.children.length : '展开后可见' }}</span>
              </div>
            </div>

            <!-- 管理员（§6.1）：服务群级授权 -->
            <h4 class="section-title">管理员</h4>
            <div v-if="bindingsLoading" class="sub">加载中…</div>
            <table v-else-if="bindings.length > 0" class="table">
              <thead><tr><th>类型</th><th>主体</th><th>有效期</th><th></th></tr></thead>
              <tbody>
                <tr v-for="b in bindings" :key="b.id">
                  <td>{{ b.subjectType === 'group' ? '用户组' : '用户' }}</td>
                  <td class="mono" :title="subjectLabel(b)">{{ subjectLabel(b) }}</td>
                  <td>{{ expiryLabel(b) }}</td>
                  <td><a v-if="canManageSelected" href="#" style="color: var(--failed-fg)" @click.prevent="removeAdmin(b)">移除</a></td>
                </tr>
              </tbody>
            </table>
            <div v-else class="sub">暂无管理员（组织管理员默认可管理）</div>

            <div class="toolbar">
              <button v-if="canManageSelected" class="btn btn-pearl btn-sm" @click="openAdminDialog">＋ 添加管理员</button>
              <button class="btn btn-primary btn-sm" @click="openServiceDialog">＋ 添加服务</button>
              <button v-if="canManageSelected" class="btn btn-pearl btn-sm" @click="openEditGroup(selected)">编辑</button>
              <button v-if="canManageSelected" class="btn btn-danger btn-sm" @click="openDelete(selected)">🗑 删除服务群</button>
            </div>
          </template>
          <template v-else-if="selected.kind === 'service' && selected.service">
            <div class="kv-list">
              <div class="row"><span>Key</span><span class="mono">{{ selected.service.key }}</span></div>
              <div class="row"><span>所属服务群</span><span>{{ selectedGroupName || '—' }}</span></div>
              <div class="row"><span>负责人团队</span><span>{{ selected.service.ownerTeam || '—' }}</span></div>
              <div class="row"><span>描述</span><span>{{ selected.service.description || '—' }}</span></div>
              <div class="row">
                <span>组件数</span>
                <span>{{ selected.state === 'expanded' ? selected.children.length : '展开后可见' }}</span></div>
            </div>

            <h4 class="section-title">管理员</h4>
            <div v-if="bindingsLoading" class="sub">加载中…</div>
            <table v-else-if="bindings.length > 0" class="table">
              <thead><tr><th>类型</th><th>主体</th><th>有效期</th><th></th></tr></thead>
              <tbody>
                <tr v-for="b in bindings" :key="b.id">
                  <td>{{ b.subjectType === 'group' ? '用户组' : '用户' }}</td>
                  <td class="mono" :title="subjectLabel(b)">{{ subjectLabel(b) }}</td>
                  <td>{{ expiryLabel(b) }}</td>
                  <td><a v-if="canManageSelected" href="#" style="color: var(--failed-fg)" @click.prevent="removeAdmin(b)">移除</a></td>
                </tr>
              </tbody>
            </table>
            <div v-else class="sub">暂无管理员（所属服务群 / 组织管理员默认可管理）</div>

            <div class="toolbar">
              <button v-if="canManageSelected" class="btn btn-pearl btn-sm" @click="openAdminDialog">＋ 添加管理员</button>
              <button class="btn btn-primary btn-sm" @click="compDialog = true">＋ 添加组件</button>
              <button v-if="canManageSelected" class="btn btn-danger btn-sm" @click="openDelete(selected)">🗑 删除服务</button>
            </div>
          </template>
          <template v-else-if="selected.kind === 'component' && selected.component">
            <div class="kv-list">
              <div class="row"><span>仓库</span><span class="mono">{{ selected.component.repoUrl || '—' }}</span></div>
              <div class="row"><span>默认分支</span><span class="mono">{{ selected.component.defaultBranch || '—' }}</span></div>
              <div class="row"><span>语言</span><span>{{ selected.component.language || '—' }}</span></div>
            </div>
            <div class="toolbar">
              <button class="btn btn-primary btn-sm" @click="goComponent(selected.component!)">进入组件详情 →</button>
              <button class="btn btn-danger btn-sm" @click="openDelete(selected)">🗑 删除组件</button>
            </div>
          </template>
        </template>
        <div v-else class="empty">选择左侧节点查看详情</div>
      </div>
    </div>

    <!-- 创建 / 编辑服务群 -->
    <Modal :open="groupDialog" :title="editingGroup ? '编辑服务群' : '创建服务群'" @close="groupDialog = false">
      <div class="field">
        <label>服务群名称 *</label>
        <input v-model="groupForm.name" class="input" placeholder="如：交易服务群" maxlength="128" />
      </div>
      <div class="field">
        <label>所属组织 *</label>
        <select v-model="groupForm.orgId" class="select">
          <option v-if="orgOptions.length === 0" value="">（没有可选组织）</option>
          <option v-for="o in orgOptions" :key="o.id" :value="o.id">{{ o.name }}{{ o.slug ? `（${o.slug}）` : '' }}</option>
        </select>
        <p class="hint">
          服务群下的服务 / 组件 / 流水线都经服务群归属该组织；更换组织时历史运行与授权的冗余组织字段会一并级联更新。
        </p>
        <p v-if="orgOptions.length === 0" class="hint" style="color: var(--failed-fg)">
          你不是任何组织的管理员。请先在「平台管理 → 用户与权限 → 组织管理」创建组织，或联系平台管理员。
        </p>
      </div>
      <div class="field">
        <label>描述</label>
        <input v-model="groupForm.description" class="input" placeholder="可选" maxlength="512" />
      </div>
      <template #foot>
        <button class="btn btn-pearl" @click="groupDialog = false">取消</button>
        <button class="btn btn-primary" :disabled="groupSaving || orgOptions.length === 0" @click="saveGroup">
          {{ groupSaving ? '保存中…' : '保存' }}
        </button>
      </template>
    </Modal>

    <!-- 添加管理员（服务群 / 服务两级共用；角色固定管理员） -->
    <Modal :open="adminDialog" title="添加管理员" @close="adminDialog = false">
      <div class="field">
        <label>主体类型</label>
        <div class="seg">
          <label :class="{ active: adminForm.subjectType === 'user' }">
            <input type="radio" value="user" v-model="adminForm.subjectType" /> 用户
          </label>
          <label :class="{ active: adminForm.subjectType === 'group' }">
            <input type="radio" value="group" v-model="adminForm.subjectType" /> 用户组
          </label>
        </div>
      </div>
      <div class="field">
        <label>{{ adminForm.subjectType === 'user' ? '用户 ID' : '用户组路径' }}</label>
        <input
          v-model="adminForm.subjectValue"
          class="input"
          type="text"
          list="service-admin-subjects"
          :placeholder="adminForm.subjectType === 'user' ? '填用户 ID（不是用户名）' : '带前导斜杠，如 /admin'"
        />
        <datalist id="service-admin-subjects">
          <option v-for="s in adminSubjectOptions" :key="s.subjectId" :value="s.subjectId">{{ s.label }}</option>
        </datalist>
        <p class="hint">{{ adminForm.subjectType === 'user' ? '可从候选选择，也可直接粘贴用户 ID。' : '组路径必须带前导斜杠（如 /admin）。' }}</p>
      </div>
      <div class="field">
        <label>有效期（可选）</label>
        <input v-model="adminForm.expiresAt" class="input" type="datetime-local" />
        <p class="hint">留空 = 永久。角色固定为管理员：可管理本节点及其下资源、增删管理员。</p>
      </div>
      <template #foot>
        <button class="btn btn-pearl" @click="adminDialog = false">取消</button>
        <button class="btn btn-primary" :disabled="adminSaving" @click="addAdmin">
          {{ adminSaving ? '保存中…' : '保存' }}
        </button>
      </template>
    </Modal>

    <!-- 添加服务 -->
    <Modal :open="serviceDialog" title="添加服务" @close="serviceDialog = false">
      <div class="sub" style="margin-bottom: 10px">
        所属服务群：<b>{{ selected?.group?.name }}</b>（继承其组织，无需再选）
      </div>
      <div class="field">
        <label>Key *</label>
        <input v-model="serviceForm.key" class="input" placeholder="英文标识，如 user-center" maxlength="64" />
      </div>
      <div class="field">
        <label>名称 *</label>
        <input v-model="serviceForm.name" class="input" placeholder="如：用户中心" maxlength="128" />
      </div>
      <div class="field">
        <label>负责人团队</label>
        <input v-model="serviceForm.ownerTeam" class="input" placeholder="可选" />
      </div>
      <div class="field">
        <label>描述</label>
        <input v-model="serviceForm.description" class="input" placeholder="可选" />
      </div>
      <template #foot>
        <button class="btn btn-pearl" @click="serviceDialog = false">取消</button>
        <button class="btn btn-primary" :disabled="serviceCreating" @click="createService">
          {{ serviceCreating ? '创建中…' : '创建' }}
        </button>
      </template>
    </Modal>

    <!-- 添加组件 -->
    <Modal :open="compDialog" title="添加组件" @close="compDialog = false">
      <div class="field">
        <label>Key *</label>
        <input v-model="compForm.key" class="input" placeholder="英文标识，如 user-api" maxlength="64" />
      </div>
      <div class="field">
        <label>名称 *</label>
        <input v-model="compForm.name" class="input" placeholder="如：用户服务 API" maxlength="128" />
      </div>
      <div class="field">
        <label>仓库地址 *</label>
        <input v-model="compForm.repoUrl" class="input" placeholder="https://github.com/org/repo.git" maxlength="512" />
      </div>
      <div class="field">
        <label>默认分支</label>
        <input v-model="compForm.defaultBranch" class="input" placeholder="main" maxlength="128" />
      </div>
      <div class="field">
        <label>语言</label>
        <input v-model="compForm.language" class="input" placeholder="如 go / typescript（可选）" />
      </div>
      <div class="field">
        <label>描述</label>
        <input v-model="compForm.description" class="input" placeholder="可选" />
      </div>
      <template #foot>
        <button class="btn btn-pearl" @click="compDialog = false">取消</button>
        <button class="btn btn-primary" :disabled="compCreating" @click="createComponent">
          {{ compCreating ? '创建中…' : '创建' }}
        </button>
      </template>
    </Modal>

    <!-- 删除确认（STATUS §2 #13：服务树删除入口 UI） -->
    <Modal :open="showDeleteConfirm" :title="`删除${deleteTarget ? kindLabel(deleteTarget.kind) : ''}`" @close="deleteTarget = undefined">
      <p>
        确定要删除{{ deleteTarget ? kindLabel(deleteTarget.kind) : '' }}
        「<b>{{ deleteTarget?.name }}</b>」吗？此操作不可恢复（资源走软删，保留审计轨迹）。
      </p>
      <p v-if="deleteTarget?.kind === 'group'" class="hint">
        服务群下仍有服务时会被拒绝（见下方原因）；请先删除或迁出其下的服务。组织本身不受影响。
      </p>
      <p v-else-if="deleteTarget?.kind === 'service'" class="hint">
        其下的组件 / 配置将一并级联删除；存在活跃运行时会被后端拒绝（见下方原因）。
      </p>
      <p v-else class="hint">
        组件下的环境、配置、制品将一并清理；存在活跃运行时会被后端拒绝（见下方原因）。
      </p>
      <ul v-if="deleteBlockedReasons.length" class="reasons">
        <li v-for="r in deleteBlockedReasons" :key="r">{{ r }}</li>
      </ul>
      <template #foot>
        <button class="btn btn-pearl" :disabled="deleteBusy" @click="deleteTarget = undefined">取消</button>
        <button class="btn btn-danger" :disabled="deleteBusy" @click="confirmDelete">
          {{ deleteBusy ? '删除中…' : '删除' }}
        </button>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.md { display: grid; grid-template-columns: 320px 1fr; gap: 16px; align-items: start; }
.tree-panel { padding: 14px; }
.tree-panel .input { margin-bottom: 10px; }
/* 树面板自身滚动、高度有界 —— 页面不随树变长（§4.1 独立滚动容器） */
.tree-scroll { height: calc(100vh - 260px); overflow-y: auto; outline: none; }
/* 虚拟滚动容器：高度由 JS 按「行数 × 行高」设定，行用绝对定位摆放。
   行高**不写在这里**（写死会和 utils/tree.ts 的 TREE_ROW_HEIGHT 漂移），
   由模板内联 style 统一给出。 */
.tree-body { position: relative; }
.tnode {
  position: absolute; left: 0; right: 0;
  display: flex; align-items: center; gap: 6px;
  padding: 0 10px; border-radius: 8px; font-size: 14px; cursor: pointer;
  box-sizing: border-box; overflow: hidden; white-space: nowrap;
}
.tnode:hover { background: var(--parchment); }
.tnode.sel { background: var(--action-blue-soft); color: var(--action-blue); font-weight: 600; }
.tnode.l1 { padding-left: 26px; font-size: 13px; }
.tnode.l2 { padding-left: 44px; font-size: 13px; color: var(--sub); }
.marker { font-size: 10px; color: var(--sub); width: 12px; flex: none; text-align: center; }
.tname { overflow: hidden; text-overflow: ellipsis; }
.hint { margin-left: auto; font-size: 11px; color: var(--sub); flex: none; }
.hint.err { color: var(--failed-fg); }
.hit-list { padding-right: 2px; }
.hit { padding: 8px 10px; border-radius: 8px; cursor: pointer; }
.hit:hover { background: var(--parchment); }
.hit-line { display: flex; align-items: center; gap: 8px; }
.hit-name { font-size: 13px; }
.hit-kind {
  margin-left: auto; flex: none; font-size: 11px; color: var(--sub);
  border: 1px solid var(--sub-hairline); border-radius: 999px; padding: 0 6px;
}
.hit-path { font-size: 11px; color: var(--sub); margin-top: 2px; }
.detail-panel { min-height: 300px; }
.section-title { font-size: 13px; color: var(--sub); margin: 14px 0 6px; font-weight: 600; }
.detail-panel .table { font-size: 13px; }
.btn-danger { background: var(--failed-fg); border-color: var(--failed-fg); color: #fff; }
.btn-danger:hover { filter: brightness(0.94); }
.btn-danger:disabled { opacity: 0.6; cursor: not-allowed; }
.reasons { margin: 8px 0 0; padding-left: 18px; color: var(--failed-fg); font-size: 13px; }
.reasons li { margin: 2px 0; }
.kv-list { margin-top: 12px; }
.kv-list .row {
  display: flex; justify-content: space-between; gap: 16px;
  padding: 9px 0; border-bottom: 1px solid var(--sub-hairline); font-size: 13px;
}
.kv-list .row span:first-child { color: var(--sub); }
.field .hint { margin: 4px 0 0; font-size: 12px; color: var(--sub); }
.seg { display: flex; gap: 8px; }
.seg label {
  border: 1px solid var(--sub-hairline); border-radius: 8px;
  padding: 6px 14px; cursor: pointer; font-size: 13px;
}
.seg label.active { border-color: var(--action-blue); background: var(--action-blue-soft); color: var(--action-blue); }
</style>
