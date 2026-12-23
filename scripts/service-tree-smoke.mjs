// 服务树规模化（R-8）契约冒烟：懒加载状态机 / 虚拟滚动窗口 / 服务端搜索。
// 跑法：pnpm test:service-tree（或 node scripts/service-tree-smoke.mjs）。
//
// 与 scripts/theme-and-search-smoke.mjs 同一手法：
//   - 纯逻辑**直接 import 源码 .ts**（Node ≥22.18 原生类型剥离）—— 测出厂代码本身；
//   - 涉及 DOM / 网络的部分（滚动、请求）不在这里测，用**静态断言**覆盖源码里的
//     关键不变量，防止"改回一次性拉全树"这类回归。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  OVERSCAN,
  TREE_ROW_HEIGHT,
  VIRTUALIZE_THRESHOLD,
  computeWindow,
  ensureVisible,
  expandAction,
  flattenVisible,
  lazyHintLabel,
  shouldVirtualize,
} from '../src/utils/tree.ts'
import { SEARCH_KIND_LABEL, hitFromDto, searchHitRoute } from '../src/utils/search.ts'

let pass = 0
const cases = []
function check(name, fn) {
  try {
    fn()
    cases.push(`  ✓ ${name}`)
    pass++
  } catch (e) {
    cases.push(`  ✗ ${name}\n      ${e.message}`)
  }
}

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')

/** 造节点：state 决定扁平化会不会下钻。 */
function node(id, state, children = []) {
  return { id, name: id, state, children }
}

// ===========================================================================
// 一、懒加载状态机
// ===========================================================================

check('行高/阈值/overscan 是 §4.1 定下的常量', () => {
  assert.equal(TREE_ROW_HEIGHT, 30)
  assert.equal(VIRTUALIZE_THRESHOLD, 200, '§4.1：≥200 节点启用窗口化渲染')
  assert.ok(OVERSCAN >= 1 && OVERSCAN <= 12, 'overscan 应在"防露白"与"不白渲染"之间')
})

check('点击动作：折叠才加载、加载中忽略、展开则折叠、失败重试', () => {
  assert.equal(expandAction('collapsed'), 'load')
  assert.equal(expandAction('loading'), 'ignore', '连点不能打出一串并发请求')
  assert.equal(expandAction('expanded'), 'collapse')
  assert.equal(expandAction('error'), 'retry')
})

check('折叠提示：计数未知不编数字，已知才显示「N 项」', () => {
  // §4.1 原型写的是「N 项 · 点开时加载」，但 N 只有请求过才知道 ——
  // 懒加载的全部意义就是不提前请求，所以这里刻意不编 N（见 utils/tree.ts 注释）。
  assert.equal(lazyHintLabel('collapsed'), '点开时加载')
  assert.equal(lazyHintLabel('collapsed', 0), '0 项 · 点开时加载')
  assert.equal(lazyHintLabel('collapsed', 7), '7 项 · 点开时加载')
  assert.equal(lazyHintLabel('loading'), '加载中…')
  assert.equal(lazyHintLabel('error'), '加载失败 · 点击重试')
  assert.equal(lazyHintLabel('expanded'), '', '展开态不画提示（子节点已可见）')
})

// ===========================================================================
// 二、扁平化 + 虚拟滚动窗口
// ===========================================================================

check('只有 expanded 的节点才下钻（懒加载不被渲染层绕过）', () => {
  const tree = [
    node('org1', 'expanded', [node('svc1', 'collapsed', [node('c1', 'expanded')])]),
    node('org2', 'collapsed', [node('svc2', 'expanded')]),
  ]
  const rows = flattenVisible(tree)
  assert.deepEqual(rows.map((r) => r.node.id), ['org1', 'svc1', 'org2'], '折叠节点的子层必须不出现')
  assert.deepEqual(rows.map((r) => r.depth), [0, 1, 0])
  assert.deepEqual(rows.map((r) => r.index), [0, 1, 2], 'index 必须等于它在列表里的下标')
})

