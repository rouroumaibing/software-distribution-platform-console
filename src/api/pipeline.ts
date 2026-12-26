import { http, unwrapEnvelope, type Envelope } from './http'
import { createCrud, type CrudListOptions } from './crud'
import type { DerivedTaskType, ParamDecl, StageExecutionMode } from '@/utils/pipeline'

// 类型与派发规则以 utils/pipeline.ts 为唯一真源，api 层只再导出，保持
// 「api 层是对 hub JSON 的镜像」这一既有布局。
export type PipelineTaskType = DerivedTaskType
export type { ParamDecl }

export interface Pipeline {
  id: string
  componentId: string
  name: string
  kind: 'build' | 'release' | 'custom'
  description?: string
  version: number
  // 环境作用域（kubernetes | vm）：流水线在哪一类目标上执行。创建时确定、编辑器
  // 继承；决定子任务哪些字段有语义（见 utils/task-fields.ts）。旧数据为空 = kubernetes。
  envType?: 'kubernetes' | 'vm'
  // 运行时参数声明（ui-12 §5.3）：hub pipelines.params（[]ParamDecl JSON），
  // 驱动触发弹窗表单；编辑器在「编辑信息」弹窗维护，PUT /pipelines/:id 一并落库。
  params?: ParamDecl[]
  createdAt: string
  updatedAt: string
}

export interface PipelineStage {
  id: string
  pipelineId: string
  name: string
  sequence: number
  // 阶段内子任务并行 / 串行（hub pipeline_stages.execution_mode，migrations/0010）。
  // runner 侧 serial 调度已生效（pipelinerun_controller.go 的 serialBlocked，C-06）：
  // serial 阶段内子任务严格按序执行，UI 文案可如实描述「串行执行已生效」。
  executionMode: StageExecutionMode
}

// PUT /pipelines/:id/stages 的一行：阶段终态位置 + 可选的执行模式。
export interface StageMove {
  id: string
  sequence: number
  executionMode?: StageExecutionMode
}

// Release 配置：声明式施加一个软件单元，chart 与 manifest 二选一。
// 字段契约：本接口原样存进 pipeline_task_templates.json，触发时由 hub
// templateToTaskSpec 解进 runner 的 ReleaseSpec，字段名与 runnerapi 严格一致。
export interface ReleaseConfig {
  chart?: {
    repoURL?: string // runner ChartSource.repoURL
    name?: string // chart 名称
    version?: string // chart 版本（可写 ${参数key}）
  }
  values?: Record<string, string> // 注入 values（可写 ${参数key}）
  manifest?: { content: string } // runner ManifestSource，YAML 文本
}

// 重试策略（runnerapi.RetryPolicy）。maxRetries=0 表示不重试。
export interface RetryPolicy {
  maxRetries?: number
  backoff?: string // 如 "30s"；留空 = 立即重试
}

// 审批卡点配置（runnerapi.ApprovalConfig）：字段名与 runner 严格一致。
export interface ApprovalConfig {
  /** 需要几名不同审批人通过（runner 侧 Minimum=1）。 */
  requiredApprovals?: number
  /** 允许的审批人（邮箱 / 用户 ID，由 hub 校验）。留空 = 有项目权限者均可。 */
  allowedApprovers?: string[]
  /** 超时未决策即自动失败；0 = 无限等待。 */
  timeoutSeconds?: number
  /** console 侧补充的自由说明（非 runner 字段）。 */
  description?: string
}

/** 容器资源请求 / 上限（镜像 runner 的 corev1.ResourceRequirements）。 */
export interface TaskResources {
  requests?: { cpu?: string; memory?: string }
  limits?: { cpu?: string; memory?: string }
}

export interface PipelineTaskTemplate {
  id: string
  stageId: string
  name: string
  type: PipelineTaskType
  displayOrder: number
  image?: string
  // Build 类型：内联命令（优先于 scriptPath）。例如 command=["pytest"], args=["-q"]
  command?: string[]
  args?: string[]
  // Build 类型配置
  scriptPath?: string
  scriptArgs?: string[]
  produces?: string[]
  consumes?: string[]
  // G-4：特权模式（dind/cind 构建镜像需要），opt-in
  privileged?: boolean
  /** 任务容器资源（k8s quantity 字符串）。留空 = 使用平台默认值。 */
  resources?: TaskResources
  // Release 类型配置
  releaseConfig?: ReleaseConfig
  // Approval 类型配置
  approvalConfig?: ApprovalConfig
  // 重试策略（Build / Release 均可带）
  retryPolicy?: RetryPolicy
  // 金丝雀 / 渐进式发布（Release 类型，序列化为 runner 的 RolloutSpec）
  rolloutConfig?: Record<string, unknown>
  timeoutSeconds: number
}

export interface PipelineListOptions extends CrudListOptions {
  componentId?: string
}

const crud = createCrud<Pipeline>('/pipelines')

// ---------------------------------------------------------------------------
// 版本历史 / 对比 / 回滚（C-09，与 hub internal/pipeline/models/version.go 对齐）
// ---------------------------------------------------------------------------

