<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import { onMounted, onUnmounted } from 'vue'
import { watch } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import { useRouter } from 'vue-router'
import { NConfigProvider, NMessageProvider, NDialogProvider, NNotificationProvider } from 'naive-ui'
import Sidebar from './components/Sidebar.vue'
import ToastHost from '@zplayer/app-core/components/ToastHost.vue'
import WindowControls from './components/WindowControls.vue'
import TopBarWeather from './components/TopBarWeather.vue'
import TopBarHistory from './components/TopBarHistory.vue'
import HomeSearchBox from './components/home/HomeSearchBox.vue'
import { pageNav } from '@zplayer/app-core/composables/usePageNavTitle'
import TopBarCache from './components/TopBarCache.vue'
import TopBarTheme from './components/TopBarTheme.vue'
import TopBarUpdate from './components/TopBarUpdate.vue'
import TopBarCalendar from './components/TopBarCalendar.vue'
import IdentifyEntry from './components/IdentifyEntry.vue'
import { MorphIcon } from 'morphicons/vue'
import { useSidebarCollapsed } from './composables/useSidebarCollapsed'
import { useThemeColor } from '@zplayer/app-core/composables/useThemeColor'
import { useThemeMode } from '@zplayer/app-core/composables/useThemeMode'
import { useWallpaper } from './composables/useWallpaper'
import { useSettingStore } from '@zplayer/shared/video'
import { useTvFollowPublisher } from './composables/useTvFollowPublisher'
import { useTvboxAutoSync } from './composables/useTvboxAutoSync'
import { usePlayerStore } from '@zplayer/shared/video'
import { useNovelSettingStore, useNovelTtsGlobal } from '@zplayer/shared/novel'
import { useMusicStore } from '@zplayer/shared/music'
import { useMusicPlayer } from './composables/useMusicPlayer'
import { useAudioPlayer } from './audio/useAudioPlayer'
import { pauseAll, registerPlayer, getActivePlayer } from './composables/media-session'
import { useMusicShortcuts } from './composables/useMusicShortcuts'
import { useNovelSourceHealthStore, useNovelSourceHealth, pruneNovelHealthOrphans, getAllNovelAdapters } from '@zplayer/shared/novel'
import { useComicSourceHealthStore, useComicSourceHealth, pruneComicHealthOrphans, getAllComicAdapters } from '@zplayer/shared/comic'
import { useSiteStore, pruneSiteHealthOrphans, useHistoryStore, useFavoriteStore } from '@zplayer/shared/video'
import { useSiteHealthStore } from './stores/site-health'
import { useSiteHealth } from './composables/useSiteHealth'
import { useLiveHealth } from '@zplayer/shared/live'
import { reconcileVideoCacheOnBoot } from './composables/reconcile-video-cache'
import { useAppUpdateStore } from './stores/app-update'
import { isWebDAVConfigured } from '@zplayer/shared/core'
import { migrateMusicLayout } from './utils/music-download'
import { useMusicDownloadStore } from './stores/music-download'
import { useNovelCacheStore } from './stores/novel-cache'
import { useComicCacheStore } from './stores/comic-cache'
import { useCachePolicyStore } from './stores/cache-policy'
import { maintainReadingCaches } from './utils/cache-maintenance'
import { autoSyncOnLaunch } from '@zplayer/shared/sync'
import { createSyncTransport, loadPersistedGitHubConfig, loadPersistedWebDAVConfig, scheduleDataSync } from '@/utils/webdav'
import { createAggregatePluginAutoRefresher, loadAggregatePluginFromWebDAV } from '@/utils/aggregate-plugin'
import { getDesktopPlatform } from '@/platform/current'
import { useThemeOverrides } from '@zplayer/app-core/composables/useThemeOverrides'

// 全局挂载的重型组件（播放器/弹窗类）异步化：不进首屏 chunk，不阻塞主包解析与首帧渲染。
// MiniVideoPlayer 的 hls.js、MusicPlayer 的音频链、FooterPlayer 等随之拆到各自按需 chunk。
const FooterPlayer = defineAsyncComponent(() => import('./components/FooterPlayer.vue'))
const AudioMiniBar = defineAsyncComponent(() => import('./components/audio/AudioMiniBar.vue'))
const MusicPlayer = defineAsyncComponent(() => import('./components/music/MusicPlayer.vue'))
const MiniVideoPlayer = defineAsyncComponent(() => import('./components/MiniVideoPlayer.vue'))
const TorrentClipboardHost = defineAsyncComponent(() => import('./components/TorrentClipboardHost.vue'))
const SharePosterModal = defineAsyncComponent(() => import('./components/SharePosterModal.vue'))

