import { createCrud, type CrudListOptions } from './crud'

// "服务"这个业务实体的前端模块沿用了跟 hub 一样的 catalog 命名,避免跟
// 泛指"后端接口调用层"的 api/ 目录本身产生混淆。
export interface Service {
  id: string
  serviceGroupId: string
  key: string
  name: string
  description?: string
  ownerTeam?: string
  createdAt: string
  updatedAt: string
}

export interface ServiceListOptions extends CrudListOptions {
  serviceGroupId?: string
  orgId?: string
}

const crud = createCrud<Service>('/services')

export const catalogApi = {
  ...crud,
  // 统一列表入口：serviceGroupId / orgId 各自落到 hub 的 scope 端点，
  // 无 scope 时列 /services（hub 按调用者的组织可见域过滤）。
  list: (options: ServiceListOptions = {}) => {
    if (options.orgId) return crud.list({ ...options, path: `/orgs/${options.orgId}/services` })
    if (options.serviceGroupId)
      return crud.list({ ...options, path: `/service-groups/${options.serviceGroupId}/services` })
    return crud.list(options)
  },
}
