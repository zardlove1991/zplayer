<script setup lang="ts">
import type { CachedEpisode } from '@/stores/video-cache';
import type {ScanResult} from '@zplayer/shared/video-cache';
import { getAllComicAdapters, pruneComicHealthOrphans, useComicSourceHealth, useComicSourceHealthStore } from '@zplayer/shared/comic';
import { DEFAULT_WEBDAV_CONFIG, isWebDAVConfigured } from '@zplayer/shared/core';

import { getAllNovelAdapters, pruneNovelHealthOrphans, useNovelSettingStore, useNovelSourceHealth, useNovelSourceHealthStore  } from '@zplayer/shared/novel';
import { autoSyncOnLaunch } from '@zplayer/shared/sync';


import { usePlayerStore, useSettingStore , useSiteStore  } from '@zplayer/shared/video';
import { useLiveHealth } from '@zplayer/shared/live';
import { useSiteHealth } from '@/composables/useSiteHealth';
import { useTheme } from '@/composables/useTheme';
import { useVideoCache } from '@/composables/useVideoCache';
import { useSiteHealthStore } from '@/stores/site-health';
import { createAggregatePluginAutoRefresher, loadAggregatePluginFromWebDAV } from '@/utils/aggregate-plugin';
import { scanAllEpisodeMetas } from '@/utils/cache-video/fs';
import { isMetered, isNonMetered } from '@/utils/cache-video/network';
import { cacheRoot, deriveEpisodeKey, EPISODE_META_SCHEMA_VERSION, episodeDir, episodeMetaPath, m3u8LocalManifestPath } from '@zplayer/shared/video-cache';
import { patchEpisodeMeta } from '@/utils/cache-video/persist';
import { reconcileEntry  } from '@zplayer/shared/video-cache';
import { pruneOrphans } from '@/utils/site-health';
import { createSyncTransport } from '@/utils/webdav';

/** scope B 网络切换追踪：null = 尚未初始化（避免启动瞬间误触发）。 */
let prevNetworkType: string | null = null;

const aggregatePluginRefresher = createAggregatePluginAutoRefresher({
  load: loadAggregatePluginFromWebDAV,
  onLoaded: (result) => {
    if (result.added.novel > 0) {
      useNovelSourceHealth().checkAllInBackground()
        .catch(e => console.warn('[novel-health] post-aggregate check failed:', e));
    }
    if (result.added.comic > 0) {
      useComicSourceHealth().checkAllInBackground()
        .catch(e => console.warn('[comic-health] post-aggregate check failed:', e));
    }
    // video/live 新增源补检（fillStaleOnly 只测缺失/过期——新源无记录必测，老源不打全量）
    if (result.added.video > 0) {
      useSiteHealth().checkAllInBackground({ fillStaleOnly: true })
        .catch(e => console.warn('[video-health] post-aggregate check failed:', e));
    }
    if (result.added.live > 0) {
      useLiveHealth().checkAllInBackground({ fillStaleOnly: true })
        .catch(e => console.warn('[live-health] post-aggregate check failed:', e));
    }
  },
  onError: (e) => console.warn('[aggregate-plugin] refresh failed:', e),
});

function refreshAggregatePlugin(force = false): Promise<void> {
  const settingStore = useSettingStore();
  if (!settingStore.aggregatePlugin.enabled || !isWebDAVConfigured(settingStore.webdavConfig)) return Promise.resolve();
  return aggregatePluginRefresher.refresh(force);
}

onShow(() => {
  // APP 端回到前台时刷新聚合插件；H5 由下方 focus/visibilitychange 处理。
  refreshAggregatePlugin();
});

