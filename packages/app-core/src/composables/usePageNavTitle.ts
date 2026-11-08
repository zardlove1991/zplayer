import { ref } from 'vue'

/**
 * 当前详情页面包屑标题（桌面顶栏消费）。
 * 页面层写入、桌面 App.vue 顶栏读取；模块级单例 ref，跨组件同步。
 * TV/mobile 不注入 topBarNavigation，页面内导航条照旧，此 ref 不被消费。
 */
export const pageNavTitle = ref('')

export function setPageNavTitle(title: string) {
  pageNavTitle.value = title
}

export function clearPageNavTitle() {
  pageNavTitle.value = ''
}
