import { http, unwrapEnvelope, type Envelope } from './http'
import { createCrud } from './crud'

// 用户/组目录（N-34）：经 hub 代理 Keycloak Admin REST（/keycloak/users、
// /keycloak/groups），挂平台级 iam:user:manage。KC 未配置时这些端点不存在，
// 调用方须容错降级为「手输主体」（utils/permission.ts 的 validateSubjectInput）。

// Keycloak 用户投影。id 即 JWT 的 `sub`（realm 内一致），可直接作绑定主体。
export interface KCUser {
  id: string
  username: string
  email?: string
  enabled: boolean
  requiredActions?: string[]
}

// Keycloak 组投影。path 带前导斜杠（§5.3），是 group 绑定的 subjectId。
export interface KCGroup {
  id: string
  name: string
  path: string
}

export interface CreateUserResult {
  id: string
  username: string
  email?: string
  temporaryPassword?: string
  requiredActions?: string[]
}

export const directoryApi = {
  users: {
    list: (search = '') =>
      http
        .get<Envelope<KCUser[]>>('/keycloak/users', { params: search ? { search } : {} })
        .then(unwrapEnvelope),
    create: (payload: { username: string; email?: string; initialPassword?: string }) =>
      http
        .post<Envelope<CreateUserResult>>('/keycloak/users', payload)
        .then(unwrapEnvelope),
    update: (id: string, payload: { enabled?: boolean; email?: string }) =>
      http.put(`/keycloak/users/${id}`, payload),
    remove: (id: string) => http.delete(`/keycloak/users/${id}`),
    resetPassword: (id: string, password?: string) =>
      http
        .put<Envelope<{ temporary: boolean; password: string }>>(`/keycloak/users/${id}/password`,
          password ? { password } : {})
        .then(unwrapEnvelope),
  },
  groups: {
    list: (search = '') =>
      http
        .get<Envelope<KCGroup[]>>('/keycloak/groups', { params: search ? { search } : {} })
        .then(unwrapEnvelope),
    create: (name: string) =>
      http.post<Envelope<KCGroup>>('/keycloak/groups', { name }).then(unwrapEnvelope),
    remove: (id: string) => http.delete(`/keycloak/groups/${id}`),
    listMembers: (id: string) =>
      http.get<Envelope<KCUser[]>>(`/keycloak/groups/${id}/members`).then(unwrapEnvelope),
    addMember: (id: string, userId: string) =>
      http.put(`/keycloak/groups/${id}/members/${userId}`),
    removeMember: (id: string, userId: string) =>
      http.delete(`/keycloak/groups/${id}/members/${userId}`),
  },
}

// V1 legacy roles table (Viewer/Editor/Admin) — 只读保留。
// `component_role_bindings` 无 role_id 列（D3），这些角色**不可被绑定**；
// 保留列表只为历史行展示与 /roles 端点兼容。新的授权一律走下面的 ComponentRole。
export interface Role {
  id: string
  orgId?: string
  name: string
  permissions: string[]
  isSystem: boolean
}

// §7 component-scoped role (component_roles). This is what the binding picker
// offers going forward.
export interface ComponentRole {
  id: string
  orgId?: string | null
  name: string
  description?: string
  actions: string[]
  isSystem: boolean
}

// §7 subject model:
//   - subjectType : 'user' | 'group'
//   - subjectId   : Keycloak `sub`（user）| 组路径（group，带前导斜杠，§5.3）
//   - componentRoleId : the granted component_roles role
//
// 绑定行没有 V1 的 userId / roleId 回退字段（D3 起）——
// 每一行都必然是 §7 主体绑定。
export interface ComponentRoleBinding {
  id: string
  componentId: string
  orgId?: string | null
  subjectType?: 'user' | 'group'
  subjectId?: string
  componentRoleId?: string
  grantedBy?: string
  grantedAt: string
}

// 服务群 / 服务两级管理员授权（shared/features/service-group.md §2.3 / §3.2）。
// 一张表 `service_role_bindings` 承载两级：resourceType = service_group | service。
// 主体 / 过期语义与 ComponentRoleBinding 完全一致；role 首版只有 admin。
export type ServiceBindingResourceType = 'service_group' | 'service'

export interface ServiceRoleBinding {
  id: string
  resourceType: ServiceBindingResourceType
  resourceId: string
  orgId?: string | null
  subjectType: 'user' | 'group'
  subjectId: string
  role: string
  grantedBy?: string
  grantedAt: string
  expiresAt?: string | null
}

// GET /permissions/actions 的一行：hub 校验器放行的一个动作 + 它所属 scope。
export interface ActionVocabularyItem {
  action: string
  scope: string
  wildcard: boolean
}

// §7.2 平台级角色（C-10 `/platform-roles`）：内置 admin 等 + 组织自定义。
// 这是平台级授权的权威角色表，取代了 V1 单一 `roles` 表。
export interface PlatformRole {
  id: string
  orgId?: string | null
  name: string
  description?: string
  actions: string[]
  isSystem: boolean
  createdAt: string
}

// 平台级绑定（C-10 `/platform-role-bindings`）：把主体（user `sub` / Keycloak 组）
// 关联到某个 PlatformRole。expiresAt 为 null = 永久；非空且已过期则在
// ListMatching 中被过滤（见 ACCOUNT-PERMISSION-MODEL §7.4 / §10 #15）。
export interface PlatformRoleBinding {
  id: string
  orgId?: string | null
  subjectType: 'user' | 'group'
  subjectId: string
  platformRoleId: string
  expiresAt?: string | null
  createdAt: string
}

