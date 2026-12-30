#!/usr/bin/env node
// hub#125 e2e (v2): a partial PUT on /tasks/:id must only overwrite the keys
// the caller actually sent. Reuses the seeded chain, repairs post-echo with a
// full PUT, then fires a reorder-shaped PUT {displayOrder} alone and asserts
// every other column survives. Finally triggers a run so the repaired task
// proves it can still execute (an empty image fails the Job with
// "image: Required value").
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'

const BASE = process.env.E2E_BASE_URL || 'https://www.sdpworkflow.com'
const PASS = process.env.E2E_PASS
if (!PASS) { console.error('E2E_PASS is required (admin password for hub login)'); process.exit(1) }
const FIX = JSON.parse(fs.readFileSync(new URL('../evidence/e2e-fixtures.json', import.meta.url), 'utf8'))
const PG_POD = process.env.PG_POD
const KUBECONFIG = process.env.KUBECONFIG || '/tmp/kc-desktop.yaml'
const environmentId = FIX.environment?.id
if (!environmentId) { console.error('fixtures missing environment.id'); process.exit(1) }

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
const fail = (msg) => { console.error(`FAIL: ${msg}`); process.exit(1) }

// Locate post-echo across every stage (the task lives in the build stage).
const stages = await api('GET', `/pipelines/${FIX.opRunPipeline.id}/stages`)
let task = null
for (const s of stages) {
  const tasks = (await api('GET', `/stages/${s.id}/tasks`)) ?? []
  const hit = tasks.find((t) => t.name === 'post-echo')
  if (hit) { task = hit; break }
}
if (!task) fail('post-echo task not found in the seeded pipeline')
log(`target: post-echo id=${task.id} image="${task.image}" timeout=${task.timeoutSeconds}`)

// 1. Repair with a full PUT — this is the shape the task editor sends.
//    postgres:16-alpine is already present on the kind nodes (busybox is not).
const FULL = {
  name: 'post-echo',
  type: 'Test',
  displayOrder: 30,
  image: 'postgres:16-alpine',
  command: ['sh', '-c'],
  args: ['echo post-approval ok'],
  timeoutSeconds: 120,
  privileged: false,
  resources: { requests: { cpu: '100m', memory: '64Mi' }, limits: { cpu: '500m', memory: '128Mi' } },
}
const r1 = await api('PUT', `/tasks/${task.id}`, FULL)
log(`after full PUT: image="${r1.image}" timeout=${r1.timeoutSeconds} privileged=${r1.privileged}`)
if (r1.image !== FULL.image || r1.timeoutSeconds !== FULL.timeoutSeconds) {
  fail('full PUT did not persist the repair')
}

// 2. The regression: a reorder-shaped partial PUT carrying displayOrder only.
const r2 = await api('PUT', `/tasks/${task.id}`, { displayOrder: 31 })
log(`after partial PUT {displayOrder:31}: image="${r2.image}" timeout=${r2.timeoutSeconds} privileged=${r2.privileged} displayOrder=${r2.displayOrder}`)

// 3. Assert against the database — the response shape may hide columns.
const row = pg(`SELECT image, timeout_seconds, privileged, display_order, name, created_at IS NOT NULL, resources::text, command::text FROM pipeline_task_templates WHERE id='${task.id}';`)
log(`db row: ${row}`)
const [image, timeout, privileged, displayOrder, name, hasCreatedAt, resources, command] = row.split('|')
if (image !== FULL.image) fail(`image was blanked by partial PUT: "${image}"`)
if (Number(timeout) !== FULL.timeoutSeconds) fail(`timeout_seconds was blanked by partial PUT: ${timeout}`)
if (privileged !== 'f') fail(`privileged was flipped by partial PUT: ${privileged}`)
if (name !== 'post-echo') fail(`name was blanked by partial PUT: "${name}"`)
if (hasCreatedAt !== 't') fail('created_at was blanked by partial PUT')
if (Number(displayOrder) !== 31) fail(`display_order did not take the submitted value: ${displayOrder}`)
if (!resources || resources === 'null') fail(`resources was blanked by partial PUT: ${resources}`)
if (!command || command === 'null') fail(`command was blanked by partial PUT: ${command}`)
log('PASS: partial PUT only overwrote displayOrder; image/timeout/privileged/name/createdAt/resources/command all preserved')

// 4. Prove the task can still execute: trigger a run through the seeded chain
//    (approval -> build(post-echo) -> release(canary-deploy)).
const runs = await api('POST', `/pipelines/${FIX.opRunPipeline.id}/runs`, { environmentId })
const runId = (Array.isArray(runs) ? runs[0] : runs)?.id
if (!runId) fail(`trigger returned no run: ${JSON.stringify(runs).slice(0, 200)}`)
log(`run created: ${runId}`)

const phaseOf = async () => (await api('GET', `/runs/${runId}`)).phase
let approved = false
let phase
for (let i = 0; i < 45; i++) {
  phase = await phaseOf()
  if (phase === 'WaitingApproval' && !approved) {
    await api('POST', `/pipelines/${FIX.opRunPipeline.id}/runs/${runId}/tasks/gate-approval/decision`, { approved: true })
    approved = true
    log('approved gate-approval')
  }
  if (['Succeeded', 'Failed', 'Cancelled'].includes(phase)) break
  await sleep(4000)
}
const finalPhase = await phaseOf()
// task_runs.task_template_id is nullable (the runner records task_name);
// match on the name so the probe works for every task in the chain.
const echoTask = pg(`SELECT phase, substr(coalesce(message,''),1,160) FROM task_runs WHERE pipeline_run_id='${runId}' AND task_name='post-echo' ORDER BY created_at DESC LIMIT 1;`)
log(`run ${runId}: phase=${finalPhase} post-echo task: ${echoTask}`)
if (!echoTask.startsWith('Succeeded')) fail(`post-echo task did not succeed: ${echoTask}`)
log('PASS: post-echo executed after the partial PUT')
if (finalPhase !== 'Succeeded') log(`note: pipeline phase=${finalPhase} (canary tail may still be walking); post-echo itself succeeded`)