check('展开到三层时 depth 与 index 都对', () => {
  const tree = [node('org', 'expanded', [node('svc', 'expanded', [node('c1', 'expanded'), node('c2', 'expanded')])])]
  const rows = flattenVisible(tree)
  assert.deepEqual(rows.map((r) => `${r.node.id}@${r.depth}#${r.index}`), ['org@0#0', 'svc@1#1', 'c1@2#2', 'c2@2#3'])
})

check('空树 / 空 children 不产生幽灵行', () => {
  assert.deepEqual(flattenVisible([]), [])
  assert.deepEqual(flattenVisible([node('a', 'expanded', [])]).map((r) => r.node.id), ['a'])
})

check('窗口：总数为 0 时不渲染任何行', () => {
  assert.deepEqual(computeWindow(0, 0), { start: 0, end: 0, offsetY: 0, totalHeight: 0 })
})

check('窗口：顶部 / 中部 / 底部都只覆盖视口 + overscan', () => {
  const total = 500
  const viewport = 10 * TREE_ROW_HEIGHT // 可见 10 行

  const top = computeWindow(0, total, { viewportHeight: viewport })
  assert.equal(top.start, 0)
  assert.equal(top.end, 10 + OVERSCAN, '顶部不该多渲染下方一整屏')
  assert.equal(top.totalHeight, total * TREE_ROW_HEIGHT, '撑开滚动条的高度 = 总行数 × 行高')

  const mid = computeWindow(100 * TREE_ROW_HEIGHT, total, { viewportHeight: viewport })
  assert.equal(mid.start, 100 - OVERSCAN)
  assert.equal(mid.end, 110 + OVERSCAN)
  assert.equal(mid.offsetY, mid.start * TREE_ROW_HEIGHT)
  const rendered = mid.end - mid.start
  assert.ok(rendered < total / 4, `窗口化必须显著小于总数，实际渲染 ${rendered}/${total}`)

  const bottom = computeWindow(1000 * TREE_ROW_HEIGHT, total, { viewportHeight: viewport })
  assert.equal(bottom.end, total, '滚过头时收在最后一行')
  // 这条断言是**写测试时抓到的真实缺陷**：不夹取时 start 会大于 end，区间反转，
  // 上层 slice(start, end) 得到空数组 —— 表现为树突然白掉。
  assert.ok(bottom.start < bottom.end, `窗口区间不能反转（start=${bottom.start} end=${bottom.end}）`)
  assert.ok(total - bottom.start <= viewport / TREE_ROW_HEIGHT + OVERSCAN, '夹取后仍应是"最后一屏"而非全量')
})

check('窗口：负 scrollTop / 负视口高不越界（浏览器回弹会给出负值）', () => {
  const w = computeWindow(-50, 100, { viewportHeight: -10 })
  assert.equal(w.start, 0)
  assert.ok(w.end >= 0 && w.end <= 100)
})

check('窗口：视口为 0 也只渲染 overscan 条，不退化成"渲染全部"', () => {
  const w = computeWindow(0, 1000, { viewportHeight: 0 })
  assert.equal(w.end, OVERSCAN)
  assert.ok(w.end < 1000)
})

check('窗口：显式 rowHeight=0 必须退化为空窗口（不能回退到默认行高）', () => {
  // 守护 opts.rowHeight ?? 默认 的 `??`：换成 `||` 时 0 会被当成缺省，
  // 用默认行高算出一个非空窗口 —— 上层按 0 行高布局会得到错位结果。
  const w = computeWindow(0, 1000, { rowHeight: 0, viewportHeight: 300 })
  assert.deepEqual(w, { start: 0, end: 0, offsetY: 0, totalHeight: 0 })
  const neg = computeWindow(0, 1000, { rowHeight: -5, viewportHeight: 300 })
  assert.deepEqual(neg, { start: 0, end: 0, offsetY: 0, totalHeight: 0 })
})

