import type { AxiosRequestConfig } from 'axios'
import { http, unwrapEnvelope, type Envelope, type PagedData, type Pagination } from './http'

// 前端这边的 createCrud 对应的正是 hub 的 common.RegisterCRUD ——后端用泛型
// 把四个标准路由的 handler 收成一行,前端这里用同样的思路把五个标准请求
// （create/get/list/update/remove）收成一个工厂函数。
export interface CrudListOptions extends Pagination {
  /** 非分页过滤参数（scope / scopeId / phase 等）。 */
  query?: Record<string, unknown>
  /** 单请求 axios 配置（如 skip403Redirect，供调用方就地呈现权限态）。 */
  config?: AxiosRequestConfig
  /** 覆盖 list 的路径：同一资源的 scope 端点用它指定，方法名保持 list。 */
  path?: string
}

export function createCrud<T>(basePath: string) {
  return {
    create: (payload: Partial<T>) =>
      http.post<Envelope<T>>(basePath, payload).then(unwrapEnvelope),

    get: (id: string) =>
      http.get<Envelope<T>>(`${basePath}/${id}`).then(unwrapEnvelope),

    update: (id: string, payload: Partial<T>) =>
      http.put<Envelope<T>>(`${basePath}/${id}`, payload).then(unwrapEnvelope),

    remove: (id: string) => http.delete(`${basePath}/${id}`),

    /** 列表原语：默认列 basePath；scope 端点通过 options.path 覆盖路径。 */
    list: (options: CrudListOptions = {}) => {
      const { path, query, config, page, pageSize } = options
      return listPaged<T>(path ?? basePath, { page, pageSize }, query, config)
    },
  }
}

// 非 CRUD 端点的分页列表原语：query 并入请求参数，cfg 透传单请求 axios 配置。
export function listPaged<T>(path: string, pagination?: Pagination, query?: Record<string, unknown>, cfg?: AxiosRequestConfig) {
  return http
    .get<Envelope<PagedData<T>>>(path, { ...cfg, params: { ...(pagination ?? {}), ...(query ?? {}) } })
    .then(unwrapEnvelope)
}
