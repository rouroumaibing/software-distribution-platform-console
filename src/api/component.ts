import { http, unwrapEnvelope, type Envelope } from './http'
import { createCrud, listAllPaged, type CrudListOptions } from './crud'

export interface Component {
  id: string
  serviceId: string
  key: string
  name: string
  repoUrl: string
  defaultBranch: string
  repoSecretRef?: string
  language?: string
  description?: string
  // §6.1 服务树治理字段
  tags?: string // 逗号分隔
  lifecycle?: 'active' | 'frozen' | 'deprecated'
  createdAt: string
  updatedAt: string
}

// ---- §6.1 依赖图 -----------------------------------------------------------

export interface ComponentDependency {
  id: string
  componentId: string
  dependsOnId: string
  createdAt: string
}

export const dependencyApi = {
  list: (componentId: string, direction: 'upstream' | 'downstream' = 'upstream') =>
    http
      .get<Envelope<ComponentDependency[]>>(`/components/${componentId}/dependencies`, {
        params: { direction },
      })
      .then(unwrapEnvelope),
  add: (componentId: string, dependsOnId: string) =>
    http.post(`/components/${componentId}/dependencies`, { dependsOnId }),
  remove: (componentId: string, dependsOnId: string) =>
    http.delete(`/components/${componentId}/dependencies`, { data: { dependsOnId } }),
}

export interface ComponentListOptions extends CrudListOptions {
  serviceId?: string
}

/** `GET /components` 全局列表的行形态：组件身份 + 所属 service / org 的 denormalized 名字。
 *  与 `Component` 不同——这是跨 service 列表，hub 一次 JOIN 查齐，供 `useResourceMap`
 *  单次调用替代「org → service-tree → service → component」逐层遍历。 */
export interface ComponentListItem {
  id: string
  key: string
  name: string
  serviceId: string
  serviceName: string
  orgId: string
  orgName: string
}

export interface ComponentListAllOptions {
  orgId?: string
  serviceId?: string
}

const crud = createCrud<Component>('/components')

export const componentApi = {
  ...crud,
  list: (options: ComponentListOptions = {}) =>
    crud.list(
      options.serviceId
        ? { ...options, path: `/services/${options.serviceId}/components` }
        : options,
    ),
  /** 全局组件列表（跨 service），逐页拉全量。 */
  listAll: (options: ComponentListAllOptions = {}) =>
    listAllPaged<ComponentListItem>('/components', { ...options }),
}
