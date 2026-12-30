#!/usr/bin/env node
// UI 下发逻辑验证 · A/B 类运行用例的幂等造数：为 OP-34~38 准备可操作的 run fixture。
//
// 两类 fixture，两种造法：
//   1. 审批 / 取消（OP-34 / OP-35）：hub 对这两条路径的推进依赖 dispatch payload 与
//      pipeline spec（审批后要解析下游任务），PG 直写 pipeline_runs 造不出这些物料，
//      所以走 hub API 真实触发——流水线 e2e-op-run 的首个任务是 Approval，触发后 run
//      停在 WaitingApproval（Hub ActiveRunPhases 之一，cancel 也认）。每轮触发两条：
//      approvalRun 给 OP-34（审批消耗），cancelRun 给 OP-35（取消消耗）。
//   2. 重跑 / 重投递（OP-36 / OP-37）：需要 Failed run + dispatch 行。沿用 PG 直写的
//      failedRun（有 dispatch payload），每轮重置回 Failed。
//   3. 灰度 pause（OP-38）：依赖 hub 进程内的 rollout poller，只能由 Release+Canary 任务
//      真实跑成功后由 hub 自己拉起；本脚本只触发一条 run，poller 是否起来以
//      rollout_runs 快照为准（见 OP-38 用例内的就绪等待）。
//
// 用法：node scripts/seed-op-runs.mjs
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const KUBECONFIG = process.env.KUBECONFIG || path.resolve(REPO, '..', '.kubeconfig')
const PG_POD = process.env.PG_POD || 'postgres-646f584b8f-lb76k'
// PG 用户/库名经 PG_USER / PG_DATABASE 适配不同环境（云上 sdp/sdp，本机 kind 为 postgresql/CMDB）。
const PG_USER = process.env.PG_USER || 'sdp'
const PG_DATABASE = process.env.PG_DATABASE || 'sdp'
const BASE = (process.env.E2E_BASE_URL || 'https://www.sdpworkflow.com:8443').replace(/\/$/, '')
const API = `${BASE}/api/v1`
const FIX_PATH = path.join(REPO, 'evidence', 'e2e-fixtures.json')
const FIX = JSON.parse(readFileSync(FIX_PATH, 'utf8'))

const pg = (sql) => execFileSync('kubectl', [
  '-n', 'sdp-workflow', 'exec', PG_POD, '--', 'psql', '-U', PG_USER, '-d', PG_DATABASE, '-t', '-A', '-c', sql,
], { env: { ...process.env, KUBECONFIG }, encoding: 'utf8' }).trim()

// ---- hub API（admin cookie；与 e2e harness 同一身份）----
const PASS = process.env.E2E_PASS
if (!PASS) { console.error('E2E_PASS is required (admin password for hub login)'); process.exit(1) }
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
const lr = await fetch(`${API}/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: PASS }), signal: AbortSignal.timeout(15000),
})
const cookie = (lr.headers.get('set-cookie') || '').split(';')[0]
if (lr.status !== 200 || !cookie.startsWith('sdp_sess=')) { console.error(`hub login failed: ${lr.status}`); process.exit(1) }

const api = async (method, p, body) => {
  const r = await fetch(`${API}${p}`, {
    method, headers: { 'Content-Type': 'application/json', cookie },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000),
  })
  const text = await r.text()
  let data = null
  try { data = JSON.parse(text) } catch { /* non-JSON */ }
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status}: ${text.slice(0, 300)}`)
  return data?.data ?? data
}
const unwrap = (d) => (Array.isArray(d) ? d : (d?.items ?? []))

// ---- 1. 流水线物料（幂等）：e2e-op-run = 审批(gate-approval) → 构建(post-echo) → 发布(canary-deploy) ----
const orgId = FIX.org?.id
const componentId = FIX.component?.id
const environmentId = FIX.environment?.id
if (!orgId || !componentId || !environmentId) {
  console.error('fixtures 缺少 org/component/environment（先跑 e2e-env-only 建链路）', { orgId, componentId, environmentId })
  process.exit(1)
}

// 幂等：先按 fixture 记录的 id 核对，再按名字在组件下查（探针/上轮可能已建但 fixture 未记录）。
let pipelineId = FIX.opRunPipeline?.id
if (pipelineId) {
  const hit = await api('GET', `/pipelines/${pipelineId}`).catch(() => null)
  if (!hit?.id) pipelineId = null
}
if (!pipelineId) {
  const existing = unwrap(await api('GET', `/pipelines?componentId=${componentId}&name=e2e-op-run`)).find((p) => p.name === 'e2e-op-run')
  pipelineId = existing?.id ?? (await api('POST', '/pipelines', { name: 'e2e-op-run', componentId })).id
}
FIX.opRunPipeline = { id: pipelineId, name: 'e2e-op-run' }

