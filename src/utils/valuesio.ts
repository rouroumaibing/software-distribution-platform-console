// 环境配置的导入 / 导出。
//
// 导出 = overrides 文档的 YAML + 每键行尾注释 chart 默认值（给读者上下文：这个值偏离了
// 什么）。导入 = 解析同一格式（或任何 values YAML）→ 转成键表的输入值与类型，由调用方
// 合并进编辑器后再保存——导入是「填充编辑器」，不是绕过编辑器直写 hub。
// 本模块不得 import 带路径别名的模块（纯 Node 单测直接加载）。
import { load } from 'js-yaml'
import { flattenLeaves, kindOf, type ValuesDoc } from './valuesdoc.ts'

function fmtScalar(v: unknown): string {
  if (v === null) return 'null'
  if (Array.isArray(v)) return `[${v.map((x) => JSON.stringify(x)).join(', ')}]`
  return JSON.stringify(v)
}

/**
 * 导出为 YAML：覆盖文档 + 默认值注释。嵌套结构原样保留（不是点路径扁平化），与
 * helm values.yaml 的阅读习惯一致；每个值以 JSON 规则加引号，保证再导入时类型不变
 * （"2.0" 是字符串、2.0 是数字）。
 */
export function exportOverrides(overrides: ValuesDoc, chart: ValuesDoc, header: string): string {
  const chartLeaves = flattenLeaves(chart)
  const lines: string[] = [`# ${header}`, '# 每行注释 = chart 默认值；删除某键或留空 = 使用默认值。', '']
  const render = (node: ValuesDoc, depth: number, prefix: string) => {
    const pad = '  '.repeat(depth)
    for (const k of Object.keys(node)) {
      const v = node[k]
      const path = prefix ? `${prefix}.${k}` : k
      if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
        lines.push(`${pad}${k}:`)
        render(v as ValuesDoc, depth + 1, path)
      } else {
        const hasDefault = Object.prototype.hasOwnProperty.call(chartLeaves, path)
        const comment = hasDefault ? `   # default: ${fmtScalar(chartLeaves[path])}` : '   # (no chart default)'
        lines.push(`${pad}${k}: ${fmtScalar(v)}${comment}`)
      }
    }
  }
  render(overrides, 0, '')
  return lines.join('\n') + '\n'
}

export interface ImportResult {
  /** 键路径 → 输入框字符串。 */
  inputs: Record<string, string>
  /** 键路径 → 文档里的值类型（导入值自身类型优先于 chart 默认类型）。 */
  kinds: Record<string, ReturnType<typeof kindOf>>
  leaves: Record<string, unknown>
}

/**
 * 导入：解析 YAML → 叶子集合。非对象文档 / 解析失败抛错（调用方 toast）。
 * 未知键不在前端拦截——hub 保存时按 unknown-key 规则拒绝并给出原因。
 */
export function parseValuesYAML(text: string): ImportResult {
  const empty: ImportResult = { inputs: {}, kinds: {}, leaves: {} }
  // 空文档 / 仅注释 = 合法的「无覆盖」，js-yaml 5 对空输入抛错而非返回 null。
  if (text.trim() === '' || /^\s*(#[^\n]*\s*)*$/.test(text)) return empty
  let doc: unknown
  try {
    doc = load(text)
  } catch (e) {
    throw new Error(`YAML 解析失败: ${(e as Error).message}`)
  }
  if (doc === null || doc === undefined) return empty
  if (typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('values 文档必须是一个映射（key: value），不能是数组或标量')
  }
  const leaves = flattenLeaves(doc as ValuesDoc)
  const inputs: Record<string, string> = {}
  const kinds: Record<string, ReturnType<typeof kindOf>> = {}
  for (const [path, v] of Object.entries(leaves)) {
    inputs[path] = Array.isArray(v) ? v.join(',') : v === null ? 'null' : String(v)
    kinds[path] = kindOf(v)
  }
  return { inputs, kinds, leaves }
}
