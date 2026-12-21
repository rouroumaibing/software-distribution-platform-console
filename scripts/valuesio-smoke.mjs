// 导入 / 导出 纯逻辑单测。核心命题：往返一致——导出再导入，值与类型不变；导入是
// 填充编辑器而非直写（返回 inputs/kinds）。跑法：node scripts/valuesio-smoke.mjs。
import assert from 'node:assert/strict'
import { exportOverrides, parseValuesYAML } from '../src/utils/valuesio.ts'
import { rowsToOverrides, buildRows } from '../src/utils/valuesdoc.ts'

let checks = 0
const check = (name, fn) => {
  fn()
  checks++
  console.log(`  ok ${name}`)
}

console.log('valuesio smoke')

const chart = { image: { repository: 'nginx', tag: '1.25' }, replicas: 1, hosts: ['a.example.com'], debug: false }
const overrides = { image: { tag: '2.0' }, replicas: 3, extra: 'x' }

check('export: 嵌套保留 + 默认值注释 + 无默认键标注', () => {
  const y = exportOverrides(overrides, chart, 'hdr')
  assert.match(y, /^# hdr$/m)
  assert.match(y, /^image:\n  tag: "2\.0"   # default: "1\.25"$/m)
  assert.match(y, /^replicas: 3   # default: 1$/m)
  assert.match(y, /^extra: "x"   # \(no chart default\)$/m)
})

check('export→import 往返：值与类型不变（"2.0" 仍是字符串，3 仍是数字）', () => {
  const y = exportOverrides(overrides, chart, 'hdr')
  const imp = parseValuesYAML(y)
  assert.equal(imp.kinds['image.tag'], 'string')
  assert.equal(imp.inputs['image.tag'], '2.0')
  assert.equal(imp.kinds.replicas, 'number')
  assert.equal(imp.inputs.replicas, '3')
  assert.equal(imp.kinds.extra, 'string')
})

check('import: 导入值类型优先——用户写 replicas: "3"（字符串）不会被转成数字', () => {
  const imp = parseValuesYAML('replicas: "3"\n')
  // 导入后经 rowsToOverrides（kinds 取导入类型）→ 仍是字符串
  const rows = buildRows({ replicas: 1 }, {}, {}, {})
  const doc = rowsToOverrides(rows, imp.inputs, imp.kinds)
  assert.deepEqual(doc, { replicas: '3' })
})

check('import: 导入数字 replicas: 3 → 覆盖 chart 的 number 默认，仍是数字', () => {
  const imp = parseValuesYAML('replicas: 3\n')
  const rows = buildRows({ replicas: 1 }, {}, {}, {})
  const doc = rowsToOverrides(rows, imp.inputs, imp.kinds)
  assert.deepEqual(doc, { replicas: 3 })
})

check('import: list 与 null', () => {
  const imp = parseValuesYAML('hosts: [a.example.com, b.example.com]\ningress:\n  enabled: null\n')
  assert.equal(imp.inputs.hosts, 'a.example.com,b.example.com')
  assert.equal(imp.kinds.hosts, 'list')
  assert.equal(imp.inputs['ingress.enabled'], 'null')
  assert.equal(imp.kinds['ingress.enabled'], 'null')
})

check('import: 空文档 / 注释-only → 空结果', () => {
  assert.deepEqual(parseValuesYAML(''), { inputs: {}, kinds: {}, leaves: {} })
  assert.deepEqual(parseValuesYAML('# just a comment\n'), { inputs: {}, kinds: {}, leaves: {} })
})

check('import: 非映射文档报错（数组 / 标量）', () => {
  assert.throws(() => parseValuesYAML('- a\n- b\n'), /映射/)
  assert.throws(() => parseValuesYAML('just a string\n'), /映射/)
})

check('import: 非法 YAML 报错并带原因', () => {
  assert.throws(() => parseValuesYAML('a: [unclosed\n'), /YAML 解析失败/)
})

check('import: 解析 helm 原生 values.yaml（未加引号的 2.0 会被 YAML 读成数字——这是 YAML 语义，不是 bug）', () => {
  const imp = parseValuesYAML('image:\n  tag: 2.0\n')
  assert.equal(imp.kinds['image.tag'], 'number')
  // 这正是导出时用 JSON 引号加引号的理由：往返才不漂移。
})

console.log(`valuesio smoke PASS (${checks} checks)`)
