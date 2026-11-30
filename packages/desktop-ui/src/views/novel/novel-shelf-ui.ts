// 小说书架页视图状态（模块级单例）：NovelShelf.vue 与顶栏动作组件 NovelShelfTopActions 共享
// （pageNav.actions 缝，同 comic-shelf-ui.ts / usePanSearch 单例模式）。
// 动作组件渲染在顶栏（App.vue 挂载点），与页面是兄弟组件——模块级 ref 是唯一互通通道。
import { ref } from 'vue'

/** 当前 tab（书架/历史）——顶栏动作按 tab 显隐（书架=导入导出四钮，历史=清空） */
const activeTab = ref<'shelf' | 'history'>('shelf')
/** 导出记录弹窗（弹窗本体在 NovelShelf.vue，动作组件里的「导出记录」钮置 true） */
const showExport = ref(false)
/** 导入规则弹窗（弹窗本体在 NovelShelf.vue，动作组件里的「导入规则」钮置 true） */
const showImport = ref(false)
/** 导入 TXT 进行中（页面实现写、顶栏按钮读——loading 态两处一致） */
const importingLocal = ref(false)

/* ─── 导入 TXT 实现桥 ───
   实现留在页面（hero 空态/卡墙「添加书籍」tile 也在用，且用页面的 message 注入）；
   顶栏动作组件经 trigger 桥触发，避免双实现各持一份 dialog/message。页面 setup 注册，
   动作组件 mount（pageNav.actions 挂载）必然晚于页面 setup，桥恒有实现可调。 */
let _importLocalTxt: (() => Promise<void>) | null = null
export function provideImportLocalTxt(fn: () => Promise<void>) {
  _importLocalTxt = fn
}
export function triggerImportLocalTxt() {
  void _importLocalTxt?.()
}

export function useNovelShelfUi() {
  return { activeTab, showExport, showImport, importingLocal }
}
