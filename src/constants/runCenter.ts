// 运行中心两视图（IA v4.4；URL 形态裁决见 CONSOLE-UI-DESIGN.md 附 B，N-13）。
//
// 「运行 / 发布」是同一批数据的两个切面，不是子页面 —— 所以走
//   /runs?view=runs|releases
// 的 query，而不是嵌套子路由 /runs/releases。
//
// IA v4.4 没有「流水线」顶层视图：流水线是**组件级资源**，
// 其列表归属「组件详情 · 交付 · 流水线」；跨组件再单列一份 = 同信息多入口。
//
// 本文件是视图 key、中文名、视图内筛选项的唯一事实源：切换条、面包屑、深链
// 归一化全部从这里取（附 B 硬约束 ②：面包屑同源，禁止另建 view → 名称映射表）。

export type RunViewKey = 'runs' | 'releases' | 'approvals'

export interface RunViewFilter {
  /** '' = 全部。取值是 PipelineRunPhase 的真实枚举值，下推 hub GET /runs?phase=。 */
  value: string
  label: string
}

export interface RunViewDef {
  key: RunViewKey
  /** 切换条与面包屑第二段共用的中文名。 */
  label: string
  filters: RunViewFilter[]
}

export const RUN_VIEWS: RunViewDef[] = [
  {
    key: 'runs',
    label: '运行',
    // phase 直传 hub GET /runs?phase=，服务端过滤。
    // 筛选项按原型 RUN_FILTERS.runs（文档 §7.6）：全部 / 运行中 / 失败 / 待我审批。
    // 「待我审批」= phase=WaitingApproval + assignee=me（N-2 已收口）：RunCenterShell
    // 在 phase=WaitingApproval 时自动下推 assignee=me，按审批中心同一身份谓词筛
    // "待我决策"的运行 —— 不再是"所有人的待审批"。身份由登录态解析，不进 URL。
    filters: [
      { value: '', label: '全部' },
      { value: 'Running', label: '运行中' },
      { value: 'Failed', label: '失败' },
      { value: 'WaitingApproval', label: '待我审批' },
    ],
  },
  {
    key: 'releases',
    label: '发布',
    // 发布视图数据源 = GET /releases?scope=global&state=；筛选项取 hub
    // mapReleaseState 的语义键 all/running/paused/succeeded（→ RolloutPhase）。
    // 与运行视图的 PipelineRunPhase 是两套枚举，不可混用。
    filters: [
      { value: '', label: '全部' },
      { value: 'running', label: '进行中' },
      { value: 'paused', label: '已暂停' },
      { value: 'succeeded', label: '成功' },
    ],
  },
  {
    key: 'approvals',
    label: '审批',
    // 审批中心（ui-12 §5.1）：数据源是 GET /approvals 三视图（待我审批/
    // 我发起的/已处理）。视图内部的子切换由组件自持（approvalSubView），
    // 不借 phase 槽 —— phase 语义是 PipelineRunPhase，混用会污染深链契约。
    filters: [{ value: '', label: '全部' }],
  },
]

export const DEFAULT_RUN_VIEW: RunViewKey = 'runs'

const VIEW_KEYS = RUN_VIEWS.map((v) => v.key)

export function isRunViewKey(v: unknown): v is RunViewKey {
  return typeof v === 'string' && (VIEW_KEYS as string[]).includes(v)
}

/** 未知/缺省 key 一律回落到默认视图，调用方不需要再判空。 */
export function getRunView(key: unknown): RunViewDef {
  return RUN_VIEWS.find((v) => v.key === key) ?? RUN_VIEWS[0]
}

/** 面包屑第二段中文名：与 RUN_VIEWS 同源（附 B 硬约束 ②）。 */
export function runViewLabel(key: unknown): string {
  return getRunView(key).label
}

/** 深链来的 phase 是否属于当前视图 —— 不属于就丢弃（避免 ?view=releases&phase=build 这种混搭残留）。 */
export function isValidRunFilter(key: unknown, value: unknown): boolean {
  if (typeof value !== 'string' || value === '') return true
  return getRunView(key).filters.some((f) => f.value === value)
}

