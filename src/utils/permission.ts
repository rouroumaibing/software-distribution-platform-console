// 权限 UI 纯逻辑层（零 import，可被 node 直接 import 断言）。
// 与 utils/pipeline.ts、utils/tree.ts 同一手法：把可测逻辑从 .vue 里抽出来。
//
// D3 之后 hub **不存用户表**（ACCOUNT-PERMISSION-MODEL §2.2），控制台因此也没有
// 「用户目录」可拉。这里只做三件不涉及身份查询的事：
//   1) 把 hub 自己绑定表里的主体去重成候选（normalizeSubjects）；
//   2) 校验 / 提示手输的主体串（validateSubjectInput / subjectInputHint）；
//   3) 把主体与错误响应渲染成文案（subjectLabel）。
// 不编造姓名或邮箱 —— 拿不到就说拿不到，显示真值比显示一个「像人」的假名安全。

export type SubjectType = 'user' | 'group'

// 把用户输入的「权限点」整理成字符串数组：支持换行 / 逗号 / 空格分隔，
// 去空白、去空项。后端把 actions 当字面量校验（ACCOUNT-PERMISSION-MODEL §5），
// 这里只负责把自由文本收敛成干净的列表。
export function parseActions(input: string): string[] {
  return (input ?? '')
    .split(/[\n,，\s]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

// datetime-local 的值是 "YYYY-MM-DDTHH:mm"，既无秒也无时区；而 hub（Go）的
// time.Time JSON 反序列化要求 RFC3339（带秒 + 时区），直接发会 400。这里统一转
// 成 ISO 字符串（toISOString 自带 UTC + 秒 + Z）。空串 / 非法值返回 null，
// 调用方据此「省略该字段」= 永久授权。
export function formatExpiryISO(value: string): string | null {
  if (!value) return null
  const d = new Date(value)
  if (isNaN(d.getTime())) return null
  return d.toISOString()
}

// 绑定主体的展示名。hub 没有用户目录，所以 `user` 主体能显示的就是它本身
// （Keycloak `sub`），`group` 主体是组路径（带前导斜杠，§5.3）。
// 缺失时给占位符而不是空串，避免表格里出现看不出来的空单元格。
export function subjectLabel(b: { subjectType?: string; subjectId?: string }): string {
  const id = (b.subjectId ?? '').trim()
  if (!id) return '—'
  return b.subjectType === 'group' ? `组：${id}` : id
}

// (b′) 的控制台半边：授权表单没有「用户目录」可拉，候选项来自「下拉已绑定主体 +
// 手输」。这个函数把已有绑定里的主体去重成候选项 —— 只列 hub 能解释的东西
// （它自己绑定表里的主体），不引入 Keycloak Admin API
// （§2.4.4 零外呼 / ACCOUNT-PERMISSION-DECISIONS §3.2）。
export function normalizeSubjects(
  bindings: ReadonlyArray<{ subjectType?: string; subjectId?: string }>,
): Array<{ subjectType: SubjectType; subjectId: string }> {
  const seen = new Map<string, { subjectType: SubjectType; subjectId: string }>()
  for (const b of bindings) {
    const id = (b.subjectId ?? '').trim()
    if (!id) continue
    const subjectType: SubjectType = b.subjectType === 'group' ? 'group' : 'user'
    const key = `${subjectType}:${id}`
    if (!seen.has(key)) seen.set(key, { subjectType, subjectId: id })
  }
  return [...seen.values()].sort((a, b) =>
    a.subjectType === b.subjectType
      ? a.subjectId.localeCompare(b.subjectId)
      : a.subjectType.localeCompare(b.subjectType),
  )
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// 手输主体的**阻塞性**校验。只挡「一定填错」，不猜意图：
//   - 空 / 含空白：`sub` 与组路径都不含空格，填进去必然绑定不上；
//   - group 必须以 `/` 开头：本 realm 的 groups mapper 是 `full.path=true`，
//     claim 里就是 `/admin` 这种带前导斜杠的值（§5.3）。少了斜杠，绑定会
//     **静默**不生效 —— 表现为「开了鉴权但恒 403」，最值得在这一步挡住。
// 返回 null = 通过；否则返回可直接展示的错误文案。
export function validateSubjectInput(type: SubjectType, raw: string): string | null {
  const v = (raw ?? '').trim()
  if (!v) return type === 'group' ? '请填写用户组路径' : '请填写用户 ID'
  if (/\s/.test(v)) return '主体不能包含空白字符'
  if (type === 'group' && !v.startsWith('/')) {
    return '用户组须带前导斜杠（如 /admin）—— 少了它绑定不会生效'
  }
  return null
}

// 手输主体的**非阻塞**提示：填得进去、但形态可疑时提醒一句。
// 之所以不升级成错误：`sub` 由 IdP 决定 —— Keycloak 默认是 uuid，但自定义
// authenticator / 联邦场景下不是 uuid 也合法。硬挡会把人锁在授权之外。
export function subjectInputHint(type: SubjectType, raw: string): string | null {
  const v = (raw ?? '').trim()
  if (!v) return null
  if (type === 'user' && !UUID_RE.test(v)) {
    return '这不像用户 ID（通常是一串 uuid）。若填的是用户名或邮箱，绑定不会命中 —— 请从用户详情里复制用户 ID。'
  }
  if (type === 'group' && v === '/') return '只有一个斜杠，不是有效的组路径。'
  return null
}

// 统一把 axios 错误翻成可展示文案：优先结构化的 reasons（如 409 删除被拒理由），
// 其次服务端 error 字段，最后兜底 message。两个权限视图共用。
// 组件级自定义角色（/component-roles）可授予的权限点（§7.3 / hub
// internal/permission/models/role.go 的组件相关项）。这些字符串是中间件真正
// 按字面量校验的 `resource:action`，必须与 hub 侧 vocabulary 逐字对齐 —— 拼错
// 一个字符，授予的角色在该动作上就会静默 403。分组仅用于 UI 展示。
export interface ActionOption {
  value: string
  label: string
}
export interface ActionGroup {
  label: string
  actions: ActionOption[]
}
// 权限点词表 = hub models.Action* 三段式（服务:资源:动作），唯一权威见
// docs plans/PERMISSION-ACTION-VOCABULARY.md；这里只作渲染（value 必须与
// hub 常量逐字一致，后端按字面量匹配）。
export const COMPONENT_ROLE_ACTION_GROUPS: ActionGroup[] = [
  {
    label: '组件',
    actions: [
      { value: 'component:component:read', label: '查看组件' },
      { value: 'component:component:update', label: '编辑组件' },
      { value: 'component:component:delete', label: '删除组件' },
      { value: 'component:component:create', label: '创建组件' },
      { value: 'component:component:manage', label: '管理组件（全权）' },
    ],
  },
  {
    label: '流水线',
    actions: [
      { value: 'pipeline:pipeline:read', label: '查看流水线' },
      { value: 'pipeline:pipeline:trigger', label: '触发流水线' },
      { value: 'pipeline:pipeline:create', label: '创建流水线' },
      { value: 'pipeline:pipeline:update', label: '编辑流水线' },
      { value: 'pipeline:pipeline:delete', label: '删除流水线' },
    ],
  },
  {
    label: '审批 / 配置 / 制品',
    actions: [
      { value: 'pipeline:approval:approve', label: '审批运行' },
      { value: 'config:config:read', label: '查看配置' },
      { value: 'config:config:update', label: '编辑配置' },
      { value: 'artifact:artifact:read', label: '查看制品' },
      { value: 'artifact:artifact:download', label: '下载制品' },
    ],
  },
]

// 把一组勾选的 action 值拍平成去重数组（createCrud 的 payload 用）。
export function collectActions(groups: ActionGroup[]): string[] {
  const out: string[] = []
  for (const g of groups) for (const a of g.actions) out.push(a.value)
  return out
}

// 平台角色表单的候选集**从 hub 词汇表派生**，不手写副本：hub 新增动作时表单自动
// 出现它，而不是继续展示一份过时的硬编码列表（console#6 的根因）。
//
// 本地表只提供展示信息（中文组名 / 动作说明），不决定「什么可选」：
//   - scopeLabel：scope（`svc:res`）→ 分组标题；表里没有的 scope 原值显示。
//   - actionLabel：动作 → 中文说明；表里没有的动作不显示说明，但仍可选。
const PLATFORM_SCOPE_LABELS: Record<string, string> = {
  'component:component': '组件',
  'pipeline:pipeline': '流水线',
  'pipeline:approval': '审批',
  'config:config': '配置',
  'artifact:artifact': '制品',
  'console:overview': '页面 · 总览',
  'console:servicetree': '页面 · 服务树',
  'console:settings': '页面 · 设置',
  'org:org': '组织',
  'iam:user': '用户与角色',
  'ops:ops': '平台运维',
  'environment:environment': '环境',
}

const PLATFORM_ACTION_LABELS: Record<string, string> = {
  'component:component:read': '查看',
  'component:component:update': '编辑',
  'component:component:delete': '删除',
  'component:component:create': '创建',
  'component:component:manage': '管理（全权）',
  'pipeline:pipeline:read': '查看',
  'pipeline:pipeline:trigger': '触发',
  'pipeline:pipeline:create': '创建',
  'pipeline:pipeline:update': '编辑',
  'pipeline:pipeline:delete': '删除',
  'pipeline:approval:approve': '审批运行',
  'config:config:read': '查看',
  'config:config:update': '编辑',
  'artifact:artifact:read': '查看',
  'artifact:artifact:download': '下载',
  'console:overview:view': '查看',
  'console:servicetree:view': '查看',
  'console:settings:view': '查看',
  'org:org:manage': '管理组织',
  'iam:user:manage': '管理用户与角色',
  'ops:ops:manage': '平台运维操作',
  'environment:environment:create': '接入环境',
}

export interface ActionVocabularyItemInput {
  action: string
  scope: string
}

export function scopeLabelOf(scope: string): string {
  return PLATFORM_SCOPE_LABELS[scope] ?? scope
}

export function actionLabelOf(action: string): string {
  return PLATFORM_ACTION_LABELS[action] ?? ''
}

// groupVocabulary 按 scope 分组并保持 hub 给出的字母序，分组内动作按原序。
// 纯函数：输入来自 API，输出直接喂给模板的 v-for。
export function groupVocabulary(items: readonly ActionVocabularyItemInput[]): ActionGroup[] {
  const groups: ActionGroup[] = []
  const index = new Map<string, ActionGroup>()
  for (const it of items) {
    let g = index.get(it.scope)
    if (!g) {
      g = { label: scopeLabelOf(it.scope), actions: [] }
      index.set(it.scope, g)
      groups.push(g)
    }
    g.actions.push({ value: it.action, label: actionLabelOf(it.action) })
  }
  return groups
}

// 三类系统默认实体不可删的判定，与 hub 侧 service 层守卫一一对应：
// hub 用 models.DefaultOrg().Slug / builtinAdminGroup / bootstrap 绑定主体判定，
// 这里用同一组常量在列表数据上置灰删除按钮。hub 拦截是权威，此处只避免下发
// 注定被 403 的请求，并给出可读原因。
export const DEFAULT_ORG_SLUG = 'default'
export const DEFAULT_ADMIN_GROUP_PATH = '/admin'

export function isDefaultOrg(o: { slug?: string }): boolean {
  return o.slug === DEFAULT_ORG_SLUG
}

export function isDefaultAdminGroup(g: { path?: string }): boolean {
  return g.path === DEFAULT_ADMIN_GROUP_PATH
}

export function isDefaultPlatformBinding(b: {
  subjectType?: string
  subjectId?: string
}): boolean {
  return b.subjectType === 'group' && b.subjectId === DEFAULT_ADMIN_GROUP_PATH
}

// all-org 作用域行（orgId 为空 = hub 侧 org_id NULL）：主体在「全部组织」持有
// 该行角色，授权期由 hub 展开为每个现有组织（ORG-ALL-SCOPE §2）。前端用它把
// 归属显示为 All（全部组织），并把 bootstrap all-org 锚点纳入不可解绑判定。
export function isAllOrgMembership(m: { orgId?: string }): boolean {
  return !m.orgId
}

// bootstrap 组织归属（group /admin → default org 或 all-org 作用域，role admin）
// 不可解绑，与 hub OrgMemberService.Unbind 的守卫同维度（主体/角色/范围三者
// 全中才算锚点）。前端置灰避免下发注定 403 的请求；hub 拦截是权威。
export function isDefaultAdminMembership(m: {
  subjectType?: string
  subjectId?: string
  orgId?: string
  orgSlug?: string
  role?: string
}): boolean {
  if (m.subjectType !== 'group' || m.subjectId !== DEFAULT_ADMIN_GROUP_PATH || m.role !== 'admin') {
    return false
  }
  return isAllOrgMembership(m) || m.orgSlug === DEFAULT_ORG_SLUG
}

// 内置（isSystem）平台角色不可编辑。hub 侧 Update 已按 cur.IsSystem 拦截
// （internal/permission/service/platform_role.go），这里置灰编辑入口，避免下发
// 注定被 403 的请求。组件角色编辑入口本来就有 v-if="!r.isSystem" 守卫，与之一致。
export function isBuiltinRole(r: { isSystem?: boolean }): boolean {
  return r.isSystem === true
}
