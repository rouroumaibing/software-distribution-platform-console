// 纯逻辑单测（无浏览器、无外部库）：直接 import 出厂源码 .ts（Node ≥22.18 原生
// 类型剥离）。覆盖此前零覆盖的 utils 模块——任务类型派生、搜索分档、主题解析、
// SSE 事件解析。这些是「正确渲染/正确导航/正确派发」的判定核心，值得用表驱动钉死。
// 跑法：node scripts/utils-pure-smoke.mjs；已接入 pnpm test。
import assert from 'node:assert/strict'
import {
  deriveTaskType,
  natureFromTaskConfig,
  natureFromTaskType,
  isStageExecutionMode,
  nextExecutionMode,
  INTENT_TO_TYPE,
  typeToIntent,
  isTaskIntent,
  TASK_INTENTS,
} from '../src/utils/pipeline.ts'
import {
  searchHitKey,
  isSearchKind,
  hitFromDto,
  searchHitRoute,
  scoreHit,
  matchHits,
  moveIndex,
  SEARCH_LIMIT,
} from '../src/utils/search.ts'
import {
  isThemeMode,
  normalizeTheme,
  resolveInitialTheme,
  nextTheme,
  themeToggleLabel,
} from '../src/utils/theme.ts'
import {
  parseSSERawEvent,
} from '../src/utils/sse.ts'

let checks = 0
const check = (name, fn) => {
  fn()
  checks++
}
const eq = (a, b, msg) => assert.equal(a, b, msg)

// ---- pipeline：任务类型派生，优先级 Release > Approval > Build ----
check('deriveTaskType：全空 → Build', () => {
  eq(deriveTaskType({}), 'Build')
  eq(deriveTaskType({ releaseTarget: '   ', approvers: ' \t ' }), 'Build', '空白串不算填')
})
check('deriveTaskType：审批人 → Approval', () => {
  eq(deriveTaskType({ approvers: 'alice' }), 'Approval')
})
check('deriveTaskType：发布信号优先于审批', () => {
  eq(deriveTaskType({ approvers: 'alice', hasReleaseConfig: true }), 'Release')
  eq(deriveTaskType({ approvers: 'alice', rollout: '10%' }), 'Release')
  eq(deriveTaskType({ releaseTarget: 't1' }), 'Release')
  eq(deriveTaskType({ hasReleaseConfig: false }), 'Build', 'false 不算填')
})
check('natureFromTaskConfig / natureFromTaskType 与元数据表一致', () => {
  eq(natureFromTaskConfig({ approvers: 'a' }), '人工审核阶段')
  eq(natureFromTaskType('Build'), natureFromTaskConfig({}))
  eq(natureFromTaskType('Release'), natureFromTaskConfig({ hasReleaseConfig: true }))
  eq(typeof natureFromTaskType('Test'), 'string', 'Test 必须有元数据条目（列表 / diff 渲染不崩）')
})
check('意图映射：四意图 ↔ hub runnerapi 枚举一字不差，双向可逆', () => {
  eq(INTENT_TO_TYPE.build, 'Build')
  eq(INTENT_TO_TYPE.test, 'Test')
  eq(INTENT_TO_TYPE.release, 'Release')
  eq(INTENT_TO_TYPE.approval, 'Approval')
  for (const t of ['Build', 'Test', 'Release', 'Approval']) eq(typeToIntent(t) !== undefined, true, `${t} 应回填`)
  eq(typeToIntent('Deploy'), undefined, '未知 type 不得猜意图')
  eq(typeToIntent(''), undefined)
  eq(typeToIntent(undefined), undefined)
  eq(TASK_INTENTS.join(','), 'build,test,release,approval', '意图顺序即表单选项顺序')
  eq(isTaskIntent('test'), true)
  eq(isTaskIntent('Test'), false, 'type 原词不是意图')
  eq(isTaskIntent(''), false)
})
check('派生兜底永不产出 Test（测试与构建配置同形，只能由意图显式给出）', () => {
  eq(deriveTaskType({}), 'Build')
  eq(deriveTaskType({ approvers: '' }), 'Build')
  eq(deriveTaskType({ hasReleaseConfig: false }), 'Build')
  eq(deriveTaskType({ hasReleaseConfig: true }), 'Release')
  eq(deriveTaskType({ approvers: 'a' }), 'Approval')
})
check('阶段执行模式判定与切换', () => {
  eq(isStageExecutionMode('parallel'), true)
  eq(isStageExecutionMode('serial'), true)
  eq(isStageExecutionMode('parallel '), false)
  eq(nextExecutionMode('serial'), 'parallel')
  eq(nextExecutionMode('parallel'), 'serial')
})

