import { http, unwrapEnvelope, type Envelope } from './http'
import { createCrud, type CrudListOptions } from './crud'

// §7.12 环境对接配置：环境数据与 hub 侧环境模型对齐（access / accessConfig /
// status / groupId 均为后端新增字段，旧前端只有 targetId/namespace/type）。
// 接入方式只有两条活通道（hub validateAccess 只接受 kubeconfig / ssh）；
// agent 回连通道已随 runner 常驻部署退役。
export type EnvAccess = 'kubeconfig' | 'ssh'
export type EnvType = 'test' | 'production'
export type EnvStatus =
  | 'unconfigured' // 未配置
  | 'configured_unverified' // 已配置·未验证
  | 'verified' // 验证通过
  | 'failed' // 验证失败

export interface SSHEntry {
  host: string
  port?: number
  user: string
  authType?: 'password' | 'key'
  secretRef?: string
  bastion?: string
}

// 接入方式相关的非敏感配置（敏感凭据只存引用，见 §7.12.4）。
export interface EnvAccessConfig {
  kubeSource?: 'ref' | 'paste' | 'manual' // 凭据来源三选一
  kubeCredRef?: string // 引用凭据库中的一条 kubeconfig 凭据 id
  kubeServer?: string // 手工填写的 apiserver 地址（非敏感）
  kubeInsecureSkipTLS?: boolean
  kubeCurrentContext?: string
  kubeDefaultNS?: string
  sshSecretRef?: string // 引用凭据库中的一条 ssh 凭据 id
  sshSudo?: boolean
  sshTargets?: SSHEntry[]
}

export interface Environment {
  id: string
  componentId: string
  key: string
  name: string
  targetId: string
  type: EnvType
  namespace: string
  // —— §7.12 新增 ——
  access: EnvAccess
  groupId?: string
  accessConfig?: EnvAccessConfig
  status: EnvStatus
  lastTestAt?: string
  lastTestResult?: string // hub 落库的 JSON 字符串，用 parseTestReport 解析
  createdAt: string
  updatedAt?: string
}

// POST /environments/:id/test 的返回形状（§7.12.5 逐项 checklist）。
export interface TestItem {
  name: string
  status: 'pass' | 'fail' | 'skip'
  detail?: string
}

export interface TestReport {
  access: EnvAccess
  items: TestItem[]
  passed: number
  total: number
  status: EnvStatus
  testedAt: string
}

/** lastTestResult 是 JSON 字符串（hub 暂存 API 形状，后端改造前前端负责解析）。 */
export function parseTestReport(raw?: string): TestReport | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as TestReport) : null
  } catch {
    return null
  }
}

// 环境分组（§7.3/§7.12）：组件下的环境归类，可为空（ungrouped 是合法状态）。
export interface EnvironmentGroup {
  id: string
  componentId: string
  name: string
  description?: string
  orderIndex: number
  createdAt: string
}

function httpPost<T>(path: string, payload?: unknown) {
  return http.post<Envelope<T>>(path, payload).then(unwrapEnvelope)
}

function httpPut<T>(path: string, payload?: unknown) {
  return http.put<Envelope<T>>(path, payload).then(unwrapEnvelope)
}

export interface EnvironmentListOptions extends CrudListOptions {
  componentId?: string
}

const envCrud = createCrud<Environment>('/environments')

export const environmentApi = {
  ...envCrud,
  list: (options: EnvironmentListOptions = {}) =>
    envCrud.list(
      options.componentId
        ? { ...options, path: `/components/${options.componentId}/environments` }
        : options,
    ),
  // 逐项连接测试（§7.12.5），返回维度清单并持久化到环境状态机。
  test: (id: string) => httpPost<TestReport>(`/environments/${id}/test`),
}

export interface EnvironmentGroupListOptions extends CrudListOptions {
  componentId?: string
}

const groupCrud = createCrud<EnvironmentGroup>('/environment-groups')

export const environmentGroupApi = {
  ...groupCrud,
  list: (options: EnvironmentGroupListOptions = {}) =>
    groupCrud.list(
      options.componentId
        ? { ...options, path: `/components/${options.componentId}/environment-groups` }
        : options,
    ),
  create: (payload: { componentId: string; name: string; description?: string; orderIndex?: number }) =>
    httpPost<EnvironmentGroup>('/environment-groups', payload),
  update: (id: string, payload: Partial<EnvironmentGroup>) =>
    httpPut<EnvironmentGroup>(`/environment-groups/${id}`, payload),
}

// §7.12.6 环境状态机 → 树/面板上的状态点 + 文案。
// 未配置用灰点、已配置·未验证用琥珀点，二者文案与色值都不同。
export const ENV_STATUS_META: Record<EnvStatus, { label: string; dot: string }> = {
  unconfigured: { label: '未配置', dot: '#9aa0a6' },
  configured_unverified: { label: '已配置·未验证', dot: '#c9a227' },
  verified: { label: '验证通过', dot: '#1e8e3e' },
  failed: { label: '验证失败', dot: '#b06000' },
}

export const ENV_ACCESS_LABEL: Record<EnvAccess, string> = {
  kubeconfig: 'kubeconfig 直连',
  ssh: 'SSH 直连（非容器目标）',
}
