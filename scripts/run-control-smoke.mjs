// 运行控制相位策略冒烟：取消 / 单任务重跑的前端准入判定（纯逻辑，直接 import 源码 .ts）。
// 与 hub internal/run/service/run_control.go 的相位 switch 对齐：
//   - 可取消 = Pending / Running / WaitingApproval（其余为终态 -> 后端 409）
//   - 可重跑 = Failed / Skipped
// 跑法：pnpm test:run-control（或直接 node scripts/run-control-smoke.mjs）。
import assert from 'node:assert/strict'
import { groupRunsPerPipeline, isRunCancellable, isRunTerminal, isTaskRerunnable } from '../src/utils/run.ts'

let pass = 0
const cases = []
function check(name, fn) {
  try {
    fn()
    cases.push(`  ✓ ${name}`)
    pass++
  } catch (e) {
    cases.push(`  ✗ ${name}\n      ${e.message}`)
  }
}

// ---- 取消：只有非终态可取消 ----
check('Pending / Running / WaitingApproval 可取消', () => {
  for (const p of ['Pending', 'Running', 'WaitingApproval']) {
    assert.equal(isRunCancellable(p), true, `${p} 应可取消`)
  }
})

check('终态不可取消（Succeeded / Failed / Cancelled）', () => {
  for (const p of ['Succeeded', 'Failed', 'Cancelled']) {
    assert.equal(isRunCancellable(p), false, `${p} 不应可取消`)
    assert.equal(isRunTerminal(p), true, `${p} 应判为终态`)
  }
})

check('isRunTerminal 与 isRunCancellable 恒互补', () => {
  for (const p of ['Pending', 'Running', 'WaitingApproval', 'Succeeded', 'Failed', 'Cancelled']) {
    assert.equal(isRunTerminal(p), !isRunCancellable(p), `相位 ${p} 判定不互补`)
  }
})

// ---- 重跑：失败 / 被跳过 ----
check('Failed / Skipped 可重跑', () => {
  for (const p of ['Failed', 'Skipped']) {
    assert.equal(isTaskRerunnable(p), true, `${p} 应可重跑`)
  }
})

check('Succeeded / Running / Pending 不提供重跑入口', () => {
  for (const p of ['Succeeded', 'Running', 'Pending']) {
    assert.equal(isTaskRerunnable(p), false, `${p} 不应提供重跑`)
  }
})

// ---- 组件页按流水线分组（console#11：一次取回后本地分组，替代逐流水线 N 次请求） ----
const mkRun = (id, pipelineId, createdAt) => ({ id, pipelineId, createdAt, phase: 'Succeeded' })
check('groupRunsPerPipeline：每条流水线最多 K 条，附流水线名，整体按时间降序', () => {
  const runs = [
    mkRun('a1', 'p1', '2026-12-03T00:00:00Z'), mkRun('a2', 'p1', '2026-12-02T00:00:00Z'),
    mkRun('a3', 'p1', '2026-12-01T00:00:00Z'), mkRun('b1', 'p2', '2026-12-05T00:00:00Z'),
  ]
  const out = groupRunsPerPipeline(runs, [{ id: 'p1', name: '构建' }, { id: 'p2', name: '发布' }], 2)
  assert.deepEqual(out.map((r) => r.id), ['b1', 'a1', 'a2'], 'p1 截到 2 条，p2 的最新排最前')
  assert.equal(out.find((r) => r.id === 'b1').pipelineName, '发布')
})

check('groupRunsPerPipeline：不属于给定流水线的运行被忽略', () => {
  const out = groupRunsPerPipeline([mkRun('x', 'other', '2026-12-06T00:00:00Z'), mkRun('a1', 'p1', '2026-12-01T00:00:00Z')], [{ id: 'p1', name: 'P' }], 5)
  assert.deepEqual(out.map((r) => r.id), ['a1'])
})

check('groupRunsPerPipeline：空输入 / 空流水线列表不崩', () => {
  assert.deepEqual(groupRunsPerPipeline([], [{ id: 'p1', name: 'P' }], 3), [])
  assert.deepEqual(groupRunsPerPipeline([mkRun('a1', 'p1', '2026-12-01T00:00:00Z')], [], 3), [])
})

console.log(`运行控制相位策略冒烟：${pass}/${cases.length} 通过`)
for (const c of cases) console.log(c)
if (pass !== cases.length) process.exit(1)
