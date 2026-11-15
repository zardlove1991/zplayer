// domains.ts —— 同步域描述符：所有可同步 store 的唯一事实源（C14 收编）。
//
// 旧 useSync.ts 的「18 域 × 5 处平行枚举」（exportStores / collectCollectionItems /
// exportScalarTs / recordSyncedScalars / mergeRemoteStores / applyRemoteReplace 各写一遍）
// 全部改由本文件的 SYNC_DOMAINS + 引擎函数驱动。新增同步域 = 在 SYNC_DOMAINS 加一条描述符，
// 六处消费点自动覆盖——adStripEnabled 漏记 recordSyncedScalars 导致的「本地设置被远端
// 静默回滚」活 bug（2026-10 修复）在结构上不可能再发生：标量的 export 与 record 同源生成。
//
// 域分三类：
//   collection   —— 条目数组（key 去重 + ts LWW + 墓碑），13 个
//   string-list  —— 字符串数组（音乐搜索历史，LWW 靠 lastSyncedKeys 的 seen 时间戳），1 个
//   scalars      —— 标量偏好（字段级 LWW，lastSyncedScalars 记 value + ts），4 个
//
// 隐私红线：SYNC_PRIVACY_EXCLUSIONS 是「永不同步的模块」唯一声明表，
// __tests__/privacy-exclusion.test.ts 读取本表对 sync 引擎源码做引用断言。
// 刻意不同步的 store 登记（有理由，勿随手补进 SYNC_DOMAINS）：
// - video-quality（批次 C）：画质是设备无关的流信息，进 sync 只膨胀快照；
// - player.volume（批次 A4）：音量设备相关，见 player store 注释。

import type { SyncSnapshot, SyncStores, MergeStats } from './types'
import {
  mergeCollectionDetailed,
  mergeStringArray,
  mergeMaps,
  mergeTombstones,
  filterCollectionTombstones,
  filterStringTombstones,
} from './merge'
import { useSyncStore } from './store'

// video stores
import { useSiteStore } from '../video/stores/site'
// live stores
import { useLiveFavoriteStore } from '../live/stores/live-favorite'
import { useIptvStore } from '../live/stores/iptv'
import { useFavoriteStore } from '../video/stores/favorite'
import { useHistoryStore, MAX_HISTORY as VIDEO_HISTORY_MAX } from '../video/stores/history'
import { usePlayerStore } from '../video/stores/player'
import { useSettingStore } from '../video/stores/setting'
import { useIntroSkipStore } from '../video/stores/intro-skip'

// novel stores
import { useNovelBookshelfStore } from '../novel/stores/novel-bookshelf'
import { useNovelHistoryStore, MAX_HISTORY as NOVEL_HISTORY_MAX } from '../novel/stores/novel-history'
import { useNovelSourceStore } from '../novel/stores/novel-source'
import { useNovelBookmarkStore } from '../novel/stores/novel-bookmark'
import { useNovelSettingStore } from '../novel/stores/novel-setting'
// 本地导入书不参与同步：全文只存在导入设备上，书架条目同步出去在别的设备打不开
import { LOCAL_NOVEL_SITE } from '../novel/utils/novel-local-import'

// music stores
import { useMusicFavoriteStore } from '../music/stores/music-favorite'
import { useMusicHistoryStore, MAX_HISTORY as MUSIC_HISTORY_MAX } from '../music/stores/music-history'
import { useMusicSearchHistoryStore } from '../music/stores/music-search-history'
import { useMusicPluginStore } from '../music/pluginEngine/pluginStore'
import { useComicSourceStore } from '../comic/stores/comic-source'
import {
  useMusicPlaylistStore,
  MAX_SONGS_PER_PLAYLIST,
  normalizeMusicPlaylist,
  playlistSongKey,
  type MusicPlaylistItem,
  type MusicPlaylistSongMeta,
} from '../music/stores/music-playlist'

// comic stores
import { useComicBookshelfStore } from '../comic/stores/comic-bookshelf'
import { useTorrentSearchStore } from '../torrent-search/stores/torrent-search'
import { useComicHistoryStore, MAX_HISTORY as COMIC_HISTORY_MAX } from '../comic/stores/comic-history'
import { useComicSettingStore } from '../comic/stores/comic-setting'

import type { MusicSong } from '../music/adapters/types'

// ---- 描述符类型 ----

