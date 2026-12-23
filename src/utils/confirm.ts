// 全局确认对话框：调用方拿到一个 Promise<boolean>，渲染由 ConfirmHost 组件承担。
// 与 toast.ts 同一手法（模块级 reactive 状态 + Host），不依赖 window.confirm——
// 原生 confirm 在 Electron 内嵌预览等宿主下不可靠，且无法承载产品文案与危险样式。
import { reactive } from 'vue'

export interface ConfirmOptions {
  /** 标题，如「删除凭据」。 */
  title: string
  /** 正文：说清这个操作影响什么、是否可逆。 */
  message: string
  /** 确认按钮文案，默认「确认」。 */
  confirmLabel?: string
  /** 取消按钮文案，默认「取消」。 */
  cancelLabel?: string
  /** 危险操作（删除 / 重置口令等）用红色确认按钮。 */
  danger?: boolean
}

export interface ConfirmState extends Required<ConfirmOptions> {
  open: boolean
}

export const confirmState = reactive<ConfirmState>({
  open: false,
  title: '',
  message: '',
  confirmLabel: '确认',
  cancelLabel: '取消',
  danger: false,
})

let resolver: ((ok: boolean) => void) | undefined

/**
 * 弹出确认框，等待用户选择。同一时刻只会有一个确认框：若上一个尚未关闭，后一个
 * 直接以 false 结算上一个（视为取消），避免 resolver 被覆盖后永不返回。
 */
export function confirm(opts: ConfirmOptions): Promise<boolean> {
  if (resolver) resolver(false)
  confirmState.title = opts.title
  confirmState.message = opts.message
  confirmState.confirmLabel = opts.confirmLabel ?? '确认'
  confirmState.cancelLabel = opts.cancelLabel ?? '取消'
  confirmState.danger = opts.danger ?? false
  confirmState.open = true
  return new Promise<boolean>((resolve) => {
    resolver = resolve
  })
}

/** Host 调用：以用户的选择结算当前确认框。 */
export function settleConfirm(ok: boolean): void {
  confirmState.open = false
  const r = resolver
  resolver = undefined
  r?.(ok)
}
