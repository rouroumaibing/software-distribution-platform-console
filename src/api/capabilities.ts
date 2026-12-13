import { http, unwrapEnvelope, type Envelope } from './http'

// 组件粒度 UI 降级的唯一真源（PLANS #30）：hub 把「当前主体在该组件上的有效
// 动作集」原样返回——解析复用强制中间件同一 ResolveComponentActions，UI 降级
// 与服务端 403 永不背离。仅 UX 用途（隐藏/置灰入口），不是安全边界。
// 端点 GET /api/v1/components/:id/capabilities，component:component:read 门禁。
export interface ComponentCapabilities {
  actions: string[]
}

export const capabilitiesApi = {
  get: (componentId: string) =>
    http
      .get<Envelope<ComponentCapabilities>>(`/components/${componentId}/capabilities`)
      .then(unwrapEnvelope),
}
