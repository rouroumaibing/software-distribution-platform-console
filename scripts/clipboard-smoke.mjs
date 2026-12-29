// 剪贴板工具冒烟：console 侧 copyText 的降级行为契约。
// 跑法：pnpm test:clipboard（或 node scripts/clipboard-smoke.mjs）。
//
// 沿革：原名 target-smoke（接入目标登记冒烟）。2026-12-17 S5 runner 通道退役后只剩
// copyText 一条；2026-12-29 目标概念整体退役（hub#117），文件随之改名，不再挂 target 之名。
import assert from 'node:assert/strict'
import { copyText } from '../src/utils/clipboard.ts'

let pass = 0
let total = 0
const cases = []
async function check(name, fn) {
  total++
  try {
    await fn()
    cases.push(`  ✓ ${name}`)
    pass++
  } catch (e) {
    cases.push(`  ✗ ${name}\n      ${e.message}`)
  }
}

await check('copyText 无剪贴板环境降级返回 false（不抛异常）', () =>
  copyText('x').then((r) => assert.equal(r, false)),
)

console.log(cases.join('\n'))
if (pass !== total) {
  console.error(`clipboard-smoke: ${pass}/${total} passed`)
  process.exit(1)
}
console.log(`clipboard-smoke: ${pass}/${total} passed`)
