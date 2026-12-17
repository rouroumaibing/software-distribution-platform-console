// 通用 SSE 事件块解析（无业务依赖）——运行日志流 / 通知流共用。
// 解析一段以空行分隔的 SSE 事件块，返回 { event, data }。注释行（: 开头）与
// ping（: ping）被忽略；缺 event 时默认 "message"。解析失败返回 null。
export function parseSSERawEvent(block: string): { event: string; data: string } | null {
  let event = 'message'
  let data = ''
  let hasField = false
  for (const raw of block.split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (line === '') continue
    if (line.startsWith(':')) continue // comment / ping
    const idx = line.indexOf(':')
    if (idx < 0) continue
    const field = line.slice(0, idx)
    const value = line.slice(idx + 1).replace(/^ /, '')
    hasField = true
    if (field === 'event') event = value
    else if (field === 'data') data += (data ? '\n' : '') + value
  }
  if (!hasField) return null
  return { event, data }
}
