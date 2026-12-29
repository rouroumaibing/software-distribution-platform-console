// 布局壳（MainLayout）状态轴契约冒烟。
// 跑法：pnpm test:layout-shell（或 node scripts/layout-shell-smoke.mjs）。
//
// 背景：布局缺陷曾经系统性漏检——门禁全部证据都在「桌面默认视口 × 全新挂载 ×
// 默认交互序列」这一种状态组合下采集，而布局壳的行为恰恰分布在从未被采样
// 的状态轴上（视口宽度 / 交互序列 / 数据新鲜度）。本脚本按轴登记源码级
// 不变量（与 theme-and-search-smoke.mjs 同一手法：静态断言，DOM 行为由
// e2e 层覆盖），防止这些轴上的回归再次无人认领。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const layout = readFileSync(path.join(REPO, 'src/layout/MainLayout.vue'), 'utf8')
const tokens = readFileSync(path.join(REPO, 'src/styles/tokens.css'), 'utf8')
const router = readFileSync(path.join(REPO, 'src/router/index.ts'), 'utf8')
const adminDashboard = readFileSync(path.join(REPO, 'src/views/AdminDashboardView.vue'), 'utf8')

let pass = 0
const cases = []
function check(name, fn) {
  try {
    fn()
    cases.push(`  ✓ ${name}`)
    pass++
  } catch (e) {
    cases.push(`  ✗ ${name}\n    ${e.message}`)
    process.exitCode = 1
  }
}

// ---- 轴 1：视口宽度（窄屏不得破版）----
check('布局壳自身带窄屏 media query（≤768px 收紧顶栏/内容区）', () => {
  assert.ok(layout.includes('@media (max-width: 768px)'), 'MainLayout 缺少窄屏断点')
  assert.ok(layout.includes('.topbar { padding: 0 var(--sp-4)'), '窄屏断点应收紧顶栏内边距')
})
check('rail 具备 matchMedia 窄屏自动折叠', () => {
  assert.ok(layout.includes("matchMedia('(max-width: 1024px)')"), '缺少 rail 折叠断点监听')
  assert.ok(layout.includes('applyNarrowCollapse'), '缺少断点驱动函数')
})
check('折叠状态持久化', () => {
  assert.ok(layout.includes('sdp.rail.collapsed'), '缺少 localStorage 键')
  assert.ok(layout.includes('toggleCollapsed'), '折叠点击应走持久化路径')
})

// ---- 轴 2：交互序列（浮层可被点外/Esc 关闭）----
check('浮层点外关闭：面板容器挂 ref 且文档级 pointerdown 判定 contains', () => {
  assert.ok(layout.includes('ref="notifRoot"'), '通知面板缺 ref')
  assert.ok(layout.includes('ref="profileRoot"'), '个人中心缺 ref')
  assert.ok(layout.includes("addEventListener('pointerdown', onDocPointerDown)"), '缺文档级 pointerdown')
  assert.ok(layout.includes('.contains(t)'), '关闭判定须基于 contains')
})
check('浮层键盘逃逸：Esc 统一收起', () => {
  assert.ok(layout.includes("e.key === 'Escape'"), '缺 Esc 处理')
})
check('浮层按钮带 ARIA 状态', () => {
  const ariaCount = (layout.match(/aria-haspopup="true"/g) ?? []).length
  assert.equal(ariaCount, 2, `notif/profile 两个触发按钮都须有 aria-haspopup，实际 ${ariaCount}`)
  assert.ok(layout.includes(':aria-expanded="notifOpen"'), '通知按钮缺 aria-expanded')
  assert.ok(layout.includes(':aria-expanded="profileOpen"'), '个人中心按钮缺 aria-expanded')
})

// ---- 轴 3：数据新鲜度（角标不长期停留旧值）----
// D-14 后待审批角标从左栏搬到「平台管理」入口页卡片（AdminDashboardView）；
// 行为约束不变——必须在 30s 周期里刷新，不能只在挂载时拉一次。
check('待审批角标 30s 周期刷新', () => {
  assert.match(
    adminDashboard,
    /setInterval\(\(\) => void loadPermApprovalCount\(\), 30_000\)/,
    '入口页角标必须随 30s 周期刷新，否则审批后角标停在旧值',
  )
})
check('待审批角标卸载时清理定时器', () => {
  assert.match(adminDashboard, /onBeforeUnmount\([\s\S]*clearInterval\(approvalTimer\)/, '定时器必须在卸载时清理')
})

// ---- 轴 4：语义令牌（待办角标不复用失败色）----
check('待办角标走独立令牌 --todo-badge-bg', () => {
  assert.ok(tokens.includes('--todo-badge-bg'), 'tokens.css 缺少待办角标令牌')
  assert.ok(!/\.nav-badge\s*\{[^}]*--failed-fg/.test(layout), '导航角标不得用失败色')
  assert.ok(!/\.notif-btn \.badge\s*\{[^}]*--failed-fg/.test(layout), '通知角标不得用失败色')
  // D-14 后权限审批角标在入口页卡片上：必须实际用 todo 令牌，不得用失败色。
  assert.match(adminDashboard, /\.badge\s*\{[^}]*var\(--todo-badge-bg\)/, '入口页审批角标须用 --todo-badge-bg')
  assert.ok(!/\.badge\s*\{[^}]*--failed-fg/.test(adminDashboard), '入口页审批角标不得用失败色')
})

// ---- 轴 5：路由表秩序（具体路由在 catch-all 之前）----
check('catch-all 是 children 最后一条具体路由', () => {
  const catchAllIdx = router.indexOf("path: ':pathMatch(.*)*'")
  const specificIdx = router.indexOf("path: 'admin/clusters'")
  assert.ok(catchAllIdx > -1 && specificIdx > -1, '两条路由都必须存在')
  assert.ok(specificIdx < catchAllIdx, '具体路由必须排在 catch-all 之前（防脆弱顺序）')
})

console.log('layout-shell smoke（布局壳状态轴）:')
console.log(cases.join('\n'))
console.log(`\n${pass}/${cases.length} passed${process.exitCode ? '（存在失败）' : ''}`)
