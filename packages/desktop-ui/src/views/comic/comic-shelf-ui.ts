// 漫画书架页视图状态（模块级单例）：ComicShelf.vue 与顶栏动作组件 ComicShelfTopActions 共享
// （pageNav.actions 缝，同 novel-shelf-ui.ts / library-ui.ts 单例模式）。
// 动作组件渲染在顶栏（App.vue 挂载点），与页面是兄弟组件——模块级 ref 是唯一互通通道。
import { ref } from 'vue'

/** 当前 tab（书架/历史）——顶栏动作按 tab 显隐（书架=清空书架，历史=清空历史） */
const activeTab = ref<'shelf' | 'history'>('shelf')

export function useComicShelfUi() {
  return { activeTab }
}