onLaunch(() => {
  const settingStore = useSettingStore()
  // 首屏渲染前同步一次原生 tabBar 背景色，避免 H5 上原生 tabBar 默认白底与页面底色对比突兀
  syncNativeTabBarStyle();
  // 恢复 native storage 里的 WebDAV 配置（APP 端清 webview 缓存后仍可自动同步）
  try {
    const saved = uni.getStorageSync('zplayer-webdav-config');
    // 默认地址只是首次进入的占位值；native 备份里的已保存配置优先恢复。
    const shouldRestoreWebDAV = !settingStore.webdavConfig.url
      || settingStore.webdavConfig.url === DEFAULT_WEBDAV_CONFIG.url;
    if (saved && typeof saved === 'object' && saved.url && shouldRestoreWebDAV) {
      settingStore.webdavConfig = saved;
    }
  } catch {
    // 读取失败不阻塞启动
  }
  // GitHub Gist 配置走独立备份键独立恢复，不与 webdavConfig 的整体覆盖交叉
  try {
    const savedGithub = uni.getStorageSync('zplayer-github-config');
    const shouldRestoreGithub = !settingStore.githubConfig.token;
    if (savedGithub && typeof savedGithub === 'object' && savedGithub.token && shouldRestoreGithub) {
      settingStore.githubConfig = savedGithub;
    }
  } catch {
    // 读取失败不阻塞启动
  }
  // 数据同步：已配置同步后端时启动自动拉取合并一次（失败静默，不阻塞首屏）
  autoSyncOnLaunch(createSyncTransport());
  // H5 端：切回标签页/窗口时再拉取一次远端变更（如另一端删除的历史/收藏），避免要等重启或手动同步
  // 60s 节流：坚果云免费版限 600 请求/30 分钟，高频切窗别白白烧预算
  // #ifdef H5
  const VISIBLE_SYNC_MIN_INTERVAL = 60_000;
  let lastVisibleSyncAt = Date.now(); // onLaunch 已同步一次，记为基线
  const syncOnVisible = () => {
    if (document.visibilityState === 'visible') {
      if (Date.now() - lastVisibleSyncAt >= VISIBLE_SYNC_MIN_INTERVAL) {
        lastVisibleSyncAt = Date.now();
        autoSyncOnLaunch(createSyncTransport());
      }
      refreshAggregatePlugin();
    }
  };
  document.addEventListener('visibilitychange', syncOnVisible);
  window.addEventListener('focus', syncOnVisible);
  // #endif
  // 聚合插件：启用且已配置 WebDAV 时，启动强制拉取；后台刷新由 refresher 节流（失败静默，不阻塞首屏）
  // 注意：加载晚于下方的 health check，新增的源需要在 .then 内补一次检测，
  // 否则这次启动期间新源不会被检测（用户得重启 App 才看到健康状态）。
  try {
    refreshAggregatePlugin(true);
  }
  catch (e) {
    console.warn('[aggregate-plugin] launch skip:', e);
  }
  // 启动时核对 video-cache store vs 文件系统,异步执行不阻塞首屏（仅 APP 端有缓存）
  // #ifdef APP-PLUS
  reconcileVideoCacheOnBoot().catch((e) => console.warn('[video-cache] reconcile failed:', e));
  // 小说缓存：启动时扫盘重建索引（磁盘 _meta.json 是 source of truth）
  import('@/stores/novel-cache').then(({ useNovelCacheStore }) => {
    useNovelCacheStore().reconcile().catch((e) => console.warn('[novel-cache] reconcile failed:', e))
  })
    .catch((e: unknown) => console.warn('[novel-cache] import failed:', e));
  // 音乐缓存：启动时扫盘重建索引
  import('@/stores/music-download').then(({ useMusicDownloadStore }) => {
    useMusicDownloadStore().reconcile().catch((e) => console.warn('[music-cache] reconcile failed:', e))
  })
    .catch((e: unknown) => console.warn('[music-cache] import failed:', e));
  // #endif
  // 启动时清理已删除源的孤儿健康记录,后台跑全量健康检测
  const siteStore = useSiteStore();
  const healthStore = useSiteHealthStore();
  healthStore.results = pruneOrphans(healthStore.results, siteStore.sites.map(s => s.id));
  useSiteHealth().checkAllInBackground().catch((e) => console.warn('[site-health] launch check failed:', e));

  // 小说书源健康检测：清理孤儿 + 后台全量检测
  const novelHealthStore = useNovelSourceHealthStore();
  novelHealthStore.results = pruneNovelHealthOrphans(novelHealthStore.results, getAllNovelAdapters().map(a => a.key));
  useNovelSourceHealth().checkAllInBackground().catch((e) => console.warn('[novel-health] launch check failed:', e));

  // 漫画源健康检测：清理孤儿 + 后台全量检测
  const comicHealthStore = useComicSourceHealthStore();
  comicHealthStore.results = pruneComicHealthOrphans(comicHealthStore.results, getAllComicAdapters().map(a => a.key));
  useComicSourceHealth().checkAllInBackground().catch((e) => console.warn('[comic-health] launch check failed:', e));

  // === scope B: WiFi-only 下载中切换保护（仅 APP，H5 无缓存不监听） ===
  // #ifdef APP-PLUS
  // 启动时初始化 prevNetworkType（onNetworkStatusChange 只在变化时回调，启动时先拿当前值）
  uni.getNetworkType({
    success: (res: { networkType: string }) => {
      prevNetworkType = res.networkType || 'unknown';
      console.log(`[wifi-only] onLaunch: 初始网络=${prevNetworkType}`);
    },
    fail: () => { prevNetworkType = 'unknown'; console.log('[wifi-only] onLaunch: getNetworkType fail, prevNetworkType=unknown'); },
  });
  uni.onNetworkStatusChange((res: { networkType: string }) => {
    const curr = res.networkType || 'unknown';
    try {
      const settingStore = useSettingStore();
      const shouldTrigger =
        prevNetworkType !== null
        && settingStore.wifiOnlyDownload
        && isNonMetered(prevNetworkType)
        && isMetered(curr);
      console.log(`[wifi-only] scope B: 网络 ${prevNetworkType}→${curr}, 开关=${settingStore.wifiOnlyDownload}, 触发=${shouldTrigger}`);
      if (shouldTrigger) {
        // 先停所有批量(worker + queued),再 pauseAllForWifi 处理 downloading
        // 顺序重要:先 cancelAllBatches 停 worker,防 pauseAllForWifi cancel 后 worker 又取新集
        console.log(`[wifi-only] scope B: WiFi→移动 切换, 调 cancelAllBatches + pauseAllForWifi`);
        useVideoCache().cancelAllBatches('wifi');
        useVideoCache().pauseAllForWifi();
        uni.showToast({ title: '已切换到移动网络，下载已暂停', icon: 'none' });
      }
    }
    catch (err) {
      console.warn('[wifi-only] onNetworkStatusChange 处理异常:', err);
    }
    // 无论是否触发 pause，都更新 prevNetworkType
    prevNetworkType = curr;
  });
  // #endif
});