useThemeColor()
const { layerStyle, maskStyle } = useWallpaper()
// 侧栏收起（顶栏左侧按钮切换，localStorage 记忆）
const { collapsed: sidebarCollapsed, toggle: toggleSidebar } = useSidebarCollapsed()

const route = useRoute()
const router = useRouter()

// 详情顶栏返回（与页内 goBack 同语义：有历史 back，无历史回首页；
// 音乐搜索的上一级是音乐库，兜底回 /music）
function goDetailBack() {
  if (window.history.length > 1) router.back()
  else router.push(route.name === 'MusicSearch' ? '/music' : '/')
}
const musicStore = useMusicStore()
const musicPlayerShow = ref(false)

// 侧栏 toggle 按钮的 A↔B 图标。两端结构完全对齐（外框 + 中线 + 3 装饰点），
// morphicons 形变时外框+中线不动，3 个点从左滑到右——比直接换 svg 自然得多。
// 重新设计：放弃原版「左半填充」的 fill 视觉，改为两侧分布的 3 个圆点 stroke。
const SIDEBAR_EXPANDED_D = 'M3 5.5A2.5 2.5 0 0 1 5.5 3h13A2.5 2.5 0 0 1 21 5.5v13a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 18.5zM9.5 3v18M6 7h1M6 12h1M6 17h1'
const SIDEBAR_COLLAPSED_D = 'M3 5.5A2.5 2.5 0 0 1 5.5 3h13A2.5 2.5 0 0 1 21 5.5v13a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 18.5zM9.5 3v18M17 7h1M17 12h1M17 17h1'
const globalShortcutPlayer = useMusicPlayer()
const tts = useNovelTtsGlobal()
const audioPlayer = useAudioPlayer()

// 播放仲裁：TTS 全局单例注册进规则表（music / audio 各自在自己的 composable 里注册）。
// 注册后 boss-key / 互斥规则才能真停 TTS 引擎。
registerPlayer('tts', {
  isActive: () => tts.isActive.value,
  pause: () => { if (tts.isActive.value) tts.pause() },
  stop: () => { if (tts.isActive.value) tts.stop() },
})

// 全局键盘快捷键：App 级常驻挂载（原挂在 FooterPlayer —— 听书接管底栏换 AudioMiniBar
// 时 FooterPlayer 卸载导致快捷键全灭，且无播放时底栏不渲染、从未注册）。
useMusicShortcuts(() => globalShortcutPlayer)

const showPlayerBar = computed(() =>
  route.name !== 'Home' || !!musicStore.currentSong || tts.isActive.value || tts.hasSession.value || !!audioPlayer.currentEpisode.value,
)

const settingStore = useSettingStore()
const appUpdateStore = useAppUpdateStore()
const { isDark, currentTheme, setDataTheme } = useThemeMode()

// TV 跟随配置发布器：播放/音乐/外观偏好变化 → 防抖 PUT 到 WebDAV（TV 端拉取跟随）
useTvFollowPublisher()

// 深色主题下 Slider/Switch/Dropdown/Menu/GradientText 的主题色派生自 primaryColorSuppl
// （naive commonDark 硬编码为 rgb(42,148,125)），不覆盖的话进度条/开关永远不跟主题色
const { themeOverrides, primaryHex } = useThemeOverrides(() => ({
  common: { primaryColorSuppl: primaryHex.value },
}))

// 深浅色模式：<html data-theme> 驱动 style.css 里的 --bg-*/--text-* 变量
watch(isDark, (dark) => setDataTheme(dark), { immediate: true })

const aggregatePluginRefresher = createAggregatePluginAutoRefresher({
  load: loadAggregatePluginFromWebDAV,
  onLoaded: (result) => {
    if (result.added.novel > 0) {
      useNovelSourceHealth().checkAllInBackground()
        .catch(e => console.warn('[novel-health] post-aggregate check failed:', e))
    }
    if (result.added.comic > 0) {
      useComicSourceHealth().checkAllInBackground()
        .catch(e => console.warn('[comic-health] post-aggregate check failed:', e))
    }
    // video/live 新增源补检（fillStaleOnly 只测缺失/过期——新源无记录必测，老源不打全量）
    if (result.added.video > 0) {
      useSiteHealth().checkAllInBackground({ fillStaleOnly: true })
        .catch(e => console.warn('[video-health] post-aggregate check failed:', e))
    }
    if (result.added.live > 0) {
      useLiveHealth().checkAllInBackground({ fillStaleOnly: true })
        .catch(e => console.warn('[live-health] post-aggregate check failed:', e))
    }
  },
  onError: (e) => console.warn('[aggregate-plugin] refresh failed:', e),
})

