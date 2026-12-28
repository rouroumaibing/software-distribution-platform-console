// 运行中心两视图 URL 契约冒烟（附 B B.6 硬约束 ①③ / B.7 gate）。
// 跑法：pnpm test:runcenter（或直接 node scripts/runcenter-url-smoke.mjs）。
// 直接 import 源码 src/constants/runCenter.ts（Node ≥22.18 原生类型剥离）——
// 测的是出厂代码本身，不是复制品。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  canonicalRunQuery,
  runQueryParams,
  sameQuery,
  runViewLabel,
  RUN_VIEWS,
  RUN_TIME_RANGES,
  timeToCreatedAfter,
  getRunView,
  isRunViewKey,
  isValidRunFilter,
} from '../src/constants/runCenter.ts'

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

// ---- ① 缺省归一化：地址栏只有一种形态 ----
check('裸 /runs → ?view=runs', () => {
  const q = canonicalRunQuery({})
  assert.deepEqual(q, { view: 'runs', phase: '', time: '', componentId: '', triggeredBy: '', page: 1 })
  assert.deepEqual(runQueryParams(q), { view: 'runs' })
})

check('?view=bogus → 回落 runs', () => {
  const q = canonicalRunQuery({ view: 'bogus' })
  assert.equal(q.view, 'runs')
  assert.equal(runViewLabel(q.view), '运行')
})

check('?view=pipelines（已删视图）→ 回落 runs，且不残留 kind 筛选', () => {
  const q = canonicalRunQuery({ view: 'pipelines', phase: 'build' })
  assert.deepEqual(q, { view: 'runs', phase: '', time: '', componentId: '', triggeredBy: '', page: 1 })
  assert.deepEqual(runQueryParams(q), { view: 'runs' })
})

check('深链完整形态原样保留（运行视图）', () => {
  const q = canonicalRunQuery({ view: 'runs', phase: 'Failed', time: '24h', page: '2' })
  assert.deepEqual(q, { view: 'runs', phase: 'Failed', time: '24h', componentId: '', triggeredBy: '', page: 2 })
  assert.deepEqual(runQueryParams(q), { view: 'runs', phase: 'Failed', time: '24h', page: '2' })
})

check('发布视图深链：state 保留，/releases 不支持的筛选丢弃', () => {
  const q = canonicalRunQuery({ view: 'releases', phase: 'paused', time: '24h', componentId: 'x', triggeredBy: 'alice', page: '2' })
  assert.deepEqual(q, { view: 'releases', phase: 'paused', time: '', componentId: '', triggeredBy: '', page: 2 })
  assert.deepEqual(runQueryParams(q), { view: 'releases', phase: 'paused', page: '2' })
})

check('componentId / triggeredBy 深链保留、缺省不写进地址栏', () => {
  const q = canonicalRunQuery({ view: 'runs', componentId: 'abc-uuid', triggeredBy: 'alice' })
  assert.equal(q.componentId, 'abc-uuid')
  assert.equal(q.triggeredBy, 'alice')
  assert.deepEqual(runQueryParams(q), { view: 'runs', componentId: 'abc-uuid', triggeredBy: 'alice' })
  assert.deepEqual(runQueryParams(canonicalRunQuery({ view: 'runs' })), { view: 'runs' })
})

check('视图/筛选混搭被丢弃（?view=releases&phase=Failed 之外的 kind 值）', () => {
  const q = canonicalRunQuery({ view: 'releases', phase: 'build' })
  assert.deepEqual(runQueryParams(q), { view: 'releases' })
})

check('视图内合法筛选保留（?view=releases&phase=paused）', () => {
  const q = canonicalRunQuery({ view: 'releases', phase: 'paused' })
  assert.deepEqual(runQueryParams(q), { view: 'releases', phase: 'paused' })
})

check('非法 page（0 / abc / 1.7）回落到 1 或取整', () => {
  assert.equal(canonicalRunQuery({ page: '0' }).page, 1)
  assert.equal(canonicalRunQuery({ page: 'abc' }).page, 1)
  assert.equal(canonicalRunQuery({ page: '1.7' }).page, 1)
  assert.equal(canonicalRunQuery({ page: '3' }).page, 3)
  assert.equal('page' in runQueryParams(canonicalRunQuery({ page: '1' })), false)
})

check('归一化幂等（replace 不会自我循环）', () => {
  const inputs = [
    {},
    { view: 'bogus' },
    { view: 'pipelines', phase: 'build' },
    { view: 'releases' },
    { view: 'releases', phase: 'Running', page: '2' },
    { view: 'releases', phase: 'paused' },
    { page: '0' },
    { view: 'runs', phase: '', page: '1' },
  ]
  for (const input of inputs) {
    const once = canonicalRunQuery(input)
    const twice = canonicalRunQuery(runQueryParams(once))
    assert.deepEqual(twice, once, `not idempotent for ${JSON.stringify(input)}`)
    // 第二次的参数序列化也必须完全相同（否则 watch 会在两个形态间抖动）
    assert.ok(sameQuery(runQueryParams(once), runQueryParams(twice)))
  }
})

