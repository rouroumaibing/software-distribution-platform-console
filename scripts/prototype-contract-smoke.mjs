// 三方契约一致性关卡：代码（事实源）↔ 原型（示意）↔ 设计文档（规格）。
// 跑法：pnpm test:prototype-contract（或 node scripts/prototype-contract-smoke.mjs）
//
// 背景：文档 §0 曾同时宣称「本文是唯一事实源」与「原型为早期交互参考」，
// 原型顶部自称「结构契约核对」，三份产物都能宣称权威却无机器校验——
// 结果 view key（approve/approvals）、视图数（两/三）、Tab 枚举各自漂移。
// 本脚本把「谁是事实源」落成代码：源码常量是唯一基准，另两方须逐字对齐；
// 差异即 FAIL，不允许「人工核对」这种无强制力的关卡。
//
// 范围：页面集合 / 运行中心视图 key / 组件 Tab key / 权威声明存在性。
// 菜单布局属已拍板的设计决策，不在本契约内（原型方案 A vs 代码旧分组是已知待同步项）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DOCS = path.resolve(REPO, '../software-distribution-platform-docs/console')
const read = (p) => readFileSync(p, 'utf8')

const src = {
  router: read(path.join(REPO, 'src/router/index.ts')),
  views: read(path.join(REPO, 'src/constants/runCenter.ts')),
  tabs: read(path.join(REPO, 'src/views/ComponentDetailView.vue')),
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
  'dashboard', 'service-tree', 'runs', 'org/dashboard', 'admin/dashboard',
  'admin/permissions', 'admin/permission-approvals', 'admin/targets',
  'admin/credentials', 'admin/audit', 'admin/settings', 'admin/upgrade-approvals',
  'admin/auth', 'admin/cluster-permissions',
]
check('源码主路由在原型 PAGES 均有对应页', () => {
  for (const r of MAIN_ROUTES) {
    assert.ok(src.router.includes(`'${r}'`) || src.router.includes(`path: '${r}'`),
      `源码缺路由 ${r}`)
  }
  const pageBlock = proto.slice(proto.indexOf('const PAGES ='), proto.indexOf('const PAGES =') + 900)
  const protoPageKeys = ['dashboard', 'catalog', 'runs', 'admin-perm', 'admin-approval',
    'admin-audit', 'admin-auth', 'admin-settings', 'admin-upgrade', 'admin-credentials',
    'admin-clusterperm', 'admin-dashboard', 'org-dashboard', 'agent-ops']
  for (const k of protoPageKeys) {
    assert.ok(pageBlock.includes(`'${k}'`) || pageBlock.includes(`${k}:`),
      `原型 PAGES 缺 ${k}`)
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
check('原型无「两视图」「恒 5 项」等过期表述', () => {
  assert.ok(!proto.includes('运行中心两视图'), '原型仍写两视图')
  assert.ok(!proto.includes('左栏条目数恒为 5'), '原型仍写恒 5 项')
})

// ---- 契约 6：文档正文的三视图声明（ui-12 已落地）----
check('ui-12 记录审批视图已落地', () => {
  const ui12 = read(path.join(DOCS, 'features/ui-12-console-completion-design.md'))
  assert.ok(ui12.includes('第三视图「审批」'), 'ui-12 缺审批视图记录')
})

console.log('prototype contract smoke (事实源 = console 源码)')
console.log(failures.length ? failures.join('\n') :
  `  ✓ ${pass} 项三方契约一致（视图 ${srcViews.join('/')} · Tab ${srcTabs.length} 个）`)
if (failures.length) {
  console.log(`\nFAIL: ${failures.length} 项漂移。修复方向：以源码为准，补齐落后方（源码→文档→原型）。`)
  process.exitCode = 1
}
