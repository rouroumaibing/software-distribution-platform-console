// a11y 守卫（console#21）：模板里的点击目标必须键盘可达。
//   规则 A：<a> 带 @click 但没有 href（无法聚焦、不响应 Enter）。
//   规则 B：div / tr / span / li / td / p 带 @click 但缺 role 或 tabindex（Tab 键跳过、读屏器不朗读）。
// 只扫 .vue 的 <template> 段；HTML 注释与 Vue 注释 <!-- --> 先剥掉再匹配（注释里的示例不算）。
// 用法：node scripts/a11y-smoke.mjs  —— rc=0 通过，有违例逐条打印并 rc=1。
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = new URL('../src', import.meta.url).pathname
const NON_INTERACTIVE = new Set(['div', 'tr', 'span', 'li', 'td', 'p'])

function walk(p, out = []) {
  for (const e of readdirSync(p)) {
    const full = join(p, e)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (full.endsWith('.vue')) out.push(full)
  }
  return out
}

/** 取所有 <template>…</template> 的内容（嵌套的 <template #slot> 需按深度配对，不能非贪婪截断），并剥掉注释。 */
function templates(src) {
  const out = []
  const blocks = []
  const re = /<(\/?)template(?:\s[^>]*)?>/g
  let depth = 0
  let m
  let last = 0
  while ((m = re.exec(src)) !== null) {
    if (m[1] === '/') {
      depth--
      if (depth === 0) blocks.push({ at: last, text: src.slice(last, m.index) })
    } else {
      if (depth === 0) last = re.lastIndex
      depth++
    }
  }
  // 行号必须对得上源文件：记录每块内容的起始行，剥离注释时用等长空白保持行数。
  blocks.sort((a, b) => a.at - b.at)
  return blocks
    .map((b) => ({ lineOffset: src.slice(0, b.at).split('\n').length - 1, text: b.text.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ' ')) }))
}

/** 从标签起止 `<tag …>` 到 `>` 之间取出属性原文（考虑引号内的 >）。 */
function tagText(t, start) {
  let q = null
  for (let i = start; i < t.length; i++) {
    const ch = t[i]
    if (q) { if (ch === q) q = null; continue }
    if (ch === '"' || ch === "'") { q = ch; continue }
    if (ch === '>') return t.slice(start, i + 1)
  }
  return t.slice(start)
}

const violations = []
for (const file of walk(ROOT)) {
  // 逐个标签匹配；同一起点只判一次。
  const tagRe = /<([a-zA-Z][\w-]*)(?=[\s>\/])/g
  let m
  for (const block of templates(readFileSync(file, 'utf8'))) {
  const tpl = block.text
  while ((m = tagRe.exec(tpl)) !== null) {
    const tag = m[1]
    const text = tagText(tpl, m.index)
    if (!/@click(\.prevent|\.stop)*=/.test(text)) continue
    const line = tpl.slice(0, m.index).split('\n').length + block.lineOffset
    const where = `${file.replace(ROOT, 'src')}:${line}`
    if (tag === 'a' && !/\bhref\s*=/.test(text) && !/\b:to\s*=/.test(text) && !/<router-link/i.test(tpl.slice(m.index, m.index + 20))) {
      violations.push({ rule: 'A', where, text: text.slice(0, 90) })
    } else if (NON_INTERACTIVE.has(tag) && !/\brole\s*=/.test(text) && !/\btabindex\s*=/.test(text)) {
      violations.push({ rule: 'B', where, text: text.slice(0, 90) })
    }
  }
  }
}

if (violations.length) {
  for (const v of violations) console.error(`a11y ${v.rule} ${v.where}  ${v.text.replace(/\s+/g, ' ')}`)
  console.error(`a11y: ${violations.length} keyboard-unreachable click target(s)`)
  process.exit(1)
}
console.log('a11y: PASS (all click targets keyboard reachable)')
