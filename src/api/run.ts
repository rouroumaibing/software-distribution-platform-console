import { http, unwrapEnvelope, type Envelope } from './http'
import { listAllPaged, listPaged } from './crud'
import type { Pagination } from './http'
import type { Pipeline, PipelineTaskType } from './pipeline'
import { parseSSERawEvent } from '@/utils/sse'
import { groupRunsPerPipeline } from '@/utils/run'

// 运行级六相位：发布视图复用它，没有独立的 release phase；
// Rollout 的 Paused 属于任务级 Rollout 状态，不在本枚举内，运行列表不提供 Paused 筛选。
export type PipelineRunPhase =
  | 'Pending'
  | 'Running'
  | 'WaitingApproval'
  | 'Succeeded'
  | 'Failed'
  | 'Cancelled'

export type TaskRunPhase = 'Pending' | 'Running' | 'Succeeded' | 'Failed' | 'Skipped'

export interface PipelineRun {
  id: string
  pipelineId: string
  targetId: string
  crName: string
  crNamespace: string
  commitSha?: string
  pipelineVersion: number
  phase: PipelineRunPhase
  triggeredBy?: string
  // 触发方式（ui-12 §4.3）：manual / cron / webhook / event —— 触发人列旁的结构化来源。
  triggerSource?: 'manual' | 'cron' | 'webhook' | 'event'
  startTime?: string
  completionTime?: string
  message?: string
  createdAt: string
  // 服务端 JOIN 的归属名（hub `GET /runs` 行形态）：运行中心直接用行内字段渲染，
  // 不再另拉全局资源索引。归属链任一环已软删时 name 为空串、id 为零 UUID。
  pipelineName?: string
  componentId?: string
  componentName?: string
  componentKey?: string
  serviceId?: string
  serviceName?: string
  orgName?: string
}

/** 运行中心「组件」下拉的一行：当前筛选条件下有运行记录的组件。 */
export interface RunComponentFacet {
  componentId: string
  componentName: string
  serviceId: string
  serviceName: string
  orgId: string
  orgName: string
}

export interface TaskRun {
  id: string
  pipelineRunId: string
  taskName: string
  stageName: string
  type: PipelineTaskType
  phase: TaskRunPhase
  retryCount: number
  exitCode?: number
  startTime?: string
  completionTime?: string
  logsRef?: string
  message?: string
}

// 单条流式子日志块(后端 task_run_logs 表,G2 端点落地)。
// 任务执行历史（hub GET /runs/:id/tasks/:name/attempts）：每次重跑前被归档的
// 终态代际；uid 是 TaskRun CR 的 Kubernetes UID，作为代际身份。当前代仍在
// TaskRun 行里，不在本列表（当前态 / 历史分离）。
export interface TaskRunAttempt {
  id: string
  taskRunId: string
  phase: TaskRunPhase
  exitCode?: number
  retryCount: number
  startTime?: string
  completionTime?: string
  message?: string
  operator?: string
  createdAt: string
}

export interface TaskRunLog {
  id: string
  pipelineRunId: string
  taskName: string
  stream?: string // stdout | stderr
  chunk: string
  createdAt: string
}

// 运行参数(按 name/value 注入任务 command/args/env)。
export interface Param {
  name: string
  value: string
}

// 触发运行的请求体(与 hub TriggerRequest 对齐)。
export interface TriggerRequest {
  /** 部署到哪个环境（hub#117 首选路径）。命名空间由环境行决定。 */
  environmentId?: string
  /** 一次扇出多环境，每环境一条独立 run；设置时忽略 environmentId / targetId(s)。 */
  environmentIds?: string[]
  /** @deprecated 目标退役中（hub#117），兼容期仍接受；新调用方改用 environmentId。 */
  targetId?: string
  /** @deprecated 见 targetId。 */
  targetIds?: string[] // 多环境扇出,忽略 targetId
  /** 环境路径下忽略（命名空间取环境行）。 */
  targetNamespace?: string
  repoUrl?: string
  repoRef?: string
  repoPath?: string
  params?: Param[]
  commitSha?: string
  triggeredBy?: string
}