const stages = unwrap(await api('GET', `/pipelines/${pipelineId}/stages`))
const stageByName = (n) => stages.find((s) => s.name === n)
const ensureStage = async (name, sequence) => stageByName(name) ?? await api('POST', `/pipelines/${pipelineId}/stages`, { name, sequence, executionMode: 'parallel' })
const sApprove = await ensureStage('审批', 1)
const sBuild = await ensureStage('构建', 2)
const sRelease = await ensureStage('发布', 3)

const tasksOf = async (stageId) => unwrap(await api('GET', `/stages/${stageId}/tasks`))
const ensureTask = async (stageId, body) => {
  const existing = (await tasksOf(stageId)).find((t) => t.name === body.name)
  if (existing) return existing
  return await api('POST', `/stages/${stageId}/tasks`, body)
}
// Approval 任务不需要 image/command；请求体形态与 hub task_template 对齐。
await ensureTask(sApprove.id, { name: 'gate-approval', type: 'Approval', displayOrder: 10 })
// 下游 Test 任务用节点已有的 postgres:16-alpine（无 Build postflight）。
await ensureTask(sBuild.id, { name: 'post-echo', type: 'Test', displayOrder: 10, image: 'postgres:16-alpine', command: ['sh', '-c'], args: ['echo post-approval ok'], timeoutSeconds: 120 })
// Release+Canary 任务：用户的部署命令要能 kubectl apply 到目标集群。镜像用自带 kubectl 的
// runner 镜像（节点已同步）；manifest 部署 stable/canary 两个 Deployment，镜像 postgres:16-alpine。
const RUNNER_IMAGE = process.env.OP_RUNNER_IMAGE || 'software-distribution-platform-runner:26.12.0.20261229181402'
const CANARY_MANIFEST = [
  'apiVersion: apps/v1',
  'kind: Deployment',
  'metadata: { name: e2e-canary-web, namespace: default }',
  'spec:',
  '  replicas: 2',
  '  selector: { matchLabels: { app: e2e-canary-web } }',
  '  template:',
  '    metadata: { labels: { app: e2e-canary-web } }',
  '    spec: { containers: [{ name: web, image: postgres:16-alpine, command: ["sleep", "3600"] }] }',
  '---',
  'apiVersion: apps/v1',
  'kind: Deployment',
  'metadata: { name: e2e-canary-web-canary, namespace: default }',
  'spec:',
  '  replicas: 0',
  '  selector: { matchLabels: { app: e2e-canary-web-canary } }',
  '  template:',
  '    metadata: { labels: { app: e2e-canary-web-canary } }',
  '    spec: { containers: [{ name: web, image: postgres:16-alpine, command: ["sleep", "3600"] }] }',
  '',
].join('\n')
const canaryTask = await ensureTask(sRelease.id, {
  name: 'canary-deploy', type: 'Release', displayOrder: 10,
  image: RUNNER_IMAGE, command: ['sh', '-c'], args: ['kubectl apply -f -'], timeoutSeconds: 180,
  // 灰度计划只认顶层 rolloutConfig（hub buildSpec → 任务 RolloutSpec）；不要往 releaseConfig 下挂 canary。
  releaseConfig: { source: 'Manifest', manifest: { content: CANARY_MANIFEST } },
  rolloutConfig: {
    workloadRef: 'e2e-canary-web', replicas: 2, stableImage: 'postgres:16-alpine', canaryImage: 'postgres:16-alpine',
    steps: [{ setWeight: 20 }, { pause: {} }, { setWeight: 50 }, { setWeight: 100 }],
    healthCheck: { type: 'PodReady', intervalSeconds: 5, failureThreshold: 0 },
    trafficRouting: { type: 'DeploymentWeight' },
  },
})
if (canaryTask.id !== FIX.canaryTask?.id) FIX.canaryTask = { id: canaryTask.id, name: 'canary-deploy' }

// ---- 2. 每轮触发：两条停在 WaitingApproval 的 run（审批 / 取消各一条）+ 一条灰度 run ----
const trigger = async () => {
  const runs = unwrap(await api('POST', `/pipelines/${pipelineId}/runs`, { environmentId }))
  const run = Array.isArray(runs) ? runs[0] : runs
  if (!run?.id) throw new Error(`trigger returned no run: ${JSON.stringify(runs).slice(0, 200)}`)
  return run.id
}
const waitPhase = async (runId, want, tries = 40, gap = 500) => {
  for (let i = 0; i < tries; i++) {
    const r = await api('GET', `/runs/${runId}`)
    if (r.phase === want) return r.phase
    if (['Succeeded', 'Failed', 'Cancelled'].includes(r.phase)) return r.phase
    await new Promise((res) => setTimeout(res, gap))
  }
  return (await api('GET', `/runs/${runId}`)).phase
}

