// 三方契约一致性关卡：代码（事实源）↔ 原型（示意）↔ 设计文档（规格）。
// 跑法：pnpm test:prototype-contract（或 node scripts/prototype-contract-smoke.mjs）
//
// 背景：文档 §0 曾同时宣称「本文是唯一事实源」与「原型为早期交互参考」，
// 原型顶部自称「结构契约核对」，三份产物都能宣称权威却无机器校验——
// 结果 view key（approve/approvals）、视图数（两/三）、Tab 枚举各自漂移。
// 本脚本把「谁是事实源」落成代码：源码常量是唯一基准，另两方须逐字对齐；
// 差异即 FAIL，不允许「人工核对」这种无强制力的关卡。
//
// 范围：页面集合 / 运行中心视图 key / 组件 Tab key / 左栏导航分组 / 权威声明存在性。
// 菜单布局（2026-12-10 显性化，4 组 13 项）已同步到源码；本契约以源码
// visibleGroups 为事实源，原型 NAV_GROUPS 与文档声明均须逐字对齐。
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { checkContract } from './contract-lib.mjs'
import { ADMIN_SECTIONS } from '../src/views/admin/section.ts'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DOCS = path.resolve(
  process.env.SDP_DOCS_CONSOLE || path.join(REPO, '..', 'software-distribution-platform-docs', 'console'),
)
const read = (p) => readFileSync(p, 'utf8')

const src = {
  router: read(path.join(REPO, 'src/router/index.ts')),
  views: read(path.join(REPO, 'src/constants/runCenter.ts')),
  tabs: read(path.join(REPO, 'src/views/ComponentDetailView.vue')),
  layout: read(path.join(REPO, 'src/layout/MainLayout.vue')),
  dashboard: read(path.join(REPO, 'src/views/AdminDashboardView.vue')),
  adminPermissions: read(path.join(REPO, 'src/views/admin/AdminPermissionsView.vue')),
}
const proto = read(path.join(DOCS, 'CONSOLE-UI-prototype.html'))
const docIndex = read(path.join(DOCS, 'CONSOLE-UI-DESIGN.md'))

let pass = 0
const failures = []
function check(name, fn) {
  try { fn(); pass++ }
  catch (e) { failures.push(`  ✗ ${name}\n    ${e.message}`) }
}

/** 从源码的 `key/path: 'xxx'` 形态抽取有序 key 列表，限定在数组片段内。 */
function keysFromSrc(text, startMark, field = 'key') {
  const at = text.indexOf(startMark)
  assert.ok(at >= 0, `找不到基准锚点 ${startMark}`)
  // 必须从 `= [` 起找：`RunViewDef[]` 的类型方括号会抢先命中。
  const eq = text.indexOf('=', at)
  const arrayStart = text.indexOf('[', eq)
  // 括号配对截取：RUN_VIEWS 元素内有嵌套 filters 数组，不能用第一个 `]` 收尾。
  let depth = 0, arrayEnd = -1
  for (let i = arrayStart; i < text.length; i++) {
    if (text[i] === '[') depth++
    else if (text[i] === ']' && --depth === 0) { arrayEnd = i; break }
  }
  assert.ok(arrayEnd > arrayStart, `数组未闭合：${startMark}`)
  const slice = text.slice(arrayStart, arrayEnd)
  const out = []
  const re = new RegExp(`${field}:\\s*'([^']+)'`, 'g')
  let m
  while ((m = re.exec(slice)) !== null) out.push(m[1])
  return out
}
/** 从原型的 RUN_VIEWS / allTabs 字面量抽取 key 列表。 */
function keysFromProto(text, varName) {
  const at = text.indexOf(`const ${varName} = [`)
  assert.ok(at >= 0, `原型找不到 ${varName}`)
  const line = text.slice(at, text.indexOf('\n', at))
  const out = []
  const re = /\['([^']+)'/g
  let m
  while ((m = re.exec(line)) !== null) out.push(m[1])
  return out
}

