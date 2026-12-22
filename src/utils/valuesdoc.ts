// values 文档 ↔ 键表行 的纯转换。键表是编辑器的单一真相源：行集合 = chart 默认叶子
// ∪ 覆盖叶子 ∪ secret 引用键；覆盖列空 = 用默认。所有函数不依赖 Vue，可单测。
// 本模块不得 import 带路径别名的模块（scripts/utils-pure-smoke.mjs 以纯 Node 直接
// 加载本文件）。

/** 一个 values 文档：嵌套 string-keyed 对象，叶子为标量或数组。 */
export type ValuesDoc = Record<string, unknown>

export type ScalarKind = 'string' | 'number' | 'boolean' | 'list' | 'null'

export interface ValueRow {
  /** 点路径，如 image.tag。 */
  path: string
  /** 父路径（'' = 顶层），用于树形缩进渲染。 */
  parent: string
  depth: number
  /** chart 默认叶子值；undefined = chart 无此键。 */
  defaultValue: unknown
  /** 默认值类型；chart 无此键时为 null。 */
  defaultKind: ScalarKind | null
  /** 用户显式覆盖的叶子值；undefined = 未覆盖。 */
  overrideValue: unknown
  /** 覆盖值类型；undefined 覆盖时为 null。 */
  overrideKind: ScalarKind | null
  /** 该键是 secret 引用（值为目标集群 Secret，键表不展示值）。 */
  isSecret: boolean
  /** 状态标记（由 hub 的 overridden/newKeys/staleKeys 推导）。 */
  status: { overridden: boolean; isNew: boolean; isStale: boolean }
}

export interface RowFlags {
  overridden?: string[]
  newKeys?: string[] | null
  staleKeys?: string[] | null
}

export function kindOf(v: unknown): ScalarKind {
  if (v === null || v === undefined) return 'null'
  if (Array.isArray(v)) return 'list'
  if (typeof v === 'number') return 'number'
  if (typeof v === 'boolean') return 'boolean'
  return 'string'
}

/** 递归展开文档为叶子路径 → 值。null 叶子（显式删子树）也算叶子。 */
export function flattenLeaves(doc: ValuesDoc, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  for (const [k, v] of Object.entries(doc ?? {})) {
    const p = prefix ? `${prefix}.${k}` : k
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      flattenLeaves(v as ValuesDoc, p, out)
    } else {
      out[p] = v
    }
  }
  return out
}

/**
 * 组装键表行。排序：按路径字典序，使父子自然相邻。
 *
 * hub 的 overridden 含覆盖叶子的祖先（因为祖先子树里有覆盖叶子），判断「此行是否被
 * 覆盖」必须只看叶子自身是否在集合中——否则 image 会被当成已覆盖。
 */
export function buildRows(chart: ValuesDoc, overrides: ValuesDoc, secretRefs: Record<string, unknown>, flags: RowFlags = {}): ValueRow[] {
  const chartLeaves = flattenLeaves(chart)
  const overrideLeaves = flattenLeaves(overrides)
  const overriddenSet = new Set(flags.overridden ?? [])
  const newSet = new Set(flags.newKeys ?? [])
  const staleSet = new Set(flags.staleKeys ?? [])

  const paths = new Set<string>([...Object.keys(chartLeaves), ...Object.keys(overrideLeaves), ...Object.keys(secretRefs ?? {})])
  const rows: ValueRow[] = []
  for (const path of [...paths].sort()) {
    const hasDefault = Object.prototype.hasOwnProperty.call(chartLeaves, path)
    const hasOverride = Object.prototype.hasOwnProperty.call(overrideLeaves, path)
    const isSecret = Object.prototype.hasOwnProperty.call(secretRefs ?? {}, path)
    const dv = chartLeaves[path]
    const ov = overrideLeaves[path]
    rows.push({
      path,
      parent: path.includes('.') ? path.slice(0, path.lastIndexOf('.')) : '',
      depth: path.split('.').length - 1,
      defaultValue: hasDefault ? dv : undefined,
      defaultKind: hasDefault ? kindOf(dv) : null,
      overrideValue: hasOverride ? ov : undefined,
      overrideKind: hasOverride ? kindOf(ov) : null,
      isSecret,
      status: { overridden: overriddenSet.has(path), isNew: newSet.has(path), isStale: staleSet.has(path) },
    })
  }
  return rows
}

/**
 * 把用户输入（字符串）按目标类型转换。目标类型优先取覆盖值自身类型（用户在类型列
 * 显式选的），否则取 chart 默认值类型——这就是类型不靠字符串猜的原因：chart 默认是
 * number 时 "3" 必须存成 3，否则 helm 渲染 {{ .Values.replicas }} 会出 "3"。
 */
