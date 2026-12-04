/** API 错误转用户文案：优先 reasons 列表，其次 error 字段，兜底 axios/原生 message。 */
export function apiErrorMessage(e: unknown): string {
  const d = (e as { response?: { data?: { reasons?: string[]; error?: string } } })?.response?.data
  if (d?.reasons?.length) return d.reasons.join('、')
  if (d?.error) return d.error
  return (e as { message?: string })?.message || '操作失败'
}