// ---- 契约 1：运行中心视图 key（源码 = 事实源）----
const srcViews = keysFromSrc(src.views, 'export const RUN_VIEWS')
const protoViews = keysFromProto(proto, 'RUN_VIEWS')
check('运行中心视图 key 逐字对齐源码（含审批视图 approvals）', () => {
  assert.deepEqual(protoViews, srcViews,
    `源码=${srcViews.join('|')} 原型=${protoViews.join('|')}`)
})

// ---- 契约 2：原型视图 key 与 URL 备注一致（禁止 approve/approvals 漂移）----
check('原型 URL 备注使用事实源视图 key', () => {
  assert.ok(proto.includes('/runs?view=runs|releases|approvals'),
    '原型的 /runs?view= 备注未列全三个 key')
  assert.ok(!/['"]approve['"]/.test(proto.slice(proto.indexOf('const RUN_VIEWS'))),
    '原型仍残留 approve 旧 key')
})

// ---- 契约 3：组件详情 Tab key（源码 = 事实源）----
const srcTabs = keysFromSrc(src.tabs, 'const allTabs = [', 'path')
const protoTabs = keysFromProto(proto, 'allTabs')
check('组件详情 Tab key 逐字对齐源码', () => {
  assert.deepEqual(protoTabs, srcTabs,
    `源码=${srcTabs.join('|')} 原型=${protoTabs.join('|')}`)
})

// ---- 契约 4：原型页面集合覆盖源码主路由 ----
const MAIN_ROUTES = [
  'dashboard', 'service-tree', 'runs', 'admin/dashboard',
  'admin/permissions', 'admin/permission-approvals',
  'admin/credentials', 'admin/audit', 'admin/settings',
  'admin/auth', 'admin/cluster-permissions',
]
check('源码主路由在原型 PAGES 均有对应页', () => {
  for (const r of MAIN_ROUTES) {
    assert.ok(src.router.includes(`'${r}'`) || src.router.includes(`path: '${r}'`),
      `源码缺路由 ${r}`)
  }
  const pageBlock = proto.slice(proto.indexOf('const PAGES ='), proto.indexOf('const PAGES =') + 900)
  const protoPageKeys = ['dashboard', 'catalog', 'runs', 'admin-perm', 'admin-approval',
    'admin-audit', 'admin-auth', 'admin-settings', 'admin-credentials',
    'admin-clusterperm', 'admin-dashboard']
  for (const k of protoPageKeys) {
    assert.ok(pageBlock.includes(`'${k}'`) || pageBlock.includes(`${k}:`),
      `原型 PAGES 缺 ${k}`)
  }
})

// ---- 契约 4b：左栏导航分组（源码 visibleGroups = 事实源，4 组 12 项）----
function navGroupsFromSrc(text) {
  const at = text.indexOf('const visibleGroups = computed')
  assert.ok(at >= 0, '源码找不到 visibleGroups')
  const end = text.indexOf('\n})', at)
  const slice = text.slice(at, end)
  const groups = []
  // 按 `label: 'xxx'` 与紧随的 items 数组分块；主区第一组也有 label。
  const re = /label:\s*'([^']+)',\s*items:\s*\[([\s\S]*?)\]\s*,?\s*\}/g
  let m
  while ((m = re.exec(slice)) !== null) {
    const paths = []
    const pre = /path:\s*'([^']+)'/g
    let pm
    while ((pm = pre.exec(m[2])) !== null) paths.push(pm[1].replace(/^\//, ''))
    groups.push({ label: m[1], paths })
  }
  return groups
}
function navGroupsFromProto(text) {
  const at = text.indexOf('const NAV_GROUPS = [')
  assert.ok(at >= 0, '原型找不到 NAV_GROUPS')
  // 括号配对截取到 `];`
  let depth = 0, end = -1
  for (let i = at + text.slice(at).indexOf('['); i < text.length; i++) {
    if (text[i] === '[') depth++
    else if (text[i] === ']' && --depth === 0) { end = i; break }
  }
  const slice = text.slice(at, end)
  const groups = []
  const re = /\{label:'([^']+)',\s*items:\[([\s\S]*?)\]\}/g
  let m
  while ((m = re.exec(slice)) !== null) {
    const paths = []
    const pre = /\['([^']+)'/g
    let pm
    while ((pm = pre.exec(m[2])) !== null) paths.push(pm[1])
    groups.push({ label: m[1], paths })
  }
  return groups
}
const srcNav = navGroupsFromSrc(src.layout)
const protoNav = navGroupsFromProto(proto)
const NAV_CANON = [
  { label: '工作台', paths: ['dashboard', 'service-tree', 'runs'] },
  { label: '平台管理', paths: ['admin/dashboard', 'admin/settings'] },
]
check('源码左栏为 2 组 5 项（D-14：管理域收拢进「平台管理」入口页）', () => {
  assert.deepEqual(srcNav, NAV_CANON, `源码分组=${JSON.stringify(srcNav)}`)
})
// 原型的 id 是 SPA 内部页面 key，与源码路由 path 分属两个命名空间；
// 这张映射表本身是契约的一部分（原型导航项 → 已落地路由），重命名任一端都要改这里。
const NAV_PROTO_TO_ROUTE = {
  dashboard: 'dashboard', catalog: 'service-tree', runs: 'runs',
  'admin-perm': 'admin/permissions', 'admin-approval': 'admin/permission-approvals',
  'admin-audit': 'admin/audit',
  'admin-auth': 'admin/auth',
  'admin-clusterperm': 'admin/cluster-permissions', 'admin-credentials': 'admin/credentials',
  'admin-dashboard': 'admin/dashboard', 'admin-settings': 'admin/settings',
}
check('左栏管理域条目的文案 / 图标与 ADMIN_SECTIONS 逐字一致（console#19）', () => {
  // MainLayout 的条目保持字面量形态（契约提取器的读取接口），所以不能派生；
  // 改了 section.ts 漏改菜单在这里变红，而不是等用户发现菜单名 ≠ 页头名。
  const itemRe = /path:\s*'(\/admin\/[^']+)',\s*label:\s*'([^']+)',\s*icon:\s*'([^']+)'/g
  const byPath = new Map(ADMIN_SECTIONS.map((d) => [d.path, d]))
  let seen = 0
  let m
  const at = src.layout.indexOf('const visibleGroups = computed')
  const slice = src.layout.slice(at, src.layout.indexOf('\n})', at))
  while ((m = itemRe.exec(slice)) !== null) {
    const def = byPath.get(m[1])
    if (!def) continue // /admin/dashboard 不在 ADMIN_SECTIONS（入口聚合页，无页头）
    seen++
    assert.equal(m[2], def.title, `${m[1]} 菜单名「${m[2]}」≠ section.ts「${def.title}」`)
    assert.equal(m[3], def.icon, `${m[1]} 图标「${m[3]}」≠ section.ts「${def.icon}」`)
  }
  // D-14 后左栏只剩「平台设置」一条 ADMIN_SECTIONS 条目（其余管理域从入口卡片进入），
  // 对账口径随之从「全部 8 条」收为「出现在左栏的那 1 条」——不是放宽，是分母变了。
  assert.equal(seen, 1, `左栏 ADMIN_SECTIONS 条目数 ${seen} ≠ 1（D-14 后仅 platform settings 留在左栏）`)
})
check('原型 NAV_GROUPS 对齐源码（经页面 key→路由映射）', () => {
  const normalized = protoNav.map((g) => ({
    label: g.label,
    paths: g.paths.map((k) => {
      assert.ok(NAV_PROTO_TO_ROUTE[k], `原型导航 key ${k} 无对应源码路由映射`)
      return NAV_PROTO_TO_ROUTE[k]
    }),
  }))
  assert.deepEqual(normalized, srcNav,
    `源码=${JSON.stringify(srcNav)} 原型归一化=${JSON.stringify(normalized)}`)
})
check('被收拢的管理域在平台管理台入口页可达', () => {
  // 入口卡片从 ADMIN_SECTIONS 派生（console#19）：可达 = 入口页接上了派生源，
  // 且表里有这些域。不再逐路径找字面量——字面量已不存在，找它会把派生当成缺失。
  const need = ['admin/auth', 'admin/credentials', 'admin/cluster-permissions',
    'admin/settings', 'admin/permission-approvals']
  for (const p of need) {
    assert.ok(ADMIN_SECTIONS.some((d) => d.path === `/${p}`), `ADMIN_SECTIONS 缺 ${p}`)
  }
  assert.ok(src.dashboard.includes('adminSectionDef('), '入口页未从 ADMIN_SECTIONS 派生')
})
check('旧分组标签已从源码与原型清除', () => {
  const retired = ['平台治理', '交付前置', '权限与审计', '接入与环境', '平台运维']
  for (const g of retired) {
    assert.ok(!src.layout.includes(`label: '${g}'`), `源码仍残留旧分组 label「${g}」`)
    assert.ok(!proto.includes(`label:'${g}'`), `原型仍残留旧分组 label「${g}」`)
  }
})

