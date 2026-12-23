import { http, unwrapEnvelope, type Envelope } from './http'

// hub 的权限权威镜像（ACCOUNT-PERMISSION-MODEL §8 #3 / §10 #13）：
// 前端授权相关展示（角色 / 组织）的唯一真相源，禁止读 token 的 realm_access。
// 端点 GET /api/v1/userinfo（handler 注册于 /api/v1 组），鉴权后返回当前主体
// 的身份 + 平台角色 + 组织归属。身份四字段（name/username/email/sub）仍由
// 授权展示数据由本 userinfo 端点聚合返回（角色/绑定等），遵循 OIDC 标准 profile 字段。
export interface UserInfo {
  subject: string
  username?: string
  groups: string[]
  orgs: string[]
  roles: string[]
  // L2 组织管理员组织名集合（ACCESS-CONTROL §1.2 / §6）。
  // 由 hub 从 Keycloak `org_admin` attribute 映射，前端只消费、不解析 token。
  // 当前没有消费方：组织工作台入口已随占位页下线（console#14），字段保留以与 hub wire 一致。
  orgAdmins: string[]
}

export const userinfoApi = {
  // skip401Redirect：App 启动时用 cookie 探测会话，无会话的 401 是正常结果，
  // 不能让拦截器把还在 /login 之外的首次加载踢到登录页（路由守卫自己处理）。
  get: () => http.get<Envelope<UserInfo>>('/userinfo', { skip401Redirect: true }).then(unwrapEnvelope),
}
