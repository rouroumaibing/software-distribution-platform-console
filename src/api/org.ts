import { createCrud } from './crud'
import { http, unwrapEnvelope, type Envelope } from './http'

export interface Org {
  id: string
  name: string
  slug: string
  createdAt: string
  updatedAt: string
}

export interface ServiceTree {
  id: string
  orgId: string
  name: string
  createdAt: string
}

const crud = createCrud<Org>('/orgs')

export const orgApi = {
  ...crud,
  getServiceTree: (orgId: string) =>
    import('./http').then(({ http }) =>
      http.get<Envelope<ServiceTree>>(`/orgs/${orgId}/service-tree`).then(unwrapEnvelope),
    ),
}

// 组织归属关系（ACCESS-CONTROL §3）：主体（user sub / 组路径）↔ 组织的显式
// 绑定。资源创建端点不携带组织——前端选定组织后经这组端点落库，hub 侧
// org_members 表是归属真源。
export interface OrgMembership {
  id: string
  // orgId 为空 = all-org 作用域行（hub org_id NULL）：主体在全部组织持有该
  // 行角色（ORG-ALL-SCOPE §2），前端显示为 All（全部组织）。
  orgId?: string
  orgSlug: string
  orgName: string
  subjectType: 'user' | 'group'
  subjectId: string
  role: 'member' | 'admin'
}

export const orgMembershipApi = {
  // 全量列表（含 org slug/name join）：目录页一次拉取、按 subjectId 分组展示。
  list: () => http.get<Envelope<OrgMembership[]>>('/org-memberships').then(unwrapEnvelope),
  bind: (payload: { orgId: string; subjectType: 'user' | 'group'; subjectId: string; role?: 'member' | 'admin' }) =>
    http.post<Envelope<OrgMembership>>('/org-memberships', payload).then(unwrapEnvelope),
  unbind: (id: string) => http.delete(`/org-memberships/${id}`),
}