// ---- 契约 5：三方权威声明各自就位且不自相矛盾 ----
check('文档 §0 声明代码为事实源、原型非事实源', () => {
  assert.ok(docIndex.includes('已落地行为的事实源 = console 源码'), '§0 缺代码事实源声明')
  assert.ok(docIndex.includes('交互示意，非任何事实源'), '§0 缺原型非事实源声明')
})
check('原型头部声明权威层级', () => {
  assert.ok(proto.includes('权威层级（CONSOLE-UI-DESIGN §0）'), '原型缺权威层级声明')
})
check('原型无「两视图」等过期表述', () => {
  assert.ok(!proto.includes('运行中心两视图'), '原型仍写两视图')
})
// 条目数声明不再钉死某个数字：D-14 之前这里扫「恒 5」（守 5→7 扩栏），D-14 之后左栏
// 恰好又是 5 项，固定数字的禁令把正确现状判成了过期表述。改为对账：原型「条目数恒为 N」
// 的 N 必须等于源码 NAV_CANON 的真实项数，任何一侧改动而另一侧未跟上都变红。
check('原型左栏条目数声明与源码真源一致', () => {
  const navCount = NAV_CANON.reduce((n, g) => n + g.paths.length, 0)
  const declared = [...proto.matchAll(/条目数恒为\s*(\d+)/g)].map((m) => Number(m[1]))
  assert.ok(declared.length > 0, '原型缺少「条目数恒为 N」声明')
  for (const n of declared) {
    assert.equal(n, navCount, `原型声明左栏恒 ${n} 项 ≠ 源码 ${navCount} 项`)
  }
})

