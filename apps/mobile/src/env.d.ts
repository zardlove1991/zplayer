/// <reference types="@dcloudio/types" />

declare const __MUSIC__: boolean
declare const __NOVEL__: boolean
declare const __COMIC__: boolean
declare const __AUDIO__: boolean

// definePage 是 @uni-helper/vite-plugin-uni-pages 的编译宏（构建时被插件消费,运行时不存在),
// 插件不提供类型声明,vue-tsc 对全部页面报 TS2304 —— 这里补全局声明(2026-09 批次 0)。
declare function definePage(options?: Record<string, unknown>): void

// uni_modules 的 yb-video 组件无类型声明(vue SFC 不在 path 映射里),消费端报 TS7016。
declare module '@/uni_modules/yingbing-video/components/yb-video/yb-video.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<Record<string, any>, Record<string, any>, any>
  export default component
}
