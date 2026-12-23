import axios from 'axios'
import { useAuthStore } from '@/stores/auth'

// API baseURL 与认证配置同机制运行时注入（config.js / window.__APP_CONFIG__），
// 构建期变量仅作 dev 兜底；最终兜底 '/api/v1'：dev 走 vite proxy(/api)，
// 生产由 nginx /api 反代到 hub。空串同样视为未配置，避免部署漏配时
// axios 用相对路径把 /orgs 打到静态层（GET 得到 index.html、POST 405）。
const runtimeBase = (window as unknown as { __APP_CONFIG__?: Record<string, string> }).__APP_CONFIG__?.VITE_API_BASE_URL
export const http = axios.create({
  baseURL: runtimeBase || import.meta.env.VITE_API_BASE_URL || '/api/v1',
  // BFF 模型（AUTH-ARCHITECTURE.md）：认证凭据是 hub 的 httpOnly session cookie，
  // 浏览器不持 token。withCredentials 让 axios 同源/跨域都带 cookie。
  withCredentials: true,
})

http.interceptors.request.use((config) => {
  // BFF 模型下浏览器不持 token（auth.accessToken 恒为 null），没有 Bearer 可注入；
  // 认证完全靠 httpOnly cookie（withCredentials）。保留拦截器只为将来显式 token 模式留挂钩。
  void useAuthStore()
  return config
})

// 401 统一出口：会话 cookie 过期/失效后，受保护页的任何请求都会拿到 401，
// 原先没有拦截，用户停在原页、每个操作静默失败（#16）。现在与 403 同型处理：
// 清掉本地会话态并回登录页。豁免口：
//   ① 单请求豁免 skip401Redirect（登录、userinfo 探测、权限探测本身不能被踢）；
//   ② 已在 /login 时不重复跳（防循环）。
// 403 统一出口（STATUS #21 / §7.9「权限不足错误态」）：非 200 响应里只有
// 403 语义全局一致 —— 「该账号没有这条资源的权限」，与具体表单无关，所以
// 拦截器直接跳 Forbidden 页；400/404/409 仍由调用方 catch 就地呈现。
// 两个豁免口，防止把「故意探测权限」的调用也踢走：
//   ① 单请求豁免：config 传 skip403Redirect: true（如权限探测、批量探测）；
//   ② 已在 /forbidden 时不重复跳（防循环）。
declare module 'axios' {
  // 挂在 AxiosRequestConfig（InternalAxiosRequestConfig 的父接口）上，
  // 让调用方在请求 config 里直接传 skip403Redirect / skip401Redirect 而不报 TS2353。
  export interface AxiosRequestConfig {
    skip403Redirect?: boolean
    skip401Redirect?: boolean
  }
}
http.interceptors.response.use(
  (resp) => resp,
  (error) => {
    if (
      axios.isAxiosError(error) &&
      error.response?.status === 401 &&
      !error.config?.skip401Redirect &&
      window.location.pathname !== '/login'
    ) {
      useAuthStore().clearSession()
      window.location.assign('/login')
      return Promise.reject(error)
    }
    if (
      axios.isAxiosError(error) &&
      error.response?.status === 403 &&
      !error.config?.skip403Redirect &&
      window.location.pathname !== '/forbidden'
    ) {
      window.location.assign('/forbidden')
    }
    return Promise.reject(error)
  },
)

// isAxiosStatus 判定「这个 rejection 是不是后端返回的该 HTTP 状态码」。
// 供 skip403Redirect 豁免口（auditApi.listForComponent 等）在调用方内联
// 呈现权限态，而不是让拦截器全局跳转。
export function isAxiosStatus(e: unknown, status: number): boolean {
  return axios.isAxiosError(e) && e.response?.status === status
}

// 后端成功响应的统一信封：{ data: T, error? }，分页 data 为 PagedData<T>。
// data 必填：调用方一律经 unwrapEnvelope 取 data，不需要 `as T` / `!` / `?? []` 解包。
// 无 data 的端点（各类 DELETE、read-mark 等）不套 Envelope，直接消费响应状态。
export interface Envelope<T> {
  data: T
  error?: string
}

/** 从响应中取出信封的 data。所有 api/*.ts 的解包统一走这里。 */
export function unwrapEnvelope<T>(res: { data: Envelope<T> }): T {
  return res.data.data
}

export interface PagedData<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

export interface Pagination {
  page?: number
  pageSize?: number
}
