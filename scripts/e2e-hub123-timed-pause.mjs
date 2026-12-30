#!/usr/bin/env node
// hub#123 e2e: a Duration-carrying pause step must arm its clock and resume
// the walk by itself. Reuses the seeded e2e chain, rewrites the canary task's
// rolloutConfig to steps=[20, pause(20s), 100], triggers a run, approves it,
// then polls rollout_runs for: Paused + pause_start_time set -> Succeeded.
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'

const BASE = process.env.E2E_BASE_URL || 'https://www.sdpworkflow.com'
const PASS = process.env.E2E_PASS
if (!PASS) { console.error('E2E_PASS is required (admin password for hub login)'); process.exit(1) }
const FIX = JSON.parse(fs.readFileSync(new URL('../evidence/e2e-fixtures.json', import.meta.url), 'utf8'))
const PG_POD = process.env.PG_POD
const KUBECONFIG = process.env.KUBECONFIG || '/tmp/kc-desktop.yaml'
const PAUSE_SECONDS = 20

// hub is BFF cookie auth: POST /auth/login answers with set-cookie only.
const lr = await fetch(`${BASE}/api/v1/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: PASS }),
})
const cookie = (lr.headers.get('set-cookie') || '').split(';')[0]
if (lr.status !== 200 || !cookie.startsWith('sdp_sess=')) { console.error(`hub login failed: ${lr.status}`); process.exit(1) }

const api = async (method, path, body) => {
  const res = await fetch(`${BASE}/api/v1${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', cookie },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json
  try { json = JSON.parse(text) } catch { throw new Error(`${method} ${path} -> ${res.status} non-JSON: ${text.slice(0, 120)}`) }
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 200)}`)
  return json.data ?? json
}

const pg = (sql) =>
  execFileSync('kubectl', ['exec', '-n', 'sdp-workflow', PG_POD, '--', 'psql', '-U', 'postgresql', '-d', 'CMDB', '-At', '-c', sql], {
    env: { ...process.env, KUBECONFIG },
    encoding: 'utf8',
  }).trim()

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

// 1. Rewrite the canary task's rollout plan to carry a timed pause.
// Routes (hub RegisterCRUD shape): /pipelines/:id/stages and /stages/:id/tasks
// both return a bare array; PUT /tasks/:id updates one task.
const stages = await api('GET', `/pipelines/${FIX.opRunPipeline.id}/stages`)
if (!Array.isArray(stages) || stages.length === 0) throw new Error(`pipeline ${FIX.opRunPipeline.id} has no stages`)
// The canary task lives in the release stage, not necessarily stages[0]
// (the pipeline also has an approval stage) — search every stage.
let canary = null
let stageId = null
for (const s of stages) {
  const tasks = (await api('GET', `/stages/${s.id}/tasks`)) ?? []
  const hit = tasks.find((t) => t.name === 'canary-deploy')
  if (hit) { canary = hit; stageId = s.id; break }
}
if (!canary) throw new Error(`canary-deploy task not found in any of ${stages.length} stages`)
const tasksOf = async () => (await api('GET', `/stages/${stageId}/tasks`)) ?? []
const rc = canary.rolloutConfig
rc.steps = [{ setWeight: 20 }, { pause: { duration: `${PAUSE_SECONDS}s` } }, { setWeight: 100 }]
// Full-body PUT, matching what the console sends: until hub#125 is fixed a
// partial PUT clears name/created_at (Save writes zero values).
await api('PUT', `/tasks/${canary.id}`, { ...canary, rolloutConfig: rc })
const vc = (await tasksOf()).find((t) => t.name === 'canary-deploy')
if (vc?.rolloutConfig?.steps?.[1]?.pause?.duration !== `${PAUSE_SECONDS}s`) throw new Error(`rolloutConfig not persisted: ${JSON.stringify(vc?.rolloutConfig)}`)
log(`task ${canary.id} rollout steps ->`, JSON.stringify(vc.rolloutConfig.steps))

// 2. Trigger + approve a fresh run.
const runs = await api('POST', `/pipelines/${FIX.opRunPipeline.id}/runs`, { environmentId: FIX.environment.id })
const run = Array.isArray(runs) ? runs[0] : runs
await api('POST', `/pipelines/${FIX.opRunPipeline.id}/runs/${run.id}/tasks/gate-approval/decision`, { approved: true })
log(`run ${run.id} triggered + approved`)

// 3. Poll rollout_runs: expect Paused with a NON-NULL pause_start_time (the hub#123 fix), then Succeeded on its own.
const row = () => pg(`select phase||'|'||coalesce(pause_start_time::text,'NULL')||'|'||coalesce(pause_step_index::text,'-')||'|'||coalesce(current_step_index::text,'-')||'|'||coalesce(current_weight::text,'-')||'|'||coalesce(owner_pod_ip,'') from rollout_runs where task_run_id in (select id from task_runs where pipeline_run_id='${run.id}')`)
let sawArmed = false
let sawPaused = false
const deadline = Date.now() + (PAUSE_SECONDS + 150) * 1000
let last = ''
while (Date.now() < deadline) {
  last = row()
  if (last) {
    const [phase, pst, psi, step, w] = last.split('|')
    if (phase === 'Paused') sawPaused = true
    if (phase === 'Paused' && pst !== 'NULL' && !sawArmed) {
      sawArmed = true
      log(`ARMED: phase=${phase} pause_start_time=${pst} pause_step_index=${psi} step=${step} weight=${w}`)
    }
    if (phase === 'Healthy' || phase === 'Failed' || phase === 'RolledBack') { log(`TERMINAL: ${last}`); break }
  }
  await sleep(2000)
}
log(`final row: ${last}`)
const finalPhase = last.split('|')[0]
// rollout_runs terminal phase for a completed walk is Healthy (not Succeeded,
// which is the pipeline_runs phase).
const ok = sawArmed && finalPhase === 'Healthy'
console.log(ok ? `\nPASS hub#123: timed pause armed the clock and resumed WITHOUT operator promote (sawPaused=${sawPaused}, sawArmed=${sawArmed}, final=${finalPhase})`
  : `\nFAIL hub#123: sawPaused=${sawPaused} sawArmed=${sawArmed} final=${finalPhase}`)
process.exit(ok ? 0 : 1)