check('?phase=paused 在发布视图被接受、在运行视图被丢弃', () => {
  assert.equal(canonicalRunQuery({ view: 'releases', phase: 'paused' }).phase, 'paused')
  assert.equal(canonicalRunQuery({ view: 'runs', phase: 'paused' }).phase, '')
})

// ---- ⑥ 时间范围（§7.13 ⑤）：?time= 下推 hub createdAfter ----
check('time 合法 key 保留，非法 key 丢弃', () => {
  assert.equal(canonicalRunQuery({ time: '1h' }).time, '1h')
  assert.equal(canonicalRunQuery({ time: '24h' }).time, '24h')
  assert.equal(canonicalRunQuery({ time: '7d' }).time, '7d')
  assert.equal(canonicalRunQuery({ time: 'bogus' }).time, '', '未知 time 必须丢掉，不能透传给 hub')
  assert.equal(canonicalRunQuery({ time: '30m' }).time, '', '不在 RUN_TIME_RANGES 里的粒度不收')
})

check('默认形态不把 time 写进地址栏', () => {
  const q = canonicalRunQuery({ view: 'runs', time: '' })
  assert.deepEqual(runQueryParams(q), { view: 'runs' })
  assert.deepEqual(runQueryParams(canonicalRunQuery({ view: 'runs', time: '1h' })), { view: 'runs', time: '1h' })
})

check('timeToCreatedAfter：key → ISO 时间戳，偏差在秒级', () => {
  const now = new Date('2026-10-08T12:00:00Z')
  assert.equal(timeToCreatedAfter('1h', now), '2026-10-08T11:00:00.000Z')
  assert.equal(timeToCreatedAfter('24h', now), '2026-10-07T12:00:00.000Z')
  assert.equal(timeToCreatedAfter('7d', now), '2026-10-01T12:00:00.000Z')
  assert.equal(timeToCreatedAfter('', now), undefined, '全部时间 = 不过滤')
  assert.equal(timeToCreatedAfter('bogus', now), undefined)
})

check('RUN_TIME_RANGES：首个是「全部」，key 唯一', () => {
  assert.equal(RUN_TIME_RANGES[0].value, '')
  assert.equal(RUN_TIME_RANGES[0].label, '全部时间')
  const vals = RUN_TIME_RANGES.map((t) => t.value)
  assert.equal(new Set(vals).size, vals.length, 'time key 重复')
  assert.deepEqual(vals, ['', '1h', '24h', '7d'])
})

check('time 参与归一化幂等', () => {
  const input = { view: 'runs', phase: 'Failed', time: '7d', page: '2' }
  const once = canonicalRunQuery(input)
  const twice = canonicalRunQuery(runQueryParams(once))
  assert.deepEqual(twice, once)
  assert.ok(sameQuery(runQueryParams(once), runQueryParams(twice)))
})

// ---- ② 面包屑同源 ----
check('面包屑第二段来自 RUN_VIEWS', () => {
  assert.equal(runViewLabel('runs'), '运行')
  assert.equal(runViewLabel('releases'), '发布')
  assert.equal(runViewLabel('pipelines'), '运行', '已删视图应视为未知 key')
  assert.equal(runViewLabel(undefined), '运行')
})

// ---- 视图定义不变量 ----
check('恰好 3 个视图（运行 / 发布 / 审批），顺序与命名固定（§5.1 审批中心第三视图）', () => {
  assert.deepEqual(
    RUN_VIEWS.map((v) => v.key),
    ['runs', 'releases', 'approvals'],
  )
  assert.deepEqual(
    RUN_VIEWS.map((v) => v.label),
    ['运行', '发布', '审批'],
  )
})

check('每个视图筛选项首个是「全部」且 value 唯一', () => {
  for (const v of RUN_VIEWS) {
    assert.equal(v.filters[0].value, '')
    assert.equal(v.filters[0].label, '全部')
    const vals = v.filters.map((f) => f.value)
    assert.equal(new Set(vals).size, vals.length, `${v.key} 有重复筛选项`)
    assert.equal(new Set(v.filters.map((f) => f.label)).size, vals.length, `${v.key} 标签重复`)
  }
})

check('筛选值只落在各视图真实枚举内（run phase / release state）', () => {
  const PHASES = ['Pending', 'Running', 'WaitingApproval', 'Succeeded', 'Failed', 'Cancelled']
  const RELEASE_STATES = ['running', 'paused', 'succeeded']
  assert.deepEqual(getRunView('runs').filters.map((f) => f.value), ['', 'Running', 'Failed', 'WaitingApproval'])
  assert.deepEqual(getRunView('releases').filters.map((f) => f.value), ['', 'running', 'paused', 'succeeded'])
  for (const f of getRunView('runs').filters) {
    if (f.value !== '') assert.ok(PHASES.includes(f.value), `runs.${f.value} 不在 run phase 枚举内`)
  }
  for (const f of getRunView('releases').filters) {
    if (f.value !== '') assert.ok(RELEASE_STATES.includes(f.value), `releases.${f.value} 不在 release state 枚举内`)
  }
})