/** 扫单个 entry 的 segments/ + manifest,返回 reconcileEntry 需要的 ScanResult。 */
function scanEpisodeForReconcile(entry: CachedEpisode): Promise<ScanResult> {
  // #ifdef APP-PLUS
  const dir = episodeDir(entry.videoName, entry.videoId, entry.epIndex, entry.epName)
  const manifestPath = m3u8LocalManifestPath(entry.videoName, entry.videoId, entry.epIndex, entry.epName)
  return Promise.all([
    readSegmentIndices(`${dir}/segments`),
    checkFileExists(manifestPath),
  ]).then(([segmentIndices, manifestExists]) => ({ segmentIndices, manifestExists }))
  // #endif
  // #ifndef APP-PLUS
  return Promise.resolve({ segmentIndices: [], manifestExists: false })
  // #endif
}

/**
 * 扫 segments/ 目录,返回段 index 列表。
 *
 * 必须有 timeout + seen-tracking + MAX_ITERATIONS 兜底,跟 cache-video/queue.ts::listDirViaAndroidIO
 * 一样的 5+ runtime bug 实测(2026-07-28):
 *   1) 空目录 / 不存在路径有时永不回调,timeout 兜底白白等 10s
 *   2) 有时反复返回同一批 entries 不返回 [],readBatch 死循环
 *
 * 没这两层兜底的话,reconcile 会卡死, 强杀 APP 后重启 CacheItem 状态永远停留在 'downloading',
 * 用户看到的"卡片状态没更新"真因之一。
 */
