// 主题的**运行时状态 + 副作用**。纯逻辑在 `src/utils/theme.ts`（那边不碰 DOM，
// 可被 node 冒烟测试直接 import），本文件只负责「读一次 → 落属性 → 存回去」。
// 设计依据：CONSOLE-UI-DESIGN.md §9.6 主题机制。
//
// 状态用模块级单例（不是 Pinia store）：主题属于 DOM 根节点的全局副作用，
// 只有一个实例，且要在任何组件挂载**之前**就绪 —— 用 store 反而要在 main.ts 里
// 先拿 pinia 实例，得不偿失。
import { reactive } from 'vue'
import {
  GLASS_ATTR,
  GLASS_STORAGE_KEY,
  THEME_ATTR,
  THEME_STORAGE_KEY,
  isGlassOff,
  nextTheme,
  resolveInitialTheme,
  type ThemeMode,
} from '@/utils/theme'

const state = reactive({
  theme: 'light' as ThemeMode,
  glassOff: false,
})

/** 系统是否偏好暗色。matchMedia 缺失（老浏览器 / SSR 兜底）时按明色处理。 */
function prefersDark(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia
    && window.matchMedia('(prefers-color-scheme: dark)').matches
}

/**
 * 把当前状态落到 `<html>` 上。这是**唯一**写 DOM 属性的地方。
 * 注意：index.html 的内联脚本已经抢先设过一次（防白闪），这里不是"首次设置"，
 * 而是把已生效的值同步进 JS 状态，避免两边漂移。
 */
function apply() {
  const el = document.documentElement
  el.setAttribute(THEME_ATTR, state.theme)
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    // 隐私模式下 getItem 可能抛错；读不到就当没存过
    return null
  }
}

function writeStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // 存不进去只影响"下次记住"，不影响本次会话，静默降级
  }
}

/**
 * 启动时调用一次（main.ts，mount 之前）。幂等：重复调用不会重置用户已做的选择。
 * 不监听 `prefers-color-scheme` 的后续变化 —— 用户一旦手动切过就以存储为准，
 * 没切过也只在启动时取一次（§9.6 只定义了"默认值"，未定义"跟随系统实时变化"）。
 */
export function initTheme() {
  state.theme = resolveInitialTheme(readStorage(THEME_STORAGE_KEY), prefersDark())
  apply()
  // index.html 已抢先落过 data-glass（防一帧毛玻璃闪现），这里把同一取值同步进 JS 状态。
  state.glassOff = isGlassOff(readStorage(GLASS_STORAGE_KEY))
}

export function toggleTheme() {
  state.theme = nextTheme(state.theme)
  writeStorage(THEME_STORAGE_KEY, state.theme)
  apply()
}

/**
 * 切换玻璃层（§9.7 降低透明度）。关闭时写 data-glass="off" 并持久化；
 * 重新开启时移除属性并清掉存储——回到「默认开启」，而非留下一个值为 on 的记录。
 */
export function toggleGlass() {
  state.glassOff = !state.glassOff
  const el = document.documentElement
  if (state.glassOff) {
    writeStorage(GLASS_STORAGE_KEY, 'off')
    el.setAttribute(GLASS_ATTR, 'off')
  } else {
    try {
      localStorage.removeItem(GLASS_STORAGE_KEY)
    } catch {
      // 隐私模式下 removeItem 可能抛错；残留的旧值只影响下次启动，本次会话已是开启态
    }
    el.removeAttribute(GLASS_ATTR)
  }
}

/** 组件侧只读状态 + 主题动作 + 玻璃层动作；状态本身是响应式的，模板直接用即可。 */
export function useTheme() {
  return { theme: state, toggleTheme, toggleGlass }
}