check('窗口：total=0 与负 total 都返回空窗口，且不受 rowHeight 影响', () => {
  assert.deepEqual(computeWindow(100, 0, { viewportHeight: 300 }), { start: 0, end: 0, offsetY: 0, totalHeight: 0 })
  assert.deepEqual(computeWindow(100, -3, { viewportHeight: 300 }), { start: 0, end: 0, offsetY: 0, totalHeight: 0 })
})

check('窗口：滚过头吸附后 start 仍 >= 0，且区间不反转（overscan=0 边界）', () => {
  // overscan=0 + 超大 scrollTop：start>=end 吸附分支生效；start 不能变负。
  const w = computeWindow(1e9, 50, { viewportHeight: 100, overscan: 0 })
  assert.ok(w.start >= 0, `start 不能为负：${w.start}`)
  assert.ok(w.start < w.end && w.end <= 50, `吸附后区间须有效：${w.start}..${w.end}`)
  assert.equal(w.end, 50, '吸附窗口应贴到末尾')
})

check('窗口：overscan=0 在非吸附场景也生效（?? 不被当成缺省）', () => {
  // 守护 opts.overscan ?? OVERSCAN 的 `??`：换成 || 时 0 会回退到默认 6，
  // 窗口会多渲染上下各 6 行。用顶部窗口（start=0）比对 end 精确值。
  const w = computeWindow(0, 1000, { viewportHeight: 100, overscan: 0 })
  assert.equal(w.start, 0)
  // viewport=100 / rowHeight=30 → ceil = 4 行，overscan=0 时不加缓冲。
  assert.equal(w.end, 4, 'overscan=0 时只渲染视口的 4 行，不含缓冲')
})

check('窗口：小 total + 大视口吸附时 start 夹到 0（Math.max 下界 + 减法）', () => {
  // total=5、viewport 足以覆盖全部：吸附分支 total-visibleRows-overscan 为负，
  // Math.max(0, ...) 必须把 start 夹到 0，不能变负、不能因减法变异而下移。
  const w = computeWindow(1e6, 5, { viewportHeight: 300, overscan: 2 })
  assert.equal(w.start, 0, `吸附下界须为 0：${w.start}`)
  assert.equal(w.end, 5)
  assert.deepEqual(w, { start: 0, end: 5, offsetY: 0, totalHeight: 5 * TREE_ROW_HEIGHT })
})

check('阈值：199 不启用、200 启用', () => {
  assert.equal(shouldVirtualize(199), false)
  assert.equal(shouldVirtualize(200), true)
  assert.equal(shouldVirtualize(0), false)
})

check('ensureVisible：已可见不动、在上方贴顶、在下方贴底', () => {
  const vp = 300 // 10 行
  assert.equal(ensureVisible(3, 0, vp), 0, '第 3 行已在视口里，不该跳')
  assert.equal(ensureVisible(0, 300, vp), 0, '在上方 → 滚到该行')
  assert.equal(ensureVisible(20, 0, vp), 20 * TREE_ROW_HEIGHT + TREE_ROW_HEIGHT - vp, '在下方 → 刚好露出整行')
  assert.equal(ensureVisible(-1, 120, vp), 120, '无选中时不滚动')
})

check('ensureVisible：行顶恰好等于 scrollTop 时不动（< 边界，不是 <=）', () => {
  // 守护 top < scrollTop 的 `<`：换成 <= 时，行顶恰好贴视口顶会被误判"在上方"
  // 而返回同一个值（此处数值相同），故需配合"行底已超出"的组合才能区分。
  // rowHeight=20、viewport=10（半行视口）：index=1 的行顶=20。
  const opts = { rowHeight: 20 }
  assert.equal(ensureVisible(1, 20, 10, opts), 30, '行顶贴顶且行底超出时应贴底修正到 30')
})

