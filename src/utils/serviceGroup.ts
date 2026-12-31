// 服务群页的**纯逻辑**（零 import，可被 node 直接 import 断言；与 utils/tree.ts、
// utils/search.ts 同一手法）。设计依据：shared/features/service-group.md §4 / §5.3 / §6.1。
//
// 这里只放两件不涉及网络 / DOM 的事：
//   1) 服务群创建 / 编辑弹窗的「所属组织」候选集（orgOptionsFor）；
//   2) 当前用户对某个服务群 / 服务节点是否有「管理员」管理权（canManageNode）——
//      只决定前端**是否显示**「＋ 添加管理员 / 编辑 / 删除」入口，服务端 403 兜底。

export interface OrgLike {
  id: string
  name: string
  slug?: string
}

/** hub userinfo 的授权镜像子集（stores/auth.ts SessionUser 同形）。 */
export interface ViewerLike {
  /** 平台角色（内置 admin 等）。 */
  roles: string[]
  /** 本人是管理员的组织 **slug** 集合（hub userinfo.orgAdmins：由 org_members 表解析，键是 org.slug）。 */
  orgAdmins: string[]
}

/**
 * 「所属组织」下拉候选：
 *   - 平台管理员（roles 含 admin）→ 全量组织；
 *   - 其余 → 只列本人是组织管理员的组织（按 `orgAdmins` 与 `org.slug` 匹配——
 *     与 hub `CurrentOrgAdmins` → `IDsBySlugs` 同一匹配键；slug 对不上的组织不进
 *     候选，宁可少列也不给一个提交后必 403 的选项）。
 */
export function orgOptionsFor(viewer: ViewerLike, orgs: readonly OrgLike[]): OrgLike[] {
  if (isPlatformAdmin(viewer)) return [...orgs]
  const admins = adminSlugs(viewer)
  return orgs.filter((o) => !!o.slug && admins.has(o.slug))
}

export function isPlatformAdmin(viewer: ViewerLike): boolean {
  return viewer.roles.includes('admin')
}

function adminSlugs(viewer: ViewerLike): Set<string> {
  return new Set(viewer.orgAdmins.map((n) => n.trim()).filter(Boolean))
}

/** 当前用户是否是某组织的管理员（按组织 slug 匹配 userinfo.orgAdmins）。 */
export function isOrgAdminOf(viewer: ViewerLike, orgSlug: string | undefined): boolean {
  if (!orgSlug) return false
  return adminSlugs(viewer).has(orgSlug.trim())
}

export interface ServiceBindingLike {
  resourceType: string
  resourceId: string
  subjectType: string
  subjectId: string
  expiresAt?: string | null
}

/** 过期授权不算权限来源（与 hub ListMatching 的过滤口径一致）。 */
export function isBindingActive(b: ServiceBindingLike, now = Date.now()): boolean {
  if (!b.expiresAt) return true
  const t = new Date(b.expiresAt).getTime()
  return !isNaN(t) && t > now
}

/**
 * 当前用户对节点是否有管理员管理权（能否增删管理员 / 编辑 / 删除）：
 *
 *   服务群节点：平台管理员 ∨ 组织管理员（该群所属组织）∨ 该群上的本人授权；
 *   服务节点：平台管理员 ∨ 组织管理员 ∨ 所属服务群上的本人授权 ∨ 该服务上的本人授权。
 *
 * 走的顺序与 hub `IsParentAdmin` 一致（§5.3）：先组织管理员、再服务群授权、最后服务授权。
 * `subject` 是 Keycloak `sub`；`groups` 是令牌里的组**路径**（带前导斜杠）——
 * 组授权按路径匹配，与 hub 按 KC id 匹配的差异由服务端兜底，这里只是显示判定。
 */
export function canManageNode(args: {
  viewer: ViewerLike
  subject: string
  groups: readonly string[]
  kind: 'group' | 'service'
  /** 节点所属组织 slug（服务群 / 服务都经服务群继承组织）。 */
  orgSlug: string | undefined
  /** 服务群 id（服务节点用于匹配服务群级授权）。 */
  groupId?: string
  /** 服务 id：服务级授权必须恰好落在本服务上，别处的服务授权不算。 */
  serviceId?: string
  bindings: readonly ServiceBindingLike[]
}): boolean {
  const { viewer, subject, groups, kind, orgSlug, groupId, serviceId, bindings } = args
  if (isPlatformAdmin(viewer)) return true
  if (isOrgAdminOf(viewer, orgSlug)) return true

  const own = (b: ServiceBindingLike) =>
    isBindingActive(b) &&
    (b.subjectType === 'user' ? b.subjectId === subject : b.subjectType === 'group' && groups.includes(b.subjectId))

  const hasGroupGrant = (id: string | undefined) =>
    !!id && bindings.some((b) => b.resourceType === 'service_group' && b.resourceId === id && own(b))

  if (kind === 'group') return hasGroupGrant(groupId)
  if (hasGroupGrant(groupId)) return true
  return !!serviceId && bindings.some((b) => b.resourceType === 'service' && b.resourceId === serviceId && own(b))
}

/** 管理员授权行的过期时间文案：null = 永久；已过期 = 「已过期」（列表仍展示，便于解绑）。 */
export function expiryLabel(b: { expiresAt?: string | null }, now = Date.now()): string {
  if (!b.expiresAt) return '永久'
  const t = new Date(b.expiresAt).getTime()
  if (isNaN(t)) return '永久'
  if (t <= now) return '已过期'
  return new Date(t).toLocaleString('zh-CN', { hour12: false })
}
