// useSync —— 数据同步编排层。
// 编排流程：pull（下载远程快照）→ merge（合并到本地 store）→ push（上传合并后的快照）。
// 各端注入自己的 SyncTransport（mobile: uni.request, desktop: fetch），shared 不依赖具体实现。
//
// v2 快照新增字段：
//   deleted  —— 各 store 的删除墓碑（key → deletedAt），让"清空/删除"能跨端传播，
//               而不是被远程旧快照复活。
//   scalarTs —— 各标量偏好自己的更新时间，做字段级 LWW，避免旧远程值覆盖新本地修改。

import { computed } from 'vue'

// video stores
import { useSiteStore } from '../video/stores/site'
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
import { useComicHistoryStore, MAX_HISTORY as COMIC_HISTORY_MAX } from '../comic/stores/comic-history'
import { useComicSettingStore } from '../comic/stores/comic-setting'

import { isWebDAVConfigured, type WebDAVConfig } from '../core/webdav'
import { isGitHubConfigured, type GitHubConfig } from '../core/github'
import { tryGetStorageSync, trySetStorageSync } from '../core'
import type { SyncTransport, SyncBackendConfig } from './transport'
import { SYNC_FILENAME, isStorageQuotaExceededError, isRateLimitExceededError } from './transport'
import { useSyncStore } from './store'
import { encryptSnapshotGzip, decryptRemoteContent, utf8Encode, utf8ByteLength } from './crypto'
import {
  mergeCollection,
  mergeStringArray,
  mergeMaps,
  mergeTombstones,
  filterCollectionTombstones,
  filterStringTombstones,
} from './merge'
import type { SyncSnapshot, SyncStores, MergeStats, SyncResult } from './types'
import type { MusicSong } from '../music/adapters/types'

const SCHEMA_VERSION = 2
const LEGACY_SCHEMA_VERSION = 1

/**
 * 同步字符串哈希（FNV-1a 双种子拼 64 位 hex）。
 * 用于「快照没变化就跳过 push」：只要求确定性 + 低碰撞，不要求密码学强度——
 * 哈希相同才跳过（语义相同），哈希不同照常上传，最坏情况只是多传一次，不会丢数据。
 * 同步实现、零依赖：SubtleCrypto 在部分 Android WebView 非安全上下文不可用，不能用。
 */
function hashString(input: string): string {
  const bytes = utf8Encode(input)
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < bytes.length; i++) {
    h1 = (h1 ^ bytes[i]) >>> 0
    h1 = Math.imul(h1, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ bytes[i], 0x85ebca6b) >>> 0
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')
}

function isSupportedVersion(v: number | undefined): boolean {
  return v === SCHEMA_VERSION || v === LEGACY_SCHEMA_VERSION
}