check('ensureVisible：贴底修正不小于 0（Math.max 下界）', () => {
  // index=0 行顶=0、行底=30，viewport=300 时本就在视口内 → 返回原 scrollTop。
  // 构造 scrollTop=0、viewport 极小（5）：行底 30 > 0+5 → 需滚到 25。
  assert.equal(ensureVisible(0, 0, 5), 25, '贴底修正 = 行底 - viewport，不得为负')
  // viewport 大于整行时不会再触发贴底。
  assert.equal(ensureVisible(0, 0, 100), 0)
})

check('ensureVisible：显式 rowHeight=0 不被当成缺省（?? 边界）', () => {
  // 守护 opts.rowHeight ?? 默认 的 `??`：换成 || 时 0 回退到 30，
  // index=0 行底变 30，在 viewport=5 下会算出 25；正确实现行高 0 → 行底 0，
  // 整个节点退化为无高度，已在视口内 → 返回原值。
  assert.equal(ensureVisible(0, 0, 5, { rowHeight: 0 }), 0)
  assert.equal(ensureVisible(5, 0, 5, { rowHeight: 0 }), 0)
})

// ===========================================================================
// 三、服务端搜索契约（附 A N-8 / N-9）
// ===========================================================================

check('searchHitRoute：Service 命中带 org 定位提示，组件/流水线照旧', () => {
  assert.deepEqual(searchHitRoute({ kind: 'component', id: 'c1', name: '', path: '' }), { path: '/components/c1' })
  assert.deepEqual(searchHitRoute({ kind: 'pipeline', id: 'p1', name: '', path: '' }), { path: '/pipelines/p1' })
  // org 是定位提示（省掉逐个组织扫描），不是权威数据；服务命中的 path 就是组织名。
  assert.deepEqual(searchHitRoute({ kind: 'service', id: 's1', name: '', path: 'platform-eng' }), {
    path: '/service-tree',
    query: { node: 's1', org: 'platform-eng' },
  })
  // path 缺失时退化为只带 node（页面侧有兜底扫描）。
  assert.deepEqual(searchHitRoute({ kind: 'service', id: 's1', name: '', path: '' }), {
    path: '/service-tree',
    query: { node: 's1' },
  })
})

check('hitFromDto：type → kind 翻译；未知类型丢弃而不是导航到 404', () => {
  assert.deepEqual(hitFromDto({ type: 'component', id: 'x', name: 'n', path: 'o / s' }), {
    kind: 'component',
    id: 'x',
    name: 'n',
    path: 'o / s',
    keyword: undefined,
  })
  assert.deepEqual(hitFromDto({ type: 'service', id: 's', name: 'n', path: 'o', keyword: 'svc-key' })?.kind, 'service')
  assert.equal(hitFromDto({ type: 'target', id: 't', name: 'n', path: 'o' }), undefined, '后端日后新增类型时应先不展示')
  assert.equal(hitFromDto({ type: 'component', id: '', name: 'n', path: '' }), undefined, '无 id 无法导航')
  assert.equal(hitFromDto(null), undefined)
})

// ===========================================================================
// 四、页面侧静态断言（防"改回一次性拉全树"）
// ===========================================================================

