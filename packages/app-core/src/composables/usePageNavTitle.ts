import { markRaw, reactive } from 'vue'
import type { Component } from 'vue'

/**
 * 桌面顶栏上下文缝（页面层写入、App.vue 顶栏读取；模块级单例，跨组件同步）。
 * 四段语义：
 *   [返回] / 面包屑（首页 / [midTitle → midTarget] / [title 末级 chip]） + [search 动态搜索组件] + [actions 动作组件]
 * Detail 页只写 title（末级=片名）；Player 页写 title=集名 + mid=片名(链到详情)；
 * 搜索类页面（网盘/磁力/音乐搜索…）可额外注册 search 动态组件——顶栏挂页面提供的
 * 字段组件（markRaw；组件自己调同一 composable/store 拿共享状态，无注入需求），
 * 页面内容区不再渲染页内标题行/搜索行，纵向空间归内容。
 * 收藏/书架类页面（收藏、我的音乐、我的小说、我的漫画）可额外注册 actions 动作组件——
 * 页头动作（排序/清空/导入导出）上收顶栏右侧（tb-spacer 之后、tb-controls 之前），
 * 页内不再渲染 page-head 动作行；状态同样经模块级单例 composable 与页面互通。
 * TV/mobile 不消费（无顶栏），页面内导航条照旧。
 */
export const pageNav = reactive({
  title: '',
  midTitle: '',
  midTarget: '',
  search: null as PageNavSearch | null,
  actions: null as PageNavAction | null,
})

export interface PageNavSearch {
  component: Component
}

export interface PageNavAction {
  component: Component
}

export function setPageNav(nav: {
  title: string
  midTitle?: string
  midTarget?: string
  /** 顶栏动态搜索组件（页面自己的字段组件，状态经共享 composable/store 与页面互通） */
  search?: Component | null
  /** 顶栏动作组件（页头动作上收：排序/清空/导入导出等，状态经模块级单例 composable 与页面互通） */
  actions?: Component | null
}) {
  pageNav.title = nav.title
  pageNav.midTitle = nav.midTitle || ''
  pageNav.midTarget = nav.midTarget || ''
  // markRaw：组件对象不需要响应式代理（避免 dev 警告与无谓开销）
  pageNav.search = nav.search ? { component: markRaw(nav.search) } : null
  pageNav.actions = nav.actions ? { component: markRaw(nav.actions) } : null
}

export function clearPageNav() {
  pageNav.title = ''
  pageNav.midTitle = ''
  pageNav.midTarget = ''
  pageNav.search = null
  pageNav.actions = null
}