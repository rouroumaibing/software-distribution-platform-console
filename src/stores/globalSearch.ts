// 全局搜索（⌘K 命令面板）的状态机。渲染在 CommandPalette.vue，纯匹配逻辑在 utils/search.ts。
// 设计（CONSOLE-UI-DESIGN.md §5.3）：空查询 = 可浏览的资源头部视图（客户端索引）；
// 有查询 = 服务端 /search 优先、客户端索引兜底，降级必须在浮层里可见而不是静默。
//
// 状态与副作用都在这个 Pinia store 里（console#20：此前是模块级 reactive + 模块级 let，
// 全仓唯一绕过 store 的响应式状态，测试间无法重置）。防抖定时器 / 索引 Promise / 请求序号
// 是非响应式的内部句柄，作为 setup 闭包变量随 store 实例生命周期走。
import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { searchApi } from '@/api/search'
import { buildResourceIndex } from '@/composables/useResourceMap'
import { apiErrorMessage } from '@/utils/httpError'
import { ADMIN_SECTIONS } from '@/views/admin/section'
import {
  SEARCH_DEBOUNCE_MS,
  SEARCH_LIMIT,
  matchHits,
  moveIndex,
  searchHitRoute,
  type SearchHit,
  type SearchRoute,
} from '@/utils/search'

export type PaletteStatus = 'loading' | 'error' | 'empty' | 'ready'

// 平台级页面直达：纯客户端静态池——不依赖资源索引（那要打 4 层 API）也不依赖服务端
// /search，索引挂了 / 服务端挂了都能直达页面。nav 的 id = 路由 path（searchHitRoute 的
// 'nav' 分支直接跳）。排在本轮结果尾部：空查询的头部视图仍是资源（§5.3 既定）。
const NAV_HITS: SearchHit[] = [
  { kind: 'nav', id: '/dashboard', name: '总览', path: '页面' },
  { kind: 'nav', id: '/service-tree', name: '服务树', path: '页面' },
  { kind: 'nav', id: '/runs', name: '运行中心', path: '页面' },
  { kind: 'nav', id: '/admin/dashboard', name: '平台管理台', path: '页面 · 平台管理' },
  // 管理域直达项从 ADMIN_SECTIONS 派生，页面名与左栏 / 页头同源。
  ...ADMIN_SECTIONS.map((s) => ({ kind: 'nav' as const, id: s.path, name: s.title, path: '页面 · 平台管理' })),
]

