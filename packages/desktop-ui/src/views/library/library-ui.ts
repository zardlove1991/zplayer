// 片库页视图状态（模块级单例）：Library.vue 与顶栏动作组件 LibraryTopActions 共享
// （pageNav.actions 缝，同 PanSearchField ↔ PanSearch 的 usePanSearch 单例模式）。
// 状态放模块级而非组件内，因为动作组件渲染在顶栏（App.vue 挂载点），与页面是兄弟组件。
import { ref } from 'vue'

/** 当前 tab（收藏/历史）——顶栏动作（排序/清空）按 tab 显隐与改标签，页面与顶栏必须同一份 */
const activeTab = ref<'favorites' | 'history'>('favorites')
/** 收藏排序（最近收藏/按名称）——顶栏下拉与页面网格共用 */
const sortMode = ref<'recent' | 'title'>('recent')

export function useLibraryUi() {
  return { activeTab, sortMode }
}
