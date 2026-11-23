// 全局 toast：调用方显式给出 kind，渲染由 ToastHost 组件承担。
import { reactive } from 'vue'

export type ToastKind = 'info' | 'error'

export interface ToastItem {
  id: number
  text: string
  kind: ToastKind
}

export const toasts = reactive<ToastItem[]>([])
let seq = 0

/** 弹出一条 toast，kind 由调用方显式传入。 */
export function showToast(text: string, kind: ToastKind): void {
  const id = ++seq
  toasts.push({ id, text, kind })
  setTimeout(() => dismissToast(id), 2400)
}

export function dismissToast(id: number): void {
  const i = toasts.findIndex((t) => t.id === id)
  if (i >= 0) toasts.splice(i, 1)
}
