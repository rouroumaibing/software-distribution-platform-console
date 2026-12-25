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
// 原 agentVersion / agentOs / agentArch / lastHeartbeatAt 列已随 hub#102 物理删除
// （2026-12-25），console 与 hub 均不再有这些字段。
export const targetApi = {
  ...createCrud<Target>('/targets'),
}