check('「已暂停」是发布视图一等筛选（hub /releases?state=paused 已落地）', () => {
  assert.equal(isValidRunFilter('releases', 'paused'), true)
  assert.equal(isValidRunFilter('releases', 'Paused'), false, 'hub 语义键是小写，不接受大小写变体')
  assert.equal(isValidRunFilter('runs', 'paused'), false, 'paused 不得混入运行视图')
})

check('isRunViewKey 只认真实 key', () => {
  assert.equal(isRunViewKey('runs'), true)
  assert.equal(isRunViewKey('releases'), true)
  assert.equal(isRunViewKey('pipelines'), false, '已删视图不得再被认作合法 key')
  assert.equal(isRunViewKey('nope'), false)
  assert.equal(isRunViewKey(['runs']), false)
  assert.equal(isRunViewKey(undefined), false)
})

// ---- ⑤ 旧链迁移：/releases 落到发布视图；/pipelines 落到资源浏览页 ----
// 静态断言（router/index.ts 用 createWebHistory，装载需要 DOM，node 里跑不起来）：
// 保证「点发布旧链看到运行列表」这个静默语义漂移不会回归，也保证已删的流水线视图
// 不会借 redirect 复活。
check('旧 flat 路由 redirect 指向正确目标（静态断言）', () => {
  const src = readFileSync(new URL('../src/router/index.ts', import.meta.url), 'utf8').replace(/\s+/g, ' ')
  assert.ok(
    src.includes("{ path: 'releases', redirect: { path: '/runs', query: { view: 'releases' } } }"),
    "/releases 未 redirect 到 /runs?view=releases",
  )
  assert.ok(
    src.includes("{ path: 'pipelines', redirect: '/service-tree' }"),
    "/pipelines 应 redirect 到 /service-tree（流水线视图已删，不能再落到某个视图/运行列表）",
  )
  assert.ok(
    !src.includes("view: 'pipelines'"),
    "router 里仍残留已删视图 view: 'pipelines'",
  )
})

// ---- ⑥ 「待我审批」身份下推（N-2 收口，plans/ASSIGNEE-ME-PENDING-APPROVAL-2026-12-09.md §4.2）----
// URL 契约不变（assignee 不进 URL，身份由登录态解析）；下推逻辑用静态断言固化，防回退成
// "所有人的 WaitingApproval"。
check('待我审批筛选的 URL 契约不变（phase=WaitingApproval 深链保留）', () => {
  const q = canonicalRunQuery({ view: 'runs', phase: 'WaitingApproval' })
  assert.deepEqual(runQueryParams(q), { view: 'runs', phase: 'WaitingApproval' })
  assert.ok(!('assignee' in runQueryParams(q)), 'assignee 由登录态解析，不得进 URL')
})

check('WaitingApproval 时自动下推 assignee=me（静态断言）', () => {
  const shell = readFileSync(new URL('../src/views/RunCenterShell.vue', import.meta.url), 'utf8').replace(/\s+/g, ' ')
  assert.ok(
    shell.includes("assignee: (phase.value === 'WaitingApproval' ? 'me' : undefined)"),
    'RunCenterShell 未下推 assignee=me —— 待我审批会退化成所有人的 WaitingApproval',
  )
  const api = readFileSync(new URL('../src/api/run.ts', import.meta.url), 'utf8').replace(/\s+/g, ' ')
  assert.ok(api.includes("assignee?: 'me'"), 'runApi.listAll 缺 assignee 参数')
})

// ---- ⑦ Dashboard 待办三卡（ui-04 §79 / 原型 todoCard / 设计 §4.3）----
// 数量取真实 total、深链指向真实生效的筛选 —— 防止"点了跳过去但筛选没生效"。
check('Dashboard 三卡数据源与深链契约（静态断言）', () => {
  const dash = readFileSync(new URL('../src/views/DashboardView.vue', import.meta.url), 'utf8').replace(/\s+/g, ' ')
  assert.ok(
    dash.includes("runApi.listAll({ page: 1, pageSize: 1, phase: 'WaitingApproval', assignee: 'me' }"),
    '待我审批卡未按 assignee=me 取真实 total',
  )
  assert.ok(
    dash.includes("runApi.listAll({ page: 1, pageSize: 1, phase: 'Failed', createdAfter: dayAgo }"),
    '失败运行卡未按近 24h 窗口取真实 total',
  )
  assert.ok(
    dash.includes("releaseApi.listGlobal({ state: 'paused', page: 1, pageSize: 1 })"),
    '暂停灰度卡未走 /releases?state=paused',
  )
  for (const link of ['/runs?view=runs&phase=WaitingApproval', '/runs?view=runs&phase=Failed&time=24h', '/runs?view=releases&phase=paused']) {
    assert.ok(dash.includes(link), `三卡深链缺失: ${link}`)
  }
  assert.ok(!dash.includes("todoPending.value = 3"), '待办数字必须取真实 total，不得写死示意值')
})

console.log(cases.join('\n'))
console.log(`\n${pass}/${cases.length} passed`)
process.exit(pass === cases.length ? 0 : 1)