// ---- 契约 6：文档正文的三视图声明（ui-12 已落地）----
check('ui-12 记录审批视图已落地', () => {
  const ui12 = read(path.join(DOCS, 'features/ui-12-console-completion-design.md'))
  assert.ok(ui12.includes('第三视图「审批」'), 'ui-12 缺审批视图记录')
})

// ---- 契约 7（2026-12-17 重写；2026-12-25 补原型侧断言；2026-12-29 随 hub#117 改为退役守卫）：接入管理已退役 ----
// 目标（targets）是 runner 时代的产物：runner 部署在目标集群里，run 才需要先「选一个装了 runner 的目标」。
// runner 通道已退役（hub#38），环境成为唯一对接单元（组件 ↔ 环境一一对应，hub#117），接入管理页随之删除。
check('接入管理页已从源码删除（路由 / 入口卡片 / ADMIN_SECTIONS 均不再引用）', () => {
  assert.ok(!read(path.join(REPO, 'src/router/index.ts')).includes("path: 'admin/targets'"),
    '源码仍残留 admin/targets 路由')
  assert.ok(!ADMIN_SECTIONS.some((d) => d.path === '/admin/targets'), 'ADMIN_SECTIONS 仍残留 targets 条目')
  assert.ok(!src.dashboard.includes("'targets'"), '入口页仍残留 targets 卡片')
  // 全仓不再有 targetApi 调用：目标的唯一登记入口已删，任何残留都是死链。
  const srcFiles = execSync('git ls-files "src/**/*.vue" "src/**/*.ts"', { cwd: REPO, encoding: 'utf8' })
    .split('\n').filter(Boolean)
  for (const f of srcFiles) {
    assert.ok(!read(path.join(REPO, f)).includes('targetApi'), `源码仍残留 targetApi 调用：${f}`)
  }
})
check('原型不再渲染 Runner 页签 / agent-ops 台账 / agent 通道 option（docs#6 根因：此前契约只扫源码不扫原型）', () => {
  // 只匹配代码符号，不匹配自然语言（原型头部 :42 的「同步删除」声明合法含这些词）。
  // 精确片段而非子串：避免误伤同类前缀符号。
  const deadProto = [
    "tab==='runner'",            // 接入管理 Runner 页签
    'pageAgentOps',              // agent-ops 操作台账页
    'data-nav="agent-ops"',      // 台账入口
    'agentAccessBody',           // 环境接入 agent 分支
    'PLATFORM_RUNNER_VERSION',   // runner 升级期望态
    'protoHasNewerVersion',      // runner 版本比较
    /\bconst RUNNERS\b/,         // Runner 舰队 mock
    /openRunner(Inst|Upgrade|Detail)/, // runner 安装/升级/详情弹窗
    /data-act="runner-(inst|upgrade|detail)"/, // 动作分发
    /id="rt-mode"/,              // 注册表单接入通道下拉（agent option 宿主）
    /value="agent"/,             // agent option
    /mode:\s*'agent'/,           // mock 目标 agent 模式
    /access:\s*'agent'/,         // mock 环境 agent 通道
    /access\s*===\s*'agent'/,    // agent 分支谓词
    /\/targets\/:id\/(enroll-token|join-bundle|upgrade|install)/, // 已退役端点（路径形态；头部退役声明中的裸词不算）
  ]
  for (const dead of deadProto) {
    const hit = typeof dead === 'string' ? proto.includes(dead) : dead.test(proto)
    assert.ok(!hit, `原型仍残留 agent/runner 符号 ${String(dead)}`)
  }
})