export const useGlobalSearchStore = defineStore('globalSearch', () => {
  // ---- state ----
  const open = ref(false)
  /** 输入框的即时值（受控）。 */
  const query = ref('')
  /** 防抖后的值——结果只跟着它走（§5.3 防抖 200ms）。 */
  const debounced = ref('')
  /** 客户端索引命中池（空查询 / 降级用）。 */
  const index = ref<SearchHit[]>([])
  const indexReady = ref(false)
  const indexError = ref('')
  /** 服务端命中池。 */
  const serverHits = ref<SearchHit[]>([])
  /** serverHits 对应的查询词——只有与当前 debounced 相等才可用（否则是过期结果）。 */
  const serverQuery = ref('')
  const serverError = ref('')
  /** 键盘选中项下标；-1 = 无选中。 */
  const active = ref(-1)

  // ---- 非响应式内部句柄 ----
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let indexPromise: Promise<void> | undefined
  /** 服务端搜索的请求序号，用于丢弃过期响应（打字快于网络时会乱序到达）。 */
  let serverSeq = 0

  // ---- getters ----
  /** 当前是否用服务端结果：非空查询 + 结果属于这个词 + 没出错。 */
  const serverActive = computed(() => {
    const q = debounced.value.trim()
    return q.length > 0 && serverQuery.value === debounced.value && !serverError.value
  })

  /** 结果只取前 SEARCH_LIMIT 条（§5.3）；空查询给一份可浏览的尾部视图。
   *  nav 页面直达项追加在资源结果之后，再整体截到 SEARCH_LIMIT。 */
  const hits = computed(() => {
    const base = serverActive.value
      ? matchHits(serverHits.value, debounced.value)
      : matchHits(index.value, debounced.value)
    return [...base, ...matchHits(NAV_HITS, debounced.value)].slice(0, SEARCH_LIMIT)
  })

  const status = computed<PaletteStatus>(() => {
    const q = debounced.value.trim()
    if (q && !serverError.value) {
      // 服务端优先：在它回来之前显示"搜索中"，不要先闪一份客户端索引的结果
      // 再被替换——那会让列表跳一下，还可能让人按回车打开错的那条。
      if (serverQuery.value !== debounced.value) return 'loading'
      return hits.value.length === 0 ? 'empty' : 'ready'
    }
    if (indexError.value) return 'error'
    if (!indexReady.value) return 'loading'
    return hits.value.length === 0 ? 'empty' : 'ready'
  })

  /** 当前选中项（模板高亮用）。越界时回落 undefined，不会抛。 */
  const activeHit = computed<SearchHit | undefined>(() => hits.value[active.value])

  /** 索引构建失败时给出的可读原因（浮层里直接展示，不吞错）。 */
  const indexErrorMessage = computed(() => indexError.value || '资源索引加载失败')

  /** 服务端搜索降级提示：有内容就在浮层里显示一行，不静默。 */
  const fallbackNotice = computed(() =>
    serverError.value ? '服务端搜索不可用，已在已加载资源内搜索' : '',
  )

  // ---- actions ----
  function scheduleDebounce() {
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounced.value = query.value
    }, SEARCH_DEBOUNCE_MS)
  }

  /** 索引只建一次，失败后可重试（不缓存失败结果）。 */
  function ensureIndex(): Promise<void> {
    indexPromise ??= buildResourceIndex()
      .then((idx) => {
        const list: SearchHit[] = [
          ...idx.services.map((s) => ({
            kind: 'service' as const,
            id: s.serviceId,
            name: s.serviceName,
            path: s.orgName,
            keyword: s.serviceKey,
          })),
          ...idx.components.map((c) => ({
            kind: 'component' as const,
            id: c.componentId,
            name: c.componentName,
            path: `${c.orgName} / ${c.serviceName}`,
            keyword: c.componentKey,
          })),
          ...idx.pipelines.map((p) => ({
            kind: 'pipeline' as const,
            id: p.pipelineId,
            name: p.pipelineName,
            path: `${p.componentName} · ${p.kind}`,
          })),
        ]
        index.value = list
        indexReady.value = true
        indexError.value = ''
      })
      .catch((e: unknown) => {
        indexError.value = apiErrorMessage(e)
        indexPromise = undefined // 允许重试
      })
    return indexPromise
  }

  async function runServerSearch(q: string) {
    const seq = ++serverSeq
    try {
      const found = await searchApi.query({ q, limit: SEARCH_LIMIT })
      if (seq !== serverSeq) return
      serverHits.value = found
      serverQuery.value = q
      serverError.value = ''
    } catch (e: unknown) {
      if (seq !== serverSeq) return
      serverError.value = apiErrorMessage(e)
      serverHits.value = []
      serverQuery.value = ''
      // 降级必须有东西可搜：确保客户端索引在跑（失败时上面会记 indexError）。
      void ensureIndex()
    }
  }

  watch(debounced, (q) => {
    if (!q.trim()) {
      // 清空输入回到"可浏览的头部视图"，同时作废在途的服务端请求。
      serverSeq++
      serverHits.value = []
      serverQuery.value = ''
      serverError.value = ''
      return
    }
    void runServerSearch(q)
  })

  // 结果集变了就把选中项拉回第一条：回车必须总能打开"眼睛看到的第一条"。
  watch(hits, (list) => {
    active.value = list.length > 0 ? 0 : -1
  })

  /** 打开浮层：立即给一份结果（不做首次防抖，否则空面板先闪 200ms）。 */
  function openPalette() {
    open.value = true
    query.value = ''
    debounced.value = ''
    active.value = -1
    // 索引照旧在后台建：空查询的"头部视图"要靠它，服务端搜索失败时也要靠它。
    // 但它并非唯一来源（打字走服务端搜索），二者并发不影响正确性。
    void ensureIndex()
  }

  function closePalette() {
    open.value = false
    if (debounceTimer) clearTimeout(debounceTimer)
  }

  function togglePalette() {
    if (open.value) closePalette()
    else openPalette()
  }

  function setQuery(v: string) {
    query.value = v
    scheduleDebounce()
  }

  /** ↑↓ 移动选中（不环绕；见 utils/search.moveIndex）。 */
  function moveActive(delta: number) {
    active.value = moveIndex(active.value, delta, hits.value.length)
  }

  /** Enter：返回选中项的跳转目标；无选中返回 null（调用方不导航）。 */
  function activeRoute(): SearchRoute | null {
    const hit = activeHit.value
    return hit ? searchHitRoute(hit) : null
  }

  /** 鼠标 hover 也要能改选中项，否则"看着第一行、回车打开第二行"。 */
  function setActive(i: number) {
    active.value = i
  }

  function retryIndex() {
    indexError.value = ''
    serverError.value = ''
    serverQuery.value = ''
    void ensureIndex()
    if (debounced.value.trim()) void runServerSearch(debounced.value)
  }

  return {
    open,
    query,
    debounced,
    index,
    indexReady,
    indexError,
    serverHits,
    serverQuery,
    serverError,
    active,
    serverActive,
    hits,
    status,
    activeHit,
    indexErrorMessage,
    fallbackNotice,
    openPalette,
    closePalette,
    togglePalette,
    setQuery,
    moveActive,
    activeRoute,
    setActive,
    retryIndex,
  }
})