// 三方互斥（music 真播 → 其它播放器让位）已收编进播放仲裁：useMusicPlayer 内
// playing watch → pauseOthers('music')，规则表在 composables/media-session.ts。
// App.vue 不再持有跨播放器直调（audioPlayer.stop / activeShortcutPlayer 已删）。

function refreshAggregatePlugin(force = false): Promise<void> {
  const settingStore = useSettingStore()
  if (!settingStore.aggregatePlugin.enabled || !isWebDAVConfigured(settingStore.webdavConfig)) return Promise.resolve()
  return aggregatePluginRefresher.refresh(force)
}

// 主动轮询插件更新：每 5 分钟一次。ETag 条件请求未变化时 304 近零流量，
// 配合插件仓库 CI 自动发布实现「push 即生效」，应用常驻也无需重启。
// 刷新器内部有并发合并 + 节流，与启动/切窗触发共享同一份节流预算。
const AGGREGATE_POLL_INTERVAL = 5 * 60_000
let aggregatePollTimer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  aggregatePollTimer = setInterval(() => { void refreshAggregatePlugin() }, AGGREGATE_POLL_INTERVAL)
})
onUnmounted(() => {
  if (aggregatePollTimer) clearInterval(aggregatePollTimer)
  appUpdateStore.unbind()
})

// TVBox/LunaTV 配置订阅定时自动同步（2026-11-20 LunaTV 配置支持批次）：启动 20s 后
// 首检 + 每 10min tick + 前台恢复即时检查，到期订阅静默串行拉取（细节见 composable 头注）
const tvboxAutoSync = useTvboxAutoSync()
onMounted(() => { tvboxAutoSync.start() })
onUnmounted(() => { tvboxAutoSync.stop() })

// 切窗同步节流：坚果云免费版限 600 请求/30 分钟，60s 内多次切窗只同步一次
const VISIBLE_SYNC_MIN_INTERVAL = 60_000
let lastVisibleSyncAt = 0

// 启动后台任务错峰（批次 3）：首屏 idle 再执行磁盘扫盘/全量网络检测。
// requestIdleCallback 带上限兜底（浏览器 tab 后台时不会永远搁置），老引擎回退 setTimeout。
function scheduleBootIdleWork(fn: () => void): void {
  const w = window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }
  if (typeof w.requestIdleCallback === 'function') w.requestIdleCallback(fn, { timeout: 4000 })
  else window.setTimeout(fn, 2500)
}