// ---- 契约 10：服务树顶层 = 服务群（service-group.md §0 / §6.3，源码 / 原型三方一致）----
// 组织 = 权限隔离边界，服务群 = 服务树的根（资源，经 orgId 归属组织）。
// 原型只匹配代码符号，不匹配头部第 18) 条变更说明里的自然语言。
check('服务树顶层是服务群：原型 TREE 根为 service_group 且带 org，不再有 type:\'org\'', () => {
  const treeBlock = proto.slice(proto.indexOf('const TREE ='), proto.indexOf('const RUNS ='))
  assert.ok(treeBlock.length > 0, '原型缺 TREE 数据块')
  assert.ok(!/type:\s*'org'/.test(treeBlock), '原型 TREE 根仍是 org——服务树顶层应为服务群')
  assert.ok(/type:\s*'service_group'/.test(treeBlock), '原型 TREE 根应为 service_group')
  assert.ok(/\borg:\s*'/.test(treeBlock), '服务群节点应带 org（所属组织）字段')
  assert.ok(!/type:\s*'org'/.test(proto), '原型正文仍残留 type:\'org\'（含 showAddNodeDialog 默认类型等代码点）')
  // 入口与弹窗：创建服务群 + 所属组织下拉 + 两级管理员表。
  assert.ok(proto.includes('＋ 创建服务群'), '原型服务树页应提供「＋ 创建服务群」入口')
  assert.ok(!/>＋ 新建 Org</.test(proto), '原型不应再渲染「＋ 新建 Org」按钮')
  assert.ok(proto.includes('id="ao-org"'), '创建服务群弹窗应有「所属组织」下拉')
  assert.ok(proto.includes('＋ 添加管理员'), '原型 detail 卡应有「＋ 添加管理员」入口')
  assert.ok(/function serviceAdminsHtml\(/.test(proto), '原型应有服务群 / 服务管理员表渲染函数')
})

// ---- 契约 10b：源码侧同一口径（ServiceTreeView 根 = 服务群，无 service-trees 端点残留）----
check('源码服务树页以服务群为根，且全仓无 service_trees / serviceTreeId 残留', () => {
  const srcFiles = execSync('git ls-files "src/**/*.vue" "src/**/*.ts"', { cwd: REPO, encoding: 'utf8' })
    .split('\n').filter(Boolean)
  for (const f of srcFiles) {
    const text = read(path.join(REPO, f))
    assert.ok(!text.includes('serviceTreeId'), `源码仍残留 serviceTreeId：${f}`)
    assert.ok(!text.includes('getServiceTree'), `源码仍残留 getServiceTree：${f}`)
    assert.ok(!/\/service-trees\//.test(text), `源码仍残留 /service-trees/ 端点：${f}`)
  }
  const view = read(path.join(REPO, 'src/views/ServiceTreeView.vue'))
  assert.ok(view.includes("kind: 'group'") && view.includes('serviceGroupApi.list()'), 'ServiceTreeView 根节点应来自服务群列表')
  assert.ok(!/kind:\s*'org'/.test(view), 'ServiceTreeView 不应再有 org 节点类型')
})

// ---- 契约 9：用户与权限页 5 Tab（源码 / 原型 / 设计文档三方一致）----
check('用户与权限页 5 Tab 三方口径一致', () => {
  const s = src.adminPermissions
  for (const label of ['用户', '用户组', '组织管理', '角色绑定', '角色管理']) {
    assert.ok(s.includes(`label: '${label}'`), `源码缺 Tab ${label}`)
  }
  assert.ok(!s.includes("'auth'"), '认证设置是左栏独立页，不应再作为权限页 Tab')
  assert.ok(
    proto.includes("const tabs = [['users','用户',KC_USERS.length],['groups','用户组',KC_GROUPS.length],['orgs','组织管理',ORGS.length],['bindings','角色绑定',PLATFORM_BINDINGS.length],['roles','角色管理',PLATFORM_ROLES.length]]"),
    '原型权限页 Tab 数/顺序与源码不一致',
  )
  const ui05 = read(path.join(DOCS, 'features/ui-05-page-layouts.md'))
  assert.ok(ui05.includes('5 个 Tab：用户 / 用户组 / 组织管理 / 角色绑定 / 角色管理'), '设计文档 §7.16 缺 5 Tab 契约')
})

// ---- 契约 8：生成链（源码 → JSON → 原型块 / 文档表格）全链一致 ----
// 生成块由 contract:sync 写入；漂移即 FAIL，防止有人手改生成区绕过比对。
const gen = checkContract()
check('契约生成链全链一致（源码 → JSON → 原型块 / 文档表格）', () => {
  assert.deepEqual(gen.problems, [], gen.problems.join('; '))
})

console.log('prototype contract smoke (事实源 = console 源码)')
console.log(failures.length ? failures.join('\n') :
  `  ✓ ${pass} 项三方契约一致（视图 ${srcViews.join('/')} · Tab ${srcTabs.length} 个）`)
if (failures.length) {
  console.log(`\nFAIL: ${failures.length} 项漂移。修复方向：以源码为准，补齐落后方（源码→文档→原型）。`)
  process.exitCode = 1
}
