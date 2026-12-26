// 流水线子任务字段的环境作用域清单（console#3）。
//
// 流水线的 envType（kubernetes | vm）决定哪些子任务字段**有语义**：
//   kubernetes：目标集群内起一次性 task Job，镜像 / 特权 / helm 发布 / 金丝雀都有落点；
//   vm        ：底座 Job 经 ssh 在目标机执行 shell，退出码定成败 —— 没有容器、
//               没有集群，「镜像 / 特权 / chart / 金丝雀」填了也会被运行时忽略。
// 本清单是**唯一真源**：表单（TaskFormDrawer）、摘要（PipelineEditorView）、
// 触发校验都按它渲染，不在各处散落 v-if。增删字段只改这里。

import type { PipelineTaskTemplate } from '@/api/pipeline'
import type { Target } from '@/api/target'

/** 与 hub Pipeline.EnvType / Target.EnvType 同一枚举。 */
export type PipelineEnvType = 'kubernetes' | 'vm'

export const PIPELINE_ENV_TYPES: PipelineEnvType[] = ['kubernetes', 'vm']

export const ENV_TYPE_LABEL: Record<PipelineEnvType, string> = {
  kubernetes: 'Kubernetes 集群',
  vm: '主机（VM）',
}

export function isPipelineEnvType(v: unknown): v is PipelineEnvType {
  return v === 'kubernetes' || v === 'vm'
}

/** 子任务表单上的可配置字段；与 TaskFormDrawer 的 form 一一对应。 */
export type TaskField =
  | 'name'
  | 'image'
  | 'command'
  | 'scriptPath'
  | 'timeoutSeconds'
  | 'maxRetries'
  | 'produces'
  | 'consumes'
  | 'privileged'
  | 'resources'
  | 'releaseConfig'
  | 'approvalConfig'

/**
 * 按环境作用域可见的字段清单。
 *
 * VM 隐藏：image / privileged / resources / releaseConfig（含 chart、values、manifest 与金丝雀
 * 灰度控件 rolloutConfig —— 后者目前未在表单暴露，故不在清单内，但保存时随
 * releaseConfig 一并被 hub 拒绝）。
 * VM 保留：命令 / 脚本 / 超时 / 重试 / 产出消费 / 审批 —— 全部在 shell 语义下成立。
 */
export const TASK_FIELDS_BY_ENV: Record<PipelineEnvType, ReadonlySet<TaskField>> = {
  kubernetes: new Set<TaskField>([
    'name',
    'image',
    'command',
    'scriptPath',
    'timeoutSeconds',
    'maxRetries',
    'produces',
    'consumes',
    'privileged',
    'resources',
    'releaseConfig',
    'approvalConfig',
  ]),
  vm: new Set<TaskField>([
    'name',
    'command',
    'scriptPath',
    'timeoutSeconds',
    'maxRetries',
    'produces',
    'consumes',
    'approvalConfig',
  ]),
}

export function fieldVisible(envType: PipelineEnvType, field: TaskField): boolean {
  return TASK_FIELDS_BY_ENV[envType].has(field)
}

/** 把 hub 返回的 envType（可能为空 = 建列前的行）归一成合法枚举。 */
export function normalizeEnvType(v: string | undefined): PipelineEnvType {
  return isPipelineEnvType(v) ? v : 'kubernetes'
}

/** 保存前按清单剔除被屏蔽的字段，不带进 payload。 */
export function stripMaskedTaskFields(
  envType: PipelineEnvType,
  task: Partial<PipelineTaskTemplate>,
): Partial<PipelineTaskTemplate> {
  const out: Partial<PipelineTaskTemplate> = { ...task }
  if (!fieldVisible(envType, 'image')) {
    delete out.image
    delete out.privileged
    delete out.resources
    delete out.releaseConfig
    delete out.rolloutConfig
  }
  return out
}

/** 触发校验：所选 target 的 envType 必须与流水线作用域一致。 */
export function targetMatchesPipeline(
  pipelineEnv: PipelineEnvType,
  target: Pick<Target, 'envType'>,
): boolean {
  return normalizeEnvType(target.envType) === pipelineEnv
}
