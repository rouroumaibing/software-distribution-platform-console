import { http, unwrapEnvelope, type Envelope, type PagedData, type Pagination } from './http'
import {
  agentOpStatusLabel,
  agentOpTypeLabel,
  decodeOpEvent,
  isTerminalStatus,
  parseSSERawEvent,
  type AgentOp,
  type AgentOpLog,
  type AgentOpStatus,
  type AgentOpType,
  type OpEvent,
} from '@/utils/agentOp'

export type { AgentOp, AgentOpLog, AgentOpStatus, AgentOpType, OpEvent }
export { agentOpStatusLabel, agentOpTypeLabel, isTerminalStatus, parseSSERawEvent, decodeOpEvent }

export const agentOpApi = {
  get(id: string) {
    return http.get<Envelope<AgentOp>>(`/agent-ops/${id}`).then(unwrapEnvelope)
  },
  listByTarget(targetId: string, p?: Pagination) {
    return http
      .get<Envelope<PagedData<AgentOp>>>(`/targets/${targetId}/agent-ops`, { params: p })
      .then(unwrapEnvelope)
  },
  // 直连执行（§9.5）：command 与 script 至少填一个。
  exec(envId: string, body: { command?: string; script?: string }) {
    return http.post<Envelope<AgentOp>>(`/environments/${envId}/exec`, body).then(unwrapEnvelope)
  },
  // 接入编排（§9.9）：向目标排队一次 runner 安装 / 升级（版本取版本矩阵）。
  install(targetId: string) {
    return http.post<Envelope<AgentOp>>(`/targets/${targetId}/install`).then(unwrapEnvelope)
  },
  upgrade(targetId: string) {
    return http.post<Envelope<AgentOp>>(`/targets/${targetId}/upgrade`).then(unwrapEnvelope)
  },
  // B4 平台自升级审批流：平台级台账（可选 ?status= 过滤，审批中心用 pending_approval）。
  list(status?: string) {
    const params = status ? { status } : undefined
    return http
      .get<Envelope<PagedData<AgentOp>>>(`/agent-ops`, { params })
      .then(unwrapEnvelope)
  },
  // 审批/拒绝（要求平台级 ops:ops:manage；拒绝可带 reason）。
  approve(id: string) {
    return http.post<Envelope<{ id: string; status: string }>>(`/agent-ops/${id}/approve`).then(unwrapEnvelope)
  },
  reject(id: string, reason?: string) {
    return http
      .post<Envelope<{ id: string; status: string }>>(`/agent-ops/${id}/reject`, reason ? { reason } : {})
      .then(unwrapEnvelope)
  },
}

export interface StreamHandlers {
  onStatus?: (op: AgentOp) => void
  onLog?: (log: AgentOpLog) => void
  onEnd?: () => void
  onError?: (err: unknown) => void
}

// SSE 消费端（GET /agent-ops/:id/stream）。
// BFF cookie session 模式：fetch 带 credentials:'include' 让 httpOnly cookie
// 自动随请求；EventSource 无法控制 credentials 故用 fetch 流式读取 + 手动解析。
// 解析逻辑在 utils/agentOp.ts（纯函数，供 node 冒烟直接测）。

// 流式订阅单个 op 的输出与状态变更。返回 AbortController 以便组件卸载时取消。
export function streamAgentOp(id: string, handlers: StreamHandlers): AbortController {
  const ctrl = new AbortController()
  const base = (http.defaults.baseURL || '/api/v1').replace(/\/$/, '')
  const url = `${base}/agent-ops/${id}/stream`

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
      // 累积 buffer，按 SSE 块分隔（\n\n）切分；末尾不足一块的保留到下次。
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
          const ev = decodeOpEvent(parsed.event, parsed.data)
          if (!ev) continue
          if (ev.kind === 'status') handlers.onStatus?.(ev.status!)
          else if (ev.kind === 'log') handlers.onLog?.(ev.log!)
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