export const permissionApi = {
  // V1 角色是种子数据(Viewer/Editor/Admin),只读,没有增删改接口。
  // ⚠️ 不可用于新建绑定（`component_role_bindings` 无 role_id 列，D3）。
  roles: {
    list: () => http.get<Envelope<Role[]>>('/roles').then(unwrapEnvelope),
  },

  // §7 组件角色(component_roles):内置 viewer/editor/approver/admin + 组织自定义。
  // 绑定选择器使用这一组；写端点（create/update/remove）需要平台级 iam:user:manage，
  // 故挂在「平台管理 → 用户与平台权限」里管理（与平台角色同级）。
  componentRoles: {
    ...createCrud<ComponentRole>('/component-roles'),
    // handler 直接返回数组，不分页，故显式覆盖工厂的 list。
    list: () => http.get<Envelope<ComponentRole[]>>('/component-roles').then(unwrapEnvelope),
  },

  bindings: {
    // §7 写路径:subjectType + subjectId + componentRoleId。
    create: (
      componentId: string,
      payload: { subjectType: 'user' | 'group'; subjectId: string; componentRoleId: string },
    ) =>
      http
        .post<Envelope<ComponentRoleBinding>>(`/components/${componentId}/role-bindings`, payload)
        .then(unwrapEnvelope),
    listByComponent: (componentId: string) =>
      http
        .get<Envelope<ComponentRoleBinding[]>>(`/components/${componentId}/role-bindings`)
        .then(unwrapEnvelope),
    remove: (id: string) => http.delete(`/role-bindings/${id}`),
  },

  // §7.2 平台级 RBAC（C-10）。createCrud 覆盖标准的 create/get/update/remove；
  // list 单独写（handler 直接返回数组，无分页信封）。
  platformRoles: {
    ...createCrud<PlatformRole>('/platform-roles'),
    list: () => http.get<Envelope<PlatformRole[]>>('/platform-roles').then(unwrapEnvelope),
  },
  // 动作词汇表：角色校验器真正放行的集合（hub KnownActions 派生）。角色表单的候选
  // 集必须从这里来——手写一份副本的后果见 console#6（placeholder 引用了不存在的动作）。
  actionVocabulary: () =>
    http.get<Envelope<ActionVocabularyItem[]>>('/permissions/actions').then(unwrapEnvelope),

  // 平台级绑定：只有 GET/POST/DELETE（改角色 = 删后重建，handler 无 Update）。
  platformBindings: {
    list: () =>
      http
        .get<Envelope<PlatformRoleBinding[]>>('/platform-role-bindings')
        .then(unwrapEnvelope),
    create: (
      payload: {
        subjectType: 'user' | 'group'
        subjectId: string
        platformRoleId: string
        expiresAt?: string | null
      },
    ) =>
      http
        .post<Envelope<PlatformRoleBinding>>('/platform-role-bindings', payload)
        .then(unwrapEnvelope),
    remove: (id: string) => http.delete(`/platform-role-bindings/${id}`),
  },

  // 服务群 / 服务管理员授权（service-group.md §3.2）。写端点的守卫在 handler：
  // 调用方须是该资源的管理员（组织管理员 → 服务群管理员 → 服务管理员），
  // 否则回退平台级 iam:user:manage；都不满足即 403。
  serviceRoleBindings: {
    /** 列出某服务群 / 服务上的管理员授权。 */
    list: (resourceType: ServiceBindingResourceType, resourceId: string) =>
      http
        .get<Envelope<ServiceRoleBinding[]>>(
          `/${resourceType === 'service_group' ? 'service-groups' : 'services'}/${encodeURIComponent(resourceId)}/role-bindings`,
        )
        .then(unwrapEnvelope),
    /** 授予管理员：body 只有主体 + 可选过期时间（角色固定 admin）。 */
    create: (
      resourceType: ServiceBindingResourceType,
      resourceId: string,
      payload: { subjectType: 'user' | 'group'; subjectId: string; expiresAt?: string | null },
    ) =>
      http
        .post<Envelope<ServiceRoleBinding>>(
          `/${resourceType === 'service_group' ? 'service-groups' : 'services'}/${encodeURIComponent(resourceId)}/role-bindings`,
          payload,
        )
        .then(unwrapEnvelope),
    remove: (id: string) => http.delete(`/service-role-bindings/${encodeURIComponent(id)}`),
  },

  // 权限申请审批流（permission_requests）：hub /permission-requests 的读写封装。
  // 与运行审批（pipeline_approvals）是两套流程，后者在运行详情页处理。
  permissionRequests: {
    list: (status?: string) =>
      http
        .get<Envelope<PermissionRequest[]>>('/permission-requests', {
          params: status ? { status } : {},
        })
        .then(unwrapEnvelope),
    approve: (id: string, payload: { effectiveAt?: string; expiresAt?: string } = {}) =>
      http.post<Envelope<PermissionRequest>>(`/permission-requests/${id}/approve`, payload).then(unwrapEnvelope),
    reject: (id: string, reason: string) =>
      http.post<Envelope<PermissionRequest>>(`/permission-requests/${id}/reject`, { reason }).then(unwrapEnvelope),
  },
}

export interface PermissionRequest {
  id: string
  requester: string
  requestedRoleId: string
  requestedRoleKind: 'platform' | 'component'
  requestedResourceType?: string
  requestedResourceId?: string
  reason: string
  approver?: string
  status: 'Pending' | 'Approved' | 'Rejected'
  effectiveAt?: string
  expiresAt?: string
  createdAt: string
  decidedAt?: string
}