onMounted(async () => {
  // 更新状态机（共享 store）：注册主进程事件 + 拉取初始态；App.vue 独占 bind
  appUpdateStore.bind()

  // 全局媒体快捷键（主进程/Rust 插件）：路由到当前活跃播放器（arbiter 的 activeKey ?? music），
  // 原 activeShortcutPlayer() 的同款决策已收编进 arbiter。P4：Tauri 壳按
  // globalShortcuts capability 走同一订阅面（Tauri legacy.on 对该通道真订阅 listen）。
  if (getDesktopPlatform().capabilities.legacyServices || getDesktopPlatform().capabilities.globalShortcuts) getDesktopPlatform().legacy.on('global-shortcut:action', ({ action }: { action: string }) => {
    const player = getActivePlayer()
    if (action === 'playPause') void player?.togglePlay?.()
    else if (action === 'previous') player?.previousTrack?.()
    else if (action === 'next') player?.nextTrack?.()
    else if (action === 'volumeUp') player?.nudgeVolume?.(0.05)
    else if (action === 'volumeDown') player?.nudgeVolume?.(-0.05)
    else if (action === 'togglePlayer') {
      musicPlayerShow.value = !musicPlayerShow.value
    }
  })

  // 启动自动检查只提醒，不自动下载；延后启动，避免抢占首屏网络与磁盘 IO。
  // manual:false → 失败静默（不打扰用户），可见性由手动检查保障。
  if (settingStore.autoCheckUpdates) {
    window.setTimeout(() => {
      if (settingStore.autoCheckUpdates) void appUpdateStore.check({ manual: false })
    }, 3000)
  }

  // 先恢复 userData 里持久化的 WebDAV 配置（清空 localStorage 后仍可自动同步）
  const savedWebDAV = await loadPersistedWebDAVConfig()
  if (savedWebDAV) settingStore.webdavConfig = savedWebDAV
  // GitHub Gist 配置走独立备份文件独立恢复。必须合并而非整体替换：
  // gistId 可能在上次会话中被 transport 首推回填（只进了 pinia/localStorage），
  // 旧备份文件里的空 gistId 不能把它抹掉，否则每次启动都会新建一个孤儿 gist、断掉跨端同步。
  const savedGitHub = await loadPersistedGitHubConfig()
  if (savedGitHub) {
    settingStore.githubConfig = {
      ...savedGitHub,
      gistId: settingStore.githubConfig.gistId || savedGitHub.gistId,
    }
  }

  // 数据同步：已配置同步后端时启动自动拉取合并一次（失败静默，不阻塞首屏）
  autoSyncOnLaunch(createSyncTransport())
  // 启动已同步一次，记为切窗节流基线
  lastVisibleSyncAt = Date.now()

  // 聚合插件：启动强制拉取；窗口回前台时由 refresher 节流刷新（失败静默，不阻塞首屏）。
  // 与下方启动重活同入一个 idle 队列（批次 3 错峰），顺序约束保持「三路健康检测
  // 在先、聚合拉取在后」——聚合新增源的补检仍走 onLoaded 回调（语义不变）。

  // 切回窗口时拉取远端变更（如另一端删除的历史/收藏），60s 节流 + 防抖合并
  const syncOnVisible = () => {
    if (document.visibilityState === 'visible') {
      if (Date.now() - lastVisibleSyncAt >= VISIBLE_SYNC_MIN_INTERVAL) {
        lastVisibleSyncAt = Date.now()
        scheduleDataSync()
      }
      refreshAggregatePlugin()
    }
  }
  window.addEventListener('focus', syncOnVisible)
  document.addEventListener('visibilitychange', syncOnVisible)

  // 视频全屏播放时桌面宠物暂避：DPlayer 原生 requestFullscreen 后置顶 pet 窗
  // 会浮在视频上方。进全屏隐藏、退出恢复（主进程只恢复"因全屏藏起的"）。
  // 本应用里原生 fullscreenchange 只有视频播放器一个来源，天然限定视频场景。
  document.addEventListener('fullscreenchange', () => {
    try { getDesktopPlatform().legacy.invoke('pet-window:set-fullscreen', !!document.fullscreenElement) }
    catch { /* 无桥（浏览器 dev）或通道异常时静默 */ }
  })

  // ── 启动后台任务错峰（批次 3）：磁盘扫盘 + 源健康全量检测延后到首屏 idle。
  // 前置依赖已就绪（WebDAV 配置恢复在上方同步 await 完成），顺序保持原相对次序；
  // 聚合插件拉取排在健康检测之后（见上方注释的补检语义约束）。
  scheduleBootIdleWork(() => {
    // 视频缓存：启动时核对 store 与文件系统
    reconcileVideoCacheOnBoot().catch((e) => console.warn('[video-cache] reconcile failed:', e))

    // 音乐缓存：先迁移旧布局再扫盘重建（磁盘 _meta.json 是 source of truth）
    const musicDownloadStore = useMusicDownloadStore()
    migrateMusicLayout()
      .then(() => musicDownloadStore.reconcile())
      .catch((e) => console.warn('[music-cache] reconcile failed:', e))

    // 小说 / 漫画缓存：先扫盘重建索引，再按策略做 TTL + LRU + 孤儿目录清理
    const novelCacheStore = useNovelCacheStore()
    const comicCacheStore = useComicCacheStore()
    Promise.all([novelCacheStore.reconcile(), comicCacheStore.reconcile()])
      .then(async () => {
        const cachePolicyStore = useCachePolicyStore()
        if (!cachePolicyStore.autoClean) return
        const result = await maintainReadingCaches({
          ttlDays: cachePolicyStore.ttlDays,
          maxBytes: cachePolicyStore.maxBytes,
        })
        cachePolicyStore.recordRun(
          `启动清理 ${result.removedCount} 章，孤儿目录 ${result.removedOrphanDirs} 个`,
        )
      })
      .catch((e: unknown) => console.warn('[reading-cache] maintenance failed:', e))

    // 小说书源健康检测：清理孤儿 + 后台全量检测
    const novelHealthStore = useNovelSourceHealthStore()
    novelHealthStore.results = pruneNovelHealthOrphans(novelHealthStore.results, getAllNovelAdapters().map(a => a.key))
    useNovelSourceHealth().checkAllInBackground().catch((e) => console.warn('[novel-health] launch check failed:', e))
    // 漫画源健康检测：清理孤儿 + 后台全量检测
    const comicHealthStore = useComicSourceHealthStore()
    comicHealthStore.results = pruneComicHealthOrphans(comicHealthStore.results, getAllComicAdapters().map(a => a.key))
    useComicSourceHealth().checkAllInBackground().catch((e) => console.warn('[comic-health] launch check failed:', e))
    // 视频源健康检测：清理孤儿 + 后台全量检测（C13 补齐，对齐 novel/comic 启动行为）
    const siteHealthStore = useSiteHealthStore()
    siteHealthStore.results = pruneSiteHealthOrphans(siteHealthStore.results, useSiteStore().sites.map(s => s.id))
    useSiteHealth().checkAllInBackground().catch((e) => console.warn('[video-health] launch check failed:', e))

    // 聚合插件启动强制拉取（排在健康检测之后——补检语义约束，见上方注释）
    refreshAggregatePlugin(true)
  })

  // Boss Key: 主进程隐藏窗口时通知渲染进程暂停播放。
  // 走播放仲裁 pauseAll：真停引擎（音乐/音频/听书）+ MediaSession / store 同步
  // （各 controller 的 pause 内自理）。原实现只写 musicStore.playing=false（引擎照跑、
  // 进度继续走、hidden 期间还会 handleEnded 切下一首）且 dispatch 的
  // zplayer:boss-key-pause/resume CustomEvent 全仓零监听 —— 死通道已删；
  // 恢复显示不自动续播（原本也没有真实恢复路径），由用户在界面/媒体键手动继续。
  if (getDesktopPlatform().capabilities.legacyServices || getDesktopPlatform().capabilities.multiWindow) getDesktopPlatform().legacy.on('boss-key:toggle', (hidden: boolean) => {
    if (hidden) pauseAll()
  })

  // 详情页路由是 /detail/:id 路径参数形制——path:/detail+query 落 catch-all 回首页
  //（P5.1 补验 B5b 双壳同病实证，name+params 现场验证命中）
  const openDetail = (payload: { id: string, site?: string, ep?: string, flag?: string }) => {
    const query: Record<string, string> = {}
    if (payload.site) query.site = payload.site
    if (payload.ep) query.ep = payload.ep
    if (payload.flag) query.flag = payload.flag
    router.push({ name: 'Detail', params: { id: payload.id }, query })
  }
  // 深链协议: zplayer://search?q=xxx / zplayer://play?url=xxx / zplayer://open?id=xxx[&site=&ep=&flag=]
  if (getDesktopPlatform().capabilities.legacyServices || getDesktopPlatform().capabilities.multiWindow) getDesktopPlatform().legacy.on('deep-link:search', (payload: { keyword: string }) => {
    router.push({ path: '/search', query: { q: payload.keyword } })
  })
  if (getDesktopPlatform().capabilities.legacyServices || getDesktopPlatform().capabilities.multiWindow) getDesktopPlatform().legacy.on('deep-link:open', openDetail)
  // deep-link:play(2026-09 审计 3.2 时渲染层无消费者,外部唤起只开窗不播;后补)
  const playDeepLink = (payload: { url: string, name?: string }) => {
    // url 已在主进程限 http/https;直链单集播放(带媒体扩展名的直链可无站点直接播)
    router.push({
      path: '/player',
      query: {
        urls: encodeURIComponent(JSON.stringify([payload.url])),
        flag: encodeURIComponent('直链'),
        ...(payload.name ? { name: encodeURIComponent(payload.name) } : {}),
      },
    })
  }
  if (getDesktopPlatform().capabilities.legacyServices || getDesktopPlatform().capabilities.multiWindow) getDesktopPlatform().legacy.on('deep-link:play', playDeepLink)
  // 浏览器插件收藏/观看记录合并（源桥 POST /api/collection → 主进程转发）：合并进
  // history/favorite store 后走既有 WebDAV 同步管道上传（插件不碰 WebDAV，凭据不出桌面端）
  if (getDesktopPlatform().capabilities.legacyServices || getDesktopPlatform().capabilities.extBridge) getDesktopPlatform().legacy.on('zplayer:ext-collection:merge', (payload: {
    history?: Array<Parameters<ReturnType<typeof useHistoryStore>['upsert']>[0]>
    favorites?: { action: 'add' | 'remove', item: { id: string, siteId: string, name: string, pic?: string, addedAt: number } }[]
  }) => {
    try {
      const historyStore = useHistoryStore()
      for (const item of payload.history ?? []) historyStore.upsert(item)
      const favoriteStore = useFavoriteStore()
      for (const fav of payload.favorites ?? []) {
        if (fav.action === 'add') favoriteStore.addFavorite(fav.item)
        else favoriteStore.removeFavorite(fav.item.id, fav.item.siteId)
      }
      if (payload.history?.length || payload.favorites?.length) scheduleDataSync()
    }
    catch (e) {
      console.warn('[ext-collection] merge failed:', e)
    }
  })
  // 冷启动深链：Windows 首实例 argv 的 zplayer:// 由主进程暂存（推模型在冷启动
  // did-finish-load 时序下不可靠），这里就绪后主动拉取。无暂存/非 electron 环境返回 null。
  // P5.1 审核 B5：Tauri take 回全动作 {action,...}，按形状分发（Electron take 只回
  // play {url,name} 无 action 字段——url 分支保持 Electron 兼容）。
  try {
    const deep = await getDesktopPlatform().legacy.invoke('zplayer:deep-link:take') as { action?: string, url?: string, name?: string, keyword?: string, id?: string, site?: string, ep?: string, flag?: string } | null | undefined
    if (deep?.action === 'search' && deep.keyword) {
      router.push({ path: '/search', query: { q: deep.keyword } })
    }
    else if (deep?.action === 'open' && deep.id) {
      openDetail({ id: deep.id, site: deep.site, ep: deep.ep, flag: deep.flag })
    }
    else if (deep?.url) {
      playDeepLink({ url: deep.url, name: deep.name })
    }
  }
  catch { /* legacy 桥缺失（纯浏览器跑桌面端前端）静默 */ }
})