// ---- search：分档打分 / 路由 / DTO 翻译 ----
check('searchHitKey 语义唯一', () => {
  eq(searchHitKey({ kind: 'component', id: 'x' }), 'component:x')
})
check('isSearchKind 只认已知类型', () => {
  for (const k of ['component', 'pipeline', 'service', 'nav']) eq(isSearchKind(k), true)
  eq(isSearchKind('target'), false)
  eq(isSearchKind(''), false)
})
check('hitFromDto：未知 type / 空 id 拒绝，合法透传', () => {
  eq(hitFromDto({ type: 'target', id: '1', name: 'n', path: 'p' }), undefined)
  eq(hitFromDto({ type: 'component', id: '', name: 'n', path: 'p' }), undefined)
  eq(hitFromDto({ type: 'component', id: '', name: 'n', path: 'p' }), undefined)
  eq(hitFromDto(undefined), undefined)
  const hit = hitFromDto({ type: 'nav', id: '/orgs', name: 'n', path: 'p', keyword: 'k' })
  eq(hit.keyword, 'k')
  eq(hit.kind, 'nav')
})
check('searchHitRoute：四类各有落点', () => {
  eq(searchHitRoute({ kind: 'component', id: 'c1' }).path, '/components/c1')
  eq(searchHitRoute({ kind: 'pipeline', id: 'p1' }).path, '/pipelines/p1')
  eq(searchHitRoute({ kind: 'nav', id: '/settings' }).path, '/settings')
  const svc = searchHitRoute({ kind: 'service', id: 's1', path: 'acme' })
  eq(svc.path, '/service-tree')
  eq(svc.query.node, 's1')
  eq(svc.query.org, 'acme')
  const svcNoOrg = searchHitRoute({ kind: 'service', id: 's1', path: '' })
  eq(svcNoOrg.query.org, undefined, 'path 为空不带 org')
})
check('scoreHit：全等 > 前缀 > 名称子串 > 路径子串 > 类型 > 别名 > 不命中', () => {
  const h = (over = {}) => ({ kind: 'component', id: '1', name: 'comp-web', path: '/svc/prod', ...over })
  eq(scoreHit(h(), '  COMP-WEB  '), 0, 'trim + 大小写无关的全等')
  eq(scoreHit(h(), 'comp'), 1, '前缀')
  eq(scoreHit(h(), 'web'), 2, '名称子串')
  eq(scoreHit(h(), 'prod'), 3, '路径子串')
  eq(scoreHit(h(), '组件'), 4, '类型名子串（component 中文标签）')
  eq(scoreHit(h({ keyword: 'edge' }), 'edge'), 5, '别名子串')
  eq(scoreHit(h(), 'zzz'), -1, '不命中')
  eq(scoreHit(h(), '   '), 0, '空查询返回 0')
})
check('matchHits：空查询取前 limit，有查询按分档排序', () => {
  const hits = Array.from({ length: SEARCH_LIMIT + 5 }, (_, i) => ({
    kind: 'component', id: String(i), name: `item-${i}`, path: '/p',
  }))
  eq(matchHits(hits, '').length, SEARCH_LIMIT, '空查询截断到 SEARCH_LIMIT')
  const ranked = matchHits([
    { kind: 'component', id: '1', name: 'web-old', path: '/p' },
    { kind: 'component', id: '2', name: 'web', path: '/p' },
  ], 'web')
  eq(ranked[0].id, '2', '全等排在子串前——搜 comp-web 不会命中错的那个')
})

check('moveIndex：键盘导航不环绕，到顶/到底即停', () => {
  eq(moveIndex(0, -1, 5), 0, '顶部再往上停住')
  eq(moveIndex(4, 1, 5), 4, '底部再往下停住')
  eq(moveIndex(2, 1, 5), 3)
  eq(moveIndex(-1, 1, 5), 0, '未选中时向下取第一项')
  eq(moveIndex(-1, -1, 5), 4, '未选中时向上取最后一项')
  eq(moveIndex(0, 1, 0), -1, '空列表返回 -1')
})

// ---- theme：解析 / 切换 / 灰阶 ----
check('主题解析：非法值归一', () => {
  eq(isThemeMode('light'), true)
  eq(isThemeMode('dark'), true)
  eq(isThemeMode('auto'), false)
  eq(normalizeTheme('system'), null)
  eq(normalizeTheme(undefined), null)
})
check('resolveInitialTheme：存储优先，缺省看系统', () => {
  eq(resolveInitialTheme('dark', false), 'dark', '合法存储值优先')
  eq(resolveInitialTheme('garbage', true), 'dark', '非法存储当无，回退系统')
  eq(resolveInitialTheme(null, false), 'light')
})
check('主题切换与按钮文案（文案=下一步动作）', () => {
  eq(nextTheme('dark'), 'light')
  eq(nextTheme('light'), 'dark')
  eq(themeToggleLabel('dark'), '明')
  eq(themeToggleLabel('light'), '暗')
})
check('灰阶功能已移除（无彩色可辨由 E2E 注入滤镜验证）', () => {
  // 源码不再导出灰阶开关；此处仅占位说明验证策略迁移，断言强度由 UI-B12 承担。
})

// ---- 通用 SSE 帧解析（运行日志流 / 通知流共用）----
check('parseSSERawEvent：字段解析 / 注释忽略 / 多行 data / 空块', () => {
  eq(parseSSERawEvent(''), null)
  eq(parseSSERawEvent(': ping\n\n'), null, '纯注释块返回 null')
  eq(parseSSERawEvent('data: hello').data, 'hello')
  eq(parseSSERawEvent('data:hello').data, 'hello', '冒号后无空格也能解析')
  eq(parseSSERawEvent('event: log').event, 'log')
  eq(parseSSERawEvent('data: hello').event, 'message', '缺 event 默认 message')
  const multi = parseSSERawEvent(': ping\nevent: status\ndata: line1\ndata: line2')
  eq(multi.data, 'line1\nline2', '多行 data 用换行拼接')
  eq(multi.event, 'status')
  eq(parseSSERawEvent('garbage-no-colon'), null, '无字段行返回 null')
})

console.log(`utils-pure-smoke: ${checks} checks passed`)
