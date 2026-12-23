// 全局搜索（⌘K）的组件入口。状态机在 `src/stores/globalSearch.ts`（Pinia store）；
// 纯逻辑（打分/排序/快捷键/索引移动）在 `src/utils/search.ts`；渲染在 `CommandPalette.vue`。
// 设计依据：CONSOLE-UI-DESIGN.md §5.3（R-7）+ §5.1.1（⌘K 是替代"树里翻"的补偿路径）。
//
// **命中池有两个来源（R-8 起）**：
//   1) 服务端 `GET /search`（附 A N-8，非空查询的首选）—— 语料不受"每层 100 条"的
//      客户端拉取上限影响，是规模化后的正确来源；
//   2) 客户端资源索引（`useResourceMap.buildResourceIndex`）—— 两个用途：
//      空查询时提供"可键盘浏览的头部视图"（§5.3 明确要求），以及服务端不可用时的降级。
// 服务端优先但不"失败即白屏"：失败时回落到索引并**在浮层里明说**降级了，
// 静默降级会让人以为"库里就是没有"。
import { useGlobalSearchStore } from '@/stores/globalSearch'
import { isPaletteShortcut, searchHitKey } from '@/utils/search'

/**
 * 装全局快捷键（只装一次；在 App.vue 的 onMounted 里调用）。
 * 返回卸载函数，便于 HMR / 组件销毁时清干净。
 */
export function installPaletteShortcut() {
  const onKeydown = (e: KeyboardEvent) => {
    if (!isPaletteShortcut(e)) return
    e.preventDefault()
    useGlobalSearchStore().togglePalette()
  }
  document.addEventListener('keydown', onKeydown)
  return () => document.removeEventListener('keydown', onKeydown)
}

/** 组件入口：返回 store，并把模板里沿用的几个名字按原习惯暴露。 */
export function useGlobalSearch() {
  const store = useGlobalSearchStore()
  return {
    ...store,
    // CommandPalette 模板以 state.open / state.query 访问，保持这一形态不改模板。
    state: store,
    hitKey: searchHitKey,
  }
}

// 调用方（CommandPalette.vue 等）按函数名直接 import，这里转发 store 的 actions。
export function openPalette() { useGlobalSearchStore().openPalette() }
export function closePalette() { useGlobalSearchStore().closePalette() }
export function togglePalette() { useGlobalSearchStore().togglePalette() }
export function setQuery(v: string) { useGlobalSearchStore().setQuery(v) }
export function moveActive(delta: number) { useGlobalSearchStore().moveActive(delta) }
export function activeRoute() { return useGlobalSearchStore().activeRoute() }
export function setActive(index: number) { useGlobalSearchStore().setActive(index) }
export function retryIndex() { useGlobalSearchStore().retryIndex() }