// 标量偏好变更后自动同步（播放器设置、主题、小说阅读器设置）
const _playerStore = usePlayerStore()
const _novelSetting = useNovelSettingStore()
watch(
  () => [
    _playerStore.defaultPlaybackRate,
    _playerStore.autoPlayNext,
    _playerStore.autoSkipIntroOutro,
    _playerStore.skipHeadSeconds,
    _playerStore.skipEndSeconds,
    settingStore.themeColorValue,
    settingStore.themeMode,
    settingStore.wifiOnlyDownload,
    settingStore.preferCache,
    _novelSetting.fontSize,
    _novelSetting.lineHeight,
    _novelSetting.readerTheme,
    _novelSetting.turnPageType,
    _novelSetting.autoLoadNext,
  ],
  () => scheduleDataSync(),
)
</script>

<template>
<n-config-provider :theme="currentTheme" :theme-overrides="themeOverrides">
  <n-message-provider>
    <n-dialog-provider>
      <n-notification-provider>
          <!-- 整个应用：左右分栏 -->
          <div class="app-shell">
            <!-- 壁纸层（最底层） -->
            <div class="wallpaper-layer" :style="layerStyle"></div>
            <div class="wallpaper-mask" :style="maskStyle"></div>

          <div class="app-layout">
            <!-- 左侧边栏 -->
            <Sidebar />

            <!-- 右侧主面板 -->
            <div class="main-panel">
              <!-- 顶部栏 -->
              <!-- 首页顶栏加高并显示标题与搜索；其余页面保持 48px 紧凑条 -->
              <header class="top-bar -drag" :class="{ 'top-bar--home': route.name === 'Home' }" data-tauri-drag-region>
                <button class="tb-toggle -no-drag" :title="sidebarCollapsed ? '展开菜单' : '收起菜单'" @click="toggleSidebar" aria-label="切换侧栏">
                  <MorphIcon
                    :icon="sidebarCollapsed ? SIDEBAR_COLLAPSED_D : SIDEBAR_EXPANDED_D"
                    :size="17"
                    :stroke-width="1.8"
                    spring="snappy"
                    reduced-motion="user"
                    class="tb-toggle-icon"
                  />
                </button>
                <!-- v-show 而非 v-if：搜索框的 Ctrl/Cmd+K 监听要跨路由常驻 -->
                <div v-show="route.name === 'Home'" class="tb-home-context -no-drag">
                  <div class="tb-home-title">
                    <strong>首页</strong>
                    <span>聚合多源影片 · 按分类快速浏览</span>
                  </div>
                  <HomeSearchBox />
                </div>
                <!-- 详情/播放/音乐搜索/歌手详情顶栏：返回 + 面包屑上收（topBarNavigation 缝，页面内容不再渲染页内导航条）。
                     v-show 泛化为 pageNav 驱动：任何设置了 pageNav 的页面（网盘/磁力搜索等顶层页）都上收面包屑 -->
                <div v-show="pageNav.title || pageNav.midTitle" class="tb-detail-context -no-drag">
                  <button class="tb-back" aria-label="返回上一级" @click="goDetailBack">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5" /><path d="m12 19-7-7 7-7" /></svg>
                  </button>
                  <nav class="tb-crumb">
                    <button class="tb-crumb-root" @click="router.push('/')">首页</button>
                    <template v-if="pageNav.midTitle">
                      <span class="tb-crumb-sep">/</span>
                      <button class="tb-crumb-mid" @click="pageNav.midTarget && router.push(pageNav.midTarget)">{{ pageNav.midTitle }}</button>
                    </template>
                    <span class="tb-crumb-sep">/</span>
                    <span class="tb-crumb-current">{{ pageNav.title || '当前页' }}</span>
                  </nav>
                </div>
                <!-- 页面注册的顶栏动态搜索组件（pageNav.search 缝；网盘/磁力搜索等，页面内容区不再渲染搜索行） -->
                <div v-if="pageNav.search" class="tb-page-search -no-drag">
                  <component :is="pageNav.search.component" />
                </div>
                <div v-show="route.name !== 'Home'" class="tb-spacer" data-tauri-drag-region></div>
                <!-- 页面注册的顶栏动作组件（pageNav.actions 缝；收藏/书架类页面页头动作上收，
                     排序/清空/导入导出等页级动作挂在 spacer 之后、系统图标之前，页内不再渲染动作行） -->
                <div v-if="pageNav.actions" class="tb-page-actions -no-drag">
                  <component :is="pageNav.actions.component" />
                </div>
                <div class="tb-controls -no-drag"><TopBarUpdate /><TopBarCalendar /><IdentifyEntry /><TopBarHistory :expanded="route.name === 'Home'" /><TopBarCache /><TopBarTheme /><span class="tb-divider"></span><TopBarWeather /><WindowControls /></div>
              </header>

              <!-- 路由内容 -->
              <div class="content-area -no-drag">
                <RouterView v-slot="{ Component, route: currentRoute }">
                  <Transition name="page-3d" mode="out-in">
                  <KeepAlive :include="['Home', 'Search', 'Sources', 'Library', 'Settings', 'Cache', 'Live', 'Music', 'MusicSearch', 'MusicMine', 'Novel', 'NovelSearch', 'NovelShelf', 'Comic', 'ComicSearch', 'ComicShelf', 'Weather', 'Audio', 'PanSearch', 'MagnetSearch']">
                    <component :is="Component" :key="currentRoute.meta?.keepAlive ? currentRoute.name : currentRoute.fullPath" />
                  </KeepAlive>
                </Transition>
                </RouterView>
              </div>

              <!-- 底部播放栏 -->
              <footer v-if="showPlayerBar" class="player-bar">
                <AudioMiniBar v-if="audioPlayer.currentEpisode.value" />
                <FooterPlayer v-else @expand="musicPlayerShow = true" />
              </footer>
            </div>
          </div>
          </div>

          <ToastHost />
          <MusicPlayer v-model:show="musicPlayerShow" />
          <MiniVideoPlayer />
          <TorrentClipboardHost />
          <!-- 全局海报分享弹层：useSharePoster 单例驱动（播放页/首页卡片等入口共享），
               位于 provider 树内以便把 message API 注册给分享桥 -->
          <SharePosterModal />
        </n-notification-provider>
      </n-dialog-provider>
    </n-message-provider>
  </n-config-provider>
