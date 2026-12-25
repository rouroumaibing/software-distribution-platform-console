// 零依赖风格门：检查 TypeScript/Vue 源码的机械风格约束（不替代类型检查）。
// 检查项：无行尾空白、无 tab 缩进、文件以单个换行结尾、无冲突标记残留、
//        axios 错误形状只在 utils/httpError.ts 里被读取（console#8：错误文案提取只许一个落点）、
//        模板里枚举字段不得裸插值（console#23：status/type/kind 等须走 @/constants/labels 映射，否则中文标签旁渲染英文值）。
// 用法：node scripts/lint.mjs [目录...]，默认扫 src/ scripts/，rc=0 通过。
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const roots = process.argv.slice(2).length ? process.argv.slice(2) : ['src', 'scripts']
const exts = ['.ts', '.vue', '.mjs', '.js']
const ERROR_SHAPE_OWNER = join('src', 'utils', 'httpError.ts')
const ERROR_SHAPE = /response\??\.data\??\.(error|reasons)/
// 裸枚举插值：{{ x.status }} / {{ x.type }} 等，中间没有函数调用、可选链取 nature、管道或三元。
// 只查 <template> 段；`?.` 取子字段（TASK_TYPE_META[t]?.nature）与函数调用（labelOf(...)）视为已映射。
const RAW_ENUM_FIELD = '(?:status|type|kind|envType|lifecycle|subjectKind|role|scope|access|phase)'
const RAW_ENUM = new RegExp(`\\{\\{\\s*[\\w.]+\\.${RAW_ENUM_FIELD}\\s*\\}\\}`, 'g')
// 直读 Error.message（console#25）：axios 异常的 .message 是原生英文，用户看不到 hub 中文 reasons。
// 白名单：httpError.ts（唯一允许触碰原始形状的地方）；valuesio.ts 的 YAML 解析错误不是 axios 异常。
const RAW_ERR_MESSAGE_OWNER = new Set([ERROR_SHAPE_OWNER, join('src', 'utils', 'valuesio.ts')])
// 直读 Error.message 的两种形态：三元 `instanceof Error ? x.message` 与类型断言 `(x as Error).message`。
const RAW_ERR_MESSAGE = /instanceof Error \? \w+\.message|\(\s*\w+\s+as Error\s*\)\.message/
// 吞错并伪装成空列表（console#31）：`.catch(() => [])` 让接口报错与「真的没有数据」在 UI 上
// 不可区分（审批人漏待办、成功率显示「—」、变量组显示「未绑定」）。要求改为 try/catch +
// showToast + 显式赋空数组。`.catch(() => ({ items: [] }))` / `.catch(() => null)` 是有意降级
// （如 VarsTab 的 envConfig），暂不纳入。
// 三种等价写法都拦：`.catch(() => [])`、`.catch(() => ([]))`、`.catch(() => { return [] })`。
const SWALLOW_TO_EMPTY = /\.catch\(\s*\(\s*\)\s*=>\s*(?:\(\s*\[\s*\]\s*\)|\[\s*\]|\{\s*return\s+\[\s*\]\s*\})\s*\)/
const files = []
function walk(p) {
  let st
  try { st = statSync(p) } catch { return }
  if (st.isDirectory()) {
    for (const e of readdirSync(p)) walk(join(p, e))
  } else if (exts.some((x) => p.endsWith(x))) {
    files.push(p)
  }
}
roots.forEach(walk)

let bad = 0
for (const f of files) {
  const text = readFileSync(f, 'utf8')
  const lines = text.split('\n')
  lines.forEach((ln, i) => {
    if (/[ \t]+$/.test(ln)) { console.error(`${f}:${i + 1} trailing whitespace`); bad++ }
    if (/^\t/.test(ln)) { console.error(`${f}:${i + 1} tab indentation`); bad++ }
  })
  if (/^(<<<<<<<|=======|>>>>>>>)/m.test(text)) { console.error(`${f} conflict marker`); bad++ }
  if (text && !text.endsWith('\n')) { console.error(`${f} missing final newline`); bad++ }
  if (f !== ERROR_SHAPE_OWNER && f.startsWith('src') && ERROR_SHAPE.test(text)) {
    console.error(`${f} reads axios error shape outside ${ERROR_SHAPE_OWNER} (use apiErrorMessage / readError)`)
    bad++
  }
  if (f.endsWith('.vue')) {
    const tpl = text.match(/<template[^>]*>([\s\S]*)<\/template>/)
    if (tpl) {
      const offset = text.slice(0, tpl.index).split('\n').length
      tpl[1].split('\n').forEach((ln, i) => {
        RAW_ENUM.lastIndex = 0
        if (RAW_ENUM.test(ln)) {
          console.error(`${f}:${offset + i} raw enum interpolation \`${ln.trim().slice(0, 60)}\` — map it via @/constants/labels (console#23)`)
          bad++
        }
      })
    }
  }
  // 两种直读形态都拦：`e instanceof Error ? e.message : …` 与 `(e as Error).message`。
  // 后者是 console#30 发现的绕过点——首版正则只覆盖前者。
  if (!RAW_ERR_MESSAGE_OWNER.has(f) && f.startsWith('src') && RAW_ERR_MESSAGE.test(text)) {
    console.error(`${f} reads Error.message directly (use apiErrorMessage, console#25)`)
    bad++
  }
  if (f.startsWith('src') && SWALLOW_TO_EMPTY.test(text)) {
    const hits = lines.map((ln, i) => (SWALLOW_TO_EMPTY.test(ln) ? i + 1 : 0)).filter(Boolean)
    for (const n of hits) {
      console.error(`${f}:${n} swallows error into empty list \`.catch(() => [])\` — use try/catch + showToast (console#31)`)
    }
    bad += hits.length
  }
}

if (bad) {
  console.error(`lint: ${bad} issue(s) in ${files.length} files`)
  process.exit(1)
}
console.log(`lint: PASS (${files.length} files)`)