export function coerceInput(raw: string, kind: ScalarKind): unknown {
  switch (kind) {
    case 'number': {
      const n = Number(raw)
      if (raw.trim() === '' || Number.isNaN(n)) throw new Error(`不是合法数字: ${raw}`)
      return n
    }
    case 'boolean': {
      const r = raw.trim().toLowerCase()
      if (r === 'true') return true
      if (r === 'false') return false
      throw new Error(`不是合法布尔值（true/false）: ${raw}`)
    }
    case 'list': {
      const items = raw.split(',').map((s) => s.trim()).filter((s) => s !== '')
      return items
    }
    case 'null':
      return null
    case 'string':
    default:
      return raw
  }
}

/** 把输入值渲染回输入框字符串（list 以逗号连接）。 */
export function inputOf(v: unknown): string {
  if (v === undefined) return ''
  if (v === null) return 'null'
  if (Array.isArray(v)) return v.join(',')
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

/** 按点路径把值写进嵌套文档（中间缺失则建对象；与现有标量冲突时标量被替换为对象）。 */
export function setPath(doc: ValuesDoc, path: string, value: unknown): void {
  const segs = path.split('.')
  let cur: Record<string, unknown> = doc
  for (let i = 0; i < segs.length - 1; i++) {
    const s = segs[i]
    const next = cur[s]
    if (next === null || typeof next !== 'object' || Array.isArray(next)) {
      cur[s] = {}
    }
    cur = cur[s] as Record<string, unknown>
  }
  cur[segs[segs.length - 1]] = value
}

/**
 * 键表 → overrides 文档。只写入有显式覆盖的行（含 null = 删子树）；空字符串视为
 * 未覆盖。secret 引用键不写进 overrides（它们走 secretRefs）。
 */
export function rowsToOverrides(rows: ValueRow[], inputs: Record<string, string>, kinds: Record<string, ScalarKind>): ValuesDoc {
  const doc: ValuesDoc = {}
  const seen = new Set<string>()
  for (const r of rows) {
    seen.add(r.path)
    if (r.isSecret) continue
    const raw = inputs[r.path]
    if (raw === undefined || raw.trim() === '') continue
    const kind = kinds[r.path] ?? r.overrideKind ?? r.defaultKind ?? 'string'
    setPath(doc, r.path, coerceInput(raw, kind))
  }
  // 「＋ 新增键」写入 inputs 的路径在保存前还没有对应行（行由 chart / 已存 overrides 派生），
  // 只遍历 rows 会把它静默丢掉；这里把仅存在于 inputs 的路径一并写入，首次保存即可落库。
  for (const p of Object.keys(inputs)) {
    if (seen.has(p)) continue
    const raw = inputs[p]
    if (raw === undefined || raw.trim() === '') continue
    setPath(doc, p, coerceInput(raw, kinds[p] ?? 'string'))
  }
  return doc
}

/** 与「新增键」对话框共用的键路径规则：点分隔，不含空格，无空段。 */
export function isValidKeyPath(p: string): boolean {
  return p !== '' && !/\s/.test(p) && !p.startsWith('.') && !p.endsWith('.') && !p.includes('..')
}

/** Kubernetes Secret 名（DNS-1123 subdomain）：小写字母数字、'-' 或 '.'，首尾字母数字，≤253。 */
export function isValidSecretName(s: string): boolean {
  return /^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/.test(s) && s.length <= 253
}

/** Kubernetes Secret 键（DNS-1123 label 的子集 + 允许 '.'、'-'、'_'）：≤253，首尾字母数字。 */
export function isValidSecretKey(s: string): boolean {
  return s.length <= 253 && /^[A-Za-z0-9](?:[-._a-zA-Z0-9]*[A-Za-z0-9])?$/.test(s)
}

export interface SecretRefInput {
  path: string
  ref: string
  secret: string
  key: string
}

/**
 * 校验「引用 Secret」表单。返回错误文案；null = 合法。
 *
 * 互斥：同一键不能既是 override 又是 secretRef。`existingPaths` 是当前键表中
 * 非 secret 的行路径，`existingSecretPaths` 是已为 secret 的行路径。
 */
export function validateSecretRef(
  input: SecretRefInput,
  existingOverridePaths: Iterable<string>,
  existingSecretPaths: Iterable<string>,
): string | null {
  const p = input.path.trim()
  if (!isValidKeyPath(p)) return '键路径不合法（点分隔，不含空格）'
  if (input.ref.trim() === '') return '凭据引用名（ref）不能为空'
  if (!isValidSecretName(input.secret.trim())) return 'Secret 名不合法（DNS-1123：小写字母数字、- 或 .）'
  if (!isValidSecretKey(input.key.trim())) return 'Secret 键不合法（字母数字、- . _）'
  if ([...existingSecretPaths].includes(p)) return '该键已是 secret 引用，请先移除再重新引用'
  if ([...existingOverridePaths].includes(p)) return '该键已有覆盖值，secret 引用与覆盖互斥；请先清除覆盖'
  return null
}