/**
 * 组件下「每条流水线各取最近 K 条运行」，一次请求取回后本地分组（console#11）。
 * 此前四个组件 Tab 在循环里逐条流水线 await listByPipeline → N 个串行请求。
 *
 * 取数上限：流水线数 N × 每条 K 条，封顶 cap（hub 按 created_at desc 返回）。
 * 若某条流水线的运行数远超其他，一页可能装不下其他流水线的最新运行——这是有意的
 * 权衡（issue #11 方案 1）：组件页是概览，极端分布下少显示一两条可接受；
 * 需要精确「每条最新」时推动 hub 提供 perPipeline 端点。
 *
 * @param pipelines 该组件的流水线（用于 pipelineName 与分组键）；运行按 pipelineId 关联。
 */
export async function listRecentRunsByComponent(
  componentId: string,
  pipelines: Pick<Pipeline, 'id' | 'name'>[],
  perPipeline: number,
  cap = 200,
): Promise<(PipelineRun & { pipelineName: string })[]> {
  const want = Math.min(Math.max(pipelines.length * perPipeline, perPipeline), cap)
  const all = await listAllPaged<PipelineRun>(
    '/runs',
    { componentId },
    undefined,
    Math.ceil(want / 100) + 1,
  )
  return groupRunsPerPipeline(all, pipelines, perPipeline)
}

export const runApi = {
  // 触发运行：POST /pipelines/:id/runs 恒返回 PipelineRun[]。
  // targetIds 扇出时一条请求产出多条 run，取哪一条由调用方决定；API 层不取首元素。
  trigger: (pipelineId: string, payload: TriggerRequest) =>
    http.post<Envelope<PipelineRun[]>>(`/pipelines/${pipelineId}/runs`, payload).then(unwrapEnvelope),

  get: (id: string) => http.get<Envelope<PipelineRun>>(`/runs/${id}`).then(unwrapEnvelope),

  // skip403Redirect 透传：dashboard 等调用方需就地呈现 403 错误态时用。
  listByPipeline: (pipelineId: string, p?: Pagination, cfg?: { skip403Redirect?: boolean }) =>
    listPaged<PipelineRun>(`/pipelines/${pipelineId}/runs`, p, undefined, cfg),

  // 全局运行列表（运行中心）：跨 pipeline 巡视，phase / componentId / createdAfter /
  // triggeredBy / assignee 均为可选过滤（createdAfter = ISO 时间戳，只返回该时刻之后的运行，
  // hub 端点已支持）。assignee 只接受 'me'（N-2 收口）：按审批中心同一身份谓词筛
  // 「待我审批」的运行，主体由 hub 从登录态解析，前端不能指定他人。
  // componentId 是流水线列表「最近运行」列要的：**一次**取回该组件下全部运行，
  // 客户端按 pipelineId 分组取最新 —— 否则每条流水线各打一次 → N+1。
  listAll: (
    p?: Pagination & { phase?: string; componentId?: string; createdAfter?: string; triggeredBy?: string; assignee?: 'me' },
    cfg?: { skip403Redirect?: boolean },
  ) => listPaged<PipelineRun>('/runs', p, undefined, cfg),

  /** 组件下拉：与 listAll 同一过滤参数（componentId 由 hub 忽略），返回去重的组件集。 */
  facets: async (p?: Pagination & { phase?: string; createdAfter?: string; triggeredBy?: string; assignee?: 'me' }) => {
    type FacetEnvelope = Envelope<{ items: RunComponentFacet[]; total: number }>
    const r = await http.get<FacetEnvelope>('/runs/facets', { params: p })
    return unwrapEnvelope(r)
  },

  listTasks: (runId: string) =>
    http.get<Envelope<TaskRun[]>>(`/runs/${runId}/tasks`).then(unwrapEnvelope),

  // 轻量进度轮询(高频):返回 { phase, message, tasks[] }。
  progress: (runId: string) =>
    http
      .get<Envelope<{ phase: PipelineRunPhase; message?: string; tasks: TaskRun[] }>>(
        `/runs/${runId}/progress`,
      )
      .then(unwrapEnvelope),

  // 重新投递卡住/失败的运行。
  redispatch: (runId: string) =>
    http.post<Envelope<unknown>>(`/runs/${runId}/redispatch`).then(unwrapEnvelope),

  // 提交审批决策(Approval 类型任务暂停时)。
  approve: (
    pipelineId: string,
    runId: string,
    taskName: string,
    decision: { approved: boolean; reason?: string; approver?: string },
  ) =>
    http
      .post<Envelope<unknown>>(
        `/pipelines/${pipelineId}/runs/${runId}/tasks/${taskName}/decision`,
        decision,
      )
      .then(unwrapEnvelope),

  // 读取运行/任务日志(G2 端点 GET /runs/:id/log 或 /runs/:id/tasks/:name/log)。
  // 不传 taskName 读取运行级(__run__)日志。
  logs: (runId: string, taskName?: string, p?: Pagination) => {
    const path = taskName
      ? `/runs/${encodeURIComponent(runId)}/tasks/${encodeURIComponent(taskName)}/log`
      : `/runs/${encodeURIComponent(runId)}/log`
    return listPaged<TaskRunLog>(path, p ?? { page: 1, pageSize: 500 })
  },

  // Rollout 发布控制(G4 端点 POST /runs/:id/tasks/:name/rollout)。
  // action: pause(暂停在当前权重) | promote(晋升/推进下一步) | rollback(回滚到 0%)。
  // reason/ticket 为高危操作结构化审计上下文（ui-12 §4.4，hub 落 audit_log）。
  rollout: (
    runId: string,
    taskName: string,
    action: 'pause' | 'promote' | 'rollback',
    audit?: { reason?: string; ticket?: string },
  ) =>
    http
      .post<Envelope<unknown>>(`/runs/${encodeURIComponent(runId)}/tasks/${encodeURIComponent(taskName)}/rollout`, {
        action,
        ...audit,
      })
      .then(unwrapEnvelope),

  // 取消运行(POST /runs/:id/cancel)：停掉 Pending/Running/WaitingApproval 的 run，
  // Runner 会把它置为 Cancelled 并清掉在途 TaskRun。终态 run 后端返回 409。
  cancel: (runId: string) =>
    http.post<Envelope<unknown>>(`/runs/${encodeURIComponent(runId)}/cancel`).then(unwrapEnvelope),

  // 单任务重跑(POST /runs/:id/tasks/:name/rerun)：只重跑该任务及其下游，
  // 不重投整个 run —— 对应 Hub 侧 C-07（Runner 的 rerun handler 早已就绪）。
  // 与 redispatch(整 run 重投) 是两个不同颗粒度：前者换发新 per-run token 并
  // 产生新 TaskRun 代际，后者复用同名 CR 幂等、只刷新 token。
  rerunTask: (runId: string, taskName: string) =>
    http
      .post<Envelope<unknown>>(
        `/runs/${encodeURIComponent(runId)}/tasks/${encodeURIComponent(taskName)}/rerun`,
      )
      .then(unwrapEnvelope),

  // 任务历史代际(GET /runs/:id/tasks/:name/attempts)：按首次上报顺序返回
  // 被归档的旧代；当前代从 listTasks 取。纯读端点，失败时视图降级为空列表。
  taskAttempts: (runId: string, taskName: string) =>
    http
      .get<Envelope<{ attempts: TaskRunAttempt[] }>>(
        `/runs/${encodeURIComponent(runId)}/tasks/${encodeURIComponent(taskName)}/attempts`,
      )
      .then((r) => unwrapEnvelope(r).attempts),
}

