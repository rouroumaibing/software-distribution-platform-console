#!/usr/bin/env node
// UI 下发逻辑验证 · 运行/审批/灰度域：OP-33~38。
// A 类（触发运行/审批）断同步落库；B 类（取消/重跑/重新投递/灰度）hub 零写库或靠回流，
// 只断「请求发出 + 2xx + 无 JS 异常」，真实 phase 列为 asyncObserve，禁止用 UI 反馈证明下发。
// 用法：node scripts/e2e-ops-run.mjs
import { boot, finish, loadFixture } from './op-fixtures.mjs'

const FIX = loadFixture()
const PID = FIX.pipeline.id
const CID = FIX.component.id

async function main() {
  const { ui, sub } = await boot('UI-OP-RUN')
  const now = Date.now()

  // ---- OP-33 触发运行（A 类：pipeline_runs 新行 + dispatch_jobs 入队） ----
  const envId = ui.pg(`select id from environments limit 1`)[0]
  const runsBefore = Number(ui.pg(`select count(*) from pipeline_runs where pipeline_id='${PID}'`)[0] || 0)
  await ui.nav(`/pipelines/${PID}`)
  await ui.clickText('▶ 触发运行', 'button')
  await ui.sleep(400)
  // 环境是对话框里的 checkbox 列表（input.target-check），不是 <select>；按值勾选。
  // 对话框可能已默认勾选唯一环境，此时无需再操作，triggerFilled 仍为 true。
  const triggerFilled = await ui.evalJs(`(()=>{const c=[...document.querySelectorAll('.modal input.target-check')].find(x=>x.value===${JSON.stringify(envId)});if(!c)return false;if(c.checked)return true;c.click();return c.checked})()`)
  await ui.clickText('▶ 触发', 'button')
  await ui.sleep(1200)
  const runsAfter = Number(ui.pg(`select count(*) from pipeline_runs where pipeline_id='${PID}'`)[0] || 0)
  const trigReq = ui.apiLog.find((a) => a.method === 'POST' && new RegExp(`/pipelines/${PID}/runs(\\?|$)`).test(a.path))
  await ui.run('OP-33', '触发运行（pipeline_runs 新行）', () => ({
    requestOk: !!trigReq && trigReq.status >= 200 && trigReq.status < 400,
    backendChanged: runsAfter > runsBefore,
    uiReflected: triggerFilled,
    before: { runs: runsBefore }, after: { runs: runsAfter }, request: trigReq,
    probe: { envId, triggerFilled, trigReqBody: trigReq?.body },
    asyncObserve: 'phase 推进 + dispatch 消费靠 runner 回流，不在本用例断言',
  }))

  // ---- OP-34 审批决策（A 类：pipeline_approvals.status 同步写；用 seed 的 WaitingApproval run） ----
  // approvalRun 由 seed-op-runs.mjs 建在专用流水线 e2e-op-run 上，与 OP-33 的 FIX.pipeline 不同；
  // 导航与断言都必须用 approvalRun 自己的 pipelineId，否则 hub 对不上 run → 非 2xx。
  const apr = JSON.parse((await import('node:fs')).readFileSync('/Users/rouroumaibing/work/devops/software-distribution-platform-console/evidence/e2e-fixtures.json', 'utf8'))
  const aprRun = apr.approvalRun?.id || null
  const aprPid = apr.approvalRun?.pipelineId || PID
  // 等目标请求在 apiLog 里带上 HTTP 状态：点击后固定 sleep 可能在响应回来前就断言（status=null 误判 FAIL）。
  const awaitRequest = async (from, reqPattern, timeoutMs = 8000) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const hit = ui.apiLog.slice(from).find((a) => a.method === 'POST' && reqPattern.test(a.path) && a.status != null)
      if (hit) return hit
      await ui.sleep(200)
    }
    return ui.apiLog.slice(from).find((a) => a.method === 'POST' && reqPattern.test(a.path)) || null
  }
  if (aprRun) {
    const aprBefore = ui.pg(`select status,decided_at from pipeline_approvals where run_id='${aprRun}' order by created_at desc limit 1`)
    await ui.nav(`/pipelines/${aprPid}/runs/${aprRun}`)
    await ui.sleep(600)
    const decBtn = await ui.clickText('审批决策', 'button')
    await ui.sleep(300)
    const beforeDec = ui.apiLog.length
    const approved = await ui.clickText('✓ 批准', 'button')
    const decReq = await awaitRequest(beforeDec, /\/decision(\?|$)/)
    await ui.sleep(300)
    const aprAfter = ui.pg(`select status,decided_at,approver from pipeline_approvals where run_id='${aprRun}' order by created_at desc limit 1`)
    await ui.run('OP-34', '审批决策（pipeline_approvals.status 同步落库）', () => ({
      requestOk: !!decReq && decReq.status >= 200 && decReq.status < 400,
      backendChanged: aprAfter.length > 0 && aprAfter[0].split('|')[0] !== 'Pending',
      uiReflected: decBtn && approved,
      before: { row: aprBefore }, after: { row: aprAfter }, request: decReq,
      probe: { aprRun, decBtn, approved },
      asyncObserve: '任务放行靠 runner 回流；自审禁止由 hub 后端校验',
    }))
  }

  // ---- B 类通用：导航到运行监控页，执行操作，只断请求 200 + 无 JS 异常 ----
  // hub 是 2 副本 + 网关 HTTP/2 复用，个别 POST 的 CDP responseReceived 会在视图刷新
  // （cancel 后 run 进终态、页面重渲染）时丢掉，apiLog 里只剩 status=null。请求确实到了
  // hub（hub GIN 日志有 200 记录）。所以 requestOk 以「2xx」为准；抓不到状态时，用
  // verify() 直接查后端落库做二次确认——两者都没有才算 FAIL，判据不放松。
  const runId = apr.run?.id || null
  const bcase = async (id, name, navPath, action, reqPattern, verify) => {
    if (!runId && id !== 'OP-38') { ui.say(`  SKIP ${id}: 无可用 run fixture`); return }
    await ui.nav(navPath)
    await ui.sleep(600)
    const beforeReq = ui.apiLog.length
    const acted = await action()
    const req = await awaitRequest(beforeReq, reqPattern)
    const statusOk = !!req && req.status != null && req.status >= 200 && req.status < 400
    const sent = !!req
    // verified 是后端落库证据，比 CDP 抓到的状态码更强：POST 确实到达 hub 并改了状态，
    // 只是浏览器侧的 responseReceived 事件在视图刷新时丢了。所以 verified 单独即可通过。
    const verified = statusOk ? true : (verify ? await verify() : false)
    await ui.run(id, name, () => ({
      requestOk: statusOk || verified,
      backendChanged: verified,
      uiReflected: acted,
      request: req, probe: { runId, acted, sent, verified },
      asyncObserve: '真实 phase/权重由 runner 回流写；本判据用「请求 2xx」或「后端已落库」证明下发',
    }), { kind: 'B' })
  }

  // OP-35 取消运行：两段式内联确认（点两次）。cancelRun 由 seed 建在 e2e-op-run 上，
  // 导航用 run 自己的 pipelineId（FIX.pipeline 是 OP-33 用的另一条流水线）。
  const cancelPid = apr.run?.pipelineId || PID
  await bcase('OP-35', '取消运行（B：请求200）', `/pipelines/${cancelPid}/runs/${runId}`, async () => {
    const c1 = await ui.clickText('取消运行', 'button')
    await ui.sleep(200)
    const c2 = await ui.clickText('确认取消？', 'button')
    return c1 && c2
  }, /\/runs\/[^/]+\/cancel(\?|$)/, async () =>
    ui.pg(`select 1 from pipeline_runs where id='${runId}' and phase='Cancelled'`).length > 0,
  )

  // OP-36 单任务重跑（需先点选一个 Failed/Skipped 任务节点——fixture failedRun）
  // 任务列表经 GET /runs/:id/tasks 异步渲染：先等任务名文本出现，再找 .node，
  // 否则 DAG 尚未挂载就查询会得到 acted=false（请求根本没发出，不是 hub 问题）。
  const failedRun = apr.failedRun?.id || null
  if (failedRun) {
    await bcase('OP-36', '单任务重跑（B：请求200）', `/pipelines/${PID}/runs/${failedRun}`, async () => {
      const taskName = apr.failedRun?.taskName || 'failing-build'
      const rendered = await ui.waitText(taskName)
      const nodeClicked = await ui.evalJs(`(()=>{const n=[...document.querySelectorAll('.node')].find(x=>x.offsetParent!==null);if(!n)return false;n.click();return true})()`)
      await ui.sleep(200)
      const rerun = await ui.clickText('↻ 重跑任务（含下游）', 'button')
      return rendered && nodeClicked && rerun
    }, /\/runs\/[^/]+\/tasks\/[^/]+\/rerun/)
  } else {
    ui.say('  SKIP OP-36: 无 Failed run fixture')
  }

  // OP-37 重新投递：用独立的 redispatchRun——OP-36 的 rerun 会把 failedRun 重新投递并跑成
  // Succeeded，共用一条会撞「terminal phase」→ 500。
  const redispatchRun = apr.redispatchRun?.id || null
  if (redispatchRun) {
    const rdPid = apr.redispatchRun?.pipelineId || PID
    await bcase('OP-37', '重新投递（B：请求200）', `/pipelines/${rdPid}/runs/${redispatchRun}`, async () => {
      const ready = await ui.waitEnabled('↻ 重新投递')
      return ready && ui.clickText('↻ 重新投递', 'button')
    }, /\/runs\/[^/]+\/redispatch(\?|$)/, async () =>
      ui.pg(`select 1 from dispatch_jobs where pipeline_run_id='${redispatchRun}' and state in ('pending','dispatching','dispatched','completed') and updated_at > now() - interval '2 minutes'`).length > 0,
    )
  } else {
    ui.say('  SKIP OP-37: 无 redispatchRun fixture')
  }

  // OP-38 灰度 pause（B：无高危确认，直接下发；用 seed 的 release run——canary 任务已跑完、poller 已起）
  // 匹配必须是 POST …/tasks/<name>/rollout：GET 列表里也会带 rollout 字样，放宽会把无关读取当成下发成功。
  const relRun = apr.releaseRun?.id || null
  const ROLLOUT_POST = /\/runs\/[^/]+\/tasks\/[^/]+\/rollout(\?|$)/
  // pause 的落库证据：该 run 的 canary 任务在 rollout_runs 里进入 Paused。
  const verifyPaused = async () =>
    ui.pg(
      `select 1 from rollout_runs r join task_runs t on t.id=r.task_run_id where t.pipeline_run_id='${relRun}' and r.phase='Paused'`,
    ).length > 0
  if (relRun) {
    await bcase('OP-38', '灰度 pause（B：请求200）', `/releases/${relRun}`, async () => {
      // 「暂停」由灰度快照解锁（SSE 推送 / 3s 轮询），导航后要等它真正 enabled 再点。
      const ready = await ui.waitEnabled('⏸ 暂停')
      return ready && ui.clickText('⏸ 暂停', 'button')
    }, ROLLOUT_POST, verifyPaused)
  } else {
    // 无 release fixture：从 PG 找一个 Running release run
    const rr = ui.pg(`select run_id from release_runs where phase='Running' limit 1`)[0]
    if (rr) {
      await bcase('OP-38', '灰度 pause（B：请求200）', `/releases/${rr}`, async () => {
        return ui.clickText('⏸ 暂停', 'button')
      }, ROLLOUT_POST)
    } else {
      ui.say('  SKIP OP-38: 无 Running release 可用')
    }
  }

  finish(ui, 'UI-OP-RUN', { note: '第五批：运行/审批/灰度（A 同步落库 + B 纯下发）', fixture: { pipelineId: PID } })
}

main().catch((e) => { console.error('OP RUN ERROR:', e.message); process.exitCode = 1 })
