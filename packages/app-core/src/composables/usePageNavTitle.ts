import { reactive } from 'vue'

/**
 * 桌面顶栏面包屑上下文（页面层写入、App.vue 顶栏读取；模块级单例，跨组件同步）。
 * 三级语义（设计稿 Video/Playback Detail Topbar 形态）：
 *   首页 / [midTitle → midTarget] / [title 末级 chip]
 * Detail 页只写 title（末级=片名）；Player 页写 title=集名 + mid=片名(链到详情)。
 * TV/mobile 不消费（无顶栏），页面内导航条照旧。
 */
export const pageNav = reactive({ title: '', midTitle: '', midTarget: '' })

export function setPageNav(nav: { title: string, midTitle?: string, midTarget?: string }) {
  pageNav.title = nav.title
  pageNav.midTitle = nav.midTitle || ''
  pageNav.midTarget = nav.midTarget || ''
}

export function clearPageNav() {
  pageNav.title = ''
  pageNav.midTitle = ''
  pageNav.midTarget = ''
}