check('服务树页走 N-9 的按组织列服务端点，且不再预拉组件', () => {
  const src = read('../src/views/ServiceTreeView.vue')
  assert.ok(/catalogApi\.list\(\{[^}]*orgId:/.test(src), '应使用 GET /orgs/:id/services（附 A N-9）')
  assert.ok(!src.includes('listByServiceTree'), '懒加载路径不该再走"先查树 id 再列服务"的两跳')
  // 回归指纹：检测 load() 是否退化为对每个服务各发一次组件列表。一旦回到该形态，
  // "展开才请求"就退化回"一次拉全树"，而这一点在浏览器里看不出来。
  assert.ok(!/for \(const s of services\.items\)/.test(src), '疑似恢复了一次性拉全树的旧实现')
})

check('懒加载四态在页面里真的被处理（加载中 / 失败 / 成功 / 折叠）', () => {
  const src = read('../src/views/ServiceTreeView.vue')
  assert.ok(src.includes('expandAction(node.state)'), '展开动作必须由 utils/tree 的状态机决定')
  assert.ok(src.includes("node.state = 'loading'"))
  assert.ok(src.includes("node.state = 'expanded'"))
  assert.ok(src.includes("node.state = 'error'"), '失败必须落到 error 态（不能静默吞）')
  assert.ok(src.includes('node.error = apiErrorMessage(e)'), '失败原因要挂到节点上，行内可见（经统一错误文案入口）')
  assert.ok(src.includes('knownCount'), '折叠后要记住子节点数，否则永远显示不出「N 项」')
})

check('虚拟滚动：窗口来自 utils，行高**不写死在 CSS**（防两处漂移）', () => {
  const src = read('../src/views/ServiceTreeView.vue')
  assert.ok(src.includes('computeWindow(') && src.includes('shouldVirtualize('), '窗口计算必须复用 utils/tree')
  assert.ok(src.includes('TREE_ROW_HEIGHT'), '行高必须引用常量')
  assert.ok(
    /top:\s*row\.index \* TREE_ROW_HEIGHT/.test(src) && /height:\s*TREE_ROW_HEIGHT/.test(src),
    '行高必须由同源的常量内联给出',
  )
  // 样式块里再声明一次高度，就等于有了第二个真相来源。
  const style = src.slice(src.indexOf('<style scoped>'))
  assert.ok(!/\.tnode\s*\{[^}]*\bheight:\s*\d/.test(style), '.tnode 不应在 CSS 里另写一个高度')
  assert.ok(!/\.tree-body\s*\{[^}]*\bheight:\s*\d/.test(style), '.tree-body 高度由 JS 按行数算出')
})

check('独立滚动容器：树面板自滚且高度有界（页面不随树变长）', () => {
  const src = read('../src/views/ServiceTreeView.vue')
  const style = src.slice(src.indexOf('<style scoped>'))
  assert.ok(/\.tree-scroll\s*\{[^}]*overflow-y:\s*auto/.test(style), '.tree-scroll 必须自身滚动')
  assert.ok(/\.tree-scroll\s*\{[^}]*height:\s*calc\(/.test(style), '.tree-scroll 必须高度有界，否则整页跟着变长')
  assert.ok(src.includes('@scroll="onScroll"'), '滚动位置要回填给窗口计算')
  assert.ok(src.includes('viewportHeight'), '窗口计算需要实时视口高度')
})

check('服务端搜索：防抖 + 丢弃过期响应 + 不吞错', () => {
  const src = read('../src/views/ServiceTreeView.vue')
  assert.ok(src.includes('searchApi.query('), '应打 GET /search')
  assert.ok(src.includes('SEARCH_DEBOUNCE_MS'), '防抖必须用 §5.3 的常量')
  assert.ok(src.includes('searchSeq'), '必须有请求序号，否则打字快于网络时结果会串词')
  assert.ok(src.includes('if (seq !== searchSeq) return'), '过期响应必须被丢弃')
  assert.ok(src.includes('searchError'), '搜索失败要显示，不能静默成"无结果"')
  // 结果行必须带所属路径（§4.1：区分同名资源）。
  assert.ok(src.includes('hit-path'), '搜索结果行缺少所属路径')
})

check('⌘K 浮层：服务端优先、客户端索引兜底，且降级可见', () => {
  // 状态机在 stores/globalSearch.ts（console#20 迁入 Pinia）；composable 只是薄入口。
  const src = read('../src/stores/globalSearch.ts')
  assert.ok(src.includes('searchApi.query('), '⌘K 应优先走服务端搜索')
  assert.ok(src.includes('buildResourceIndex'), '空查询的"头部视图"与降级仍需要索引')
  assert.ok(src.includes('serverActive'), '必须有"用服务端结果"的判定')
  assert.ok(/serverQuery\.value === debounced\.value/.test(src), '服务端结果必须只在"属于当前查询词"时使用')
  assert.ok(src.includes('fallbackNotice'), '降级提示必须能被浮层读到')
  const palette = read('../src/components/CommandPalette.vue')
  assert.ok(palette.includes('fallbackNotice'), '降级提示必须在浮层里渲染出来（静默降级会误导）')
})

check('api 层只做请求与翻译，翻译函数在 utils（可被 node 直接测）', () => {
  const api = read('../src/api/search.ts')
  assert.ok(api.includes('hitFromDto'), 'api 层应复用 utils/search 的纯翻译函数')
  assert.ok(!api.includes('include(') || !api.includes('SEARCH_KINDS'), '类型白名单只应有一处定义')
})

check('搜索类型标签与后端模型取值一致（service/component/pipeline；nav 仅客户端）', () => {
  const keys = Object.keys(SEARCH_KIND_LABEL).sort()
  assert.deepEqual(keys, ['component', 'nav', 'pipeline', 'service'])
  // 服务端 GET /search 只会返回这三种（hub search/models.Hit 的 type 枚举）；
  // nav 是客户端静态页面的直达池专属，永远不会出现在服务端命中里。
  assert.deepEqual(keys.filter((k) => k !== 'nav'), ['component', 'pipeline', 'service'])
})

// ===========================================================================
// 五、页面形态契约（服务树页 = 树 + 搜索框，无视图切换 / 组织下拉）
// ===========================================================================

check('服务树页只有树视图：无树/制品库切换、无制品库第二视图', () => {
  const src = read('../src/views/ServiceTreeView.vue')
  assert.ok(!src.includes('stView'), '不应有树/制品库视图切换状态')
  assert.ok(!src.includes('loadArtifacts') && !src.includes('afRows'), '不应保留制品库第二视图的检索逻辑')
  assert.ok(!src.includes("from '@/api/artifact'"), '制品检索已移出本页，不应再引入 artifactApi')
  assert.ok(!src.includes('seg-btn'), '不应残留视图切换按钮样式')
})

check('服务树页无组织下拉，但选中组织节点会同步 orgId（添加服务不打到错组织）', () => {
  const src = read('../src/views/ServiceTreeView.vue')
  assert.ok(!src.includes('onOrgChange'), '不应保留组织下拉的 change handler')
  assert.ok(!/@change="onOrgChange"/.test(src), '不应渲染组织下拉')
  // 下拉移除后 orgId 的唯一赋值来源变成「点选组织节点」：缺了它会让
  // openServiceDialog 用旧 orgId 去取 serviceTree —— 静默加到别的组织下。
  assert.ok(/if \(node\.kind === 'org'\) orgId\.value = node\.id/.test(src),
    'selectRow 必须在选中组织时同步 orgId，否则「＋ 添加服务」会用错组织')
  assert.ok(src.includes('openServiceDialog') && src.includes('orgApi.getServiceTree(orgId.value)'),
    '添加服务仍须按当前 orgId 取服务树')
})

check('服务树页保留搜索框与服务端搜索（本轮只删切换/下拉，不删搜索）', () => {
  const src = read('../src/views/ServiceTreeView.vue')
  assert.ok(src.includes('v-model="query"'), '搜索框必须保留')
  assert.ok(src.includes('class="input" placeholder="🔍'), '搜索框占位文案')
  assert.ok(src.includes('searchApi.query('), '服务端搜索必须保留')
  assert.ok(src.includes('SEARCH_DEBOUNCE_MS') && src.includes('searchSeq'), '防抖与丢弃过期响应必须保留')
})

console.log(cases.join('\n'))
console.log(`\n${pass}/${cases.length} passed`)
process.exit(pass === cases.length ? 0 : 1)
