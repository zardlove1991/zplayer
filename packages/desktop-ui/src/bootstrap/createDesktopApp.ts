import { createApp, watch } from 'vue'
import { createPinia } from 'pinia'
import { createPersistedState } from 'pinia-plugin-persistedstate'
import { createVersionedStorageLike, setPlatformHttp, setPlatformStorage } from '@zplayer/shared/core'
import { useFilm } from '@zplayer/shared/video'
import { aggregatedSearch, setNovelLocalTextLoader, setNovelLocalPlatformIO } from '@zplayer/shared/novel'
import { searchComic } from '@zplayer/shared/comic'
import { getAllMusicPlatforms, getMusicAdapter, useMusicStore } from '@zplayer/shared/music'
import { useMusicPlayer } from '../composables/useMusicPlayer'
import { FetchHttpClient, proxyUrl, proxyResourceUrl, streamRequest } from '../api/http'
import { setVideoCachePlatform } from '@zplayer/shared/video-cache'
import { setDesktopPlatform, getDesktopPlatform } from '../platform/current'
import type { DesktopPlatform } from '../platform/types'
// 频道探活传输层（批次 F，P4 走 probeFetch 缝）+ 画质探测传输注入缝
import { installChannelProbeTransport } from '../utils/channel-probe-transport'
import { setQualityProbeTransport } from '../utils/quality-probe'
import { createUniGlobal } from '../uni-global'
import '../style.css'
// UnoCSS 按需生成的虚拟样式表（shortcuts/theme 见 packages/app-core/uno.config.ts）
import 'uno.css'
import App from '../App.vue'
import router from '../router'
import { useSettingStore, useSiteStore, useHistoryStore } from '@zplayer/shared/video'
// emby store 自绑定 server-lookup（adapter 已与 pinia 解耦，启动期必须加载注册，
// 否则 emby 源探测/播放报「服务器不存在」）
import '@zplayer/shared/emby'

// Naive UI + 图标
import NaiveUi from 'naive-ui'
import { setRouter } from '@zplayer/app-core/uni-shim/nav'
import { setAppPlatform } from '@zplayer/app-core/platform/context'
import { scheduleDataSync } from '@/utils/webdav'
import { createPosterSnapshotBridge } from '@/utils/poster-snapshot'
import { buildStreamProxyUrl } from '@/platform/media-bridge'
import { matchHeaderPolicy } from '@/platform/host-policy.js'
import { useCardTilt } from '@motion-effects/vue/engines'
import { openVideoCardShare } from '@/composables/useSharePoster'
import { installAssistantApi } from '../assistant/commands'
import EpisodeCacheButton from '@/components/detail/EpisodeCacheButton.vue'
import CacheAllButton from '@/components/detail/CacheAllButton.vue'
import HomeHeroCarousel from '../components/home/HomeHeroCarousel.vue'
import GooeyCategoryNav from '../components/home/GooeyCategoryNav.vue'

// 注入 PlatformHttp：FetchHttpClient fetch 包装（Electron 完整 Chromium 无 CORS/ATS，请求直连），
// proxyUrl/proxyResourceUrl 原样返回（无需 /__proxy/）。任何 store/adapter 调用 http 前执行（模块顶层最早）。
export { runDesktopBootstrap } from './runDesktopBootstrap'
import { runDesktopBootstrap } from './runDesktopBootstrap'

export function createDesktopApp(platform: DesktopPlatform) {
  runDesktopBootstrap({
    setPlatform: () => setDesktopPlatform(platform),
    // streamRequest 只在 stream 桥真实可用（Electron preload）的壳注入：未注入时
    // shared/ai 自动降级非流式（client 对「注入但返回 undefined」是硬失败、「未注入」
    // 才降级——契约见 shared/ai client.ts:148/263）。Tauri stream 桥 P5 前抛 unsupported，
    // 注入会把降级链打断成用户可见报错（审计 C-P2）。
    setHttp: () => setPlatformHttp({
      client: new FetchHttpClient(),
      proxyUrl,
      proxyResourceUrl,
      streamRequest: platform.capabilities.legacyServices ? streamRequest : undefined,
    }),
    setStorage: () => setPlatformStorage(createLocalStoragePlatform()),
  })
  setVideoCachePlatform(platform.videoCache)
  return mountDesktopApplication(platform)
}

