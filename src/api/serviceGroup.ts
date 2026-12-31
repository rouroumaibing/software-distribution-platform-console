import { http, unwrapEnvelope, type Envelope } from './http'
import { createCrud } from './crud'

// 服务群（shared/features/service-group.md）：服务树的根、独立资源，经 orgId
// 归属组织。一个组织可建多个服务群；服务 / 共享变量组都挂在服务群下。

export interface ServiceGroup {
  id: string
  orgId: string
  name: string
  description?: string
  createdAt: string
  updatedAt: string
}

/** 列表 / 详情响应：服务群 + 所属组织显示名。 */
export interface ServiceGroupView extends ServiceGroup {
  orgName?: string
}

export interface ServiceGroupListOptions {
  orgId?: string
}

const crud = createCrud<ServiceGroup>('/service-groups')

export const serviceGroupApi = {
  ...crud,
  /** 列表走 hub 的可见域端点（普通用户只见本组织；平台管理员全量）。 */
  list: (options: ServiceGroupListOptions = {}) =>
    http
      .get<Envelope<ServiceGroupView[]>>('/service-groups', {
        params: options.orgId ? { orgId: options.orgId } : {},
      })
      .then(unwrapEnvelope),

  /** 列出服务群下的服务（替代原 /service-trees/:id/services）。 */
  listServices: (id: string) =>
    http
      .get<Envelope<{ items: import('./catalog').Service[]; total: number }>>(
        `/service-groups/${encodeURIComponent(id)}/services`,
        { params: { page: 1, pageSize: 500 } },
      )
      .then(unwrapEnvelope),

  /** 新建：body 只带 name / orgId / description（创建时选所属组织）。 */
  create: (body: { name: string; orgId: string; description?: string }) =>
    http.post<Envelope<ServiceGroup>>('/service-groups', body).then(unwrapEnvelope),

  /**
   * 编辑：部分更新——只传要改的字段。改 orgId 时 hub 会同事务级联更新该
   * 服务群下所有历史 run / 审批 / 绑定的冗余 org_id（§3.5）。
   */
  update: (id: string, body: { name?: string; orgId?: string; description?: string }) =>
    http.put<Envelope<ServiceGroup>>(`/service-groups/${encodeURIComponent(id)}`, body).then(unwrapEnvelope),

  remove: (id: string) => http.delete(`/service-groups/${encodeURIComponent(id)}`),
}
