// 契约生成器：从 console 源码提取机械枚举 → 写 contract/console-contract.json → 写入原型与文档生成块。
// 用法：pnpm contract:sync（写） / pnpm contract:check（只读核对，CI 与 pre-commit 用）。
// 生成块内的人工内容会被覆盖；原型领先实现的探索项请放在生成块之外（标 PLANNED）。
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  CONTRACT_PATH, REPO, applyBlocks, checkContract, contractJson, extractContract,
} from './contract-lib.mjs'

const checkOnly = process.argv.includes('--check')

if (checkOnly) {
  const { problems } = checkContract()
  if (problems.length) {
    console.error(`contract:check FAIL（${problems.length}）\n  - ${problems.join('\n  - ')}`)
    process.exit(1)
  }
  console.log('contract:check PASS (源码 → JSON → 原型块 / 文档表格 全链一致)')
} else {
  const contract = extractContract()
  mkdirSync(path.dirname(CONTRACT_PATH), { recursive: true })
  writeFileSync(CONTRACT_PATH, contractJson(contract))
  for (const [file, text] of applyBlocks(contract)) {
    writeFileSync(file, text)
    console.log(`contract:sync → ${path.relative(REPO, file)}`)
  }
  console.log('contract:sync PASS')
}