</template>

<style scoped>
.app-shell {
  position: relative;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
}

.wallpaper-layer {
  position: absolute;
  inset: -20px;
  z-index: 0;
  background-size: cover;
  background-position: center;
  pointer-events: none;
  transition: opacity 0.4s ease;
}

.wallpaper-mask {
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
}

.app-layout {
  position: relative;
  z-index: 2;
  display: flex;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--bg-base);
  color: var(--text-primary);
}
.main-panel {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: var(--bg-base);
}
.top-bar {
  display: flex;
  align-items: center;
  height: 48px;
  padding: 0 12px;
  background: var(--bg-base);
  border-bottom: 1px solid var(--border);
  gap: 12px;
  flex-shrink: 0;
}
.tb-spacer { flex: 1; }
.top-bar--home { height: 64px; gap: 16px; }
.tb-home-context {
  display: flex;
  align-items: center;
  gap: 20px;
  flex: 1;
  min-width: 0;
}
.tb-home-title {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
  white-space: nowrap;
}
.tb-home-title strong {
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
}
.tb-home-title span {
  font-size: 12px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 详情顶栏：返回 + 面包屑（设计稿 Video Detail Topbar 形态） */
/* 不给 min-width:0——面包屑不参与 flex 压缩（长片名自有 crumb-current max-width 280 兜底），
   否则顶栏同时挂搜索字段（网盘/磁力）时 crumbs 会被挤成省略号 */
.tb-detail-context {
  display: flex;
  align-items: center;
  gap: 12px;
}
/* 页面注册的顶栏动态搜索组件挂载点（pageNav.search 缝） */
.tb-page-search {
  display: flex;
  align-items: center;
  margin-left: 16px;
  min-width: 0;
  max-width: 430px;
  flex: 0 1 430px;
}
/* 页面注册的顶栏动作组件挂载点（pageNav.actions 缝）：
   排序/清空/导入导出等页级动作，右对齐挂在 spacer 之后、系统图标之前 */
.tb-page-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  margin-left: 12px;
}
.tb-back {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  color: var(--text-secondary);
  cursor: pointer;
  transition: border-color var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.tb-back:hover {
  border-color: var(--border-hover);
  color: var(--text-primary);
}
.tb-crumb {
  display: flex;
  align-items: center;
  gap: 8px;
  /* 不给 min-width:0——面包屑整体不参与压缩（与 tb-detail-context 同理） */
  font-size: 12.5px;
}
.tb-crumb-root {
  border: 0;
  background: none;
  padding: 2px 4px;
  border-radius: 6px;
  color: var(--text-secondary);
  font: inherit;
  cursor: pointer;
  white-space: nowrap;
}
.tb-crumb-root:hover {
  color: var(--text-primary);
}
.tb-crumb-mid {
  border: 0;
  background: none;
  padding: 2px 4px;
  border-radius: 6px;
  color: var(--text-secondary);
  font: inherit;
  cursor: pointer;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tb-crumb-mid:hover {
  color: var(--text-primary);
}
.tb-crumb-sep {
  color: var(--text-muted);
}
.tb-crumb-current {
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 4px 10px;
  border-radius: 7px;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: color-mix(in srgb, var(--accent) 70%, var(--text-primary));
}
/* 窄窗口逐级收缩：先隐藏副标题，再收起续播文字，避免横向溢出 */
@media (max-width: 1200px) {
  .tb-home-title span { display: none; }
}
@media (max-width: 1000px) {
  .tb-home-context { gap: 12px; }
  .tb-controls :deep(.tb-history-label) { display: none; }
}
.tb-toggle {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background-color 0.15s, color 0.15s, box-shadow 0.15s;
  flex-shrink: 0;
}
.tb-toggle:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
  box-shadow: inset 0 0 0 1px var(--border-hover);
}
.tb-toggle-icon {
  width: 17px;
  height: 17px;
}
.tb-controls { display: flex; align-items: center; flex-shrink: 0; }
.tb-divider {
  width: 1px;
  height: 16px;
  margin: 0 6px;
  background: var(--border);
  flex-shrink: 0;
}
.content-area { flex: 1; overflow-y: auto; overflow-x: hidden; min-height: 0; }
.player-bar {
  height: 64px;
  flex-shrink: 0;
  background: var(--bg-surface);
  border-top: 1px solid var(--border);
}
/* ============================================
 * 3D 路由页面转场
 * 给 RouterView 加 <Transition name="page-3d"> 后启用。
 * 进出页面带轻微的 Y 轴位移 + X 轴旋转 + 透明度过渡，
 * 模拟「书页翻动/抽屉拉开」的物理感，比单纯 fade 更有层次。
 * 与 KeepAlive 共存：keepAlive 路由重渲时也会走 transition（key 变化触发），
 * 不会破坏缓存，因为 KeepAlive 在外层。
 * ============================================ */
.page-3d-enter-active {
  transition: opacity 0.36s cubic-bezier(0.4, 0, 0.2, 1),
              transform 0.36s cubic-bezier(0.2, 0.7, 0.2, 1);
}
.page-3d-leave-active {
  transition: opacity 0.22s cubic-bezier(0.4, 0, 1, 1),
              transform 0.22s cubic-bezier(0.4, 0, 1, 1);
}
.page-3d-enter-from {
  opacity: 0;
  transform: translate3d(0, 14px, 0) perspective(1200px) rotateX(7deg);
  transform-origin: center top;
}
.page-3d-leave-to {
  opacity: 0;
  transform: translate3d(0, -8px, 0) perspective(1200px) rotateX(-4deg);
  transform-origin: center bottom;
}

/* Reduced motion：退化为纯 fade，避免眩晕 */
@media (prefers-reduced-motion: reduce) {
  .page-3d-enter-active,
  .page-3d-leave-active {
    transition: opacity 0.18s ease;
  }
  .page-3d-enter-from,
  .page-3d-leave-to {
    transform: none;
  }
}</style>


