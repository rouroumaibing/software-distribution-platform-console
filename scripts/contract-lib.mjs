// 三方契约的共享读取层：console 源码是唯一事实源，契约 JSON / 原型生成块 / 设计文档表格都由此派生。
// 本模块只做提取与渲染，不写文件；由 contract-sync.mjs 与 prototype-contract-smoke.mjs 共用。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// CI 可覆盖：多仓检出时 docs 仓挂在 workspace 下的自定义目录。
export const DOCS = path.resolve(
  process.env.SDP_DOCS_CONSOLE || path.join(REPO, '..', 'software-distribution-platform-docs', 'console'),
)
export const CONTRACT_PATH = path.join(REPO, 'contract', 'console-contract.json')
export const PROTO_PATH = path.join(DOCS, 'CONSOLE-UI-prototype.html')
export const DESIGN_PATH = path.join(DOCS, 'CONSOLE-UI-DESIGN.md')

export const read = (p) => readFileSync(p, 'utf8')

// 原型导航 id 与源码路由 path 分属两个命名空间；这张映射表是契约的一部分，
// 重命名任一端都要改这里，再跑 contract:sync 重新生成原型块。
export const NAV_ROUTE_TO_PROTO = {
  dashboard: 'dashboard',
  'service-tree': 'catalog',
  runs: 'runs',
  'admin/permissions': 'admin-perm',
  'admin/permission-approvals': 'admin-approval',
  'admin/upgrade-approvals': 'admin-upgrade',
  'admin/auth': 'admin-auth',
  'admin/audit': 'admin-audit',
  'admin/targets': 'admin-target',
  'admin/cluster-permissions': 'admin-clusterperm',
  'admin/credentials': 'admin-credentials',
  'admin/dashboard': 'admin-dashboard',
  'admin/settings': 'admin-settings',
}
export const NAV_PROTO_TO_ROUTE = Object.fromEntries(
  Object.entries(NAV_ROUTE_TO_PROTO).map(([route, key]) => [key, route]),
)

function arraySlice(text, startMark) {
  const at = text.indexOf(startMark)
  assert.ok(at >= 0, `找不到基准锚点 ${startMark}`)
  const eq = text.indexOf('=', at)
  const arrayStart = text.indexOf('[', eq)
  let depth = 0
  for (let i = arrayStart; i < text.length; i++) {
    if (text[i] === '[') depth++
    else if (text[i] === ']' && --depth === 0) return text.slice(arrayStart, i)
  }
  throw new Error(`数组未闭合：${startMark}`)
}

