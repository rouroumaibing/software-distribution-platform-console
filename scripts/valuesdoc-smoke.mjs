// values 文档 ↔ 键表行 纯逻辑单测（无浏览器）。钉死三个设计决策：
//   ① 行集合 = chart 默认 ∪ 覆盖 ∪ secret 键（用户能看到全部可覆盖键，不只已覆盖的）；
//   ② 「已覆盖」只看叶子自身（hub 的 overridden 含祖先，image 不能被当成已覆盖行）；
//   ③ 类型按 chart 默认值对齐（"3" 在默认为 number 时存成 3，不靠字符串猜）。
// 跑法：node scripts/valuesdoc-smoke.mjs；已接入 pnpm test。
import assert from 'node:assert/strict'
import {
  buildRows,
  coerceInput,
  flattenLeaves,
  inputOf,
  isValidSecretKey,
  isValidSecretName,
  kindOf,
  rowsToOverrides,
  setPath,
  validateSecretRef,
} from '../src/utils/valuesdoc.ts'

let checks = 0
const check = (name, fn) => {
  fn()
  checks++
  console.log(`  ok ${name}`)
}

console.log('valuesdoc smoke')

// ---------- flattenLeaves ----------
check('flattenLeaves: 嵌套展开为点路径，数组与 null 是叶子', () => {
  const leaves = flattenLeaves({ image: { repository: 'nginx', tag: '1.25' }, replicas: 1, hosts: ['a', 'b'], gone: null })
  assert.deepEqual(Object.keys(leaves).sort(), ['gone', 'hosts', 'image.repository', 'image.tag', 'replicas'])
  assert.deepEqual(leaves.hosts, ['a', 'b'])
  assert.equal(leaves.gone, null)
})

// ---------- buildRows ----------
const chart = { image: { repository: 'nginx', tag: '1.25' }, replicas: 1 }
const overrides = { image: { tag: '2.0' }, replicas: 3, extra: 'x' }
const flags = { overridden: ['image.tag', 'image', 'replicas'], newKeys: ['image.repository'], staleKeys: ['old.key'] }

check('buildRows: 行集合是并集——未覆盖的 chart 键也在表里', () => {
  const rows = buildRows(chart, overrides, {}, flags)
  const paths = rows.map((r) => r.path)
  assert.ok(paths.includes('image.repository'), 'chart 有、用户未覆盖的键必须出现在表里')
  assert.ok(paths.includes('extra'), 'chart 没有、用户覆盖的键必须出现在表里')
  assert.ok(paths.includes('image.tag'))
})

check('buildRows: 祖先在 overridden 集合中不会被误判为已覆盖行', () => {
  const rows = buildRows(chart, overrides, {}, flags)
  // 'image' 不是叶子，根本不该成行；'image.repository' 在 chart 中且未被覆盖 → 不是 overridden
  const repo = rows.find((r) => r.path === 'image.repository')
  assert.equal(repo.status.overridden, false, 'image 在 overridden 里是因为子树含覆盖，不能传染给未覆盖的兄弟叶子')
  assert.equal(repo.defaultValue, 'nginx')
  assert.equal(repo.overrideValue, undefined)
  const tag = rows.find((r) => r.path === 'image.tag')
  assert.equal(tag.status.overridden, true)
  assert.equal(tag.overrideValue, '2.0')
  assert.equal(tag.defaultValue, '1.25')
})

check('buildRows: newKeys / staleKeys / secret 标记', () => {
  const rows = buildRows(chart, { 'old.key': 'y' }, { 'db.password': { ref: 'c1', secret: 's', key: 'p' } }, flags)
  assert.equal(rows.find((r) => r.path === 'image.repository').status.isNew, true)
  const stale = rows.find((r) => r.path === 'old.key')
  assert.equal(stale.status.isStale, true)
  assert.equal(stale.defaultKind, null, 'chart 无此键 → 无默认类型')
  const sec = rows.find((r) => r.path === 'db.password')
  assert.equal(sec.isSecret, true)
  assert.equal(sec.overrideValue, undefined, 'secret 值不进 overrides')
})