// ---- 运行级日志 SSE（ui-12 §5.5 / N-27）-------------------------------------
// GET /runs/:id/log/stream：回放历史 + 增量轮询，run 终态后端发 end 关闭。
// BFF cookie session 模式：fetch 带 credentials:'include' 让 httpOnly cookie
// 自动随请求；EventSource 无法控制 credentials 故用 fetch 流式读取 +
// 手动解析（parseSSERawEvent 纯函数在 utils/sse.ts）。

export interface RunLogStreamHandlers {
  onLog?: (chunk: TaskRunLog) => void
  onEnd?: () => void
  onError?: (err: unknown) => void
}

/** 订阅一个运行的日志流。返回 AbortController 供组件卸载取消。 */
export function streamRunLogs(runId: string, handlers: RunLogStreamHandlers): AbortController {
  const ctrl = new AbortController()
  const base = (http.defaults.baseURL || '/api/v1').replace(/\/$/, '')
  const url = `${base}/runs/${encodeURIComponent(runId)}/log/stream`

  void (async () => {
    try {
      const res = await fetch(url, {
        credentials: 'include',
        signal: ctrl.signal,
      })
      if (!res.ok || !res.body) {
        handlers.onError?.(new Error(`stream http ${res.status}`))
        return
      }
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let sep: number
        while ((sep = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, sep)
          buffer = buffer.slice(sep + 2)
          const parsed = parseSSERawEvent(block)
          if (!parsed) continue
          if (parsed.event === 'end') {
            // 显式释放流锁：服务端发 end 后不再读，避免连接悬挂。
            void reader.cancel().catch(() => {})
            handlers.onEnd?.()
            return
          }
          if (parsed.event === 'log') {
            try {
              const chunk = JSON.parse(parsed.data) as TaskRunLog
              handlers.onLog?.(chunk)
            } catch {
              // 坏块跳过，流保持
            }
          }
        }
      }
      decoder.decode() // 末次 flush：清出 decoder 内残存字节后流自然结束
      handlers.onEnd?.()
    } catch (err) {
      if ((err as Error).name === 'AbortError') return
      handlers.onError?.(err)
    }
  })()

  return ctrl
}