/** 从 console 源码提取机械枚举；任何解析失败都抛出，不返回半份契约。 */
export function extractContract() {
  const viewsText = read(path.join(REPO, 'src/constants/runCenter.ts'))
  const tabsText = read(path.join(REPO, 'src/views/ComponentDetailView.vue'))
  const layoutText = read(path.join(REPO, 'src/layout/MainLayout.vue'))

  const runViews = []
  const viewRe = /key:\s*'([^']+)',\s*label:\s*'([^']+)'/g
  const viewsSlice = arraySlice(viewsText, 'export const RUN_VIEWS')
  let m
  while ((m = viewRe.exec(viewsSlice)) !== null) runViews.push({ key: m[1], label: m[2] })

  const tabs = []
  const tabRe = /\{\s*path:\s*'([^']+)',\s*label:\s*'([^']+)'(?:,\s*action:\s*'([^']+)')?\s*\}/g
  const tabsSlice = arraySlice(tabsText, 'const allTabs = [')
  while ((m = tabRe.exec(tabsSlice)) !== null) {
    const tab = { path: m[1], label: m[2] }
    if (m[3]) tab.action = m[3]
    tabs.push(tab)
  }

  const navGroups = []
  const groupsAt = layoutText.indexOf('const visibleGroups = computed')
  assert.ok(groupsAt >= 0, '源码找不到 visibleGroups')
  const groupsSlice = layoutText.slice(groupsAt, layoutText.indexOf('\n})', groupsAt))
  const groupRe = /label:\s*'([^']+)',\s*items:\s*\[([\s\S]*?)\]\s*,?\s*\}/g
  while ((m = groupRe.exec(groupsSlice)) !== null) {
    const items = []
    const itemRe = /path:\s*'([^']+)',\s*label:\s*'([^']+)',\s*icon:\s*'([^']+)'/g
    let im
    while ((im = itemRe.exec(m[2])) !== null) {
      items.push({ route: im[1].replace(/^\//, ''), label: im[2], icon: im[3] })
    }
    navGroups.push({ label: m[1], items })
  }

  assert.ok(runViews.length && tabs.length && navGroups.length, '契约提取为空')
  for (const g of navGroups) {
    for (const it of g.items) {
      assert.ok(NAV_ROUTE_TO_PROTO[it.route], `路由 ${it.route} 缺原型导航 key 映射`)
    }
  }
  return { runViews, tabs, navGroups }
}

function renderRunViews(contract) {
  const body = contract.runViews.map((v) => `['${v.key}','${v.label}']`).join(',')
  return `const RUN_VIEWS = [${body}];\n`
}

function renderTabs(contract) {
  const body = contract.tabs
    .map((t) => (t.action
      ? `['${t.path}','${t.label}','${t.action}']`
      : `['${t.path}','${t.label}']`))
    .join(',')
  return `  const allTabs = [${body}];\n`
}

function renderNavGroups(contract) {
  const lines = ['const NAV_GROUPS = [']
  for (const g of contract.navGroups) {
    lines.push(`  {label:'${g.label}', items:[`)
    for (const it of g.items) {
      lines.push(`    ['${NAV_ROUTE_TO_PROTO[it.route]}','${it.label}','${it.icon}'],`)
    }
    lines.push('  ]},')
  }
  lines.push('];')
  return lines.join('\n') + '\n'
}

function renderDocTable(contract) {
  const views = contract.runViews.map((x) => `\`${x.key}\``).join(' / ')
  const tabs = contract.tabs.map((x) => `\`${x.path}\``).join(' / ')
  const groups = contract.navGroups
    .map((g) => `${g.label}（${g.items.map((i) => `\`${i.route}\``).join(' / ')}）`)
    .join(' · ')
  return [
    '| 契约对象 | 事实源（唯一） | 当前值 |',
    '| --- | --- | --- |',
    `| 运行中心视图 key | \`src/constants/runCenter.ts:RUN_VIEWS\` | ${views} |`,
    `| 组件详情 Tab key | \`src/views/ComponentDetailView.vue:allTabs\` | ${tabs} |`,
    `| 左栏导航分组 | \`src/layout/MainLayout.vue:visibleGroups\` | ${groups} |`,
  ].join('\n') + '\n'
}

const BLOCKS = [
  { name: 'run_views', style: 'js', file: PROTO_PATH, render: renderRunViews },
  { name: 'component_tabs', style: 'js', file: PROTO_PATH, render: renderTabs },
  { name: 'nav_groups', style: 'js', file: PROTO_PATH, render: renderNavGroups },
  { name: 'contract_table', style: 'md', file: DESIGN_PATH, render: renderDocTable },
]

function markers(style, name) {
  return style === 'js'
    ? { begin: `// @sdp-contract BEGIN:${name}`, end: `// @sdp-contract END:${name}` }
    : { begin: `<!-- @sdp-contract BEGIN:${name}`, end: `<!-- @sdp-contract END:${name} -->` }
}

export function contractJson(contract) {
  return JSON.stringify(contract, null, 2) + '\n'
}

/** 以当前文件为底，只替换生成块内部；块外的人工内容保持原样。 */
export function applyBlocks(contract) {
  const outputs = new Map()
  for (const b of BLOCKS) {
    const original = outputs.get(b.file) ?? read(b.file)
    const { begin, end } = markers(b.style, b.name)
    const beginAt = original.indexOf(begin)
    assert.ok(beginAt >= 0, `${b.file} 缺生成块标记 ${begin}`)
    const bodyAt = original.indexOf('\n', beginAt) + 1
    const endAt = original.indexOf(end, bodyAt)
    assert.ok(endAt >= 0, `${b.file} 缺生成块结束标记 ${end}`)
    outputs.set(b.file, original.slice(0, bodyAt) + b.render(contract) + original.slice(endAt))
  }
  return outputs
}

/** 逐层核对：源码 → JSON → 原型块 / 文档表格。返回全部漂移，不提前退出。 */
export function checkContract() {
  const contract = extractContract()
  const problems = []
  let actualJson = ''
  try { actualJson = read(CONTRACT_PATH) } catch { problems.push('contract/console-contract.json 缺失') }
  if (actualJson && actualJson !== contractJson(contract)) {
    problems.push('contract/console-contract.json 与源码提取结果不一致')
  }
  for (const [file, expected] of applyBlocks(contract)) {
    let actual = ''
    try { actual = read(file) } catch { problems.push(`${path.basename(file)} 缺失`) }
    if (actual && actual !== expected) {
      problems.push(`${path.basename(file)} 生成块与契约不一致（运行 pnpm contract:sync）`)
    }
  }
  return { contract, problems }
}