// ---- Device ID（经 PlatformStorage 持久化，跨会话稳定）----
// 不能直接调 localStorage：APP 逻辑层无此全局，ReferenceError 被下方 catch 吞掉后
// 每次调用都生成新 id，WebDAV 同步的设备身份跨会话漂移（2026-09-09 修复）。
function getDeviceId(): string {
  const KEY = 'zplayer-device-id'
  let id = ''
  try {
    id = tryGetStorageSync<string>(KEY) || ''
    if (!id) {
      id = `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
      trySetStorageSync(KEY, id)
    }
  } catch {
    id = `dev-${Date.now().toString(36)}`
  }
  return id
}

// ---- 集合 key / 时间戳约定（用于 LWW + 墓碑）----
const ITEM_KEYS: Record<string, (item: any) => string> = {
  favorite: f => `${f.id}:${f.siteId}`,
  history: h => `${h.id}:${h.siteId}:${h.playFlag}`,
  'novel-bookshelf': b => b.id,
  'novel-history': h => h.id,
  'novel-source': r => r.origin,
  'novel-bookmark': b => `${b.site}:${b.bookId}:${b.chapterId}:${b.paragraphIndex}`,
  'music-favorite': f => `${f.id}:${f.source}`,
  'music-history': h => `${h.id}:${h.source}`,
  'music-playlist': p => p.id,
  'comic-bookshelf': b => b.id,
  'comic-history': h => h.id,
  'intro-skip': s => s.id,
}

const ITEM_TS: Record<string, (item: any) => number> = {
  favorite: f => f.addedAt || 0,
  history: h => h.updatedAt || 0,
  'novel-bookshelf': b => b.addedAt || 0,
  'novel-history': h => h.updatedAt || 0,
  'novel-source': r => r.updatedAt || 0,
  'novel-bookmark': b => b.createdAt || 0,
  'music-favorite': f => f.addedAt || 0,
  'music-history': h => h.playedAt || 0,
  'music-playlist': p => p.updatedAt || p.createdAt || 0,
  'comic-bookshelf': b => b.addedAt || 0,
  'comic-history': h => h.updatedAt || 0,
  'intro-skip': s => s.updatedAt || 0,
}

const SITE_KEY = (s: any) => s.id
const SITE_TS = (s: any) => s.updatedAt || 0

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

/** 汇总当前各集合的 key → 时间戳，供墓碑推导和同步状态记录。 */
function collectCollectionItems(): Record<string, Record<string, number>> {
  const syncStore = useSyncStore()
  const site = useSiteStore()
  const favorite = useFavoriteStore()
  const history = useHistoryStore()
  const shelf = useNovelBookshelfStore()
  const novelHistory = useNovelHistoryStore()
  const novelSource = useNovelSourceStore()
  const bookmark = useNovelBookmarkStore()
  const musicFavorite = useMusicFavoriteStore()
  const musicHistory = useMusicHistoryStore()
  const musicPlaylist = useMusicPlaylistStore()
  const search = useMusicSearchHistoryStore()
  const comicShelf = useComicBookshelfStore()
  const comicHistory = useComicHistoryStore()
  const introSkip = useIntroSkipStore()

  const out: Record<string, Record<string, number>> = {}
  const put = (store: string, key: string, ts: number) => {
    out[store] = out[store] || {}
    out[store][key] = Math.max(out[store][key] || 0, ts)
  }

  for (const s of site.sites) put('site', SITE_KEY(s), SITE_TS(s))
  for (const f of favorite.favorites) put('favorite', ITEM_KEYS.favorite(f), ITEM_TS.favorite(f))
  for (const h of history.history) put('history', ITEM_KEYS.history(h), ITEM_TS.history(h))
  for (const b of shelf.books.filter(b => b.site !== LOCAL_NOVEL_SITE)) put('novel-bookshelf', ITEM_KEYS['novel-bookshelf'](b), ITEM_TS['novel-bookshelf'](b))
  for (const h of novelHistory.history) put('novel-history', ITEM_KEYS['novel-history'](h), ITEM_TS['novel-history'](h))
  for (const r of novelSource.customRules) put('novel-source', ITEM_KEYS['novel-source'](r), ITEM_TS['novel-source'](r))
  for (const b of bookmark.bookmarks) put('novel-bookmark', ITEM_KEYS['novel-bookmark'](b), ITEM_TS['novel-bookmark'](b))
  for (const f of musicFavorite.favorites) put('music-favorite', ITEM_KEYS['music-favorite'](f), ITEM_TS['music-favorite'](f))
  for (const h of musicHistory.history) put('music-history', ITEM_KEYS['music-history'](h), ITEM_TS['music-history'](h))
  for (const p of musicPlaylist.playlists) put('music-playlist', ITEM_KEYS['music-playlist'](p), ITEM_TS['music-playlist'](p))
  for (const b of comicShelf.books) put('comic-bookshelf', ITEM_KEYS['comic-bookshelf'](b), ITEM_TS['comic-bookshelf'](b))
  for (const h of comicHistory.history) put('comic-history', ITEM_KEYS['comic-history'](h), ITEM_TS['comic-history'](h))
  for (const s of introSkip.items) put('intro-skip', ITEM_KEYS['intro-skip'](s), ITEM_TS['intro-skip'](s))

  // 搜索历史是字符串数组：用"上次见到的时间"做 LWW，删除后重新出现视为新添加。
  const seen = { ...(syncStore.lastSyncedKeys['music-search-history'] || {}) }
  const searchTombstones = syncStore.tombstones['music-search-history'] || {}
  out['music-search-history'] = out['music-search-history'] || {}
  for (const kw of search.history) {
    let ts = seen[kw]
    if (ts == null) ts = Date.now()
    if (searchTombstones[kw] != null) ts = Date.now()
    out['music-search-history'][kw] = Math.max(out['music-search-history'][kw] || 0, ts)
  }
  return out
}

// ---- 快照导出：从各 store 读取状态 → SyncStores ----
function exportStores(): SyncStores {
  const site = useSiteStore()
  const favorite = useFavoriteStore()
  const history = useHistoryStore()
  const player = usePlayerStore()
  const setting = useSettingStore()
  const novelBookshelf = useNovelBookshelfStore()
  const novelHistory = useNovelHistoryStore()
  const novelSource = useNovelSourceStore()
  const novelBookmark = useNovelBookmarkStore()
  const novelSetting = useNovelSettingStore()
  const musicFavorite = useMusicFavoriteStore()
  const musicHistory = useMusicHistoryStore()
  const musicPlaylist = useMusicPlaylistStore()
  const musicSearchHistory = useMusicSearchHistoryStore()
  const comicBookshelf = useComicBookshelfStore()
  const comicHistory = useComicHistoryStore()
  const comicSetting = useComicSettingStore()
  const introSkip = useIntroSkipStore()
  musicPlaylist.normalizeAll()

  return {
    site: { sites: site.sites, currentSiteId: site.currentSiteId },
    favorite: { favorites: favorite.favorites },
    history: { history: history.history },
    player: {
      defaultPlaybackRate: player.defaultPlaybackRate,
      autoPlayNext: player.autoPlayNext,
      autoSkipIntroOutro: player.autoSkipIntroOutro,
      // adStripEnabled: 广告过滤开关 (2026-08-24 加), 用户偏好跨端同步
      adStripEnabled: player.adStripEnabled,
      skipHeadSeconds: player.skipHeadSeconds,
      skipEndSeconds: player.skipEndSeconds,
      // 外挂字幕偏好 + 在线字幕源凭据 (2026-09-12 加, 用户明确要求跨端同步;
      // 凭据存用户自己的 WebDAV/Gist, 不经过任何第三方)
      subtitleFontSize: player.subtitleFontSize,
      subtitleDelayMs: player.subtitleDelayMs,
      subtitlePreferredLangs: player.subtitlePreferredLangs,
      opensubtitlesApiKey: player.opensubtitlesApiKey,
      assrtToken: player.assrtToken,
    },
    // setting 只同步偏好，不同步 webdavConfig（设备连接信息）和 wallpaper（设备特定）
    setting: {
      themeColorValue: setting.themeColorValue,
      wifiOnlyDownload: setting.wifiOnlyDownload,
      preferCache: setting.preferCache,
      tmdbApiKey: setting.tmdbApiKey,
    },
    'novel-bookshelf': { books: novelBookshelf.books.filter(b => b.site !== LOCAL_NOVEL_SITE) },
    'novel-history': { history: novelHistory.history },
    'novel-source': { customRules: novelSource.customRules },
    'novel-bookmark': { bookmarks: novelBookmark.bookmarks },
    'novel-setting': {
      fontSize: novelSetting.fontSize,
      lineHeight: novelSetting.lineHeight,
      readerTheme: novelSetting.readerTheme,
      turnPageType: novelSetting.turnPageType,
      autoLoadNext: novelSetting.autoLoadNext,
    },
    'music-favorite': { favorites: musicFavorite.favorites },
    'music-history': { history: musicHistory.history },
    'music-playlist': { playlists: musicPlaylist.playlists },
    'music-search-history': { history: musicSearchHistory.history },
    'comic-bookshelf': { books: comicBookshelf.books },
    'comic-history': { history: comicHistory.history },
    'comic-setting': {
      readerBackground: comicSetting.readerBackground,
      lastSearchKeyword: comicSetting.lastSearchKeyword,
    },
    'intro-skip': { items: introSkip.items },
  }
}

// ---- 标量字段 LWW：每个字段记录 value + 最后更新时间 ----
function scalarTsFor(store: string, field: string, current: any): number {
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

function exportScalarTs(): Record<string, Record<string, number>> {
  const cs = useComicSettingStore()
  const player = usePlayerStore()
  const setting = useSettingStore()
  const ns = useNovelSettingStore()
  return {
    player: {
      defaultPlaybackRate: scalarTsFor('player', 'defaultPlaybackRate', player.defaultPlaybackRate),
      autoPlayNext: scalarTsFor('player', 'autoPlayNext', player.autoPlayNext),
      autoSkipIntroOutro: scalarTsFor('player', 'autoSkipIntroOutro', player.autoSkipIntroOutro),
      adStripEnabled: scalarTsFor('player', 'adStripEnabled', player.adStripEnabled),
      skipHeadSeconds: scalarTsFor('player', 'skipHeadSeconds', player.skipHeadSeconds),
      skipEndSeconds: scalarTsFor('player', 'skipEndSeconds', player.skipEndSeconds),
      subtitleFontSize: scalarTsFor('player', 'subtitleFontSize', player.subtitleFontSize),
      subtitleDelayMs: scalarTsFor('player', 'subtitleDelayMs', player.subtitleDelayMs),
      subtitlePreferredLangs: scalarTsFor('player', 'subtitlePreferredLangs', player.subtitlePreferredLangs),
      opensubtitlesApiKey: scalarTsFor('player', 'opensubtitlesApiKey', player.opensubtitlesApiKey),
      assrtToken: scalarTsFor('player', 'assrtToken', player.assrtToken),
    },
    setting: {
      themeColorValue: scalarTsFor('setting', 'themeColorValue', setting.themeColorValue),
      wifiOnlyDownload: scalarTsFor('setting', 'wifiOnlyDownload', setting.wifiOnlyDownload),
      preferCache: scalarTsFor('setting', 'preferCache', setting.preferCache),
      tmdbApiKey: scalarTsFor('setting', 'tmdbApiKey', setting.tmdbApiKey),
    },
    'novel-setting': {
      fontSize: scalarTsFor('novel-setting', 'fontSize', ns.fontSize),
      lineHeight: scalarTsFor('novel-setting', 'lineHeight', ns.lineHeight),
      readerTheme: scalarTsFor('novel-setting', 'readerTheme', ns.readerTheme),
      turnPageType: scalarTsFor('novel-setting', 'turnPageType', ns.turnPageType),
      autoLoadNext: scalarTsFor('novel-setting', 'autoLoadNext', ns.autoLoadNext),
    },
    'comic-setting': {
      readerBackground: scalarTsFor('comic-setting', 'readerBackground', cs.readerBackground),
      lastSearchKeyword: scalarTsFor('comic-setting', 'lastSearchKeyword', cs.lastSearchKeyword),
    },
  }
}

function recordSyncedScalars(): void {
  const cs = useComicSettingStore()
  const player = usePlayerStore()
  const setting = useSettingStore()
  const ns = useNovelSettingStore()
  const records: Record<string, Record<string, { value: any; ts: number }>> = {}
  const put = (store: string, field: string, value: any) => {
    records[store] = records[store] || {}
    records[store][field] = { value, ts: scalarTsFor(store, field, value) }
  }
  put('player', 'defaultPlaybackRate', player.defaultPlaybackRate)
  put('player', 'autoPlayNext', player.autoPlayNext)
  put('player', 'autoSkipIntroOutro', player.autoSkipIntroOutro)
  put('player', 'skipHeadSeconds', player.skipHeadSeconds)
  put('player', 'skipEndSeconds', player.skipEndSeconds)
  put('player', 'subtitleFontSize', player.subtitleFontSize)
  put('player', 'subtitleDelayMs', player.subtitleDelayMs)
  put('player', 'subtitlePreferredLangs', player.subtitlePreferredLangs)
  put('player', 'opensubtitlesApiKey', player.opensubtitlesApiKey)
  put('player', 'assrtToken', player.assrtToken)
  put('setting', 'themeColorValue', setting.themeColorValue)
  put('setting', 'wifiOnlyDownload', setting.wifiOnlyDownload)
  put('setting', 'preferCache', setting.preferCache)
  put('setting', 'tmdbApiKey', setting.tmdbApiKey)
  put('novel-setting', 'fontSize', ns.fontSize)
  put('novel-setting', 'lineHeight', ns.lineHeight)
  put('novel-setting', 'readerTheme', ns.readerTheme)
  put('novel-setting', 'turnPageType', ns.turnPageType)
  put('novel-setting', 'autoLoadNext', ns.autoLoadNext)
  put('comic-setting', 'readerBackground', cs.readerBackground)
  put('comic-setting', 'lastSearchKeyword', cs.lastSearchKeyword)
  useSyncStore().lastSyncedScalars = records
}

/**
 * 推导本次需要传播的删除墓碑。
 * 必须在 pull 之前调用：否则远程旧条目会先被合并回本地，本地 key 又"存在"了，
 * 删除操作就会被掩盖，清空/删除依然无法跨端同步。
 */
function derivePendingTombstones(): void {
  const syncStore = useSyncStore()
  const localKeys = collectCollectionItems()
  const deleted: Record<string, Record<string, number>> = {}

  // 上次同步见过、现在本地不存在的 key → 生成本次删除墓碑
  for (const [store, keys] of Object.entries(syncStore.lastSyncedKeys || {})) {
    for (const key of Object.keys(keys)) {
      if (!localKeys[store]?.[key]) {
        const existing = syncStore.tombstones[store]?.[key]
        deleted[store] = deleted[store] || {}
        // 已有墓碑（上次上传失败或远端删除传播而来）保留原时间戳；
        // 只有本地新删除才用当前时间，避免把远端墓碑越刷越新。
        deleted[store][key] = existing != null
          ? Math.max(deleted[store][key] || 0, existing)
          : Date.now()
      }
    }
  }
  // 保留之前生成的墓碑（上次上传失败等场景）
  for (const [store, keys] of Object.entries(syncStore.tombstones || {})) {
    for (const [key, ts] of Object.entries(keys)) {
      if (!localKeys[store]?.[key]) {
        deleted[store] = deleted[store] || {}
        deleted[store][key] = Math.max(deleted[store][key] || 0, ts)
      }
    }
  }
  // 本地仍存在的 key 不需要墓碑（重新添加 = 撤销删除）
  for (const [store, keys] of Object.entries(localKeys)) {
    if (!deleted[store]) continue
    for (const key of Object.keys(keys)) delete deleted[store][key]
  }
  syncStore.tombstones = deleted
}

/** 导出前的快照组装：先推导墓碑，再生成 stores + 标量时间戳。 */
function prepareSnapshotStores(): {
  stores: SyncStores
  deleted: Record<string, Record<string, number>>
  scalarTs: Record<string, Record<string, number>>
} {
  const syncStore = useSyncStore()
  derivePendingTombstones()
  return { stores: exportStores(), deleted: syncStore.tombstones, scalarTs: exportScalarTs() }
}

// ---- 快照合并：把远程 SyncStores merge 到本地 store ----
function mergeRemoteStores(
  remote: SyncStores,
  legacyExportedAt: number,
  remoteDeleted?: Record<string, Record<string, number>>,
  remoteScalarTs?: Record<string, Record<string, number>>,
): MergeStats {
  const stats: MergeStats = { added: 0, updated: 0, unchanged: 0 }
  const syncStore = useSyncStore()
  const remoteTsFor = (store: string, field: string): number =>
    remoteScalarTs?.[store]?.[field] ?? legacyExportedAt

  // 视频站点：按 id 去重 + updatedAt LWW + 墓碑
  if (remote.site) {
    const site = useSiteStore()
    let updated = 0
    for (const r of remote.site.sites || []) {
      const local = site.sites.find(s => s.id === r.id)
      if (local) {
        if ((r.updatedAt || 0) > (local.updatedAt || 0)) {
          Object.assign(local, r)
          updated++
        }
      } else {
        site.sites.push({ ...r, updatedAt: r.updatedAt || 0 })
        stats.added++
      }
    }
    stats.updated += updated
    const tombstones = mergeTombstones(syncStore.tombstones.site, remoteDeleted?.site)
    site.sites = filterCollectionTombstones(site.sites, tombstones, SITE_KEY, SITE_TS)
    syncStore.tombstones.site = tombstones

    // 当前源失效（本地清空/被删除）时恢复远程记录，旧快照回退第一个启用源
    if (!site.currentSiteId || !site.sites.some(s => s.id === site.currentSiteId)) {
      const remoteId = remote.site.currentSiteId
      site.currentSiteId =
        (remoteId && site.sites.some(s => s.id === remoteId) ? remoteId : null)
        ?? site.enabledSites[0]?.id
        ?? site.sites[0]?.id
        ?? ''
    }
  }

  // 视频收藏
  if (remote.favorite) {
    const fav = useFavoriteStore()
    const before = fav.favorites.length
    fav.favorites = mergeCollection(fav.favorites, remote.favorite.favorites, {
      key: ITEM_KEYS.favorite,
      timestamp: ITEM_TS.favorite,
    })
    const tombstones = mergeTombstones(syncStore.tombstones.favorite, remoteDeleted?.favorite)
    fav.favorites = filterCollectionTombstones(fav.favorites, tombstones, ITEM_KEYS.favorite, ITEM_TS.favorite)
    syncStore.tombstones.favorite = tombstones
    stats.added += Math.max(0, fav.favorites.length - before)
  }

  // 视频历史（episodeProgressMap 并集）
  if (remote.history) {
    const history = useHistoryStore()
    const before = history.history.length
    history.history = mergeCollection(history.history, remote.history.history, {
      key: ITEM_KEYS.history,
      timestamp: ITEM_TS.history,
      mergeMaps: (base, mergee) => ({
        ...base,
        episodeProgressMap: mergeMaps(
          base.episodeProgressMap || {},
          mergee.episodeProgressMap || {},
        ),
      }),
    })
    const tombstones = mergeTombstones(syncStore.tombstones.history, remoteDeleted?.history)
    history.history = filterCollectionTombstones(history.history, tombstones, ITEM_KEYS.history, ITEM_TS.history)
    syncStore.tombstones.history = tombstones
    history.history.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    // 先统计后截断:截断后再算会让「本地已满 + 远端并入 N 条」场景报 added=0,提示失真
    stats.added += Math.max(0, history.history.length - before)
    // 多端并集会超过单端 add() 的 MAX_HISTORY,合并后统一截断,否则快照随同步轮次
    // 持续膨胀,加速撞 Gist 1MB 上限(2026-09 审计 2.4.1)
    history.history = history.history.slice(0, VIDEO_HISTORY_MAX)
  }

  // 小说书架
  if (remote['novel-bookshelf']) {
    const shelf = useNovelBookshelfStore()
    const before = shelf.books.length
    shelf.books = mergeCollection(shelf.books, remote['novel-bookshelf'].books.filter(b => b.site !== LOCAL_NOVEL_SITE), {
      key: ITEM_KEYS['novel-bookshelf'],
      timestamp: ITEM_TS['novel-bookshelf'],
    })
    const tombstones = mergeTombstones(syncStore.tombstones['novel-bookshelf'], remoteDeleted?.['novel-bookshelf'])
    shelf.books = filterCollectionTombstones(shelf.books, tombstones, ITEM_KEYS['novel-bookshelf'], ITEM_TS['novel-bookshelf'])
    syncStore.tombstones['novel-bookshelf'] = tombstones
    stats.added += Math.max(0, shelf.books.length - before)
  }

  // 小说历史（chapterProgressMap 并集）
  if (remote['novel-history']) {
    const hist = useNovelHistoryStore()
    const before = hist.history.length
    hist.history = mergeCollection(hist.history, remote['novel-history'].history, {
      key: ITEM_KEYS['novel-history'],
      timestamp: ITEM_TS['novel-history'],
      mergeMaps: (base, mergee) => ({
        ...base,
        chapterProgressMap: mergeMaps(
          base.chapterProgressMap || {},
          mergee.chapterProgressMap || {},
        ),
      }),
    })
    const tombstones = mergeTombstones(syncStore.tombstones['novel-history'], remoteDeleted?.['novel-history'])
    hist.history = filterCollectionTombstones(hist.history, tombstones, ITEM_KEYS['novel-history'], ITEM_TS['novel-history'])
    syncStore.tombstones['novel-history'] = tombstones
    hist.history.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    stats.added += Math.max(0, hist.history.length - before)
    hist.history = hist.history.slice(0, NOVEL_HISTORY_MAX)
  }

  // 小说书源规则（origin 去重 + updatedAt LWW + 墓碑）
  if (remote['novel-source']) {
    const src = useNovelSourceStore()
    let updated = 0
    for (const rule of remote['novel-source'].customRules || []) {
      const existing = src.customRules.find(r => r.origin === rule.origin)
      if (!existing) {
        src.customRules.push({ ...rule, updatedAt: rule.updatedAt || 0 })
        stats.added++
      } else if ((rule.updatedAt || 0) > (existing.updatedAt || 0)) {
        Object.assign(existing, rule)
        updated++
      }
    }
    stats.updated += updated
    const tombstones = mergeTombstones(syncStore.tombstones['novel-source'], remoteDeleted?.['novel-source'])
    src.customRules = filterCollectionTombstones(src.customRules, tombstones, ITEM_KEYS['novel-source'], ITEM_TS['novel-source'])
    syncStore.tombstones['novel-source'] = tombstones
  }

  // 小说书签
  if (remote['novel-bookmark']) {
    const bm = useNovelBookmarkStore()
    const before = bm.bookmarks.length
    bm.bookmarks = mergeCollection(bm.bookmarks, remote['novel-bookmark'].bookmarks, {
      key: ITEM_KEYS['novel-bookmark'],
      timestamp: ITEM_TS['novel-bookmark'],
    })
    const tombstones = mergeTombstones(syncStore.tombstones['novel-bookmark'], remoteDeleted?.['novel-bookmark'])
    bm.bookmarks = filterCollectionTombstones(bm.bookmarks, tombstones, ITEM_KEYS['novel-bookmark'], ITEM_TS['novel-bookmark'])
    syncStore.tombstones['novel-bookmark'] = tombstones
    stats.added += Math.max(0, bm.bookmarks.length - before)
  }

  // 音乐收藏
  if (remote['music-favorite']) {
    const fav = useMusicFavoriteStore()
    const before = fav.favorites.length
    fav.favorites = mergeCollection(fav.favorites, remote['music-favorite'].favorites, {
      key: ITEM_KEYS['music-favorite'],
      timestamp: ITEM_TS['music-favorite'],
    })
    const tombstones = mergeTombstones(syncStore.tombstones['music-favorite'], remoteDeleted?.['music-favorite'])
    fav.favorites = filterCollectionTombstones(fav.favorites, tombstones, ITEM_KEYS['music-favorite'], ITEM_TS['music-favorite'])
    syncStore.tombstones['music-favorite'] = tombstones
    stats.added += Math.max(0, fav.favorites.length - before)
  }

  // 音乐历史
  if (remote['music-history']) {
    const hist = useMusicHistoryStore()
    const before = hist.history.length
    hist.history = mergeCollection(hist.history, remote['music-history'].history, {
      key: ITEM_KEYS['music-history'],
      timestamp: ITEM_TS['music-history'],
    })
    const tombstones = mergeTombstones(syncStore.tombstones['music-history'], remoteDeleted?.['music-history'])
    hist.history = filterCollectionTombstones(hist.history, tombstones, ITEM_KEYS['music-history'], ITEM_TS['music-history'])
    syncStore.tombstones['music-history'] = tombstones
    hist.history.sort((a, b) => (b.playedAt || 0) - (a.playedAt || 0))
    stats.added += Math.max(0, hist.history.length - before)
    hist.history = hist.history.slice(0, MUSIC_HISTORY_MAX)
  }

  // 用户歌单（歌单级 LWW + 曲目级 added/order/removed 元数据合并）
  if (remote['music-playlist']) {
    const pl = useMusicPlaylistStore()
    const before = pl.playlists.length
    pl.playlists = mergeCollection(pl.playlists, remote['music-playlist'].playlists, {
      key: ITEM_KEYS['music-playlist'],
      timestamp: ITEM_TS['music-playlist'],
      mergeMaps: mergePlaylistItem,
    })
    const tombstones = mergeTombstones(syncStore.tombstones['music-playlist'], remoteDeleted?.['music-playlist'])
    pl.playlists = filterCollectionTombstones(pl.playlists, tombstones, ITEM_KEYS['music-playlist'], ITEM_TS['music-playlist'])
    syncStore.tombstones['music-playlist'] = tombstones
    stats.added += Math.max(0, pl.playlists.length - before)
  }

  // 音乐搜索历史（字符串数组）
  if (remote['music-search-history']) {
    const sh = useMusicSearchHistoryStore()
    const before = sh.history.length
    sh.history = mergeStringArray(sh.history, remote['music-search-history'].history, 10)
    const tombstones = mergeTombstones(syncStore.tombstones['music-search-history'], remoteDeleted?.['music-search-history'])
    const seen = { ...(syncStore.lastSyncedKeys['music-search-history'] || {}) }
    for (const kw of sh.history) {
      if (seen[kw] == null) seen[kw] = Date.now()
    }
    sh.history = filterStringTombstones(sh.history, tombstones, seen)
    syncStore.tombstones['music-search-history'] = tombstones
    stats.added += Math.max(0, sh.history.length - before)
  }

  // 漫画书架
  if (remote['comic-bookshelf']) {
    const shelf = useComicBookshelfStore()
    const before = shelf.books.length
    shelf.books = mergeCollection(shelf.books, remote['comic-bookshelf'].books, {
      key: ITEM_KEYS['comic-bookshelf'],
      timestamp: ITEM_TS['comic-bookshelf'],
    })
    const tombstones = mergeTombstones(syncStore.tombstones['comic-bookshelf'], remoteDeleted?.['comic-bookshelf'])
    shelf.books = filterCollectionTombstones(shelf.books, tombstones, ITEM_KEYS['comic-bookshelf'], ITEM_TS['comic-bookshelf'])
    syncStore.tombstones['comic-bookshelf'] = tombstones
    stats.added += Math.max(0, shelf.books.length - before)
  }

  // 漫画历史（chapterProgressMap 并集）
  if (remote['comic-history']) {
    const hist = useComicHistoryStore()
    const before = hist.history.length
    hist.history = mergeCollection(hist.history, remote['comic-history'].history, {
      key: ITEM_KEYS['comic-history'],
      timestamp: ITEM_TS['comic-history'],
      mergeMaps: (base, mergee) => ({
        ...base,
        chapterProgressMap: mergeMaps(
          base.chapterProgressMap || {},
          mergee.chapterProgressMap || {},
        ),
      }),
    })
    const tombstones = mergeTombstones(syncStore.tombstones['comic-history'], remoteDeleted?.['comic-history'])
    hist.history = filterCollectionTombstones(hist.history, tombstones, ITEM_KEYS['comic-history'], ITEM_TS['comic-history'])
    syncStore.tombstones['comic-history'] = tombstones
    hist.history.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    stats.added += Math.max(0, hist.history.length - before)
    hist.history = hist.history.slice(0, COMIC_HISTORY_MAX)
  }

  // 跳过片头片尾：按 id 去重 + updatedAt LWW + 墓碑
  if (remote['intro-skip']) {
    const skip = useIntroSkipStore()
    const before = skip.items.length
    skip.items = mergeCollection(skip.items, remote['intro-skip'].items, {
      key: ITEM_KEYS['intro-skip'],
      timestamp: ITEM_TS['intro-skip'],
    })
    const tombstones = mergeTombstones(syncStore.tombstones['intro-skip'], remoteDeleted?.['intro-skip'])
    skip.items = filterCollectionTombstones(skip.items, tombstones, ITEM_KEYS['intro-skip'], ITEM_TS['intro-skip'])
    syncStore.tombstones['intro-skip'] = tombstones
    stats.added += Math.max(0, skip.items.length - before)
  }

  // 标量偏好：字段级 LWW
  if (remote.player) {
    const player = usePlayerStore()
    const field = (name: string, value: any, set: (v: any) => void, get: () => any) => {
      if (value == null) return
      const localTs = scalarTsFor('player', name, get())
      if (remoteTsFor('player', name) > localTs) {
        set(value)
        setScalarRecord('player', name, value, remoteTsFor('player', name))
      } else {
        setScalarRecord('player', name, get(), localTs)
      }
    }
    field('defaultPlaybackRate', remote.player.defaultPlaybackRate, v => player.defaultPlaybackRate = v, () => player.defaultPlaybackRate)
    field('autoPlayNext', remote.player.autoPlayNext, v => player.autoPlayNext = v, () => player.autoPlayNext)
    field('autoSkipIntroOutro', remote.player.autoSkipIntroOutro, v => player.autoSkipIntroOutro = v, () => player.autoSkipIntroOutro)

    field('adStripEnabled', remote.player.adStripEnabled, v => player.adStripEnabled = v, () => player.adStripEnabled)
    field('skipHeadSeconds', remote.player.skipHeadSeconds, v => player.skipHeadSeconds = v, () => player.skipHeadSeconds)
    field('skipEndSeconds', remote.player.skipEndSeconds, v => player.skipEndSeconds = v, () => player.skipEndSeconds)
    field('subtitleFontSize', remote.player.subtitleFontSize, v => player.subtitleFontSize = v, () => player.subtitleFontSize)
    field('subtitleDelayMs', remote.player.subtitleDelayMs, v => player.subtitleDelayMs = v, () => player.subtitleDelayMs)
    field('subtitlePreferredLangs', remote.player.subtitlePreferredLangs, v => player.subtitlePreferredLangs = v, () => player.subtitlePreferredLangs)
    field('opensubtitlesApiKey', remote.player.opensubtitlesApiKey, v => player.opensubtitlesApiKey = v, () => player.opensubtitlesApiKey)
    field('assrtToken', remote.player.assrtToken, v => player.assrtToken = v, () => player.assrtToken)
  }

  if (remote.setting) {
    const setting = useSettingStore()
    const field = (name: string, value: any, set: (v: any) => void, get: () => any) => {
      if (value == null) return
      const localTs = scalarTsFor('setting', name, get())
      if (remoteTsFor('setting', name) > localTs) {
        set(value)
        setScalarRecord('setting', name, value, remoteTsFor('setting', name))
      } else {
        setScalarRecord('setting', name, get(), localTs)
      }
    }
    field('themeColorValue', remote.setting.themeColorValue, v => setting.themeColorValue = v, () => setting.themeColorValue)
    field('wifiOnlyDownload', remote.setting.wifiOnlyDownload, v => setting.wifiOnlyDownload = v, () => setting.wifiOnlyDownload)
    field('preferCache', remote.setting.preferCache, v => setting.preferCache = v, () => setting.preferCache)
    field('tmdbApiKey', remote.setting.tmdbApiKey, v => setting.tmdbApiKey = v, () => setting.tmdbApiKey)
  }

  if (remote['novel-setting']) {
    const ns = useNovelSettingStore()
    const field = (name: string, value: any, set: (v: any) => void, get: () => any) => {
      if (value == null) return
      const localTs = scalarTsFor('novel-setting', name, get())
      if (remoteTsFor('novel-setting', name) > localTs) {
        set(value)
        setScalarRecord('novel-setting', name, value, remoteTsFor('novel-setting', name))
      } else {
        setScalarRecord('novel-setting', name, get(), localTs)
      }
    }
    field('fontSize', remote['novel-setting'].fontSize, v => ns.fontSize = v, () => ns.fontSize)
    field('lineHeight', remote['novel-setting'].lineHeight, v => ns.lineHeight = v, () => ns.lineHeight)
    field('readerTheme', remote['novel-setting'].readerTheme, v => ns.readerTheme = v, () => ns.readerTheme)
    field('turnPageType', remote['novel-setting'].turnPageType, v => ns.turnPageType = v, () => ns.turnPageType)
    field('autoLoadNext', remote['novel-setting'].autoLoadNext, v => ns.autoLoadNext = v, () => ns.autoLoadNext)
  }

  if (remote['comic-setting']) {
    const cs = useComicSettingStore()
    const field = (name: string, value: any, set: (v: any) => void, get: () => any) => {
      if (value == null) return
      const localTs = scalarTsFor('comic-setting', name, get())
      if (remoteTsFor('comic-setting', name) > localTs) {
        set(value)
        setScalarRecord('comic-setting', name, value, remoteTsFor('comic-setting', name))
      } else {
        setScalarRecord('comic-setting', name, get(), localTs)
      }
    }
    field('readerBackground', remote['comic-setting'].readerBackground, v => cs.readerBackground = v, () => cs.readerBackground)
    field('lastSearchKeyword', remote['comic-setting'].lastSearchKeyword, v => cs.lastSearchKeyword = v, () => cs.lastSearchKeyword)
  }

  return stats
}

/** 解析并校验远程快照（兼容 v1）。 */
function parseSnapshot(raw: string): SyncSnapshot {
  let remote: SyncSnapshot
  try {
    remote = JSON.parse(raw) as SyncSnapshot
  } catch {
    throw new Error('远程数据已损坏，无法解析')
  }
  if (!isSupportedVersion(remote.version)) {
    throw new Error(`快照版本不兼容（期望 v${SCHEMA_VERSION} 或 v${LEGACY_SCHEMA_VERSION}，实际 v${remote.version ?? '?'}）`)
  }
  if (!remote.stores) throw new Error('快照格式无效')
  return remote
}

/** 「仅下载」：远程为权威，整组替换本地集合 + 标量。 */
function applyRemoteReplace(remote: SyncSnapshot): void {
  const deleted = remote.deleted || {}

  const site = useSiteStore()
  site.sites = (remote.stores.site?.sites || []).map(s => ({ ...s }))
  const remoteSiteId = remote.stores.site?.currentSiteId

  useFavoriteStore().favorites = [...(remote.stores.favorite?.favorites || [])]
  useHistoryStore().history = [...(remote.stores.history?.history || [])]
  useNovelBookshelfStore().books = [
    ...(remote.stores['novel-bookshelf']?.books || []).filter(b => b.site !== LOCAL_NOVEL_SITE),
    // 全量恢复不覆盖本设备的本地导入书（全文只在本机，丢了就真没了）
    ...useNovelBookshelfStore().books.filter(b => b.site === LOCAL_NOVEL_SITE),
  ]
  useNovelHistoryStore().history = [...(remote.stores['novel-history']?.history || [])]
  useNovelSourceStore().customRules = [...(remote.stores['novel-source']?.customRules || [])]
  useNovelBookmarkStore().bookmarks = [...(remote.stores['novel-bookmark']?.bookmarks || [])]
  useMusicFavoriteStore().favorites = [...(remote.stores['music-favorite']?.favorites || [])]
  useMusicHistoryStore().history = [...(remote.stores['music-history']?.history || [])]
  const forcePullPlaylists = useMusicPlaylistStore()
  forcePullPlaylists.playlists = [...(remote.stores['music-playlist']?.playlists || [])]
  forcePullPlaylists.normalizeAll()
  useMusicSearchHistoryStore().history = [...(remote.stores['music-search-history']?.history || [])]
  useComicBookshelfStore().books = [...(remote.stores['comic-bookshelf']?.books || [])]
  useComicHistoryStore().history = [...(remote.stores['comic-history']?.history || [])]

  const player = usePlayerStore()
  const setting = useSettingStore()
  const ns = useNovelSettingStore()
  const cs = useComicSettingStore()
  if (remote.stores.player?.defaultPlaybackRate != null) player.defaultPlaybackRate = remote.stores.player.defaultPlaybackRate
  if (remote.stores.player?.autoPlayNext != null) player.autoPlayNext = remote.stores.player.autoPlayNext
  if (remote.stores.player?.autoSkipIntroOutro != null) player.autoSkipIntroOutro = remote.stores.player.autoSkipIntroOutro
  if (remote.stores.player?.adStripEnabled != null) player.adStripEnabled = remote.stores.player.adStripEnabled
  if (remote.stores.player?.skipHeadSeconds != null) player.skipHeadSeconds = remote.stores.player.skipHeadSeconds
  if (remote.stores.player?.skipEndSeconds != null) player.skipEndSeconds = remote.stores.player.skipEndSeconds
  if (remote.stores.player?.subtitleFontSize != null) player.subtitleFontSize = remote.stores.player.subtitleFontSize
  if (remote.stores.player?.subtitleDelayMs != null) player.subtitleDelayMs = remote.stores.player.subtitleDelayMs
  if (Array.isArray(remote.stores.player?.subtitlePreferredLangs)) player.subtitlePreferredLangs = remote.stores.player.subtitlePreferredLangs
  if (remote.stores.player?.opensubtitlesApiKey != null) player.opensubtitlesApiKey = remote.stores.player.opensubtitlesApiKey
  if (remote.stores.player?.assrtToken != null) player.assrtToken = remote.stores.player.assrtToken
  if (remote.stores.setting?.themeColorValue) setting.themeColorValue = remote.stores.setting.themeColorValue
  if (remote.stores.setting?.wifiOnlyDownload != null) setting.wifiOnlyDownload = remote.stores.setting.wifiOnlyDownload
  if (remote.stores.setting?.preferCache != null) setting.preferCache = remote.stores.setting.preferCache
  if (remote.stores.setting?.tmdbApiKey != null) setting.tmdbApiKey = remote.stores.setting.tmdbApiKey
  if (remote.stores['novel-setting']?.fontSize) ns.fontSize = remote.stores['novel-setting'].fontSize
  if (remote.stores['novel-setting']?.lineHeight) ns.lineHeight = remote.stores['novel-setting'].lineHeight
  if (remote.stores['novel-setting']?.readerTheme) ns.readerTheme = remote.stores['novel-setting'].readerTheme
  if (remote.stores['novel-setting']?.turnPageType) ns.turnPageType = remote.stores['novel-setting'].turnPageType
  if (remote.stores['novel-setting']?.autoLoadNext != null) ns.autoLoadNext = remote.stores['novel-setting'].autoLoadNext
  if (remote.stores['comic-setting']?.readerBackground) cs.readerBackground = remote.stores['comic-setting'].readerBackground
  if (remote.stores['comic-setting']?.lastSearchKeyword != null) cs.lastSearchKeyword = remote.stores['comic-setting'].lastSearchKeyword

  // 恢复场景以远程为权威：只用远程墓碑过滤，清掉本地墓碑状态
  const syncStore = useSyncStore()
  syncStore.tombstones = JSON.parse(JSON.stringify(deleted))
  const t = (store: string) => syncStore.tombstones[store]
  site.sites = filterCollectionTombstones(site.sites, t('site'), SITE_KEY, SITE_TS)
  // 当前站点在墓碑过滤后回填：优先远程记录，其次第一个启用源，避免悬空导致首页无数据
  if (!site.currentSiteId || !site.sites.some(s => s.id === site.currentSiteId)) {
    site.currentSiteId =
      (remoteSiteId && site.sites.some(s => s.id === remoteSiteId) ? remoteSiteId : null)
      ?? site.enabledSites[0]?.id
      ?? site.sites[0]?.id
      ?? ''
  }
  useFavoriteStore().favorites = filterCollectionTombstones(useFavoriteStore().favorites, t('favorite'), ITEM_KEYS.favorite, ITEM_TS.favorite)
  useHistoryStore().history = filterCollectionTombstones(useHistoryStore().history, t('history'), ITEM_KEYS.history, ITEM_TS.history)
  useNovelBookshelfStore().books = filterCollectionTombstones(useNovelBookshelfStore().books, t('novel-bookshelf'), ITEM_KEYS['novel-bookshelf'], ITEM_TS['novel-bookshelf'])
  useNovelHistoryStore().history = filterCollectionTombstones(useNovelHistoryStore().history, t('novel-history'), ITEM_KEYS['novel-history'], ITEM_TS['novel-history'])
  useNovelSourceStore().customRules = filterCollectionTombstones(useNovelSourceStore().customRules, t('novel-source'), ITEM_KEYS['novel-source'], ITEM_TS['novel-source'])
  useNovelBookmarkStore().bookmarks = filterCollectionTombstones(useNovelBookmarkStore().bookmarks, t('novel-bookmark'), ITEM_KEYS['novel-bookmark'], ITEM_TS['novel-bookmark'])
  useMusicFavoriteStore().favorites = filterCollectionTombstones(useMusicFavoriteStore().favorites, t('music-favorite'), ITEM_KEYS['music-favorite'], ITEM_TS['music-favorite'])
  useMusicHistoryStore().history = filterCollectionTombstones(useMusicHistoryStore().history, t('music-history'), ITEM_KEYS['music-history'], ITEM_TS['music-history'])
  useMusicPlaylistStore().playlists = filterCollectionTombstones(useMusicPlaylistStore().playlists, t('music-playlist'), ITEM_KEYS['music-playlist'], ITEM_TS['music-playlist'])
  useComicBookshelfStore().books = filterCollectionTombstones(useComicBookshelfStore().books, t('comic-bookshelf'), ITEM_KEYS['comic-bookshelf'], ITEM_TS['comic-bookshelf'])
  useComicHistoryStore().history = filterCollectionTombstones(useComicHistoryStore().history, t('comic-history'), ITEM_KEYS['comic-history'], ITEM_TS['comic-history'])
  const seen = { ...(syncStore.lastSyncedKeys['music-search-history'] || {}) }
  for (const kw of useMusicSearchHistoryStore().history) {
    if (seen[kw] == null) seen[kw] = Date.now()
  }
  useMusicSearchHistoryStore().history = filterStringTombstones(useMusicSearchHistoryStore().history, t('music-search-history'), seen)

  recordSyncedState()
}

/** 成功同步/上传后，记录当前状态作为下一次墓碑推导的基准。 */
function recordSyncedState(): void {
  const syncStore = useSyncStore()
  const localKeys = collectCollectionItems()
  syncStore.lastSyncedKeys = localKeys
  for (const [store, keys] of Object.entries(localKeys)) {
    const t = syncStore.tombstones[store]
    if (!t) continue
    for (const key of Object.keys(keys)) delete t[key]
  }
  recordSyncedScalars()
}

// ---- useSync composable ----

export function useSync(transport: SyncTransport) {
  const settingStore = useSettingStore()
  const syncStore = useSyncStore()

  // 按当前后端取配置：gist 走 githubConfig（token/gistId/syncPassword），webdav 走 webdavConfig。
  // 联合成员结构不相交，分支内按已知形状收窄。
  const config = computed<SyncBackendConfig>(() =>
    settingStore.syncBackend === 'gist' ? settingStore.githubConfig : settingStore.webdavConfig,
  )
  const isConfigured = computed(() =>
    settingStore.syncBackend === 'gist'
      ? isGitHubConfigured(config.value as GitHubConfig)
      : isWebDAVConfigured(config.value as WebDAVConfig),
  )
  const notConfiguredError = computed(() =>
    settingStore.syncBackend === 'gist' ? '请先配置 GitHub Gist 同步' : '请先配置 WebDAV',
  )

  /**
   * 上传：把本地 store 快照推到 WebDAV。
   * 内容与上次成功 push 完全一致（哈希相同）且目标配置未变时跳过上传，返回 false；
   * force=true 无视哈希强制上传（手动「仅上传」、quota 恢复验证场景）。
   */
  async function push(opts: { force?: boolean } = {}): Promise<boolean> {
    if (!isConfigured.value) throw new Error(notConfiguredError.value)

    const { stores, deleted, scalarTs } = prepareSnapshotStores()
    // 哈希只算语义内容：exportedAt/deviceId 每次都变，掺进来会造成「永远不同」的假象。
    // 算在明文上而非密文：AES-GCM 每次随机 IV，密文永不相等。
    const payloadHash = hashString(JSON.stringify({ stores, deleted, scalarTs }))
    // 目标指纹必须含后端标识 + syncPassword 指纹 + schema 版本：切后端/改密码/换 gist 后，
    // 远端文件需要用新密钥/新目标重写，内容没变也不能跳过（AES-GCM 随机 IV 使密文比对无效，
    // 所以哈希算在明文上，目标用字段指纹判断）。gist 指纹含 gistId：gist 被重建（id 回填变化）
    // 后哈希自动失效强制重推。token 刻意不入指纹：换 token 后同 gistId 的远端目标与内容不变，
    // 跳过是安全的；token 无权限时 PATCH 404 → transport 自愈重建 → gistId 变化触发重推。
    // 密码只入指纹不存明文：lastPushedTarget 会被 persist(2026-09 审计 2.4.3),
    // 哈希指纹达成同样的「改密码即失效」语义,且不在第二个 store 留明文。
    const backend = settingStore.syncBackend
    const webdav = config.value as WebDAVConfig
    const github = config.value as GitHubConfig
    const buildTarget = (b: string, cfg: SyncBackendConfig): string => {
      // 密码指纹:hashString 与 payloadHash 同通道,只用于变更检测
      const pwdFp = (pwd: string) => (pwd ? `h:${hashString(pwd)}` : '')
      return b === 'gist'
        ? `gist|${SCHEMA_VERSION}|${(cfg as GitHubConfig).gistId.trim()}|${pwdFp((cfg as GitHubConfig).syncPassword.trim())}`
        : `webdav|${SCHEMA_VERSION}|${(cfg as WebDAVConfig).url}|${(cfg as WebDAVConfig).username}|${(cfg as WebDAVConfig).remotePath}|${pwdFp((cfg as WebDAVConfig).syncPassword?.trim() ?? '')}`
    }
    const target = buildTarget(backend, config.value)
    if (!opts.force && payloadHash === syncStore.lastPushedHash && target === syncStore.lastPushedTarget) {
      return false
    }

    const snapshot: SyncSnapshot = {
      version: SCHEMA_VERSION,
      deviceId: getDeviceId(),
      exportedAt: Date.now(),
      stores,
      deleted,
      scalarTs,
    }

    // v2 gzip 信封两端通用：JSON 压缩 70-90%，同时服务坚果云月流量限额与 Gist 1MB 上限
    const password = config.value.syncPassword?.trim()
    const content = password
      ? await encryptSnapshotGzip(password, JSON.stringify(snapshot))
      : JSON.stringify(snapshot)

    // 目录/gist 确认会话级缓存：同一目标只确认一次（WebDAV MKCOL 一次；gist 的 ensureDir 是
    // no-op，gist 创建在 transport.upload 内部带 id 回填）。目标变化或上传失败时重置。
    const dirKey = backend === 'gist'
      ? `gist|${github.gistId.trim()}`
      : `webdav|${webdav.url}|${webdav.username}|${webdav.remotePath}`
    try {
      if (ensuredDirKey !== dirKey) {
        await transport.ensureDir(config.value)
        ensuredDirKey = dirKey
      }
      await transport.upload(config.value, SYNC_FILENAME, content)
    } catch (err) {
      ensuredDirKey = ''
      throw err
    }
    // 流量估算：统计实际上传的字节数（加密后含 base64 膨胀，与网端一致）
    useSyncStore().recordTraffic(utf8ByteLength(content), 0)
    syncStore.lastPushedHash = payloadHash
    // 用上传后的最新配置重算目标指纹:gist 首建时 transport 会回填新 gistId(config computed
    // 已更新),若沿用上传前的 target,里面是空 gistId → 下次 push 必不匹配,多一次全量上传
    // (2026-09 审计 2.4.2)。密码指纹同理走最新值。
    syncStore.lastPushedTarget = buildTarget(backend, config.value)
    return true
  }

  /** 下载 + 合并：从 WebDAV 拉远程快照，merge 到本地 store。 */
  async function pull(): Promise<MergeStats> {
    if (!isConfigured.value) throw new Error(notConfiguredError.value)

    const raw = await transport.download(config.value, SYNC_FILENAME)
    if (!raw) return { added: 0, updated: 0, unchanged: 0 }
    // 流量估算：只统计真实发生的 200 下载（404 无 body 不计）
    useSyncStore().recordTraffic(0, utf8ByteLength(raw))

    const plain = await decryptRemoteContent(config.value.syncPassword?.trim(), raw)
    const remote = parseSnapshot(plain)
    // 必须在合并前先推导本地的待传播墓碑：否则本地新删除会被远程旧条目先合并回来。
    derivePendingTombstones()
    return mergeRemoteStores(remote.stores, remote.exportedAt || 0, remote.deleted, remote.scalarTs)
  }

  /** 双向同步：先 pull 合并远程数据，再把合并后的本地状态 push 回去（无变更时跳过上传）。 */
  async function sync(): Promise<SyncResult> {
    return enqueueSync(async () => {
      if (!isConfigured.value) throw new Error(notConfiguredError.value)

      syncStore.startSync()
      try {
        const pulled = await pull()
        // quotaExceeded / rateLimited 时强制上传：用户点「立即同步试试」就是要验证配额/限流
        // 是否恢复，跳过上传会让恢复判定失真（拉取成功 ≠ 能写）。
        const pushed = await push({ force: syncStore.quotaExceeded || syncStore.rateLimited })
        recordSyncedState()
        syncStore.finishSync()
        // 手动同步成功 → 清除配额/限流停用标志（用户处理后第一次成功）
        if (syncStore.quotaExceeded) syncStore.clearQuotaExceeded()
        if (syncStore.rateLimited) syncStore.clearRateLimited()

        const parts: string[] = []
        if (pulled.added > 0) parts.push(`新增 ${pulled.added}`)
        if (pulled.updated > 0) parts.push(`更新 ${pulled.updated}`)
        const message = pushed
          ? (parts.length ? `同步完成：${parts.join('，')}` : '同步完成，无新数据')
          : '同步完成：本地无变更，已跳过上传'

        return { pulled, pushed, message }
      } catch (err) {
        // quota exceeded：标记后不 throw 给 caller（避免 Settings.vue 把消息刷成红色错误）；
        // 这里仍 throw 出去（保持 caller 行为一致），但 store 里已经设了 quotaExceeded 标志。
        if (isStorageQuotaExceededError(err)) {
          syncStore.markQuotaExceeded()
        }
        else if (isRateLimitExceededError(err)) {
          syncStore.markRateLimited()
        }
        syncStore.failSync((err as Error).message)
        throw err
      }
    })
  }

  /** 仅上传（覆盖远程，不合并）。用于首次推送或强制覆盖场景。无视哈希强制上传。 */
  async function forcePush(): Promise<void> {
    return enqueueSync(async () => {
      if (!isConfigured.value) throw new Error(notConfiguredError.value)
      syncStore.startSync()
      try {
        await push({ force: true })
        recordSyncedState()
        syncStore.finishSync()
        if (syncStore.quotaExceeded) syncStore.clearQuotaExceeded()
        if (syncStore.rateLimited) syncStore.clearRateLimited()
      } catch (err) {
        if (isStorageQuotaExceededError(err)) {
          syncStore.markQuotaExceeded()
        }
        else if (isRateLimitExceededError(err)) {
          syncStore.markRateLimited()
        }
        syncStore.failSync((err as Error).message)
        throw err
      }
    })
  }

  /** 仅下载（远程为权威，整体恢复本地数据）。 */
  async function forcePull(): Promise<void> {
    return enqueueSync(async () => {
      if (!isConfigured.value) throw new Error(notConfiguredError.value)
      syncStore.startSync()
      try {
        // 恢复场景必须全量：绕过条件请求（304 会被误判为"远程没有快照"）
        const raw = await transport.download(config.value, SYNC_FILENAME, { fresh: true })
        if (!raw) throw new Error('远程没有快照，无法恢复')
        useSyncStore().recordTraffic(0, utf8ByteLength(raw))
        const plain = await decryptRemoteContent(config.value.syncPassword?.trim(), raw)
        const remote = parseSnapshot(plain)
        applyRemoteReplace(remote)
        syncStore.finishSync()
        // forcePull 不一定 push，但仍说明远端可写，清除配额/限流停用标志让用户下次 sync 试试 push
        if (syncStore.quotaExceeded) syncStore.clearQuotaExceeded()
        if (syncStore.rateLimited) syncStore.clearRateLimited()
      } catch (err) {
        if (isStorageQuotaExceededError(err)) {
          syncStore.markQuotaExceeded()
        }
        else if (isRateLimitExceededError(err)) {
          syncStore.markRateLimited()
        }
        syncStore.failSync((err as Error).message)
        throw err
      }
    })
  }

  return {
    config,
    isConfigured,
    syncing: computed(() => syncStore.syncing),
    lastSyncedAt: computed(() => syncStore.lastSyncedAt),
    error: computed(() => syncStore.error),
    quotaExceeded: computed(() => syncStore.quotaExceeded),
    quotaExceededAt: computed(() => syncStore.quotaExceededAt),
    rateLimited: computed(() => syncStore.rateLimited),
    rateLimitedAt: computed(() => syncStore.rateLimitedAt),
    sync,
    forcePush,
    forcePull,
    testConnection: () => transport.testConnection(config.value),
  }
}

/**
 * 启动时自动同步：已配置 WebDAV 且当前无同步任务时，后台执行一次双向同步
 * （先拉远程合并到本地，再推合并结果）。失败只记 console 日志，不阻塞首屏。
 * 本地数据被清空（历史/收藏/站点等）后重启，远程快照会据此恢复到本机。
 *
 * quotaExceeded = true 时静默跳过（不再尝试 push，避免每次启动被 403 顶回来）。
 * 用户清理完文件后需在 Settings 里手动点一次同步以恢复。
 */
export async function autoSyncOnLaunch(transport: SyncTransport): Promise<void> {
  const sync = useSync(transport)
  if (!sync.isConfigured.value || sync.syncing.value) return
  if (useSyncStore().quotaExceeded) return
  if (useSyncStore().rateLimited) return
  try {
    await sync.sync()
  } catch (err) {
    console.warn('[sync] 启动自动同步失败:', (err as Error).message)
  }
}

// ---- 所有同步路径共用一条串行队列（启动/手动/延迟不会并发写远程）----
let syncQueue: Promise<unknown> = Promise.resolve()

/** 已确认存在的远程目录指纹（会话级）。避免每次 push 都白发一个 MKCOL（坚果云免费版限 600 请求/30 分钟）。 */
let ensuredDirKey = ''

function enqueueSync<T>(task: () => Promise<T>): Promise<T> {
  const run = syncQueue.then(task, task)
  syncQueue = run.catch(() => {})
  return run
}

// ---- 关键操作触发的延迟同步（防抖 + 串行，避免高频操作刷爆 WebDAV）----
let syncTimer: ReturnType<typeof setTimeout> | null = null
let syncRunning = false
let syncQueued = false

async function runScheduledSync(transport: SyncTransport): Promise<void> {
  if (syncRunning) {
    // 同步还在跑：结束后自动补跑一次，避免本次变更被覆盖
    syncQueued = true
    return
  }
  // quotaExceeded / rateLimited = true 时静默跳过（不再刷日志、不再 throw）
  if (useSyncStore().quotaExceeded) return
  if (useSyncStore().rateLimited) return
  syncRunning = true
  try {
    await useSync(transport).sync()
  }
  catch (err) {
    console.warn('[sync] 变更同步失败:', (err as Error).message)
  }
  finally {
    syncRunning = false
    if (syncQueued) {
      syncQueued = false
      void runScheduledSync(transport)
    }
  }
}

/**
 * 关键操作（收藏、退出播放页、清空数据等）后的延迟上传：
 * 防抖 delay ms 合并连续操作，串行执行双向同步（先拉合并再推），失败静默。
 *
 * quotaExceeded = true 时静默 no-op：避免每次操作都排队一次注定失败的同步。
 */
export function scheduleSync(transport: SyncTransport, delay = 3000): void {
  if (!useSync(transport).isConfigured.value) return
  if (useSyncStore().quotaExceeded) return
  if (useSyncStore().rateLimited) return
  if (syncTimer) clearTimeout(syncTimer)
  syncTimer = setTimeout(() => {
    syncTimer = null
    void runScheduledSync(transport)
  }, delay)
}
