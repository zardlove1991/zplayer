import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { createPersistedState } from 'pinia-plugin-persistedstate'
import { createVersionedStorageLike, setPlatformHttp, setPlatformStorage } from '@zplayer/shared/core'
import { BUILTIN_MUSIC_SOURCES, useMusicPluginStore } from '@zplayer/shared/music'
// emby store 自绑定 server-lookup（adapter 已与 pinia 解耦，启动期必须加载注册）
import '@zplayer/shared/emby'
import { TvHttpClient, proxyUrl, proxyResourceUrl } from './api/http'
import { createUniGlobal } from './uni-global'
import { installTvFocus } from './composables/useTvFocus'
import { installFocusDwell } from './composables/useFocusDwell'
import NaiveUi from 'naive-ui'
import { setRouter } from '@zplayer/app-core/uni-shim/nav'
import { setAppPlatform } from '@zplayer/app-core/platform/context'
import { resolveImageSrc } from '@/composables/useFetchImage'
import './style.css'

// TV 平台类：style.css 里 html.zp-tv 前缀的 10-foot 样式（大卡片/强焦点态/大字号）
// 只在 TV 端生效。必须早于 App 挂载，避免首帧闪桌面版密度布局。
document.documentElement.classList.add('zp-tv')
// UnoCSS 按需生成的虚拟样式表（shortcuts/theme 见 packages/app-core/uno.config.ts）
import 'uno.css'
import App from './App.vue'
import router from './router'

// 注入 PlatformHttp：TvHttpClient 双态（浏览器 dev 走 /__proxy/，Capacitor 原生态走 CapacitorHttp）。
// 必须在任何 shared store/adapter 调 http 前执行（模块顶层最早，同 desktop/mobile）。
setPlatformHttp({
  client: new TvHttpClient(),
  proxyUrl,
  proxyResourceUrl,
  streamRequest: undefined,
})

// 注入 AppPlatformConfig：app-core 共享视图的平台差异。
// imageUrl 走 resolveImageSrc（受限域 CapacitorHttp 拉 data-url + 缓存）；
// 不注入 syncAfterMutation —— TV 无 WebDAV，共享视图用 ?. 安全跳过。
setAppPlatform({
  imageUrl: resolveImageSrc,
  // 分组内分页：1000+ 频道全量挂焦点候选会逐键卡顿，每页 100 + 「加载更多」
  channelPageSize: 100,
  // 首页未配对时空态引导：TV 无本机源管理，指向设置页配对
  sourceEmptyAction: { label: '配对桌面端导入', target: '/settings' },
  // 直播播放器端差异：TV dev 走 /__proxy/（vite 中间件补 Referer + 广告过滤改写），
  // Capacitor 原生态 proxyUrl 原样返回。不注入时共享 LivePlayer 用恒等映射，
  // 浏览器 dev 会被 CDN CORS 拦截、频道全部加载失败。
  livePlayer: { proxyUrl },
})

// 注入 PlatformStorage：EPG 缓存等 shared store 内部调 getStorageSync/setStorageSync（localStorage 包装）。
setPlatformStorage({
  getSync: (key) => {
    try {
      const raw = localStorage.getItem(key)
      return raw == null ? null : JSON.parse(raw)
    } catch { return null }
  },
  setSync: (key, value) => {
    try { localStorage.setItem(key, JSON.stringify(value)) } catch (e) { console.warn('[storage] setSync failed:', key, e) }
  },
  removeSync: (key) => { localStorage.removeItem(key) },
})

const app = createApp(App)

const pinia = createPinia()
// persist: true 的 shared store 落 localStorage（Android WebView 可用；真机换机/清数据即丢，可接受）。
// 套版本化包装器：已登记 store 走信封 {__v,data} + 逐级迁移；未登记 store 逐字节直通（零行为变化）。
pinia.use(createPersistedState({
  storage: createVersionedStorageLike({
    getItem: key => localStorage.getItem(key),
    setItem: (key, value) => {
      try {
        localStorage.setItem(key, value)
      }
      catch (e) {
        // 配额溢出不能让异常沿 pinia $subscribe 传回 mutation 调用点（播放页 5s 节流保存
        // 会反复炸业务回调）；吞掉后内存态本次会话仍正常，仅重启丢失。console.error 留现场。
        console.error('[persist] localStorage 写入失败（疑似配额溢出），本次会话数据未持久化:', key, e)
      }
    },
    removeItem: key => localStorage.removeItem(key),
  }),
}))
app.use(pinia)

// 音乐内置源默认全量启用（desktop/mobile 靠私有聚合插件写 enabledBuiltinKeys，TV 无该链路；
// TV 也不做音乐源管理 UI，内置免费源即产品功能）。enableBuiltinKey 幂等，已启用的跳过。
{
  const musicPluginStore = useMusicPluginStore()
  for (const source of BUILTIN_MUSIC_SOURCES) musicPluginStore.enableBuiltinKey(source)
}

app.use(NaiveUi)
app.use(router)

// 从 desktop 复制的视图调用 uni.xxx 时走 shim（nav → vue-router，toast → ToastHost 事件，storage → localStorage）
setRouter(router)
window.uni = createUniGlobal()

// TV 空间导航：v-tv-focus 指令 + 全局方向键/Enter/Esc + 路由后自动聚焦
installTvFocus(app, router)

// S1 焦点跟随切换（MarcoMovie 借鉴）：首页分类 tab 停留 120ms 自动切换
installFocusDwell(router)

app.mount('#app')