function readSegmentIndices(segmentsDir: string): Promise<number[]> {
  // #ifdef APP-PLUS
  return new Promise((resolve) => {
    let settled = false
    const finish = (v: number[]) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(v)
    }
    const TIMEOUT_MS = 10000
    const timer = setTimeout(() => {
      console.warn(`[cache-reconcile] readSegmentIndices ${segmentsDir} timeout after ${TIMEOUT_MS}ms, 当作空目录`)
      finish([])
    }, TIMEOUT_MS)

    plus.io.resolveLocalFileSystemURL(
      segmentsDir,
      (dirEntry: any) => {
        const reader = dirEntry.createReader()
        const all: string[] = []
        const seen = new Set<string>()
        let iterations = 0
        const MAX_ITERATIONS = 100
        const readBatch = () => {
          if (++iterations > MAX_ITERATIONS) {
            console.warn(`[cache-reconcile] readSegmentIndices 超过 ${MAX_ITERATIONS} 次迭代, 终止`)
            return finish(parseSegmentIndices(all))
          }
          reader.readEntries(
            (entries: any[]) => {
              let newCount = 0
              for (const e of entries) {
                const name = e.name
                if (!seen.has(name)) {
                  seen.add(name)
                  all.push(name)
                  newCount++
                }
              }
              // 5+ runtime quirk: 同一目录扫完应该返回 [],但实际反复返回同一批 → 用 newCount
              // 检测:这批没新条目就视为扫完。Spec-compliant 路径靠 entries.length === 0 触发。
              if (!entries.length || newCount === 0) {
                return finish(parseSegmentIndices(all))
              }
              readBatch()
            },
            () => finish([]),
          )
        }
        readBatch()
      },
      () => finish([]),
    )
  })
  // #endif
  // #ifndef APP-PLUS
  return Promise.resolve([])
  // #endif
}

/** 检查文件是否存在(resolve boolean,不抛错)。 */
function checkFileExists(path: string): Promise<boolean> {
  // #ifdef APP-PLUS
  return new Promise((resolve) => {
    plus.io.resolveLocalFileSystemURL(path, () => resolve(true), () => resolve(false))
  })
  // #endif
  // #ifndef APP-PLUS
  return Promise.resolve(false)
  // #endif
}

/** 段文件名 → index。匹配 00000.ts(5 位零填充,无前缀,跟 m3u8SegmentPath 一致)。 */
function parseSegmentIndices(names: string[]): number[] {
  const out: number[] = []
  const re = /^(\d{5})\.ts$/
  for (const n of names) {
    const m = re.exec(n)
    if (m) out.push(Number.parseInt(m[1], 10))
  }
  return out
}

/** 写校准后的 meta 到 _meta.json(失败 warn,不阻塞)。 */
async function persistReconcileResult(entry: CachedEpisode, result: { meta: any | null, changed: boolean }) {
  if (!result.changed || !result.meta) return
  const metaPath = episodeMetaPath(entry.videoName, entry.videoId, entry.epIndex, entry.epName)
  try {
    await patchEpisodeMeta(metaPath, result.meta)
  }
  catch (err) {
    console.warn(`[cache-reconcile] 校准写盘失败 ${entry.key}: ${err}`)
  }
}

