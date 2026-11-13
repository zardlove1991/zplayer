import { markRaw, reactive } from 'vue'
import type { Component } from 'vue'

/**
 * 桌面顶栏上下文缝（页面层写入、App.vue 顶栏读取；模块级单例，跨组件同步）。
 * 四段语义：
 *   [返回] / 面包屑（首页 / [midTitle → midTarget] / [title 末级 chip]） + [search 动态搜索组件]
 * Detail 页只写 title（末级=片名）；Player 页写 title=集名 + mid=片名(链到详情)；
 * 搜索类页面（网盘/磁力/音乐搜索…）可额外注册 search 动态组件——顶栏挂页面提供的
 * 字段组件（markRaw；组件自己调同一 composable/store 拿共享状态，无注入需求），
 * 页面内容区不再渲染页内标题行/搜索行，纵向空间归内容。
 * TV/mobile 不消费（无顶栏），页面内导航条照旧。
 */
export const pageNav = reactive({
  title: '',
  midTitle: '',
  midTarget: '',
  search: null as PageNavSearch | null,
})

export interface PageNavSearch {
  component: Component
}

export function setPageNav(nav: {
  title: string
  midTitle?: string
  midTarget?: string
  /** 顶栏动态搜索组件（页面自己的字段组件，状态经共享 composable/store 与页面互通） */
  search?: Component | null
}) {
  pageNav.title = nav.title
  pageNav.midTitle = nav.midTitle || ''
  pageNav.midTarget = nav.midTarget || ''
  // markRaw：组件对象不需要响应式代理（避免 dev 警告与无谓开销）
  pageNav.search = nav.search ? { component: markRaw(nav.search) } : null
}

export function clearPageNav() {
  pageNav.title = ''
  pageNav.midTitle = ''
  pageNav.midTarget = ''
  pageNav.search = null
}