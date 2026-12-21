// 组件环境配置（每环境一份 values 文档）：hub /components/:id/env-configs/:envId。
//
// 模型：chart 默认值（component_chart_values）+ 环境显式覆盖（overrides）= 部署消费的
// merged 文档。覆盖里删除键 = 恢复默认；写 null = 显式移除子树。secret 不进 values，
// 走 secretRefs（引用目标集群预存的 Secret）。
import { http, unwrapEnvelope, type Envelope } from './http'
import type { ValuesDoc } from '@/utils/valuesdoc'

export type { ValuesDoc }

export interface SecretRef {
  ref: string
  secret: string
  key: string
}

/** GET env-configs/:env 的生效视图：hub 已算好 merged 与各标记。 */
export interface EffectiveConfig {
  version: number
  merged: ValuesDoc
  overrides: ValuesDoc
  chartValues: ValuesDoc
  secretRefs: Record<string, SecretRef>
  /** 被覆盖的叶子路径及其祖先（祖先因含覆盖叶子而被视为已覆盖）。 */
  overridden: string[]
  /** chart 自上次保存后新增、且当前配置未覆盖的键（Go nil slice → wire 上可能是 null）。 */
  newKeys: string[] | null
  /** 覆盖了但 chart 已不存在的键（失效覆盖；wire 上可能是 null）。 */
  staleKeys: string[] | null
  comment?: string
  createdBy?: string
  createdAt: string
}

/** 版本列表行 = hub `ComponentEnvConfig` 整行（含该版 overrides / baseChartValues 快照）。 */
export interface EnvConfigVersionSummary {
  id: string
  componentId: string
  environmentId: string
  version: number
  comment?: string
  overrides: ValuesDoc
  baseChartValues: ValuesDoc
  secretRefs: Record<string, SecretRef>
  createdBy?: string
  createdAt: string
}

/** hub 把叶子渲染成字符串；secret 键显示 `<secret> <ref>`，永不回明文。
 *  wire 字段名是 `from` / `to`（hub Go 字段 FromValue/ToValue 的 json tag），不是 Go 字段名。 */
export interface EnvConfigKeyDiff {
  key: string
  change: 'added' | 'removed' | 'modified'
  from?: string
  to?: string
}

export interface EnvConfigDiff {
  fromVersion: number
  toVersion: number
  keys: EnvConfigKeyDiff[]
  summary: { added: number; removed: number; modified: number }
  identical: boolean
}

function base(componentId: string, envId: string) {
  return `/components/${encodeURIComponent(componentId)}/env-configs/${encodeURIComponent(envId)}`
}

export const envConfigApi = {
  get: (componentId: string, envId: string) =>
    http.get<Envelope<EffectiveConfig>>(base(componentId, envId)).then(unwrapEnvelope),

  /** 整文档替换覆盖集并追加新版本；与最新版相同则 no-op 返回现有版本。 */
  save: (componentId: string, envId: string, payload: { overrides: ValuesDoc; secretRefs?: Record<string, SecretRef>; comment?: string }) =>
    http.put<Envelope<EffectiveConfig>>(base(componentId, envId), payload).then(unwrapEnvelope),

  listVersions: (componentId: string, envId: string) =>
    http.get<Envelope<EnvConfigVersionSummary[]>>(`${base(componentId, envId)}/versions`).then(unwrapEnvelope),

  getVersion: (componentId: string, envId: string, version: number) =>
    http.get<Envelope<EffectiveConfig>>(`${base(componentId, envId)}/versions/${version}`).then(unwrapEnvelope),

  diff: (componentId: string, envId: string, from: number, to: number) =>
    http.get<Envelope<EnvConfigDiff>>(`${base(componentId, envId)}/diff`, { params: { from, to } }).then(unwrapEnvelope),

  /** 组件当前 chart 默认值；无构建记录时 hub 返回 `{}`。 */
  chartValues: (componentId: string) =>
    http.get<Envelope<{ values: ValuesDoc }>>(`/components/${encodeURIComponent(componentId)}/chart-values`).then(unwrapEnvelope),
}
