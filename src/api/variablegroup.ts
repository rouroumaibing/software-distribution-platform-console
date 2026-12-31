// 共享变量组（ui-12 §5.3，N-26；shared/features/service-group.md §2.4）：
// 变量组挂在**服务群**下，归属经服务群派生；组件页按当前组件 → 服务 → 服务群
// 解析所属群。
import { http, unwrapEnvelope, type Envelope } from './http'

export interface VariableEntry {
  key: string
  value?: string
  description?: string
}

export interface VariableGroup {
  id: string
  serviceGroupId: string
  name: string
  description?: string
  variables: VariableEntry[] | string // hub 以 JSON 存储；消费端自行归一
  createdBy?: string
  createdAt: string
  updatedAt: string
}

export interface VariableGroupBinding {
  id: string
  componentId: string
  groupId: string
  priority: number
  createdBy?: string
  createdAt: string
}

/** 组变量体归一：hub 存 JSON 字符串或数组，消费端统一为数组。 */
export function groupEntries(g: VariableGroup): VariableEntry[] {
  if (Array.isArray(g.variables)) return g.variables
  try {
    return JSON.parse((g.variables as string) || '[]')
  } catch {
    return []
  }
}

export const variableGroupApi = {
  /** 列出服务群下的共享变量组（替代原按组织列）。 */
  listByServiceGroup: (serviceGroupId: string) =>
    http
      .get<Envelope<VariableGroup[]>>(`/service-groups/${encodeURIComponent(serviceGroupId)}/variable-groups`)
      .then(unwrapEnvelope),

  /** 解析当前组件所属的服务群 id（组件页据此列变量组）。 */
  serviceGroupOfComponent: (componentId: string) =>
    http
      .get<Envelope<{ serviceGroupId: string }>>(`/components/${encodeURIComponent(componentId)}/service-group`)
      .then(unwrapEnvelope),

  create: (body: { serviceGroupId: string; name: string; description?: string; variables: VariableEntry[] }) =>
    http.post<Envelope<VariableGroup>>('/variable-groups', body).then(unwrapEnvelope),

  update: (id: string, body: { name: string; description?: string; variables: VariableEntry[] }) =>
    http.put<Envelope<VariableGroup>>(`/variable-groups/${id}`, body).then(unwrapEnvelope),

  remove: (id: string) => http.delete(`/variable-groups/${id}`),

  listBindings: (componentId: string) =>
    http
      .get<Envelope<VariableGroupBinding[]>>(`/components/${encodeURIComponent(componentId)}/variable-group-bindings`)
      .then(unwrapEnvelope),

  bind: (componentId: string, groupId: string, priority = 100) =>
    http
      .post<Envelope<unknown>>(`/components/${encodeURIComponent(componentId)}/variable-group-bindings`, {
        groupId,
        priority,
      })
      .then(unwrapEnvelope),

  unbind: (bindingId: string) => http.delete(`/variable-group-bindings/${bindingId}`),
}
