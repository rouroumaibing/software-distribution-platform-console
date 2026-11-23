import { createCrud, type CrudListOptions } from './crud'

// "服务"这个业务实体的前端模块沿用了跟 hub 一样的 catalog 命名,避免跟
// 泛指"后端接口调用层"的 api/ 目录本身产生混淆。
export interface Service {
  id: string
  serviceTreeId: string
  key: string
  name: string
  description?: string
  ownerTeam?: string
  createdAt: string
  updatedAt: string
}

export interface ServiceListOptions extends CrudListOptions {
  serviceTreeId?: string
  orgId?: string
}

const crud = createCrud<Service>('/services')

export const catalogApi = {
  ...crud,
  // 统一列表入口：serviceTreeId / orgId 各自落到 hub 的 scope 端点，
  // 无 scope 时列 /services。
  list: (options: ServiceListOptions = {}) => {
    if (options.orgId) return crud.list({ ...options, path: `/orgs/${options.orgId}/services` })
    if (options.serviceTreeId)
      return crud.list({ ...options, path: `/service-trees/${options.serviceTreeId}/services` })
    return crud.list(options)
  },
}