interface CollectionDomainDef<T = any> {
  kind: 'collection'
  /** SyncStores 里的键（快照 store 名） */
  name: string
  /** 快照内列表字段名：stores[name] = { [listField]: items } */
  listField: string
  list: () => T[]
  write: (items: T[]) => void
  key: (item: T) => string
  /** item 的 LWW 时间戳（墓碑推导/过滤同源使用） */
  ts: (item: T) => number
  /** 导出、key 收集与远端条目合并前统一过滤（novel-bookshelf 排除本地导入书） */
  filterItem?: (item: T) => boolean
  /** 远端条目进入合并前归一化（site/novel-source 浅拷贝 + 补 updatedAt 默认值） */
  normalizeRemote?: (item: T) => T
  /** 同 key 深合并（progressMap 并集 / 歌单曲目元数据） */
  mergeItem?: (base: T, mergee: T) => T
  /** 合并后排序比较器（历史类按时间倒序） */
  sort?: (a: T, b: T) => number
  /** 合并后截断（防快照随同步轮次膨胀，撞 Gist 1MB 上限） */
  cap?: number
  /** 导出前副作用（music-playlist normalizeAll） */
  beforeExport?: () => void
  /** 快照里列表之外的伴生字段（site 的 currentSiteId） */
  extraExport?: () => Record<string, any>
  /** 增量合并完成后钩子，参数是远端 section（site currentSiteId 回填） */
  afterMerge?: (remoteSection: any) => void
  /** 全量替换时的列表加工（site 元素浅拷贝 / novel-bookshelf 保留本机导入书） */
  replaceList?: (remoteItems: T[]) => T[]
  /** 全量替换 + 墓碑过滤完成后钩子（site currentSiteId 回填 / music-playlist normalizeAll） */
  afterReplace?: (remoteSection: any) => void
}

interface StringListDomainDef {
  kind: 'string-list'
  name: string
  listField: string
  list: () => string[]
  write: (items: string[]) => void
  /** mergeStringArray 的 maxLen */
  cap: number
}

interface ScalarFieldDef<S = any> {
  name: string
  get: (store: S) => any
  set: (store: S, v: any) => void
  /**
   * 全量恢复（applyRemoteReplace）时的准入守卫；缺省 v != null。
   * 只作用于恢复臂；增量合并臂统一只跳过 null/undefined（与收编前一致）。
   */
  acceptRemote?: (v: any) => boolean
}

interface ScalarDomainDef {
  kind: 'scalars'
  name: string
  store: () => any
  fields: ScalarFieldDef[]
}

type SyncDomainDef = CollectionDomainDef | StringListDomainDef | ScalarDomainDef

// ---- 域内共享工具 ----

const byDesc = (pick: (it: any) => any) => (a: any, b: any) => (pick(b) || 0) - (pick(a) || 0)

/** 合并臂/替换臂共用的 site currentSiteId 回填：优先远程记录，其次第一个启用源，避免悬空导致首页无数据。 */
function restoreSiteCurrentId(remoteCurrentId: string | undefined): void {
  const site = useSiteStore()
  if (!site.currentSiteId || !site.sites.some(s => s.id === site.currentSiteId)) {
    site.currentSiteId =
      (remoteCurrentId && site.sites.some(s => s.id === remoteCurrentId) ? remoteCurrentId : null)
      ?? site.enabledSites[0]?.id
      ?? site.sites[0]?.id
      ?? ''
  }
}

const mergeProgressMap = (field: string) => (base: any, mergee: any) => ({
  ...base,
  [field]: mergeMaps(base[field] || {}, mergee[field] || {}),
})

// ---- 歌单曲目级合并（歌单级 LWW + 曲目 added/order/removed 元数据） ----

function mergePlaylistItem(base: MusicPlaylistItem, mergee: MusicPlaylistItem): MusicPlaylistItem {
  normalizeMusicPlaylist(base)
  normalizeMusicPlaylist(mergee)
  const scalarBase = (mergee.updatedAt || 0) > (base.updatedAt || 0) ? mergee : base
  const songs = new Map<string, MusicSong>()
  const metas = new Map<string, MusicPlaylistSongMeta>()

  for (const pl of [base, mergee]) {
    for (const song of [...pl.songs, ...(pl.deletedSongs || [])]) {
      const key = playlistSongKey(song)
      const sourceMeta = pl.songMeta![key]
      const current = metas.get(key)
      if (!current) {
        metas.set(key, { ...sourceMeta })
        songs.set(key, song)
        continue
      }

      const addedAt = Math.max(current.addedAt || 0, sourceMeta.addedAt || 0)
      const removedAt = Math.max(current.removedAt || 0, sourceMeta.removedAt || 0)
      const orderMeta = (sourceMeta.orderUpdatedAt || 0) >= (current.orderUpdatedAt || 0)
        ? sourceMeta
        : current
      metas.set(key, {
        addedAt,
        order: orderMeta.order,
        orderUpdatedAt: orderMeta.orderUpdatedAt || addedAt,
        removedAt: removedAt >= addedAt ? removedAt : undefined,
      })
      if ((sourceMeta.addedAt || 0) >= (current.addedAt || 0)) songs.set(key, song)
    }
  }

  const activeSongs: MusicSong[] = []
  const deletedSongs: MusicSong[] = []
  for (const [key, song] of songs) {
    const meta = metas.get(key)!
    if (meta.removedAt && meta.removedAt >= meta.addedAt) deletedSongs.push(song)
    else activeSongs.push(song)
  }
  activeSongs.sort((a, b) =>
    metas.get(playlistSongKey(a))!.order - metas.get(playlistSongKey(b))!.order,
  )
  return {
    ...scalarBase,
    songs: activeSongs.slice(0, MAX_SONGS_PER_PLAYLIST),
    deletedSongs,
    songMeta: Object.fromEntries(metas),
  }
}