const approvalRunId = await trigger()
const approvalPhase = await waitPhase(approvalRunId, 'WaitingApproval')
const cancelRunId = await trigger()
const cancelPhase = await waitPhase(cancelRunId, 'WaitingApproval')
const releaseRunId = await trigger()
// 灰度 run 要先过审批才会到发布任务：直接批准，让它自己跑到 canary-deploy Job 完成。
const approved = await api('POST', `/pipelines/${pipelineId}/runs/${releaseRunId}/tasks/gate-approval/decision`, { approved: true })
FIX.approvalRun = { id: approvalRunId, taskName: 'gate-approval', pipelineId, phase: approvalPhase }
FIX.run = { id: cancelRunId, pipelineId, phase: cancelPhase } // OP-35 cancel 用
FIX.releaseRun = { id: releaseRunId, taskName: 'canary-deploy', pipelineId, taskId: FIX.canaryTask.id, phase: 'approved' }
FIX.opRunPipeline.approvedAt = approved?.approved ?? null
console.log('triggered:', { approvalRunId, approvalPhase, cancelRunId, cancelPhase, releaseRunId })

// ---- 3. failedRun（OP-36）与 redispatchRun（OP-37）各一条：PG 直写重置回 Failed + dispatch 行 failed ----
// OP-36 的 rerun 和 OP-37 的 redispatch 都会把 Failed run 重新投递；任务真跑完就成了
// Succeeded，第二个用例再撞「terminal phase」→ 500。所以两条用例各占一条 run，且每轮
// seed 都把两条拉回「Failed + dispatch failed」（redispatch 只接受非 dispatching/dispatched 行）。
const failedRun = FIX.failedRun?.id
const resetFailed = (id) => {
  pg(`update pipeline_runs set phase='Failed', message='e2e redispatch fixture', completion_time=now() where id='${id}'`)
  pg(`update task_runs set phase='Failed', message='e2e injected failure' where pipeline_run_id='${id}' and phase <> 'Succeeded'`)
  const hasDispatch = pg(`select count(*) from dispatch_jobs where pipeline_run_id='${id}'`)
  if (hasDispatch === '0') {
    const src = pg(`select payload from dispatch_jobs where pipeline_run_id='${cancelRunId}' limit 1`).split('\n')[0]
    const env = pg(`select environment_id from pipeline_runs where id='${id}'`).split('\n')[0]
    pg(`insert into dispatch_jobs (id,pipeline_run_id,environment_id,payload,kind,state,attempts,created_at,updated_at) values (gen_random_uuid(),'${id}','${env}','${src.replace(/'/g, "''")}','apply','failed',1,now(),now())`)
  } else {
    pg(`update dispatch_jobs set state='failed', last_error='e2e redispatch fixture', updated_at=now() where pipeline_run_id='${id}' and state <> 'failed'`)
  }
}
if (failedRun && pg(`select count(*) from pipeline_runs where id='${failedRun}'`) === '1') {
  resetFailed(failedRun)
  FIX.failedRun = { ...FIX.failedRun, phase: 'Failed' }
}
// redispatchRun：专用一条。首次没有就触发一条新 run 并立刻打成 Failed（不等待任务跑完，
// 避免真实执行把它变成 Succeeded）。之后每轮复用同一条。
let redispatchRun = FIX.redispatchRun?.id
if (!redispatchRun || pg(`select count(*) from pipeline_runs where id='${redispatchRun}'`) !== '1') {
  redispatchRun = await trigger()
  await waitPhase(redispatchRun, 'WaitingApproval')
  await api('POST', `/pipelines/${pipelineId}/runs/${redispatchRun}/tasks/gate-approval/decision`, { approved: true })
  await new Promise((r) => setTimeout(r, 1500))
}
resetFailed(redispatchRun)
FIX.redispatchRun = { id: redispatchRun, pipelineId, phase: 'Failed' }

FIX.seededAt = new Date().toISOString()
writeFileSync(FIX_PATH, JSON.stringify(FIX, null, 2) + '\n')
console.log('fixtures 已更新:', FIX_PATH)
console.log('states:', pg(`select id,phase from pipeline_runs where id in ('${approvalRunId}','${cancelRunId}','${releaseRunId}','${failedRun ?? '00000000-0000-0000-0000-000000000000'}')`).split('\n').join(' | '))
