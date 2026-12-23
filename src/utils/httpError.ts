/** API 错误转用户文案：优先 reasons 列表，其次 error 字段，兜底 axios/原生 message。 */
export function apiErrorMessage(e: unknown): string {
  const d = (e as { response?: { data?: { reasons?: string[]; error?: string } } })?.response?.data
  if (d?.reasons?.length) return d.reasons.join('、')
  if (d?.error) return d.error
  return (e as { message?: string })?.message || '操作失败'
}

/**
 * 从 axios 异常里取出结构化的 status / body，`message` 与 `apiErrorMessage` 同源——
 * 调用方需要按状态码分支（例如 409 → 提示冲突、422 → 列出原因）时用它；
 * 只需要一句文案的调用方直接用 `apiErrorMessage`。
 * 这是**唯一**允许触碰 `response.data` 形状的地方。
 */
export function readError(err: unknown): { status?: number; body?: unknown; message: string } {
  const e = err as { response?: { status?: number; data?: unknown } } | undefined
  return {
    status: e?.response?.status,
    body: e?.response?.data,
    message: apiErrorMessage(err),
  }
}
