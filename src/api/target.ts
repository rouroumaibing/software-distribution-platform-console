import { createCrud } from './crud'

export interface Target {
  id: string
  name: string
  vendor: string
  region: string
  /** 目标类型（kubernetes | vm，默认 kubernetes）。 */
  envType: 'kubernetes' | 'vm'
  status: 'online' | 'offline'
  createdAt: string
}

// 2026-12-17 S5：runner 出站回连通道退役，enroll-token / join-bundle 端点已删；
// agentVersion / agentOs / agentArch / lastHeartbeatAt 等列仅 hub 侧历史表保留，console 不再消费。
export const targetApi = {
  ...createCrud<Target>('/targets'),
}
