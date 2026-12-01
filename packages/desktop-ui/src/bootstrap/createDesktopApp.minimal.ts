// 极简变体启动入口（spec §5.7）：挂 MinimalApp + router/minimal，只保留视频链路。
// 与全量 createDesktopApp.ts 的边界：
// - 不 import novel / comic / music / live / audio / emby / aggregate-plugin / sync；
// - 不注册搜索桥、宠物桥、__zpSitesProvider、__zpContinueWatchProvider；
// - 不注入 streamRequest / poster / videoCache UI / 直播钩子。
// 全量 bootstrap 的重依赖（App.vue、uno 之外的虚拟模块）不拖进来，公共编排走
// runDesktopBootstrap，两壳入口（apps/desktop、apps/desktop-tauri）共用本文件。
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { createPersistedState } from 'pinia-plugin-persistedstate'
import { createVersionedStorageLike, setPlatformHttp, setPlatformStorage } from '@zplayer/shared/core'
import { setVideoCachePlatform } from '@zplayer/shared/video-cache'
import NaiveUi from 'naive-ui'
import { setRouter } from '@zplayer/app-core/uni-shim/nav'
import { setAppPlatform } from '@zplayer/app-core/platform/context'
import { FetchHttpClient, proxyUrl, proxyResourceUrl } from '../api/http'
import { setDesktopPlatform } from '../platform/current'
import type { DesktopPlatform } from '../platform/types'
// 频道探活传输层 + 画质探测传输注入缝（与全量同款）
import { installChannelProbeTransport } from '../utils/channel-probe-transport'
import { setQualityProbeTransport } from '../utils/quality-probe'
import { useSiteHealth } from '../composables/useSiteHealth'
import { createUniGlobal } from '../uni-global'
import '../style.css'
// UnoCSS 按需生成的虚拟样式表（shortcuts/theme 见 packages/app-core/uno.config.ts）
import 'uno.css'
import MinimalApp from '../shell/MinimalApp.vue'
import router from '../router/minimal'
import { minimalAppPlatformConfig } from './minimal-platform-config'
import { runDesktopBootstrap } from './runDesktopBootstrap'

/** localStorage 平台适配（复制全量 bootstrap 的 ~20 行实现，避免 import 整份
 *  createDesktopApp.ts 把 App.vue / 音乐 / 小说等重模块拖进极简图）。 */
export function createLocalStoragePlatform() {
  return {
    getSync: (key: string) => {
      try {
        const raw = localStorage.getItem(key)
        if (raw == null) return null
        try {
          return JSON.parse(raw)
        }
        catch {
          return raw // 历史裸字符串（如旧版直接 setItem 的 device-id）原样返回，避免一次性换 id
        }
      }
      catch { return null }
    },
    setSync: (key: string, value: string) => {
      try { localStorage.setItem(key, JSON.stringify(value)) } catch (e) { console.warn('[storage] setSync failed:', key, e) }
    },
    removeSync: (key: string) => { localStorage.removeItem(key) },
  }
}

export function createDesktopApp(platform: DesktopPlatform) {
  // 注入顺序红线：platform → http → storage（早于任何 store/adapter 的平台调用）
  runDesktopBootstrap({
    setPlatform: () => setDesktopPlatform(platform),
    // 极简不注入 streamRequest：没有 AI 流式消费方，注入反而会打断 shared/ai 的降级链
    setHttp: () => setPlatformHttp({
      client: new FetchHttpClient(),
      proxyUrl,
      proxyResourceUrl,
    }),
    setStorage: () => setPlatformStorage(createLocalStoragePlatform()),
  })
  // Player 静态依赖 video-cache：注入真实现避免隐藏路径抛「未注入」；缓存 UI 不注入
  setVideoCachePlatform(platform.videoCache)

  installChannelProbeTransport()
  setQualityProbeTransport(req => platform.network.probeFetch(req))

  setAppPlatform(minimalAppPlatformConfig(platform, loc => router.push(loc)))

  const app = createApp(MinimalApp)

  const pinia = createPinia()
  // 注册 persist 插件：stores 里的 persist: true 才能持久化到 localStorage。
  // 套版本化包装器：已登记 store 走信封 {__v,data} + 逐级迁移；未登记 store 逐字节直通。
  pinia.use(createPersistedState({
    storage: createVersionedStorageLike({
      getItem: key => localStorage.getItem(key),
      setItem: (key, value) => {
        try {
          localStorage.setItem(key, value)
        }
        catch (e) {
          // 配额溢出不能让异常传回 mutation 调用点（timeupdate 的 5s 节流保存会反复炸）；
          // 吞掉后本次会话内存态仍正常，仅重启丢失 —— 必须留现场日志。
          console.error('[persist] localStorage 写入失败（疑似配额溢出），本次会话数据未持久化:', key, e)
        }
      },
      removeItem: key => localStorage.removeItem(key),
    }),
  }))
  app.use(pinia)
  app.use(NaiveUi)
  app.use(router)

  // 把 router 注入 uni-shim/nav，让复制过来的 composable 若调用 uni.navigateTo 也走 vue-router
  setRouter(router)
  // 注入 window.uni：组合 uni-shim（nav/ui/storage），让 shared/video + 共享视图走 shim
  window.uni = createUniGlobal()

  app.mount('#app')

  // 源健康启动检测（与全量同款；后台跑，不阻塞首屏）
  useSiteHealth().checkAllInBackground()

  return { app, pinia, router }
}