/** 列表视图的版本摘要（**不含**快照体 —— 体可能很大，列表不搬它）。 */
export interface PipelineVersionSummary {
  version: number
  createdBy?: string
  createdAt: string
  stages: number
  tasks: number
  /** 与上一版（更老的那一版）的体是否完全相同。**缺省 = 未知**（上一版不在本次窗口内），
   *  不是 false —— 把"未知"渲染成"有变化"会凭空吓人。 */
  identicalToPrevious?: boolean
  isCurrent: boolean
}

/** 快照体（hub models.Snapshot）。只用于"看某一版长什么样"。 */
export interface PipelineVersionSnapshot {
  pipelineId: string
  name: string
  kind: string
  description?: string
  stages: {
    name: string
    sequence: number
    executionMode: string
    tasks: { name: string; type: string; displayOrder: number; image?: string }[]
  }[]
}

export interface PipelineVersionRow {
  id: string
  pipelineId: string
  version: number
  snapshot: PipelineVersionSnapshot
  createdBy?: string
  createdAt: string
}

export type VersionChange = 'added' | 'removed' | 'modified'

export interface VersionFieldChange {
  field: string
  from: string
  to: string
}

export interface VersionStageDiff {
  name: string
  change: VersionChange
  fields?: VersionFieldChange[]
}

export interface VersionTaskDiff {
  stage: string
  name: string
  change: VersionChange
  fields?: VersionFieldChange[]
}

export interface VersionDiffSummary {
  stagesAdded: number
  stagesRemoved: number
  stagesModified: number
  tasksAdded: number
  tasksRemoved: number
  tasksModified: number
}

export interface PipelineVersionDiff {
  fromVersion: number
  toVersion: number
  fromCreatedAt: string
  toCreatedAt: string
  stages: VersionStageDiff[]
  tasks: VersionTaskDiff[]
  summary: VersionDiffSummary
  identical: boolean
}

export interface VersionRollbackResult {
  pipelineId: string
  restoredVersion: number
  newVersion: number
  stages: number
  tasks: number
}

export const pipelineApi = {
  ...crud,
  // 统一列表入口：无 componentId 列全局 /pipelines；带 componentId 走组件 scope 端点。
  list: (options: PipelineListOptions = {}) =>
    crud.list(
      options.componentId
        ? { ...options, path: `/components/${options.componentId}/pipelines` }
        : options,
    ),

  // ---- stages ----
  createStage: (pipelineId: string, payload: Partial<PipelineStage>) =>
    http.post<Envelope<PipelineStage>>(`/pipelines/${pipelineId}/stages`, payload).then(unwrapEnvelope),
  listStages: (pipelineId: string) =>
    http.get<Envelope<PipelineStage[]>>(`/pipelines/${pipelineId}/stages`).then(unwrapEnvelope),
  updateStage: (id: string, payload: Partial<PipelineStage>) =>
    http.put<Envelope<PipelineStage>>(`/stages/${id}`, payload).then(unwrapEnvelope),
  // 阶段顺序的唯一写入口：交该流水线全部活跃阶段的终态顺序，hub 单事务落库。
  // executionMode 可随同一请求一并更新（不传 = 不改）。
  reorderStages: (pipelineId: string, moves: StageMove[]) =>
    http.put<Envelope<PipelineStage[]>>(`/pipelines/${pipelineId}/stages`, moves).then(unwrapEnvelope),
  deleteStage: (id: string) => http.delete(`/stages/${id}`),

  // ---- task templates ----
  createTask: (stageId: string, payload: Partial<PipelineTaskTemplate>) =>
    http.post<Envelope<PipelineTaskTemplate>>(`/stages/${stageId}/tasks`, payload).then(unwrapEnvelope),
  listTasks: (stageId: string) =>
    http.get<Envelope<PipelineTaskTemplate[]>>(`/stages/${stageId}/tasks`).then(unwrapEnvelope),
  updateTask: (id: string, payload: Partial<PipelineTaskTemplate>) =>
    http.put<Envelope<PipelineTaskTemplate>>(`/tasks/${id}`, payload).then(unwrapEnvelope),
  deleteTask: (id: string) => http.delete(`/tasks/${id}`),

  // ---- definition versions（C-09）----
  // 列表不带 limit：hub 默认 50、上限 200，超限是 400。
  listVersions: (pipelineId: string) =>
    http
      .get<Envelope<PipelineVersionSummary[]>>(`/pipelines/${pipelineId}/versions`)
      .then(unwrapEnvelope),
  getVersion: (pipelineId: string, version: number) =>
    http
      .get<Envelope<PipelineVersionRow>>(`/pipelines/${pipelineId}/versions/${version}`)
      .then(unwrapEnvelope),
  /** 以 `against` 为基准，看 `version` 改了什么（方向性：基准在前、目标在后）。 */
  diffVersions: (pipelineId: string, version: number, against: number) =>
    http
      .get<Envelope<PipelineVersionDiff>>(`/pipelines/${pipelineId}/versions/${version}/diff`, {
        params: { against },
      })
      .then(unwrapEnvelope),
  rollbackVersion: (pipelineId: string, version: number) =>
    http
      .post<Envelope<VersionRollbackResult>>(`/pipelines/${pipelineId}/versions/${version}/rollback`)
      .then(unwrapEnvelope),
}
