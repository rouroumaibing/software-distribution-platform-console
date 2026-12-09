// 制品/发布视图消费端：GET /releases（ReleaseHandler）。
// 灰度回流（RUNNER-REFLUX-SPEC §3）落地后，release 行的 currentWeight 是
// runner 上报的真实灰度快照（hub 落 rollout_runs），进度口径以真实快照为准。
import { http, type Envelope, type PagedData } from './http'

export interface RolloutRun {
  id: string
  taskRunId: string
  // 所属流水线运行：由 hub 在 List 时从 task_runs 回填（gorm:"-" 不落列）。
  pipelineRunId?: string
  workloadRef: string
  // runner RolloutPhase 全集（ui-12 §4.5：含终态 Failed / RolledBack）。
  phase: 'Progressing' | 'Paused' | 'Healthy' | 'Degraded' | 'RollingBack' | 'Failed' | 'RolledBack' | string
  currentStepIndex: number
  currentWeight: number
  stepHistory?: Array<{ at: string; phase: string; weight: number }>
  startTime?: string
  completionTime?: string
}

export const releaseApi = {
  /** 全局发布列表（发布视图数据源）：state = all|running|paused|succeeded。 */
  listGlobal: (p: { state?: string; page: number; pageSize: number }) =>
    http
      .get<Envelope<PagedData<RolloutRun>>>('/releases', {
        params: { scope: 'global', state: p.state || 'all', page: p.page, pageSize: p.pageSize },
      })
      .then((r) => r.data.data),

  /** 按流水线运行查灰度快照行（发布视图轮询用）。 */
  listByRun: (pipelineRunId: string) =>
    http
      .get<Envelope<PagedData<RolloutRun>>>('/releases', {
        params: { pipelineRunId, scope: 'global', page: 1, pageSize: 50 },
      })
      .then((r) => r.data.data.items),
}