check('buildRows: 排序让父子相邻、depth/parent 正确', () => {
  const rows = buildRows(chart, overrides, {}, flags)
  const paths = rows.map((r) => r.path)
  assert.deepEqual(paths, [...paths].sort())
  const tag = rows.find((r) => r.path === 'image.tag')
  assert.equal(tag.parent, 'image')
  assert.equal(tag.depth, 1)
  assert.equal(rows.find((r) => r.path === 'replicas').depth, 0)
})

// ---------- kindOf / coerceInput ----------
check('kindOf: 类型识别', () => {
  assert.equal(kindOf(1), 'number')
  assert.equal(kindOf(1.5), 'number')
  assert.equal(kindOf(true), 'boolean')
  assert.equal(kindOf('x'), 'string')
  assert.equal(kindOf(['a']), 'list')
  assert.equal(kindOf(null), 'null')
  assert.equal(kindOf(undefined), 'null')
})

check('coerceInput: number 默认的键，"3" 存成 3；非法数字报错而非静默存字符串', () => {
  assert.equal(coerceInput('3', 'number'), 3)
  assert.equal(typeof coerceInput('3', 'number'), 'number')
  assert.throws(() => coerceInput('abc', 'number'))
  assert.throws(() => coerceInput('', 'number'))
})

check('coerceInput: string 默认的键，"2.0" 保持字符串（镜像 tag 不被转成数字）', () => {
  assert.equal(coerceInput('2.0', 'string'), '2.0')
  assert.equal(typeof coerceInput('2.0', 'string'), 'string')
})

check('coerceInput: boolean / list / null', () => {
  assert.equal(coerceInput('true', 'boolean'), true)
  assert.equal(coerceInput('FALSE', 'boolean'), false)
  assert.throws(() => coerceInput('yes', 'boolean'))
  assert.deepEqual(coerceInput('a, b,,c', 'list'), ['a', 'b', 'c'])
  assert.equal(coerceInput('anything', 'null'), null)
})

// ---------- setPath / rowsToOverrides ----------
check('setPath: 深路径建中间对象；与标量冲突时替换为对象', () => {
  const doc = {}
  setPath(doc, 'a.b.c', 1)
  assert.deepEqual(doc, { a: { b: { c: 1 } } })
  const doc2 = { a: 'scalar' }
  setPath(doc2, 'a.b', 2)
  assert.deepEqual(doc2, { a: { b: 2 } })
})

check('rowsToOverrides: 只写有输入的行；空输入 = 未覆盖；secret 行不写', () => {
  const rows = buildRows(chart, overrides, { 'db.password': { ref: 'c', secret: 's', key: 'k' } }, flags)
  const inputs = { 'image.tag': '9.9', replicas: '5', 'db.password': 'should-not-appear', 'image.repository': '   ' }
  const doc = rowsToOverrides(rows, inputs, {})
  assert.deepEqual(doc, { image: { tag: '9.9' }, replicas: 5 })
})

check('rowsToOverrides: 类型列显式选择优先于默认值类型', () => {
  const rows = buildRows({ port: 8080 }, {}, {}, {})
  // 用户把 port 改成 string 类型（比如要写 "8080-tcp"）
  const doc = rowsToOverrides(rows, { port: '8080' }, { port: 'string' })
  assert.deepEqual(doc, { port: '8080' })
})

check('rowsToOverrides: 覆盖为 null 的行可以显式写入（删子树）', () => {
  const rows = buildRows(chart, { ingress: { enabled: null } }, {}, { overridden: ['ingress.enabled'] })
  const r = rows.find((x) => x.path === 'ingress.enabled')
  assert.equal(r.overrideValue, null)
  assert.equal(r.overrideKind, 'null')
  const doc = rowsToOverrides(rows, { 'ingress.enabled': 'null' }, { 'ingress.enabled': 'null' })
  assert.deepEqual(doc, { ingress: { enabled: null } })
})

check('rowsToOverrides: 「＋ 新增键」只存在于 inputs 的路径在首次保存时也要写入（不被静默丢弃）', () => {
  // 新增键在保存前没有对应行（行由 chart / 已存 overrides 派生），inputs 里已有值。
  const rows = buildRows({ replicas: 1 }, {}, {}, {})
  const doc = rowsToOverrides(rows, { replicas: '2', 'e2e.new': 'v', 'e2e.num': '7' }, { 'e2e.num': 'number' })
  assert.deepEqual(doc, { replicas: 2, e2e: { new: 'v', num: 7 } })
  // 空输入的新增键不写入。
  assert.deepEqual(rowsToOverrides(rows, { 'e2e.empty': '  ' }, {}), {})
})

