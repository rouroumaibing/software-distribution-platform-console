// 枚举值 → 产品语言的统一入口（console#23）。
//
// 此前「英文值→中文」映射散落在 utils/ 与 api/ 的 5 个文件里，模板里一旦
// 忘记走映射就直接渲染英文值——同一行「中文标签 + 英文值」混排（如「类型」
// 旁显示 `Build`、「状态」旁显示 `active`）。本文件是新增映射的落点，并
// re-export 既有的几份，模板侧统一从 `@/constants/labels` 取，不再各处 import。
//
// 规则：`Record<Enum, string>` 全覆盖（TS 在枚举扩值时编译期报缺），
// 未知值兜底回显原值（`labelOf`），不吞成空串。

import type { ClusterRoleName, ClusterSubjectKind } from '@/api/clusterPermission'
import type { EnvType } from '@/api/environment'

/** 集群权限 · 主体类型（user / group / org）。 */
export const SUBJECT_KIND_LABEL: Record<ClusterSubjectKind, string> = {
  user: '用户',
  group: '用户组',
  org: '组织',
}

/** 集群权限 · 角色名（admin / ops / dev / readonly / custom）。 */
export const CLUSTER_ROLE_LABEL: Record<ClusterRoleName, string> = {
  admin: '管理员',
  ops: '运维',
  dev: '开发',
  readonly: '只读',
  custom: '自定义',
}

/** 集群权限 · 绑定状态。 */
export const CLUSTER_BINDING_STATUS_LABEL: Record<'active' | 'revoked', string> = {
  active: '生效中',
  revoked: '已吊销',
}

/** 环境 · 类型（test / production）。 */
export const ENV_TYPE_LABEL: Record<EnvType, string> = {
  test: '测试环境',
  production: '生产环境',
}

/** 通用兜底：查表命中回中文，未命中（枚举扩值 / 脏数据）回显原值而非空串。 */
export function labelOf<T extends string>(map: Record<string, string>, v: T | undefined): string {
  if (!v) return ''
  return map[v] ?? v
}

// ---- 既有映射 re-export（定义仍在原处，避免循环依赖；模板从此处统一取）----

export { CREDENTIAL_TYPE_LABEL, credentialTypeLabel, credentialScopeLabel } from '@/utils/credential'
export { TASK_TYPE_META, TASK_INTENT_LABEL } from '@/utils/pipeline'
export { ENV_ACCESS_LABEL, ENV_STATUS_META } from '@/api/environment'