// ---- 通用 SSE 订阅（PERFORMANCE-100X P-1）-----------------------------------
// 与 streamRunLogs 同款传输层：fetch + credentials:'include' + 手动解析。
// hub 端均为「回放 + 变化推送」的轮询式 SSE，payload 与对应 REST 端点同形。

interface SSEEventHandlers {
  onEvent?: (event: string, data: unknown) => void
  onEnd?: () => void
  onError?: (err: unknown) => void
}

function subscribeSSE(url: string, handlers: SSEEventHandlers): AbortController {
  const ctrl = new AbortController()
  void (async () => {
    try {
      const res = await fetch(url, {
        credentials: 'include',
        signal: ctrl.signal,
      })
      if (!res.ok || !res.body) {
        handlers.onError?.(new Error(`stream http ${res.status}`))
        return
      }
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let sep: number
        while ((sep = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, sep)
          buffer = buffer.slice(sep + 2)
          const parsed = parseSSERawEvent(block)
          if (!parsed) continue
          if (parsed.event === 'end') {
            // 显式释放流锁：服务端发 end 后不再读，避免连接悬挂。
            void reader.cancel().catch(() => {})
            handlers.onEnd?.()
            return
          }
          try {
            handlers.onEvent?.(parsed.event, JSON.parse(parsed.data))
          } catch {
            // 坏块跳过，流保持
          }
        }
      }
      decoder.decode() // 末次 flush：清出 decoder 内残存字节后流自然结束
      handlers.onEnd?.()
    } catch (err) {
      if ((err as Error).name === 'AbortError') return
      handlers.onError?.(err)
    }
  })()
  return ctrl
}

export interface RunProgress {
  phase: PipelineRunPhase
  message?: string
  tasks: TaskRun[]
}

export interface RunProgressStreamHandlers {
  onProgress?: (p: RunProgress) => void
  onEnd?: () => void
  onError?: (err: unknown) => void
}

/** 订阅运行进度流（GET /runs/:id/progress/stream）。返回 AbortController。 */
export function streamRunProgress(runId: string, handlers: RunProgressStreamHandlers): AbortController {
  const base = (http.defaults.baseURL || '/api/v1').replace(/\/$/, '')
  const url = `${base}/runs/${encodeURIComponent(runId)}/progress/stream`
  return subscribeSSE(url, {
    onEvent: (event, data) => {
      if (event === 'progress') handlers.onProgress?.(data as RunProgress)
    },
    onEnd: handlers.onEnd,
    onError: handlers.onError,
  })
}

export interface SnapshotStreamHandlers {
  onSnapshots?: (rows: unknown[]) => void
  onEnd?: () => void
  onError?: (err: unknown) => void
}

/** 订阅灰度快照流（GET /releases/snapshot/stream?pipelineRunId=…）。 */
export function streamReleaseSnapshots(
  pipelineRunId: string,
  handlers: SnapshotStreamHandlers,
): AbortController {
  const base = (http.defaults.baseURL || '/api/v1').replace(/\/$/, '')
  const url = `${base}/releases/snapshot/stream?pipelineRunId=${encodeURIComponent(pipelineRunId)}`
  return subscribeSSE(url, {
    onEvent: (event, data) => {
      if (event === 'snapshots') handlers.onSnapshots?.(data as unknown[])
    },
    onEnd: handlers.onEnd,
    onError: handlers.onError,
  })
}