// ---------- inputOf ----------
check('inputOf: 值回显为输入框字符串', () => {
  assert.equal(inputOf(undefined), '')
  assert.equal(inputOf(null), 'null')
  assert.equal(inputOf(['a', 'b']), 'a,b')
  assert.equal(inputOf(3), '3')
  assert.equal(inputOf(true), 'true')
})

// ---------- 端到端：chart 默认 number，用户输入 "3"，存回必须是 number ----------
check('e2e 类型安全：chart replicas=1(number) + 输入 "3" → overrides.replicas=3(number)', () => {
  const rows = buildRows({ replicas: 1 }, {}, {}, {})
  const doc = rowsToOverrides(rows, { replicas: '3' }, {})
  assert.deepEqual(doc, { replicas: 3 })
  assert.equal(typeof doc.replicas, 'number')
})

// ---------- secretRef 新增入口（console#7 A 方案） ----------
check('isValidSecretName: DNS-1123 subdomain 规则', () => {
  assert.equal(isValidSecretName('my-app-secret'), true)
  assert.equal(isValidSecretName('my.app.v1'), true)
  assert.equal(isValidSecretName('a'), true)
  assert.equal(isValidSecretName('My-App'), false, '大写不合法')
  assert.equal(isValidSecretName('-lead'), false, '首字符须字母数字')
  assert.equal(isValidSecretName('trail-'), false, '尾字符须字母数字')
  assert.equal(isValidSecretName('with_underscore'), false, '下划线不合法')
  assert.equal(isValidSecretName(''), false)
  assert.equal(isValidSecretName('a'.repeat(254)), false, '>253')
})

check('isValidSecretKey: 允许 - . _，首尾字母数字', () => {
  assert.equal(isValidSecretKey('password'), true)
  assert.equal(isValidSecretKey('tls.crt'), true)
  assert.equal(isValidSecretKey('my_key-1'), true)
  assert.equal(isValidSecretKey('a'), true)
  assert.equal(isValidSecretKey('.hidden'), false)
  assert.equal(isValidSecretKey(''), false)
  assert.equal(isValidSecretKey('has space'), false)
})

check('validateSecretRef: 合法输入返回 null', () => {
  const ok = validateSecretRef({ path: 'db.password', ref: 'prod-kc', secret: 'db-secret', key: 'password' }, [], [])
  assert.equal(ok, null)
})

check('validateSecretRef: 四字段各自为空 / 非法都报错', () => {
  const base = { path: 'db.password', ref: 'r', secret: 's', key: 'k' }
  assert.match(validateSecretRef({ ...base, path: 'a..b' }, [], []), /键路径/)
  assert.match(validateSecretRef({ ...base, ref: '  ' }, [], []), /ref/)
  assert.match(validateSecretRef({ ...base, secret: 'Bad_Name' }, [], []), /DNS-1123/)
  assert.match(validateSecretRef({ ...base, key: '.x' }, [], []), /Secret 键/)
})

check('validateSecretRef: 与 override 互斥——已有覆盖值的键不能变 secretRef', () => {
  const err = validateSecretRef({ path: 'replicas', ref: 'r', secret: 's', key: 'k' }, ['replicas'], [])
  assert.match(err, /互斥/)
})

check('validateSecretRef: 已是 secret 的键拒绝重复引用', () => {
  const err = validateSecretRef({ path: 'db.password', ref: 'r', secret: 's', key: 'k' }, [], ['db.password'])
  assert.match(err, /已是 secret/)
})

check('e2e 互斥：secretRef 键即使 inputs 里有暂存值，也不进 overrides', () => {
  const rows = buildRows({}, { other: 'x' }, { 'db.password': { ref: 'r', secret: 's', key: 'k' } }, {})
  // ConfigTab.confirmRef 在把键标为 secret 时会 delete inputs[p]；这里验证 delete 后的结果。
  const inputs = { other: 'y' }
  const doc = rowsToOverrides(rows, inputs, {})
  assert.deepEqual(doc, { other: 'y' })
  assert.equal('db.password' in flattenLeaves(doc), false)
})

console.log(`valuesdoc smoke PASS (${checks} checks)`)
