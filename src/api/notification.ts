import { http, unwrapEnvelope, type Envelope } from './http'
import { parseSSERawEvent } from '@/utils/agentOp'

export interface Notification {
  id: string
  type: 'approval' | 'alert' // alert = 平台告警（alerting-rules-design §2.4 第二档）
  title: string
  body: string
  link: string
  createdAt: string
}

export interface NotificationList {
  data: Notification[]
  total: number
  unreadCount?: number
}

// 通知中心（STATUS §2 #7）：铃铛消费的运行中心通知流，当前来源 = 待审批运行。
// 服务端已读游标（RUNNER-REFLUX-SPEC §6）：list 带 unreadCount（服务端时钟），
// markRead 推进 hub 侧游标（只前进不回退）。旧 hub 无 read-mark 端点时
// markRead 请求 404/503，前端自动回退 localStorage 游标。
export const notificationApi = {
  list: (): Promise<NotificationList> =>
    http.get<Envelope<NotificationList>>('/notifications').then((r) => r.data.data),
  markRead: (readAt?: string) =>
    http.post('/notifications/read-mark', readAt ? { readAt } : {}).catch(() => undefined),
}

// ---- §5.2 通知订阅（决策 #5 收敛：本期渠道 = 邮箱） -----------------------

export type SubscriptionEvent =
  | 'approval_required'
  | 'run_finished'
  | 'run_failed'
  | 'alert_firing'

export interface Subscription {
  subject?: string
  email: string
  events: string // 逗号分隔白名单；'' = 默认 approval_required
  enabled: boolean
}

export const subscriptionApi = {
  get: () =>
    http.get<Envelope<Subscription>>('/notifications/subscription').then(unwrapEnvelope),
  update: (sub: Subscription) =>
    http.put<Envelope<Subscription>>('/notifications/subscription', sub).then(unwrapEnvelope),
}

export const SUBSCRIPTION_EVENTS: Array<{ key: SubscriptionEvent; label: string }> = [
  { key: 'approval_required', label: '待我审批（行动项）' },
  { key: 'run_finished', label: '运行成功（终态）' },
  { key: 'run_failed', label: '运行失败 / 取消' },
  { key: 'alert_firing', label: '平台告警（触发时）' },
]

// ---- 通知 SSE（PERFORMANCE-100X P-1）----------------------------------------
// GET /notifications/stream：回放 + 变化推送（payload 与 list 同形），无终态
// 常驻，连接断开即结束。与 run.ts 的 subscribeSSE 同款传输层（fetch +
// credentials:'include'；EventSource 无法控制 credentials 故手动解析）。
// 30s 轮询保留为降级兜底。

export interface NotificationStreamHandlers {
  onNotifications?: (list: NotificationList) => void
  onError?: (err: unknown) => void
}

/** 订阅通知流。返回 AbortController 供组件卸载取消。 */
export function streamNotifications(handlers: NotificationStreamHandlers): AbortController {
  const ctrl = new AbortController()
  const base = (http.defaults.baseURL || '/api/v1').replace(/\/$/, '')
  const url = `${base}/notifications/stream`

  void (async () => {
    try {
      const res = await fetch(url, { credentials: 'include', signal: ctrl.signal })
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
          if (parsed.event !== 'notifications') continue
          try {
            handlers.onNotifications?.(JSON.parse(parsed.data) as NotificationList)
          } catch {
            // 坏块跳过，流保持
          }
        }
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') return
      handlers.onError?.(err)
    }
  })()
  return ctrl
}