export function createLocalStoragePlatform() {
  return {
    getSync: (key: string) => {
      try {
        const raw = localStorage.getItem(key)
        if (raw == null) return null
        try {
          return JSON.parse(raw)
        } catch {
          return raw // 历史裸字符串（如旧版直接 setItem 的 device-id）原样返回，避免一次性换 id
        }
      } catch { return null }
    },
    setSync: (key: string, value: string) => {
      try { localStorage.setItem(key, JSON.stringify(value)) } catch (e) { console.warn('[storage] setSync failed:', key, e) }
    },
    removeSync: (key: string) => { localStorage.removeItem(key) },
  }
}

export function mountDesktopApplication(platform: DesktopPlatform) {
  // 注入探测传输层（P4 探测下沉收编）：两壳统一走 platform.network.probeFetch 缝
  // （Electron 臂=渲染层 fetch readPrefix、Tauri 臂=Rust http_fetch 前缀模式），
  // Live 页探活与换源面板画质徽标在 Tauri 壳同步解锁。
  installChannelProbeTransport()
  setQualityProbeTransport(req => platform.network.probeFetch(req))

  // 注入 AppPlatformConfig：app-core 共享视图的平台差异。
// imageUrl：Electron 走 proxyResourceUrl 原样返回（session.webRequest 已按 host 注入头）。
// Tauri WebView 的 <img> 无法设 Referer，豆瓣图床验 Referer 缺失直接 418 → 复用媒体代取
// 协议：仅对 host-policy 里有头策略的域名改写到 zplayerstream，由 Rust 注入 UA/Referer；
// 其余图片仍直连（壁纸等需要「删 Referer」的域名不能误伤）。
function resolveImageUrl(url: string): string {
  const resolved = proxyResourceUrl(url)
  if (!platform.capabilities.forceNetworkBridge || !resolved) return resolved
  try {
    const parsed = new URL(resolved)
    return matchHeaderPolicy(resolved, parsed.hostname) ? buildStreamProxyUrl(resolved) : resolved
  } catch {
    return resolved
  }
}

// syncAfterMutation 挂 WebDAV 同步（tv 端不注入，共享视图用 ?. 跳过）。
setAppPlatform({
  settingsNavigation: platform.capabilities.settingsNavigation,
  // 顶栏承载页面导航（返回+面包屑上收）；TV/mobile 缺省 undefined → 页内导航条照旧
  topBarNavigation: true,
  // 媒体资源桥（P3）：Tauri 等 forceNetworkBridge 壳把媒体清单/分片改写到流式代取协议
  mediaStreamUrl: platform.capabilities.forceNetworkBridge ? buildStreamProxyUrl : undefined,
  imageUrl: resolveImageUrl,
  syncAfterMutation: scheduleDataSync,
  // 频道测速（P4 统一缝）：两壳 network.speedTest 同语义（Electron=zplayer:channel-speed-test
  // IPC、Tauri=channel_speed_test Rust 命令），legacyServices 分支删除。
  liveSpeedTest: url => getDesktopPlatform().network.speedTest(url),
  // 源健康详情用 NPopover（TV 因焦点穿透风险关闭）
  liveHealthPopover: true,
  // 详情页跳播放器：desktop Player 只吃当前线路 urls+flag，从共享页给的全线路 routes 降解
  goPlayer: ({ base, playFlags, playUrls, activeFlagIndex }) => {
    const flag = playFlags[activeFlagIndex] || ''
    router.push({
      path: '/player',
      query: {
        ...base,
        flag: encodeURIComponent(flag),
        urls: encodeURIComponent(JSON.stringify(playUrls[activeFlagIndex] || [])),
      },
    })
  },
  // 视频缓存（P4：按 videoCache capability 注入——Electron 恒 true；Tauri 经 Rust
  // cache_cmd.rs 接线后 true。legacyServices 语义保留给 pet/cardShare/streamRequest 等
  // P5 高级服务，缓存入口不再搭车 legacyServices）
  videoCache: platform.capabilities.videoCache ? { EpisodeCacheButton, CacheAllButton } : undefined,
  // 海报快照桥（收藏海报防碎图）：与视频缓存同 capability 门控——fsIo/downloadBinary
  // 全部复用 zplayer-cache 16 通道，不新增 IPC；TV/mobile 不注入，消费方 ?. 跳过。
  poster: platform.capabilities.videoCache ? createPosterSnapshotBridge() : undefined,
  // 详情页豆瓣短评滚动到底自动加载下一页（TV 缺省保留「加载更多」按钮，走焦点导航）
  detailCommentsInfiniteScroll: true,
  // 详情页选集「已看」角标（TV 缺省不显示）
  watchedEpisodeBadge: true,
  // 卡片 3D 鼠标跟随倾斜（TV 无鼠标，不注入）
  cardTilt: useCardTilt,
  // 卡片悬浮分享入口（desktop 专属，TV 不注入 → 卡片按钮自然隐藏）：委托全局海报分享桥
  // openVideoCardShare（详情拉取 → parseEpisodeUrl 拆集 → openShare，见 useSharePoster.ts）；
  // opts.siteId 供收藏/历史条目按各自来源站解析
  // 卡片悬浮分享入口（desktop 专属，TV 不注入 → 卡片按钮自然隐藏；两桌面壳各自接线）
  cardShare: platform.capabilities.legacyServices || platform.capabilities.share
    ? (film, opts) => openVideoCardShare(film, opts)
    : undefined,
  // 直播播放器端差异（desktop 注入 proxyUrl 原样返回 + 原生控制条；TV 仅 proxyUrl 走 /__proxy/）
  // 观影室集成不在此处注入,走事件总线（useLiveSync 在 desktop 薄壳桥接,见 views/live/LivePlayer.vue）
  livePlayer: {
    proxyUrl: url => url,
    // desktop 薄壳无 #player-actions 操作栏,原生控制条补回暂停/音量/全屏（TV 有焦点导航不注入）
    nativeControls: true,
  },
  // 首页 redesign 变体（TV 不注入 → 共享 Home 保持 classic）
  home: { variant: 'redesign', hero: HomeHeroCarousel, categoryNav: GooeyCategoryNav },
})

// 注入本地小说全文读取（本地 TXT 导入的伪书源 site=local 用）：
// 文本在 userData/local-novels/<bookId>.txt，经平台 novel 桥读写（Task 6 收编）。
setNovelLocalTextLoader(async (bookId) => {
  return await platform.novel.readText(bookId)
})

// 注入本地书平台 IO（选文件 / 存取删全文），导入编排 importLocalNovelFromPicker 用
setNovelLocalPlatformIO({
  pickFile: () => platform.novel.pickFile(),
  saveText: async (bookId: string, text: string) => {
    await platform.novel.saveText(bookId, text)
  },
  deleteText: async (bookId: string) => {
    await platform.novel.deleteText(bookId)
  },
})

const app = createApp(App)

const pinia = createPinia()
// 注册 persist 插件：stores 里的 persist: true 才能把数据持久化到 localStorage。
// 套版本化包装器：已登记 store 走信封 {__v,data} + 逐级迁移；未登记 store 逐字节直通（零行为变化）。
pinia.use(createPersistedState({
  storage: createVersionedStorageLike({
    getItem: key => localStorage.getItem(key),
    setItem: (key, value) => {
      try {
        localStorage.setItem(key, value)
      }
      catch (e) {
        // 配额溢出（history 条目含全集 playUrls，500 条上限 ≈ 数 MB，与 novel-cache 等
        // 同池竞争 10MB/origin）不能让异常沿 pinia $subscribe 传回 mutation 调用点——
        // timeupdate 的 5s 节流保存会反复炸业务回调；吞掉后内存态本次会话仍正常，
        // 仅重启丢失。console.error 留下「进度没存上」的现场，不许纯静默。
        console.error('[persist] localStorage 写入失败（疑似配额溢出），本次会话数据未持久化:', key, e)
      }
    },
    removeItem: key => localStorage.removeItem(key),
  }),
}))
app.use(pinia)
app.use(NaiveUi)
app.use(router)

// 把 router 注入 uni-shim/nav，让复制过来的 composable 若调用 uni.navigateTo 也能走 vue-router
setRouter(router)
// 注入 window.uni：组合 uni-shim（nav/ui/storage），让 shared/video + desktop views/ 调用 uni.xxx 走 shim
window.uni = createUniGlobal()

// MCP 桌面助手接口的渲染层能力面（main.js 经 executeJavaScript 调用）
installAssistantApi()
app.mount('#app')

// Z宝联动：把音乐播放状态广播给宠物窗口（pet.html 读 'music-state' 切肚皮均衡器 +
// 注入聊天"正在听"上下文）。localStorage 跨窗口共享，与天气快照同一机制；事件驱动无心跳，
// 主窗口被杀时宠物侧停留在上次状态属已知边界，下次 play/pause 事件即纠正。
{
  const musicStore = useMusicStore(pinia)
  watch(() => musicStore.playing, (playing) => {
    try {
      const song = musicStore.currentSong
      localStorage.setItem('music-state', JSON.stringify({
        playing: !!playing,
        title: (song && song.title) || '',
        artist: (song && song.artist) || '',
        at: Date.now(),
      }))
    }
    catch { /* 写不进就算了，纯装饰状态 */ }
  }, { immediate: true })
}

// 浏览器插件源同步桥：渲染层 watch site store（deep）把 Site[] 推给主进程缓存
// （启动即推 + 变更即推），主进程 localhost 只读服务吐给插件「一键同步桌面源」。
// 推送模型无挂起语义：legacy 桥不可用（纯浏览器跑 desktop 前端）静默跳过（外层 try/catch 兜住）。
// 双保险第二道：主进程同步请求可经 executeJavaScript 调 __zpSitesProvider 现场拉
// （JSON.stringify 显式序列化，绕开 Vue reactive proxy 的结构化克隆问题）。
{
  const siteStore = useSiteStore(pinia)
  const pushSitesToBridge = () => {
    try {
      // JSON 往返成纯对象再过 contextBridge：reactive proxy 的结构化克隆在个别 Electron
      // 版本会抛 "An object could not be cloned"（与 provider 的 stringify 同一理由）。
      // .catch 兜 legacy 桥的 async reject（try/catch 只能抓同步 throw——Tauri stub 实测踩过）
      getDesktopPlatform().legacy.invoke('zplayer:ext-bridge:sites:set', JSON.parse(JSON.stringify(siteStore.sites)))
        .catch(() => { /* 推不进不重试：下一次 store 变更会再推；还有按需拉兜底 */ })
    }
    catch { /* 同步错误（序列化失败等）同上不重试 */ }
  }
  watch(() => siteStore.sites, pushSitesToBridge, { deep: true })
  pushSitesToBridge()
  ;(window).__zpSitesProvider = () => JSON.stringify(siteStore.sites)
}

// 桥「桌面在播」按需拉取器：插件 popup 反向接力用。返回桌面 history store 最近
// N 条（含集/进度/playUrls），插件拿到后可解析同集直链接力到浏览器播放或转发桌面。
{
  const historyStore = useHistoryStore()
  ;(window).__zpContinueWatchProvider = () => JSON.stringify(historyStore.history.slice(0, 8))
  // Tauri 扩展桥不能 executeJavaScript 现场拉（主进程无渲染层执行缝）：变更即推缓存，
  // 插件 GET /api/continue-watch 直接读。Electron 仍走 provider 按需拉，不发本通道。
  if (getDesktopPlatform().capabilities.extBridge) {
    const pushContinueWatch = () => {
      try {
        getDesktopPlatform().legacy.invoke('zplayer:ext-bridge:continue-watch:set', JSON.parse(JSON.stringify(historyStore.history.slice(0, 8))))
          .catch(() => {})
      }
      catch { /* 序列化失败不重试，下次变更再推 */ }
    }
    watch(() => historyStore.history, pushContinueWatch, { deep: true })
    pushContinueWatch()
  }
}

// 启动时检查桌面宠物开关：开启则显示 pet 窗口（窗口已以 show:false 创建，不闪现）
{
  const s = useSettingStore()
  if (s.petEnabled && (getDesktopPlatform().capabilities.legacyServices || getDesktopPlatform().capabilities.multiWindow)) {
    getDesktopPlatform().legacy.invoke('pet-window:show')
  }
}

// Z宝 桌面宠物桥：pet 窗口经主进程 executeJavaScript 调用这里，
// 复用主窗口的 Pinia site store / shared adapter 搜索当前站点，并跳转详情。
// 搜索桥通用骨架（C15 收编）：空参短路 → 搜索 → 截前 3 条 → DTO → 失败静默 []。
// 四路搜索（影视/小说/漫画/音乐）只有取数与 DTO 映射不同，勿再复制整个 try/catch 骨架。
function petSearch(name: string, fetchList: (kw: string) => Promise<any[]>, toDto: (item: any) => unknown) {
  return async (keyword: string) => {
    try {
      const kw = String(keyword || '').trim()
      if (!kw) return []
      const list = await fetchList(kw)
      return (list || []).slice(0, 3).map(toDto)
    }
    catch (err) {
      console.warn(`[petBridge] ${name} failed:`, err)
      return []
    }
  }
}

window.__petBridge = {
  searchMovie: petSearch('searchMovie',
    async kw => ((await useFilm().search(kw, 1))?.list) || [],
    item => ({
      id: item.id,
      name: item.name,
      pic: item.pic,
      year: item.year || '',
      area: item.area || '',
      score: item.score || item.doubanScore || '',
      desc: item.desc || '',
    })),
  searchNovel: petSearch('searchNovel',
    async kw => (await aggregatedSearch(kw)).results || [],
    r => ({
      site: r.preferredSite,
      bookId: r.primary.bookId,
      title: r.title,
      author: r.author,
      cover: r.coverUrl || '',
      desc: r.description || '',
      sourceCount: r.sourceCount,
    })),
  searchComic: petSearch('searchComic',
    kw => searchComic(kw),
    item => ({
      site: item.site,
      bookId: item.bookId,
      title: item.title,
      cover: item.coverUrl || '',
      authors: (item.authors || []).join(' / '),
      lastChapter: item.lastChapter || '',
    })),
  searchMusic: petSearch('searchMusic',
    async (kw) => {
      const platforms = getAllMusicPlatforms()
      const all = await Promise.allSettled(platforms.map(async (p) => {
        try {
          const adapter = getMusicAdapter(p.source)
          if (!adapter) return []
          return await adapter.search(kw)
        }
        catch {
          return []
        }
      }))
      const seen = new Set()
      const merged = []
      for (const r of all) {
        if (r.status !== 'fulfilled') continue
        for (const s of r.value) {
          const key = `${s.source}:${s.id}`
          if (seen.has(key)) continue
          seen.add(key)
          merged.push(s)
        }
      }
      return merged
    },
    s => ({
      id: s.id,
      source: s.source,
      title: s.title,
      artist: s.artist,
      album: s.album || '',
      cover: s.cover || '',
      duration: s.duration || 0,
      vip: !!s.vip,
    })),
  openDetail(id: unknown) {
    if (!id) return
    router.push({ path: '/detail/' + encodeURIComponent(String(id)) })
  },
  openNovelDetail(payload: any) {
    if (!payload || !payload.site || !payload.bookId) return
    router.push({
      path: '/novel/detail',
      query: {
        site: payload.site,
        bookId: payload.bookId,
        title: payload.title || '',
        author: payload.author || '',
      },
    })
  },
  openComicDetail(payload: any) {
    if (!payload || !payload.site || !payload.bookId) return
    router.push({
      path: '/comic/detail',
      query: {
        site: payload.site,
        bookId: payload.bookId,
        title: payload.title || '',
        authors: payload.authors || '',
      },
    })
  },
  async playMusic(song: any) {
    try {
      if (!song || !song.id) return false
      await useMusicPlayer().playSong(song)
      return true
    }
    catch (err) {
      console.warn('[petBridge] playMusic failed:', err)
      return false
    }
  },
  }

  return { app, pinia, router }
}
