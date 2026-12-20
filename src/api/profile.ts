import { http, unwrapEnvelope, type Envelope } from './http'

/**
 * 个人信息（/me/profile）：身份真源是 Keycloak，hub 不存用户表。
 * `PUT /me/profile` 由 hub 代理写 KC（仅 name / email；username 是登录名，不可自改）。
 * 主体 = token `sub`，服务端只允许改自己，body 不带 user id。
 */
export interface ProfileUpdate {
  /** 显示名。hub 拆成 KC 的 firstName / lastName。 */
  name: string
  email: string
}

export const profileApi = {
  update: (payload: ProfileUpdate) =>
    http.put<Envelope<{ updated: true }>>('/me/profile', payload).then(unwrapEnvelope),
}