// ---- 隐私排除表（唯一声明） ----

/**
 * 隐私排除表 —— 永不进入云同步的模块。
 * 新增含敏感数据的模块（凭据/订阅/搜索历史不出本机）时在这里加一行，
 * __tests__/privacy-exclusion.test.ts 据此对 sync 引擎源码做禁止引用断言；
 * 不要再在各模块自己的测试里散落新的 grep（存量 4 份保留作双保险）。
 */
export const SYNC_PRIVACY_EXCLUSIONS: ReadonlyArray<{
  /** 模块标识（仅用于断言报告） */
  module: string
  /** 对 sync 引擎源码的禁止引用模式 */
  pattern: RegExp
  reason: string
}> = [
  { module: 'emby', pattern: /emby/i, reason: '服务器凭据（accessToken/userId）仅存本机 emby store' },
  { module: 'tvbox', pattern: /tvbox/, reason: '订阅列表只存本机' },
  { module: 'torrent-search-history', pattern: /searchHistory/, reason: '磁力搜索历史永不出本机' },
  { module: 'news', pattern: /['"]\.\.\/news|@zplayer\/shared\/news/, reason: '订阅配置永不出本机' },
  { module: 'pan', pattern: /['"]\.\.\/pan|@zplayer\/shared\/pan/, reason: '网盘 Token 永不出本机' },
]

// ---- 18 域描述符（唯一事实源；顺序即收编前各臂的处理顺序） ----

export const SYNC_DOMAINS: SyncDomainDef[] = [
  // ---- video ----
  {
    kind: 'collection',
    name: 'site',
    listField: 'sites',
    list: () => useSiteStore().sites,
    write: items => { useSiteStore().sites = items },
    key: s => s.id,
    ts: s => s.updatedAt || 0,
    normalizeRemote: r => ({ ...r, updatedAt: r.updatedAt || 0 }),
    // emby 站点不同步到其他端：凭据（accessToken/userId）仅存本机 emby store
    //（见 SYNC_PRIVACY_EXCLUSIONS 的 emby 行），mobile/TV 无凭据，收到即死源。
    // 只过滤远端侧（filterItem/replaceList）——本地 list() 不过滤，合并输出保留
    // 本机已配的 emby 站，桌面全量恢复也不会丢。
    filterItem: s => s.type !== 'emby',
    extraExport: () => ({ currentSiteId: useSiteStore().currentSiteId }),
    afterMerge: remoteSection => restoreSiteCurrentId(remoteSection?.currentSiteId),
    replaceList: items => items.filter(s => s.type !== 'emby').map(s => ({ ...s })),
    afterReplace: remoteSection => restoreSiteCurrentId(remoteSection?.currentSiteId),
  },
  {
    kind: 'collection',
    name: 'favorite',
    listField: 'favorites',
    list: () => useFavoriteStore().favorites,
    write: items => { useFavoriteStore().favorites = items },
    key: f => `${f.id}:${f.siteId}`,
    ts: f => f.addedAt || 0,
  },
  {
    kind: 'collection',
    name: 'history',
    listField: 'history',
    list: () => useHistoryStore().history,
    write: items => { useHistoryStore().history = items },
    key: h => `${h.id}:${h.siteId}:${h.playFlag}`,
    ts: h => h.updatedAt || 0,
    mergeItem: mergeProgressMap('episodeProgressMap'),
    sort: byDesc(h => h.updatedAt),
    cap: VIDEO_HISTORY_MAX,
  },
  {
    kind: 'scalars',
    name: 'player',
    store: () => usePlayerStore(),
    fields: [
      { name: 'defaultPlaybackRate', get: (s: any) => s.defaultPlaybackRate, set: (s: any, v) => s.defaultPlaybackRate = v },
      // 刻意不同步：volume 属设备相关（桌面音箱 / 耳机 / 电视音量不同），
      // 跨设备同步会把远端设备的音量静默搬过来（player store 内有同名注释）。
      { name: 'autoPlayNext', get: (s: any) => s.autoPlayNext, set: (s: any, v) => s.autoPlayNext = v },
      { name: 'autoSkipIntroOutro', get: (s: any) => s.autoSkipIntroOutro, set: (s: any, v) => s.autoSkipIntroOutro = v },
      // adStripEnabled: 广告过滤开关 (2026-08-24 加), 用户偏好跨端同步。
      // 曾因漏记 lastSyncedScalars 被远端静默回滚（C14 活 bug，2026-10 修复）——
      // 描述符化后 export/record 同源，不再可能漏。
      { name: 'adStripEnabled', get: (s: any) => s.adStripEnabled, set: (s: any, v) => s.adStripEnabled = v },
      { name: 'skipHeadSeconds', get: (s: any) => s.skipHeadSeconds, set: (s: any, v) => s.skipHeadSeconds = v },
      { name: 'skipEndSeconds', get: (s: any) => s.skipEndSeconds, set: (s: any, v) => s.skipEndSeconds = v },
      // 外挂字幕偏好 + 在线字幕源凭据 (2026-09-12 加, 用户明确要求跨端同步;
      // 凭据存用户自己的 WebDAV/Gist, 不经过任何第三方)
      { name: 'subtitleFontSize', get: (s: any) => s.subtitleFontSize, set: (s: any, v) => s.subtitleFontSize = v },
      { name: 'subtitleDelayMs', get: (s: any) => s.subtitleDelayMs, set: (s: any, v) => s.subtitleDelayMs = v },
      { name: 'subtitlePreferredLangs', get: (s: any) => s.subtitlePreferredLangs, set: (s: any, v) => s.subtitlePreferredLangs = v, acceptRemote: v => Array.isArray(v) },
      { name: 'opensubtitlesApiKey', get: (s: any) => s.opensubtitlesApiKey, set: (s: any, v) => s.opensubtitlesApiKey = v },
      { name: 'assrtToken', get: (s: any) => s.assrtToken, set: (s: any, v) => s.assrtToken = v },
      // ---- 漏网补登记（2026-10-16 配置类同步审计）----
      { name: 'quickSkipSeconds', get: (s: any) => s.quickSkipSeconds, set: (s: any, v) => s.quickSkipSeconds = v },
      { name: 'adStripGenericEnabled', get: (s: any) => s.adStripGenericEnabled, set: (s: any, v) => s.adStripGenericEnabled = v },
      { name: 'danmakuEnabled', get: (s: any) => s.danmakuEnabled, set: (s: any, v) => s.danmakuEnabled = v },
      // danmakuApi 是公共端点地址（fc.lyz05.cn 等），danmakuUserId 是弹幕昵称——配置类非私密凭据
      { name: 'danmakuApi', get: (s: any) => s.danmakuApi, set: (s: any, v) => s.danmakuApi = v },
      { name: 'danmakuUserId', get: (s: any) => s.danmakuUserId, set: (s: any, v) => s.danmakuUserId = v },
      // 弹幕治理（批次 B）：屏蔽规则是用户配置（存用户自己的 WebDAV，与字幕源凭据同姿态）
      { name: 'danmakuShieldRules', get: (s: any) => s.danmakuShieldRules, set: (s: any, v) => s.danmakuShieldRules = v, acceptRemote: v => Array.isArray(v) },
      { name: 'danmakuMergeEnabled', get: (s: any) => s.danmakuMergeEnabled, set: (s: any, v) => s.danmakuMergeEnabled = v },
      { name: 'danmakuMergeWindowSeconds', get: (s: any) => s.danmakuMergeWindowSeconds, set: (s: any, v) => s.danmakuMergeWindowSeconds = v, acceptRemote: v => typeof v === 'number' && v > 0 },
      // 一键去水印：按站点的框选区域（siteId → WatermarkRegion[]），跨端一致体验
      { name: 'watermarkRegionsBySite', get: (s: any) => s.watermarkRegionsBySite, set: (s: any, v) => s.watermarkRegionsBySite = v, acceptRemote: v => !!v && typeof v === 'object' },
      // 去水印处理方式（全局偏好）：擦除/模糊
      { name: 'watermarkPatchMode', get: (s: any) => s.watermarkPatchMode, set: (s: any, v) => s.watermarkPatchMode = v, acceptRemote: v => v === 'inpaint' || v === 'blur' },
      // 识图 Vision key：跟随 opensubtitles/assrt 凭据先例（用户自有 WebDAV，不经过第三方）
      { name: 'identifyVisionApiKey', get: (s: any) => s.identifyVisionApiKey, set: (s: any, v) => s.identifyVisionApiKey = v },
    ],
  },
  {
    kind: 'scalars',
    name: 'setting',
    store: () => useSettingStore(),
    fields: [
      // setting 只同步偏好，不同步 webdavConfig（设备连接信息）和 wallpaper（设备特定）
      { name: 'themeColorValue', get: (s: any) => s.themeColorValue, set: (s: any, v) => s.themeColorValue = v, acceptRemote: v => !!v },
      { name: 'wifiOnlyDownload', get: (s: any) => s.wifiOnlyDownload, set: (s: any, v) => s.wifiOnlyDownload = v },
      { name: 'preferCache', get: (s: any) => s.preferCache, set: (s: any, v) => s.preferCache = v },
      { name: 'tmdbApiKey', get: (s: any) => s.tmdbApiKey, set: (s: any, v) => s.tmdbApiKey = v },
      // ---- 漏网补登记（2026-10-16）：wallpaper*/webdav/github/syncBackend/aggregatePlugin
      // 维持排除（设备特定 / 同步引导配置，既有注释红线）；下面是纯偏好 ----
      { name: 'themeMode', get: (s: any) => s.themeMode, set: (s: any, v) => s.themeMode = v, acceptRemote: v => !!v },
      { name: 'petEnabled', get: (s: any) => s.petEnabled, set: (s: any, v) => s.petEnabled = v },
      // 变异验证占位删除标记
      { name: 'autoCheckUpdates', get: (s: any) => s.autoCheckUpdates, set: (s: any, v) => s.autoCheckUpdates = v },
    ],
  },
  // ---- live ----
  // 频道收藏（批次 F）：URL 主键 + name/group/iptvSourceId 回退匹配（重 sync URL 轮换
  // 后收藏标记不丢）。最近观看刻意不进 sync——「最近在哪台设备看的」跨设备无意义
  //（stores/live-favorite.ts 有同名注释）。
  {
    kind: 'collection',
    name: 'live-favorite',
    listField: 'favorites',
    list: () => useLiveFavoriteStore().favorites,
    write: items => { useLiveFavoriteStore().favorites = items },
    key: f => f.url,
    ts: f => f.addedAt || 0,
    cap: 500,
  },
  {
    // 直播源清单（IPTV/m3u/TXT）：URL+EPG 配置无凭据（与历史 playUrls 同级），跨壳跟随。
    // currentSourceId 随域恢复（对齐 site 域的 currentSiteId 模式）。
    kind: 'collection',
    name: 'iptv',
    listField: 'sources',
    list: () => useIptvStore().sources,
    write: items => { useIptvStore().sources = items },
    key: s => s.id,
    ts: s => s.lastSyncAt || 0,
    extraExport: () => ({ currentSourceId: useIptvStore().currentSourceId }),
    afterMerge: remoteSection => { if (remoteSection?.currentSourceId) useIptvStore().currentSourceId = remoteSection.currentSourceId },
    replaceList: items => items.map(s => ({ ...s })),
    afterReplace: remoteSection => { if (remoteSection?.currentSourceId) useIptvStore().currentSourceId = remoteSection.currentSourceId },
  },
  // ---- novel ----
  {
    kind: 'collection',
    name: 'novel-bookshelf',
    listField: 'books',
    list: () => useNovelBookshelfStore().books,
    write: items => { useNovelBookshelfStore().books = items },
    key: b => b.id,
    ts: b => b.addedAt || 0,
    filterItem: b => b.site !== LOCAL_NOVEL_SITE,
    replaceList: remoteItems => [
      ...remoteItems.filter(b => b.site !== LOCAL_NOVEL_SITE),
      // 全量恢复不覆盖本设备的本地导入书（全文只在本机，丢了就真没了）
      ...useNovelBookshelfStore().books.filter(b => b.site === LOCAL_NOVEL_SITE),
    ],
  },
  {
    kind: 'collection',
    name: 'novel-history',
    listField: 'history',
    list: () => useNovelHistoryStore().history,
    write: items => { useNovelHistoryStore().history = items },
    key: h => h.id,
    ts: h => h.updatedAt || 0,
    mergeItem: mergeProgressMap('chapterProgressMap'),
    sort: byDesc(h => h.updatedAt),
    cap: NOVEL_HISTORY_MAX,
  },
  {
    kind: 'collection',
    name: 'novel-source',
    listField: 'customRules',
    list: () => useNovelSourceStore().customRules,
    write: items => { useNovelSourceStore().customRules = items },
    key: r => r.origin,
    ts: r => r.updatedAt || 0,
    normalizeRemote: r => ({ ...r, updatedAt: r.updatedAt || 0 }),
  },
  {
    kind: 'collection',
    name: 'novel-bookmark',
    listField: 'bookmarks',
    list: () => useNovelBookmarkStore().bookmarks,
    write: items => { useNovelBookmarkStore().bookmarks = items },
    key: b => `${b.site}:${b.bookId}:${b.chapterId}:${b.paragraphIndex}`,
    ts: b => b.createdAt || 0,
  },
  {
    kind: 'scalars',
    name: 'novel-setting',
    store: () => useNovelSettingStore(),
    fields: [
      { name: 'fontSize', get: (s: any) => s.fontSize, set: (s: any, v) => s.fontSize = v, acceptRemote: v => !!v },
      { name: 'lineHeight', get: (s: any) => s.lineHeight, set: (s: any, v) => s.lineHeight = v, acceptRemote: v => !!v },
      { name: 'readerTheme', get: (s: any) => s.readerTheme, set: (s: any, v) => s.readerTheme = v, acceptRemote: v => !!v },
      { name: 'turnPageType', get: (s: any) => s.turnPageType, set: (s: any, v) => s.turnPageType = v, acceptRemote: v => !!v },
      { name: 'autoLoadNext', get: (s: any) => s.autoLoadNext, set: (s: any, v) => s.autoLoadNext = v },
      // ---- 漏网补登记（2026-10-16）：ttsVoiceId（引擎本地音色 id）与 lastSearchKeyword
      // （运行态）不同步；音色名是可移植的引擎枚举，跨端一致 ----
      { name: 'charSet', get: (s: any) => s.charSet, set: (s: any, v) => s.charSet = v, acceptRemote: v => !!v },
      { name: 'ttsRate', get: (s: any) => s.ttsRate, set: (s: any, v) => s.ttsRate = v, acceptRemote: v => typeof v === 'number' && v > 0 },
      { name: 'ttsEngine', get: (s: any) => s.ttsEngine, set: (s: any, v) => s.ttsEngine = v, acceptRemote: v => !!v },
      { name: 'ttsMultiVoice', get: (s: any) => s.ttsMultiVoice, set: (s: any, v) => s.ttsMultiVoice = v },
      { name: 'ttsVoiceMale', get: (s: any) => s.ttsVoiceMale, set: (s: any, v) => s.ttsVoiceMale = v, acceptRemote: v => !!v },
      { name: 'ttsVoiceFemale', get: (s: any) => s.ttsVoiceFemale, set: (s: any, v) => s.ttsVoiceFemale = v, acceptRemote: v => !!v },
      { name: 'ttsVoiceChild', get: (s: any) => s.ttsVoiceChild, set: (s: any, v) => s.ttsVoiceChild = v, acceptRemote: v => !!v },
      { name: 'ttsSpeakerOverrides', get: (s: any) => s.ttsSpeakerOverrides, set: (s: any, v) => s.ttsSpeakerOverrides = v, acceptRemote: v => !!v && typeof v === 'object' },
    ],
  },
  // ---- music ----
  {
    kind: 'collection',
    name: 'music-favorite',
    listField: 'favorites',
    list: () => useMusicFavoriteStore().favorites,
    write: items => { useMusicFavoriteStore().favorites = items },
    key: f => `${f.id}:${f.source}`,
    ts: f => f.addedAt || 0,
  },
  {
    kind: 'collection',
    name: 'music-history',
    listField: 'history',
    list: () => useMusicHistoryStore().history,
    write: items => { useMusicHistoryStore().history = items },
    key: h => `${h.id}:${h.source}`,
    ts: h => h.playedAt || 0,
    sort: byDesc(h => h.playedAt),
    cap: MUSIC_HISTORY_MAX,
  },
  {
    kind: 'collection',
    name: 'music-playlist',
    listField: 'playlists',
    list: () => useMusicPlaylistStore().playlists,
    write: items => { useMusicPlaylistStore().playlists = items },
    key: p => p.id,
    ts: p => p.updatedAt || p.createdAt || 0,
    mergeItem: mergePlaylistItem,
    beforeExport: () => useMusicPlaylistStore().normalizeAll(),
    afterReplace: () => useMusicPlaylistStore().normalizeAll(),
  },
  {
    kind: 'string-list',
    name: 'music-search-history',
    listField: 'history',
    list: () => useMusicSearchHistoryStore().history,
    write: items => { useMusicSearchHistoryStore().history = items },
    cap: 10,
  },
  // ---- 内置适配器启用键（私有聚合插件 musicBuiltins/comicBuiltins 写入的用户配置，
  // ---- 跨壳跟随：Tauri 等新壳无插件时经同步拿到启用集，音乐/漫画内置源即刻可用。
  // ---- 只同步启用键数组（用户配置），不同步插件本体（私有仓库 URL 不出本机）。
  {
    kind: 'string-list',
    name: 'music-builtin-keys',
    listField: 'enabledBuiltinKeys',
    list: () => useMusicPluginStore().enabledBuiltinKeys,
    write: items => { useMusicPluginStore().enabledBuiltinKeys = items },
    cap: 20,
  },
  {
    kind: 'string-list',
    name: 'comic-builtin-keys',
    listField: 'enabledBuiltinKeys',
    list: () => useComicSourceStore().enabledBuiltinKeys,
    write: items => { useComicSourceStore().enabledBuiltinKeys = items },
    cap: 20,
  },
  // ---- comic ----
  {
    kind: 'collection',
    name: 'comic-bookshelf',
    listField: 'books',
    list: () => useComicBookshelfStore().books,
    write: items => { useComicBookshelfStore().books = items },
    key: b => b.id,
    ts: b => b.addedAt || 0,
  },
  {
    kind: 'collection',
    name: 'comic-history',
    listField: 'history',
    list: () => useComicHistoryStore().history,
    write: items => { useComicHistoryStore().history = items },
    key: h => h.id,
    ts: h => h.updatedAt || 0,
    mergeItem: mergeProgressMap('chapterProgressMap'),
    sort: byDesc(h => h.updatedAt),
    cap: COMIC_HISTORY_MAX,
  },
  {
    kind: 'scalars',
    name: 'comic-setting',
    store: () => useComicSettingStore(),
    fields: [
      { name: 'readerBackground', get: (s: any) => s.readerBackground, set: (s: any, v) => s.readerBackground = v, acceptRemote: v => !!v },
      { name: 'readingMode', get: (s: any) => s.readingMode, set: (s: any, v) => s.readingMode = v, acceptRemote: v => !!v },
      { name: 'lastSearchKeyword', get: (s: any) => s.lastSearchKeyword, set: (s: any, v) => s.lastSearchKeyword = v },
    ],
  },
  // ---- video（跨模块通用） ----
  {
    kind: 'collection',
    name: 'intro-skip',
    listField: 'items',
    list: () => useIntroSkipStore().items,
    write: items => { useIntroSkipStore().items = items },
    key: s => s.id,
    ts: s => s.updatedAt || 0,
  },
  // ---- 磁力网页源（纸鸢磁力规则引擎的源配置）。只同步 sources 不含 searchHistory——
  // ---- 历史仍在 SYNC_PRIVACY exclusions（module 'torrent-search-history'）。
  // ---- 凭据面：torznab apiKey 是用户自己的 Jackett/Prowlarr 凭据，存用户自己的 WebDAV/Gist
  // ----（与 player 标量域同步 opensubtitlesApiKey 同先例），不经过任何第三方。
  {
    kind: 'collection',
    name: 'torrent-search',
    listField: 'sources',
    list: () => useTorrentSearchStore().sources,
    write: items => { useTorrentSearchStore().sources = items },
    key: s => s.id,
    ts: s => s.updatedAt || 0,
    normalizeRemote: r => ({ ...r, updatedAt: r.updatedAt || 0 }),
  },
]

// ---- 标量 LWW 记录（export 与 record 同源，漏记在结构上不可能） ----

export function scalarTsFor(store: string, field: string, current: any): number {
  const prev = useSyncStore().lastSyncedScalars[store]?.[field]
  if (!prev) return 0
  if (prev.value !== current) return Date.now()
  return prev.ts || 0
}

function setScalarRecord(store: string, field: string, value: any, ts: number): void {
  const syncStore = useSyncStore()
  syncStore.lastSyncedScalars = {
    ...syncStore.lastSyncedScalars,
    [store]: {
      ...(syncStore.lastSyncedScalars[store] || {}),
      [field]: { value, ts },
    },
  }
}

// ---- 引擎：六处消费点全部由 SYNC_DOMAINS 驱动 ----

/** 快照导出：从各 store 读取状态 → SyncStores。 */
export function exportStoresFromDomains(): SyncStores {
  const out: Record<string, any> = {}
  for (const def of SYNC_DOMAINS) {
    if (def.kind === 'collection') {
      def.beforeExport?.()
      const items = def.list()
      out[def.name] = {
        [def.listField]: def.filterItem ? items.filter(def.filterItem) : items,
        ...def.extraExport?.(),
      }
    } else if (def.kind === 'string-list') {
      out[def.name] = { [def.listField]: def.list() }
    } else {
      const store = def.store()
      out[def.name] = Object.fromEntries(def.fields.map(f => [f.name, f.get(store)]))
    }
  }
  return out as SyncStores
}

/** 汇总当前各集合的 key → 时间戳，供墓碑推导和同步状态记录。 */
export function collectCollectionItemsFromDomains(): Record<string, Record<string, number>> {
  const syncStore = useSyncStore()
  const out: Record<string, Record<string, number>> = {}
  const put = (store: string, key: string, ts: number) => {
    out[store] = out[store] || {}
    out[store][key] = Math.max(out[store][key] || 0, ts)
  }

  for (const def of SYNC_DOMAINS) {
    if (def.kind === 'collection') {
      const items = def.filterItem ? def.list().filter(def.filterItem) : def.list()
      for (const it of items) put(def.name, def.key(it), def.ts(it))
    } else if (def.kind === 'string-list') {
      // 搜索历史是字符串数组：用「上次见到的时间」做 LWW，删除后重新出现视为新添加。
      const seen = { ...(syncStore.lastSyncedKeys[def.name] || {}) }
      const tombstones = syncStore.tombstones[def.name] || {}
      for (const kw of def.list()) {
        let ts = seen[kw]
        if (ts == null) ts = Date.now()
        if (tombstones[kw] != null) ts = Date.now()
        put(def.name, kw, ts)
      }
    }
    // scalars 无条目 key
  }
  return out
}

/** 推送快照里的标量时间戳表。 */
export function exportScalarTsFromDomains(): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {}
  for (const def of SYNC_DOMAINS) {
    if (def.kind !== 'scalars') continue
    const store = def.store()
    out[def.name] = {}
    for (const f of def.fields) {
      out[def.name][f.name] = scalarTsFor(def.name, f.name, f.get(store))
    }
  }
  return out
}

/** 成功同步/上传后记录当前标量状态，作为下一次字段级 LWW 的基准。 */
export function recordSyncedScalarsFromDomains(): void {
  const records: Record<string, Record<string, { value: any; ts: number }>> = {}
  for (const def of SYNC_DOMAINS) {
    if (def.kind !== 'scalars') continue
    const store = def.store()
    records[def.name] = {}
    for (const f of def.fields) {
      const value = f.get(store)
      records[def.name][f.name] = { value, ts: scalarTsFor(def.name, f.name, value) }
    }
  }
  useSyncStore().lastSyncedScalars = records
}

/** 快照合并：把远程 SyncStores merge 到本地 store（增量、LWW + 墓碑）。 */
export function mergeRemoteFromDomains(
  remote: SyncStores,
  legacyExportedAt: number,
  remoteDeleted?: Record<string, Record<string, number>>,
  remoteScalarTs?: Record<string, Record<string, number>>,
): MergeStats {
  const stats: MergeStats = { added: 0, updated: 0, unchanged: 0 }
  const syncStore = useSyncStore()
  const remoteTsFor = (store: string, field: string): number =>
    remoteScalarTs?.[store]?.[field] ?? legacyExportedAt

  for (const def of SYNC_DOMAINS) {
    const remoteSection: any = (remote as any)[def.name]
    if (!remoteSection) continue

    if (def.kind === 'collection') {
      const remoteItems: any[] = remoteSection[def.listField] || []
      const filtered = def.filterItem ? remoteItems.filter(def.filterItem) : remoteItems
      const outcome = mergeCollectionDetailed(def.list(), filtered, {
        key: def.key,
        timestamp: def.ts,
        mergeMaps: def.mergeItem,
        normalizeRemote: def.normalizeRemote,
      })
      const tombstones = mergeTombstones(syncStore.tombstones[def.name], remoteDeleted?.[def.name])
      let items = filterCollectionTombstones(outcome.items, tombstones, def.key, def.ts)
      if (def.sort) items = items.sort(def.sort)
      if (def.cap) items = items.slice(0, def.cap)
      def.write(items)
      syncStore.tombstones[def.name] = tombstones
      // added/updated 在墓碑过滤前统计（收编前 site/novel-source 手写臂的口径，全域统一）
      stats.added += outcome.added
      stats.updated += outcome.updated
      def.afterMerge?.(remoteSection)
    } else if (def.kind === 'string-list') {
      const before = def.list().length
      let items = mergeStringArray(def.list(), remoteSection[def.listField] || [], def.cap)
      const tombstones = mergeTombstones(syncStore.tombstones[def.name], remoteDeleted?.[def.name])
      const seen = { ...(syncStore.lastSyncedKeys[def.name] || {}) }
      for (const kw of items) {
        if (seen[kw] == null) seen[kw] = Date.now()
      }
      items = filterStringTombstones(items, tombstones, seen)
      def.write(items)
      syncStore.tombstones[def.name] = tombstones
      stats.added += Math.max(0, items.length - before)
    } else {
      // 标量偏好：字段级 LWW
      const store = def.store()
      for (const f of def.fields) {
        const value = remoteSection[f.name]
        if (value == null) continue
        const localTs = scalarTsFor(def.name, f.name, f.get(store))
        const rTs = remoteTsFor(def.name, f.name)
        if (rTs > localTs) {
          f.set(store, value)
          setScalarRecord(def.name, f.name, value, rTs)
        } else {
          setScalarRecord(def.name, f.name, f.get(store), localTs)
        }
      }
    }
  }
  return stats
}

/** 「仅下载」：远程为权威，整组替换本地集合 + 标量，再按远程墓碑过滤。 */
export function applyRemoteReplaceFromDomains(remote: SyncSnapshot): void {
  const syncStore = useSyncStore()

  // 阶段 1：集合域全量替换（远程缺该 store 视为空）+ 标量域守卫替换（缺字段跳过）
  for (const def of SYNC_DOMAINS) {
    const remoteSection: any = (remote.stores as any)[def.name]
    if (def.kind === 'collection') {
      const rawItems: any[] = remoteSection?.[def.listField] || []
      const prepared = def.replaceList ? def.replaceList(rawItems) : rawItems
      def.write(prepared)
    } else if (def.kind === 'string-list') {
      def.write([...(remoteSection?.[def.listField] || [])])
    } else {
      const store = def.store()
      for (const f of def.fields) {
        const v = remoteSection?.[f.name]
        if (v == null) continue
        if (f.acceptRemote && !f.acceptRemote(v)) continue
        f.set(store, v)
      }
    }
  }

  // 阶段 2：恢复场景以远程为权威——只用远程墓碑过滤，清掉本地墓碑状态
  syncStore.tombstones = JSON.parse(JSON.stringify(remote.deleted || {}))

  // 阶段 3：各集合域按远程墓碑过滤 + 完成后钩子
  for (const def of SYNC_DOMAINS) {
    const remoteSection: any = (remote.stores as any)[def.name]
    if (def.kind === 'collection') {
      const tombstones = syncStore.tombstones[def.name]
      if (tombstones) {
        def.write(filterCollectionTombstones(def.list(), tombstones, def.key, def.ts))
      }
    } else if (def.kind === 'string-list') {
      const tombstones = syncStore.tombstones[def.name]
      if (tombstones) {
        const seen = { ...(syncStore.lastSyncedKeys[def.name] || {}) }
        for (const kw of def.list()) {
          if (seen[kw] == null) seen[kw] = Date.now()
        }
        def.write(filterStringTombstones(def.list(), tombstones, seen))
      }
    } else {
      continue
    }
    if (def.kind === 'collection') def.afterReplace?.(remoteSection)
  }
}
