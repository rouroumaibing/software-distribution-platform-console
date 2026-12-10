import { http, unwrapEnvelope, type Envelope } from './http'

/**
 * §5.1 变更窗口（平台级特性开关）。enabled=true 时仅允许窗口内触发新运行：
 * 前端在触发弹窗预拦截（提示 + 禁用按钮），hub 在 Trigger 入口强校验（409）。
 */

export interface ChangeWindow {
  enabled: boolean
  start: string // "HH:MM"
  end: string // "HH:MM"
  weekdays?: number[] // 0=周日…6=周六；空 = 每天
}

/** 平台级对象存储对接配置。凭据字段只在写请求中出现，读接口永不回显。 */
export interface ObjectStorageConfig {
  profile: string // minio | obs | oss | cos | s3（仅标识，驱动统一为 s3，均指客户自备存储）
  driver: string // s3
  endpoint: string // host[:port]，不带 scheme
  bucket: string
  region?: string
  secure: boolean
  autoCreateBucket: boolean
  accessKey?: string // 留空 = 沿用已存凭据
  secretKey?: string
  sessionToken?: string
}

export interface ObjectStorageView extends ObjectStorageConfig {
  credentialsSet: boolean
  revision: string
}

/**
 * Agent-op 升级审批超时窗口（B4 审批闸滞留兜底）：pending_approval 超窗自动
 * reject。保存后下个 sweep tick（≤1min）生效，无需重启；界 [60s, 30d]。
 */
export interface AgentOpApprovalTimeout {
  timeoutSeconds: number
}

export const AGENT_OP_APPROVAL_TIMEOUT_MIN = 60
export const AGENT_OP_APPROVAL_TIMEOUT_MAX = 30 * 24 * 3600
export const AGENT_OP_APPROVAL_TIMEOUT_DEFAULT = 24 * 3600

export const platformApi = {
  getChangeWindow: () =>
    http.get<Envelope<ChangeWindow>>('/platform/settings/change-window').then(unwrapEnvelope),
  updateChangeWindow: (cw: ChangeWindow) =>
    http.put<Envelope<ChangeWindow>>('/platform/settings/change-window', cw).then(unwrapEnvelope),
  getAgentOpApprovalTimeout: () =>
    http.get<Envelope<AgentOpApprovalTimeout>>('/platform/settings/agent-op-approval-timeout').then(unwrapEnvelope),
  updateAgentOpApprovalTimeout: (v: AgentOpApprovalTimeout) =>
    http.put<Envelope<AgentOpApprovalTimeout>>('/platform/settings/agent-op-approval-timeout', v).then(unwrapEnvelope),
  getObjectStorage: () =>
    http.get<Envelope<ObjectStorageView | null>>('/platform/settings/object-storage').then(unwrapEnvelope),
  saveObjectStorage: (cfg: ObjectStorageConfig) =>
    http.put<Envelope<ObjectStorageView>>('/platform/settings/object-storage', cfg).then(unwrapEnvelope),
  testObjectStorage: (cfg: ObjectStorageConfig) =>
    http.post<Envelope<{ ok: boolean; endpoint: string; bucket: string }>>('/platform/settings/object-storage/test', cfg).then(unwrapEnvelope),
}

/** "HH:MM" → 当日分钟数；非法返回 NaN。 */
export function hhmmToMinutes(s: string): number {
  const m = /^(\d{2}):(\d{2})$/.exec(s.trim())
  if (!m) return NaN
  const h = Number(m[1])
  const mi = Number(m[2])
  if (h > 23 || mi > 59) return NaN
  return h * 60 + mi
}

/**
 * 与 hub `platform.InWindow` 同语义的 TS 镜像（触发弹窗预拦截用）。
 * 跨零点窗口的凌晨段按「前一天」的星期归属；配置损坏 = fail-closed。
 */
export function inChangeWindow(cw: ChangeWindow, now: Date): boolean {
  if (!cw.enabled) return true
  const start = hhmmToMinutes(cw.start)
  const end = hhmmToMinutes(cw.end)
  if (Number.isNaN(start) || Number.isNaN(end)) return false
  const minutes = now.getHours() * 60 + now.getMinutes()
  const allowed = (d: number): boolean =>
    !cw.weekdays || cw.weekdays.length === 0 || cw.weekdays.includes(d)
  if (start <= end) {
    return minutes >= start && minutes < end && allowed(now.getDay())
  }
  if (minutes >= start) return allowed(now.getDay())
  if (minutes < end) return allowed((now.getDay() + 6) % 7)
  return false
}
