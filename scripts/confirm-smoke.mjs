// 全局确认对话框冒烟：confirm() 的 Promise 结算契约（纯逻辑，直接 import 源码 .ts）。
// 守两条不变量：
//   1) settleConfirm(true/false) 必须结算**当前**等待中的 Promise，且只能结算一次；
//   2) 上一个确认未关闭又发起下一个时，上一个以 false 结算（视为取消），绝不悬空。
// 跑法：pnpm test:confirm（或直接 node scripts/confirm-smoke.mjs）。
import assert from 'node:assert/strict'
import { confirm, confirmState, settleConfirm } from '../src/utils/confirm.ts'

let pass = 0
const cases = []
async function check(name, fn) {
  try {
    await fn()
    cases.push(`  ✓ ${name}`)
    pass++
  } catch (e) {
    cases.push(`  ✗ ${name}\n      ${e.message}`)
  }
}

await check('confirm() 打开状态并返回待结算的 Promise', async () => {
  const p = confirm({ title: 'T', message: 'M', danger: true, confirmLabel: 'OK' })
  assert.equal(confirmState.open, true)
  assert.equal(confirmState.title, 'T')
  assert.equal(confirmState.danger, true)
  assert.equal(confirmState.confirmLabel, 'OK')
  settleConfirm(true)
  assert.equal(await p, true)
  assert.equal(confirmState.open, false)
})

await check('settleConfirm(false) 结算为取消', async () => {
  const p = confirm({ title: 'T', message: 'M' })
  settleConfirm(false)
  assert.equal(await p, false)
})

await check('默认文案：确认 / 取消，非危险', async () => {
  const p = confirm({ title: 'T', message: 'M' })
  assert.equal(confirmState.confirmLabel, '确认')
  assert.equal(confirmState.cancelLabel, '取消')
  assert.equal(confirmState.danger, false)
  settleConfirm(false)
  await p
})

await check('未关闭又发起下一个：上一个以 false 结算，不悬空', async () => {
  let first
  const p1 = confirm({ title: 'A', message: 'a' }).then((v) => (first = v))
  const p2 = confirm({ title: 'B', message: 'b' })
  await p1
  assert.equal(first, false, '被顶替的确认须视为取消')
  assert.equal(confirmState.title, 'B')
  settleConfirm(true)
  assert.equal(await p2, true)
})

await check('重复 settle 不抛错（Host 的 Esc 与关闭按钮可能先后触发）', async () => {
  const p = confirm({ title: 'T', message: 'M' })
  settleConfirm(true)
  settleConfirm(false)
  assert.equal(await p, true, '首次结算为准')
})

console.log(`确认对话框冒烟：${pass}/${cases.length} 通过`)
for (const c of cases) console.log(c)
if (pass !== cases.length) process.exit(1)
