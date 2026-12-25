import { createCrud } from './crud'

/** 接入方式（hub O-40）：经 credentialRef 引用的凭据直连，agent 不在场。 */
export type TargetAccessMode = 'kubeconfig' | 'ssh'

export interface Target {
  id: string
  name: string
  vendor: string
  region: string
  /** 目标类型（kubernetes | vm，默认 kubernetes）。 */
  envType: 'kubernetes' | 'vm'
  status: 'online' | 'offline'
  /** 接入方式。hub 侧必填、无默认；缺失即 400。 */
  accessMode: TargetAccessMode
  /** 指向 credentials 表的 id；hub 用它取解密后的凭据连接目标。 */
  credentialRef?: string
  createdAt: string
}

/** 登记目标的提交体（console#26）。accessMode 与 credentialRef 由表单收集，
 * hub validateAccessMode 对两者都做非空校验。 */
export interface TargetCreateInput {
  name: string
  vendor: string
  region: string
  envType: 'kubernetes' | 'vm'
  accessMode: TargetAccessMode
  credentialRef: string
}

// 2026-12-17 S5：runner 出站回连通道退役，enroll-token / join-bundle 端点已删；
// 原 agentVersion / agentOs / agentArch / lastHeartbeatAt 列已随 hub#102 物理删除
// （2026-12-25），console 与 hub 均不再有这些字段。
export const targetApi = {
  ...createCrud<Target>('/targets'),
}