// ---------------------------------------------------------------------------
// URL 契约：两视图的 query 只有一种合法形态（附 B 硬约束 ①③）。
// 放在常量层而不是组件里，是为了让「归一化 / 参数序列化」这两条规则可以被
// 直接单测 —— 它们是 URL 契约，不是页面私有逻辑。
// ---------------------------------------------------------------------------

export interface RunCenterQuery {
  view: RunViewKey
  /**
   * '' = 全部。运行视图是 PipelineRunPhase（GET /runs?phase=）；
   * 发布视图是 release state 语义键 running/paused/succeeded（GET /releases?state=）。
   * 同一 URL 槽靠 view 区分，切视图时 setView 会重置。
   */
  phase: string
  /** 时间范围 key（'' = 全部）。仅运行视图下推 GET /runs?createdAfter=；/releases 不支持。 */
  time: string
  /** 组件筛选（'' = 全部）。仅运行视图下推 GET /runs?componentId=；/releases 不支持。 */
  componentId: string
  /** 触发人筛选（'' = 全部）。仅运行视图下推 GET /runs?triggeredBy=；/releases 不支持。 */
  triggeredBy: string
  page: number
}

/** 时间范围选项（原型 §7.13 ⑤：近 1h / 24h / 7d）。value='' 表示不过滤。 */
export const RUN_TIME_RANGES: { value: string; label: string }[] = [
  { value: '', label: '全部时间' },
  { value: '1h', label: '近 1 小时' },
  { value: '24h', label: '近 24 小时' },
  { value: '7d', label: '近 7 天' },
]

const TIME_KEYS = RUN_TIME_RANGES.map((t) => t.value)

/** 时间范围 key → hub createdAfter ISO 时间戳；'' 或未知 key 返回 undefined（不过滤）。 */
export function timeToCreatedAfter(time: string, now: Date = new Date()): string | undefined {
  const seconds = { '1h': 3600, '24h': 86400, '7d': 604800 }[time]
  if (!seconds) return undefined
  return new Date(now.getTime() - seconds * 1000).toISOString()
}

const DEFAULT_PAGE = 1

/** 任意 query（含缺省/非法）→ 规范形态。缺省 view 落到 runs，非法 phase/page 丢掉。 */
export function canonicalRunQuery(query: Record<string, unknown>): RunCenterQuery {
  const view: RunViewKey = isRunViewKey(query.view) ? query.view : DEFAULT_RUN_VIEW
  const rawPhase = typeof query.phase === 'string' ? query.phase : ''
  const phase = isValidRunFilter(view, rawPhase) ? rawPhase : ''
  // /releases 只支持 state（占用 phase 槽）+ 分页；其余筛选在该视图下丢弃，
  // 避免地址栏留下"页面不消费"的死参数。
  const runScoped = view !== 'releases'
  const time = runScoped && typeof query.time === 'string' && TIME_KEYS.includes(query.time) ? query.time : ''
  const componentId = runScoped && typeof query.componentId === 'string' ? query.componentId : ''
  const triggeredBy = runScoped && typeof query.triggeredBy === 'string' ? query.triggeredBy : ''
  const rawPage = typeof query.page === 'string' ? Number(query.page) : NaN
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : DEFAULT_PAGE
  return { view, phase, time, componentId, triggeredBy, page }
}

/** 规范形态 → query 参数：默认值（view 之外的 '' / 第 1 页）不写进地址栏。 */
export function runQueryParams(q: RunCenterQuery): Record<string, string> {
  const out: Record<string, string> = { view: q.view }
  if (q.phase) out.phase = q.phase
  if (q.time) out.time = q.time
  if (q.componentId) out.componentId = q.componentId
  if (q.triggeredBy) out.triggeredBy = q.triggeredBy
  if (q.page > DEFAULT_PAGE) out.page = String(q.page)
  return out
}

/** 两个 query 是否完全一致（忽略 key 顺序）—— 用来判断要不要 replace。 */
export function sameQuery(a: Record<string, string>, b: Record<string, string>): boolean {
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => a[k] === b[k])
}
