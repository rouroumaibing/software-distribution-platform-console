import { http, unwrapEnvelope, type Envelope } from './http'
import { createCrud, type CrudListOptions } from './crud'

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

const crud = createCrud<Component>('/components')

export const componentApi = {
  ...crud,
  list: (options: ComponentListOptions = {}) =>
    crud.list(
      options.serviceId
        ? { ...options, path: `/services/${options.serviceId}/components` }
        : options,
    ),
}
