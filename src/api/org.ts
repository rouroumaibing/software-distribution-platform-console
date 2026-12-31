import { createCrud } from './crud'
import { http, unwrapEnvelope, type Envelope } from './http'

export interface Org {
  id: string
  name: string
  slug: string
  createdAt: string
  updatedAt: string
}

const crud = createCrud<Org>('/orgs')

// 服务树的根是服务群（api/serviceGroup.ts）；组织只承担
// 隔离边界 + 管理单元。GET /orgs 由 hub 按调用者可见域过滤：普通用户只见
// 自己绑定的组织，平台管理员全量。
export const orgApi = {
  ...crud,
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