// 视频缓存启动核对:
// 1. store.schemaVersion < EPISODE_META_SCHEMA_VERSION → 扫盘读所有 _meta.json,从磁盘重建 entries
//    (磁盘是 source of truth;store 持久化只是缓存索引。老用户首次升级必扫一次)
//    2026-07-27: 每条 entry 再过一遍 reconcileEntry 校准真实状态(段数 + manifest + 孤儿 downloading)
// 2. schemaVersion 已对 → 跳过扫盘,仅按 store 现有 entries 核对目录存在性(快路径)
//    2026-07-27: 快路径也走 reconcileEntry,校准每条 entry 真实状态(段数 + manifest)
async function reconcileVideoCacheOnBoot() {
  // #ifdef APP-PLUS
  const { useVideoCacheStore } = await import('@/stores/video-cache')
  const store = useVideoCacheStore()
  store.pruneRemovedKeys()

  const declare = plus.io as any
  if (!declare?.resolveLocalFileSystemURL) return

  console.log(`[cache-reconcile] boot: schemaVersion=${store.schemaVersion}/${EPISODE_META_SCHEMA_VERSION} cacheRoot=${cacheRoot()}`)

  // === 慢路径:版本不对,扫盘重建 ===
  if (store.schemaVersion < EPISODE_META_SCHEMA_VERSION) {
    console.log(`[cache-reconcile] schemaVersion ${store.schemaVersion} < ${EPISODE_META_SCHEMA_VERSION}, 扫盘重建 entries`)
    const metas = await scanAllEpisodeMetas(cacheRoot())
    console.log(`[cache-reconcile] 扫到 ${metas.length} 条 _meta.json`)
    const newEntries: Record<string, CachedEpisode> = {}
    for (const meta of metas) {
      // 用当前 deriveEpisodeKey 格式算 epKey(这是迁移的关键 —— 永远用最新格式)
      const epKey = deriveEpisodeKey({ epIndex: meta.epIndex, playFlag: meta.playFlag })
      const makeKey = `${meta.siteId}::${meta.videoId}::${epKey}`
      const entry: CachedEpisode = {
        key: epKey,
        siteId: meta.siteId,
        videoId: meta.videoId,
        videoName: meta.videoName,
        epIndex: meta.epIndex,
        epName: meta.epName,
        playFlag: meta.playFlag,
        playUrl: meta.playUrl,
        pic: meta.pic,
        type: meta.type,
        status: meta.status,
        totalBytes: meta.totalBytes ?? 0,
        cachedBytes: meta.totalBytes ?? 0,
        segmentCount: meta.segmentCount,
        downloadedSegments: meta.downloadedSegments,
        startedAt: meta.startedAt,
        updatedAt: meta.updatedAt,
        lastAccessedAt: meta.updatedAt,
        interruptReason: meta.interruptReason ?? null,
        error: meta.error,
      }
      // 启动校准:段文件是 source of truth,修正 _meta.json 卡在 downloading 的假死状态
      const result = await reconcileEntry(entry, () => scanEpisodeForReconcile(entry))
      await persistReconcileResult(entry, result)
      if (result.changed) {
        console.log(`[cache-reconcile] 校准 ${makeKey}: ${entry.status} → ${result.entry.status}`)
      }
      else {
        console.log(`[cache-reconcile] 重建 ${makeKey} status=${meta.status}`)
      }
      newEntries[makeKey] = result.entry
    }
    store.entries = newEntries
    store.schemaVersion = EPISODE_META_SCHEMA_VERSION
    store.updateQuotaWarning()
    return
  }

  // === 快路径:版本对,仅核对目录存在性 ===
  const checkDir = (path: string): Promise<boolean> =>
    new Promise((resolve) => {
      declare.resolveLocalFileSystemURL(
        path,
        () => resolve(true),
        () => resolve(false),
      )
    })

  for (const entry of store.lookupAll()) {
    const dir = episodeDir(entry.videoName, entry.videoId, entry.epIndex, entry.epName)
    const exists = await checkDir(dir)
    if (!exists) {
      // 目录丢失:completed → corrupted(原逻辑保留)
      if (entry.status === 'completed') entry.status = 'corrupted'
      // queued 无目录(没下任何东西,download 未 ensureDir)→ 移除强杀残留
      // 避免强杀后 queued entry 变僵尸(显示"排队中"但永远不动)
      else if (entry.status === 'queued') {
        console.log(`[cache-reconcile] 清理僵尸 queued entry: ${entry.key}`)
        store.remove(entry.siteId, entry.videoId, entry.key)
        continue
      }
      entry.lastAccessedAt = Date.now()
      continue
    }
    // 目录存在:reconcileEntry 校准真实状态(段数 + manifest + 孤儿 downloading)
    const result = await reconcileEntry(entry, () => scanEpisodeForReconcile(entry))
    if (result.changed) {
      await persistReconcileResult(entry, result)
      console.log(`[cache-reconcile] 校准 ${entry.key}: ${entry.status} → ${result.entry.status} (段 ${result.entry.downloadedSegments ?? 0}/${entry.segmentCount ?? '?'})`)
      // 更新 store entry 字段(pinia 响应式,UI 自动刷新)
      entry.status = result.entry.status
      entry.downloadedSegments = result.entry.downloadedSegments
      entry.interruptReason = result.entry.interruptReason
      entry.updatedAt = result.entry.updatedAt
    }
    entry.lastAccessedAt = Date.now()
  }
  store.updateQuotaWarning()
  // #endif
}

