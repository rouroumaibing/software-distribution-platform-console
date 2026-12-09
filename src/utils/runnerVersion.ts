// Runner 版本「新版本可用」纯判定（接入管理列表 / AgentOpsView 共用）。
//
// 事实源分工（与 hub 版本矩阵一致）：
//   - 观测态：Target.agentVersion —— runner 身份帧自报的二进制版本，形如
//     26.12.0.20261208193243（SemVer + 构建时间戳，见 docs/shared/VERSIONING.md）。
//   - 期望态：GET /package-versions.runner —— hub chart 的 package-versions
//     ConfigMap 手工维护的 channel head；升级 op 的 Detail 直接取这个值拼镜像。
//
// 判定口径：按「主.次.修.构建戳」逐段数值比较，只有期望态严格大于观测态
// 才算有新版本。缺失、dev、无法解析一律 false（fail-closed，不把未知当升级）。
// 同主次修但一侧缺构建戳 => 视为同一版本，避免裸 SemVer 与 imageTag 误判。

export interface RunnerVersion {
  raw: string
  core: [number, number, number]
  /** 构建时间戳（镜像 tag 第 4 段），裸 SemVer 为 null。 */
  stamp: number | null
  /** SemVer 预发布标识（-r1 等），正式版为空串。 */
  pre: string
}

const VERSION_RE = /^[vV]?(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

export function parseRunnerVersion(raw?: string | null): RunnerVersion | null {
  if (!raw) return null
  const m = VERSION_RE.exec(raw.trim())
  if (!m) return null
  return {
    raw: raw.trim(),
    core: [Number(m[1]), Number(m[2]), Number(m[3])],
    stamp: m[4] === undefined ? null : Number(m[4]),
    pre: m[5] ?? '',
  }
}

// SemVer 预发布标识符比较：数字段按数值，其余按字典序；数字段小于非数字段。
function comparePre(a: string, b: string): number {
  if (!a && !b) return 0
  if (!a) return 1 // 正式版 > 预发布版
  if (!b) return -1
  const ai = a.split('.')
  const bi = b.split('.')
  for (let i = 0; i < Math.max(ai.length, bi.length); i++) {
    const x = ai[i]
    const y = bi[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const xn = /^\d+$/.test(x)
    const yn = /^\d+$/.test(y)
    if (xn && yn) return Number(x) < Number(y) ? -1 : 1
    if (xn !== yn) return xn ? -1 : 1
    return x < y ? -1 : 1
  }
  return 0
}

/** a > b 返回 1，相等 0，a < b 返回 -1。 */
export function compareRunnerVersion(a: RunnerVersion, b: RunnerVersion): number {
  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) return a.core[i] > b.core[i] ? 1 : -1
  }
  // 只有两侧都带构建戳才比较；裸 SemVer 与 imageTag 同主次修视为同版本。
  if (a.stamp !== null && b.stamp !== null && a.stamp !== b.stamp) {
    return a.stamp > b.stamp ? 1 : -1
  }
  return comparePre(a.pre, b.pre)
}

/** 期望态 runnerVersion 是否严格新于观测态 agentVersion。 */
export function hasNewerRunnerVersion(current?: string | null, available?: string | null): boolean {
  const cur = parseRunnerVersion(current)
  const next = parseRunnerVersion(available)
  if (!cur || !next) return false
  return compareRunnerVersion(next, cur) > 0
}
