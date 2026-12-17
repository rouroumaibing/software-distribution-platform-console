// 通用剪贴板工具（无业务依赖）。
// 复制到剪贴板；无权限（http 页面 / 老浏览器）返回 false 由调用方提示手动复制。
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}
