// 接入目标登记冒烟：console 侧目标登记表单的通用契约。
// 跑法：pnpm test:target（或 node scripts/target-smoke.mjs）。
//
// 2026-12-17 S5：runner 出站回连通道退役，原 buildJoinCommand / runner 版本比对
// 契约（join-bundle / enroll-token / 升级）随 agent 通道一起删除；本 smoke 收敛为
// 通用剪贴板工具（凭据/令牌复制的降级行为）契约。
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
  console.error(`target-smoke: ${pass}/${total} passed`)
  process.exit(1)
}
console.log(`target-smoke: ${pass}/${total} passed`)