const settingStore = useSettingStore();
const { theme } = useTheme();

// 把当前主题色注入 :root CSS 变量
// 主题色变量只设 :root，<page> 通过 CSS 继承自动生效
function syncAccentColor() {
  const hex = settingStore.currentThemeColor.primary
  const m = hex.match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i)
  if (!m) return
  const r = Number.parseInt(m[1], 16)
  const g = Number.parseInt(m[2], 16)
  const b = Number.parseInt(m[3], 16)
  const rgb = `${r}, ${g}, ${b}`

  const root = document.documentElement
  root.style.setProperty('--zy-accent', hex)
  root.style.setProperty('--zy-accent-rgb', rgb)
  root.style.setProperty('--zy-accent-dark', `rgb(${Math.round(r * 0.8)}, ${Math.round(g * 0.8)}, ${Math.round(b * 0.8)})`)
  root.style.setProperty('--zy-accent-darker', `rgb(${Math.round(r * 0.6)}, ${Math.round(g * 0.6)}, ${Math.round(b * 0.6)})`)
  root.style.setProperty('--wot-color-theme', hex)
  root.style.setProperty('--wot-color-theme-rgb', rgb)
}

// 原生 tabBar 背景跟随主题（浅色 #f5f5f5 / 深色 #141414），避免出现"白色横条"
function syncNativeTabBarStyle(isDark = theme.value === 'dark') {
  // #ifdef APP-VUE
  try {
    uni.setTabBarStyle({ backgroundColor: isDark ? '#141414' : '#f5f5f5' });
  } catch {
    // tabBar 尚未就绪时静默忽略，下一次 watch 触发会再尝试
  }
  // #endif
}

// 深色模式同步：
// - <html data-theme> 驱动 App.vue 里 --zy-* 暗色变量（含 page / uni-page-body 覆盖）
// - <html class="wot-theme-dark"> 让所有 wd 组件（含 teleport 到 body 的弹层）匹配 wot-design-uni 暗色样式
function syncThemeMode() {
  const isDark = theme.value === 'dark';
  const root = document.documentElement;
  root.setAttribute('data-theme', isDark ? 'dark' : 'light');
  root.classList.toggle('wot-theme-dark', isDark);
  syncNativeTabBarStyle(isDark);
}

watch(
  () => settingStore.themeColorValue,
  () => {
    syncAccentColor();
    syncNativeTabBarStyle();
  },
  { immediate: true },
);

watch(
  theme,
  () => {
    syncThemeMode();
  },
  { immediate: true },
);

// 标量偏好变更后自动同步（播放器设置、主题、WiFi下载、小说阅读器设置）
const _playerStore = usePlayerStore();
const _novelSetting = useNovelSettingStore();
watch(
  () => [
    _playerStore.defaultPlaybackRate,
    _playerStore.autoPlayNext,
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
);
</script>
<!-- eslint-disable vue-scoped-css/enforce-style-type -->
<style lang="scss">
::-webkit-scrollbar {
  display: none;
}

/* 静态变量：页面背景、文字色等，不会动态变更，放 :root 和 page 都安全 */
:root,
page {
  --zy-bg: #f5f5f5;
  --zy-bg-rgb: 245, 245, 245;
  --zy-bg-card: #ffffff;
  --zy-bg-card-hover: #f0f0f0;
  --zy-text: #1a1a2e;
  --zy-text-secondary: #6b6878;
  --zy-text-dim: #999;
  --zy-border: rgba(0, 0, 0, 0.06);
}

/* 动态主题色变量：只放 :root，JS 通过 inline style 覆盖
   不能放 page —— CSS 规则 page { --zy-accent } 直接命中 <page> 元素，
   会覆盖从 :root 继承来的 JS inline style 值，导致主题切换不生效 */
:root {
  --zy-accent: #10b981;
  --zy-accent-rgb: 16, 185, 129;
  --zy-accent-dark: rgb(13, 148, 103);
  --zy-accent-darker: rgb(10, 111, 77);
  --wot-color-theme: #10b981;
  --wot-color-theme-rgb: 16, 185, 129;
}

/* 深色模式：html[data-theme='dark'] 时覆盖 --zy-* 静态变量。
   page 选择器在 H5 被编译为 uni-page-body、APP 端原生命中，
   静态变量也直接写在 page/uni-page-body 上，需要一并覆盖 */
:root[data-theme='dark'],
:root[data-theme='dark'] page,
:root[data-theme='dark'] uni-page-body {
  --zy-bg: #141414;
  --zy-bg-rgb: 20, 20, 20;
  --zy-bg-card: #1e1e1e;
  --zy-bg-card-hover: #262626;
  --zy-text: #f0f0f2;
  --zy-text-secondary: #9aa0a8;
  --zy-text-dim: #707070;
  --zy-border: rgba(255, 255, 255, 0.08);
}

/* 覆盖 uni.scss 的 page/body 硬编码深色背景与文字（--z-bg: #0d0d12 / --z-text: #f0ece4），
   让页面底色跟随 --zy-bg / --zy-text 随 data-theme 在浅色/深色间切换。
   用 :root[data-theme] 前缀提升优先级，压过 uni.scss 注入到各组件 scoped 样式里的
   uni-page-body[data-v-xxx]（0,1,1）规则 */
:root[data-theme] uni-page-body,
:root[data-theme] page,
:root[data-theme] body {
  background-color: var(--zy-bg);
  color: var(--zy-text);
}

/* ─── 平板/宽屏适配 ───
   rpx 计算已在 pages.config.ts globalStyle 封顶（SHELL_MAX_DEVICE_WIDTH=480，
   与 src/utils/tablet.ts 一致）：控件（按钮/字号/悬浮球）不随屏幕放大；
   内容区放开铺满全宽，列表网格用 auto-fill 自适应列数（见 tablet.ts 顶部说明）。
   仅阅读器等不适合拉宽的沉浸页保持 480 居中限宽。 */
:root {
  --app-shell-max: 480px;
}

/* 限宽元素（小说阅读器全屏容器及其顶/底栏）：居中 480px，像一页书 */
.app-shell-fixed {
  left: 0 !important;
  right: 0 !important;
  max-width: var(--app-shell-max) !important;
  margin-left: auto !important;
  margin-right: auto !important;
  box-sizing: border-box !important;
}

/* 全屏遮罩内的底部弹层限宽居中（遮罩本身保持全屏变暗）——
   铺满形态下 1180px 全宽弹层太宽，保持手机宽度观感 */
.app-shell-dock {
  width: 100%;
  max-width: var(--app-shell-max);
  margin-left: auto;
  margin-right: auto;
}

/* wot 弹层：底部/顶部弹层限宽居中（wd-popup 自带 left/right:0） */
.wd-popup--bottom,
.wd-popup--top {
  max-width: var(--app-shell-max);
  margin-left: auto;
  margin-right: auto;
}
</style>
