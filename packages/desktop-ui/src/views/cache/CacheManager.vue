<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NIcon, useMessage } from 'naive-ui'
import { MusicalNotesOutline, PlayOutline, TrashOutline, BookOutline, FilmOutline, ChevronDownOutline, SearchOutline, ImageOutline, DownloadOutline } from '@vicons/ionicons5'
import type { MusicSong } from '@zplayer/shared/music'
import { QUALITY_LABEL } from '@zplayer/shared/music'
import { useSiteStore } from '@zplayer/shared/video'
import { useVideoCache, useVideoCacheStore } from '@zplayer/shared/video-cache'
import { useMusicDownloadStore } from '@/stores/music-download'
import type { DownloadedSong } from '@/stores/music-download'
import { removeDownloadedSong } from '@/utils/music-download'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { resolveImageSrc } from '@/composables/useFetchImage'
import { openCachePath } from '@/utils/video-cache/fs-adapter'
import { getDesktopPlatform } from '@/platform/current'
import { useNovelHistoryStore } from '@zplayer/shared/novel'
import { useNovelCacheStore } from '@/stores/novel-cache'
import type { CachedNovelBook } from '@/stores/novel-cache'
import { removeNovelBook, clearNovelCache, readNovelBookCatalog } from '@/utils/novel-cache'
import { removeComicBook } from '@/utils/comic-cache'
import CacheShowCard from '@/components/CacheShowCard.vue'
import EmptyState from '@zplayer/app-core/components/EmptyState.vue'
import CacheOverview from '@/components/cache/CacheOverview.vue'
import CacheAdviceCard from '@/components/cache/CacheAdviceCard.vue'
import CachePolicyCard from '@/components/cache/CachePolicyCard.vue'
import ComicCachePanel from '@/components/cache/ComicCachePanel.vue'
import { useComicCacheStore } from '@/stores/comic-cache'
import { playCachedShowViaRoute } from '@/utils/video-cache/play-cached'

defineOptions({ name: 'CacheManager' })

type CacheExportScope = 'all' | 'video' | 'music' | 'novel' | 'comic'

const router = useRouter()
const message = useMessage()
const videoStore = useVideoCacheStore()
const { shows, cleanupLegacyCache, clearAll: clearAllVideosCache, removeShow } = useVideoCache()
const downloadStore = useMusicDownloadStore()
const player = useMusicPlayer()
const novelStore = useNovelCacheStore()
const novelHistory = useNovelHistoryStore()
const comicStore = useComicCacheStore()
const siteStore = useSiteStore()

const activeTab = ref<'all' | 'video' | 'music' | 'novel' | 'comic'>('all')
const searchKw = ref('')
const exportingScope = shallowRef<CacheExportScope | null>(null)

// 搜索匹配（四类列表 + 全部 tab 统一行共用；大小写不敏感子串）
function matchKw(...fields: (string | undefined)[]): boolean {
  const kw = searchKw.value.trim().toLowerCase()
  if (!kw) return true
  return fields.some(f => !!f && f.toLowerCase().includes(kw))
}

// === 导出 mp4（ffmpeg remux，主进程 cache-export-mp4） ===
interface Mp4Exportable {
  manifestAbs: string
  showName: string
  epDirName: string
  epName: string
  sizeHint: number
}
const mp4Items = ref<Mp4Exportable[]>([])
const mp4Loading = ref(false)
const mp4Exporting = ref<string[]>([])
const mp4Progress = ref<Record<string, number>>({})

async function loadMp4Exportables() {
  mp4Loading.value = true
  try {
    // capability 判定（P4：videoCache 桥 Tauri 已接线，与 legacyServices 并列）：
    // 桥不可用时 res=undefined，列表静默为空（原降级语义）
    const legacy = (getDesktopPlatform().capabilities.videoCache || getDesktopPlatform().capabilities.legacyServices) ? getDesktopPlatform().legacy : undefined
    const res = await legacy?.invoke<any>('zplayer-cache:mp4:list')
    mp4Items.value = res?.ok ? res.items : []
    if (res?.ok === false) message.error(res.error || '扫描失败')
  } finally {
    mp4Loading.value = false
  }
}

async function exportMp4(item: Mp4Exportable) {
  if (!(getDesktopPlatform().capabilities.videoCache || getDesktopPlatform().capabilities.legacyServices)) return
  mp4Exporting.value = [...mp4Exporting.value, item.manifestAbs]
  mp4Progress.value = { ...mp4Progress.value, [item.manifestAbs]: 0 }
  // 进度/完成推送监听（一次性按需挂）；exportId → manifestAbs 反查表保证
  // 多并发导出进度不串位（handle 立即返回 exportId，完成走 mp4:done 事件）
  if (!mp4ProgressListenerBound.value) {
    mp4ProgressListenerBound.value = true
    getDesktopPlatform().legacy.on('zplayer-cache:mp4:progress', (payload: { exportId: string, pct: number }) => {
      const manifestAbs = mp4ExportAbsMap.value[payload.exportId]
      if (manifestAbs) mp4Progress.value = { ...mp4Progress.value, [manifestAbs]: payload.pct }
    })
    getDesktopPlatform().legacy.on('zplayer-cache:mp4:done', (payload: { exportId: string, ok: boolean, outPath?: string, error?: string }) => {
      const manifestAbs = mp4ExportAbsMap.value[payload.exportId]
      const canceled = manifestAbs != null && mp4CancelRequested.value.has(manifestAbs)
      if (payload.ok) message.success(`已导出：${payload.outPath}`)
      else if (canceled) message.info('已取消导出')
      else message.error(payload.error || '导出失败')
      if (manifestAbs) {
        if (canceled) {
          const next = new Set(mp4CancelRequested.value)
          next.delete(manifestAbs)
          mp4CancelRequested.value = next
        }
        mp4Progress.value = { ...mp4Progress.value, [manifestAbs]: 100 }
        mp4Exporting.value = mp4Exporting.value.filter(p => p !== manifestAbs)
      }
    })
  }
  try {
    const res = await getDesktopPlatform().legacy.invoke<any>('zplayer-cache:mp4:export', {
      manifestAbs: item.manifestAbs,
      outName: `${item.showName}-${item.epName}`,
    })
    if (res?.ok && !res.canceled) {
      // handle 立即返回 exportId（导出在后台继续），完成经 mp4:done 事件收尾
      if (res.exportId) mp4ExportAbsMap.value = { ...mp4ExportAbsMap.value, [res.exportId]: item.manifestAbs }
      else mp4Exporting.value = mp4Exporting.value.filter(p => p !== item.manifestAbs)
    }
    if (res?.ok === false) {
      message.error(res.error || '导出失败')
      mp4Exporting.value = mp4Exporting.value.filter(p => p !== item.manifestAbs)
    }
  }
  catch (err) {
    message.error(err instanceof Error ? err.message : '导出失败')
    mp4Exporting.value = mp4Exporting.value.filter(p => p !== item.manifestAbs)
  }
}

const mp4ProgressListenerBound = ref(false)
// exportId → manifestAbs 反查表（多并发导出时进度不串位——查漏补缺修复）
const mp4ExportAbsMap = ref<Record<string, string>>({})
const mp4ExportIdByAbs = computed(() => {
  const m: Record<string, string> = {}
  for (const [eid, abs] of Object.entries(mp4ExportAbsMap.value)) m[abs] = eid
  return m
})
// 用户点了取消的导出（mp4:done 到达时区分「已取消」与「失败」提示）
const mp4CancelRequested = ref<Set<string>>(new Set())

// 按剧分组展示（与「已缓存」区块的组织方式对齐）；组内按 EP 序号排
interface Mp4Group { showName: string, items: Mp4Exportable[], totalSize: number }
const mp4Groups = computed<Mp4Group[]>(() => {
  const map = new Map<string, Mp4Exportable[]>()
  for (const it of mp4Items.value) {
    const list = map.get(it.showName)
    if (list) list.push(it)
    else map.set(it.showName, [it])
  }
  return [...map.entries()].map(([showName, items]) => ({
    showName,
    items: items.slice().sort((a, b) => a.epDirName.localeCompare(b.epDirName, undefined, { numeric: true })),
    totalSize: items.reduce((sum, i) => sum + (i.sizeHint || 0), 0),
  }))
})
const foldedShows = ref<Set<string>>(new Set())
function toggleMp4Fold(showName: string) {
  const next = new Set(foldedShows.value)
  if (next.has(showName)) next.delete(showName)
  else next.add(showName)
  foldedShows.value = next
}
function isMp4Exporting(item: Mp4Exportable) {
  return mp4Exporting.value.includes(item.manifestAbs)
}
async function cancelMp4(item: Mp4Exportable) {
  const exportId = mp4ExportIdByAbs.value[item.manifestAbs]
  if (!exportId) return
  mp4CancelRequested.value = new Set([...mp4CancelRequested.value, item.manifestAbs])
  try { await getDesktopPlatform().legacy.invoke('zplayer-cache:mp4:cancel', exportId) } catch { /* 收尾由 mp4:done 兜底 */ }
}
onMounted(() => {
  void loadMp4Exportables()
})

// === 视频 ===
const sortedShows = computed(() =>
  shows.value.slice().sort((a, b) => b.lastAccessedAt - a.lastAccessedAt),
)
/** 搜索过滤后的剧（tab 计数仍用未过滤的 sortedShows；列表/分区用过滤后） */
const filteredShows = computed(() =>
  sortedShows.value.filter(s => matchKw(s.videoName)),
)
const downloadingShows = computed(() =>
  filteredShows.value.filter(s => s.downloadingEpisodes > 0 || s.queuedEpisodes > 0),
)
const cachedShows = computed(() =>
  filteredShows.value.filter(s => s.downloadingEpisodes === 0 && s.queuedEpisodes === 0),
)

// === 音乐 ===
const downloadedSongs = computed<DownloadedSong[]>(() =>
  downloadStore.downloadedSongs.slice().sort((a: DownloadedSong, b: DownloadedSong) => b.downloadedAt - a.downloadedAt),
)
const filteredSongs = computed(() =>
  downloadedSongs.value.filter(e => matchKw(e.song.title, e.song.artist)),
)

// === 小说 ===
const novelBooks = computed(() => novelStore.cachedBooks)
const filteredNovels = computed(() =>
  novelBooks.value.filter(b => matchKw(b.title, b.author)),
)

// === 漫画 ===
const comicBooks = computed(() => comicStore.cachedBooks)

// === 存储概览 ===
const totalBytes = computed(() =>
  videoStore.totalBytes + downloadStore.totalDownloadedBytes + novelStore.totalBytes + comicStore.totalBytes,
)

const diskPct = computed(() => {
  if (!videoStore.diskTotalBytes) return 0
  return Math.min(100, Math.round((totalBytes.value / videoStore.diskTotalBytes) * 100))
})

// === 工具栏 tabs（设计稿 chips + 计数） ===
const tabDefs = computed<{ key: 'all' | 'video' | 'music' | 'novel' | 'comic', label: string, count: number }[]>(() => [
  { key: 'all', label: '全部', count: sortedShows.value.length + downloadedSongs.value.length + novelBooks.value.length + comicBooks.value.length },
  { key: 'video', label: '视频', count: sortedShows.value.length },
  { key: 'music', label: '音乐', count: downloadedSongs.value.length },
  { key: 'novel', label: '小说', count: novelBooks.value.length },
  { key: 'comic', label: '漫画', count: comicBooks.value.length },
])

// === 存储概览分段与任务统计（真实 store 汇总） ===
const usageSegments = computed(() => [
  { key: 'video', label: '视频', bytes: videoStore.totalBytes, color: 'var(--accent)' },
  { key: 'music', label: '音乐', bytes: downloadStore.totalDownloadedBytes, color: 'var(--accent-secondary)' },
  { key: 'novel', label: '小说', bytes: novelStore.totalBytes, color: '#5B8FA8' },
  { key: 'comic', label: '漫画', bytes: comicStore.totalBytes, color: '#42B8A0' },
])

const taskStats = computed(() => {
  const downloading = shows.value.reduce((sum, show) => sum + show.downloadingEpisodes, 0)
  const queued = shows.value.reduce((sum, show) => sum + show.queuedEpisodes, 0)
  const completed = shows.value.reduce((sum, show) => sum + show.completedEpisodes, 0)
    + downloadedSongs.value.length + novelBooks.value.length + comicBooks.value.length
  return [
    { label: '正在下载', value: downloading, tone: 'busy' as const },
    { label: '等待下载', value: queued, tone: 'idle' as const },
    { label: '已完成', value: completed, tone: 'ok' as const },
  ]
})

// === 「全部」tab 统一行（四类扁平混合；行点击走各自主行为） ===
interface UnifiedItem {
  key: string
  kind: 'video' | 'music' | 'novel' | 'comic'
  title: string
  meta: string
  size: number
  status: { label: string, tone: 'busy' | 'ok' | 'warn', pct?: number }
}

/** 视频剧集行状态（与 CacheShowCard statusMeta 同口径） */
function showUnifiedStatus(show: typeof sortedShows.value[number]): UnifiedItem['status'] {
  const total = show.totalEpisodes || 1
  const pct = Math.min(100, Math.round((show.completedEpisodes / total) * 100))
  if (show.downloadingEpisodes > 0)
    return { label: `${show.downloadingEpisodes} 集下载中`, tone: 'busy', pct }
  if (show.queuedEpisodes > 0)
    return { label: `${show.queuedEpisodes} 集排队中`, tone: 'busy', pct }
  if (show.completedEpisodes > 0 && show.completedEpisodes === show.totalEpisodes)
    return { label: '已缓存', tone: 'ok', pct: 100 }
  if (show.partialEpisodes > 0)
    return { label: `${show.partialEpisodes} 集未完成`, tone: 'warn', pct }
  return { label: '部分已缓存', tone: 'warn', pct }
}

const unifiedItems = computed<UnifiedItem[]>(() => {
  const out: UnifiedItem[] = []
  for (const show of sortedShows.value) {
    if (!matchKw(show.videoName)) continue
    out.push({
      key: `video:${show.siteId}:${show.videoId}`,
      kind: 'video',
      title: show.videoName,
      meta: `视频 · ${show.completedEpisodes}/${show.totalEpisodes} 集`,
      size: show.totalBytes,
      status: showUnifiedStatus(show),
    })
  }
  for (const entry of downloadedSongs.value) {
    if (!matchKw(entry.song.title, entry.song.artist)) continue
    out.push({
      key: `music:${entry.key}`,
      kind: 'music',
      title: entry.song.title || '未知歌曲',
      meta: `音乐 · ${entry.song.artist || '未知歌手'}`,
      size: entry.fileSize,
      status: { label: '已缓存', tone: 'ok', pct: 100 },
    })
  }
  for (const b of novelBooks.value) {
    if (!matchKw(b.title, b.author)) continue
    out.push({
      key: `novel:${b.key}`,
      kind: 'novel',
      title: b.title,
      meta: `小说 · ${b.chapterCount} 章`,
      size: b.totalBytes,
      status: { label: '已缓存', tone: 'ok', pct: 100 },
    })
  }
  for (const book of comicBooks.value) {
    if (!matchKw(book.title, book.author)) continue
    out.push({
      key: `comic:${book.key}`,
      kind: 'comic',
      title: book.title,
      meta: `漫画 · ${book.chapterCount} 话`,
      size: book.totalBytes,
      status: { label: '已缓存', tone: 'ok', pct: 100 },
    })
  }
  return out
})

/** 统一行主行为（视频→详情；音乐→播放；小说→续读；漫画→详情） */
function openUnified(item: UnifiedItem) {
  if (item.kind === 'video') {
    const show = sortedShows.value.find(s => `video:${s.siteId}:${s.videoId}` === item.key)
    if (show) openShowDetail(show)
    return
  }
  if (item.kind === 'music') {
    const entry = downloadedSongs.value.find(e => `music:${e.key}` === item.key)
    if (entry) playDownloaded(entry.song)
    return
  }
  if (item.kind === 'novel') {
    const b = novelBooks.value.find(x => `novel:${x.key}` === item.key)
    if (b) void openNovelBook(b)
    return
  }
  const book = comicBooks.value.find(x => `comic:${x.key}` === item.key)
  if (book) openComicDetail(book)
}

function openShowDetail(show: typeof sortedShows.value[number]) {
  if (siteStore.currentSiteId !== show.siteId) {
    siteStore.setCurrentSite(show.siteId)
  }
  router.push(`/detail/${encodeURIComponent(show.videoId)}`)
}

function openComicDetail(book: typeof comicBooks.value[number]) {
  router.push({ path: '/comic/detail', query: { site: book.site, bookId: book.comicId, title: book.title } })
}

async function deleteComicBook(book: typeof comicBooks.value[number]) {
  const ok = window.confirm(`删除「${book.title}」的本地缓存？此操作不可撤销。`)
  if (!ok) return
  await removeComicBook(book.site, book.comicId, book.title)
  onRemoved()
}

/** 统一行播放动作（视频走缓存直连播放链；音乐走已下载播放） */
function playUnified(item: UnifiedItem) {
  if (item.kind === 'video') {
    const show = sortedShows.value.find(s => `video:${s.siteId}:${s.videoId}` === item.key)
    if (show && show.completedEpisodes > 0) playCachedShowViaRoute(show, router)
    return
  }
  if (item.kind === 'music') {
    const entry = downloadedSongs.value.find(e => `music:${e.key}` === item.key)
    if (entry) playDownloaded(entry.song)
  }
}

function canPlayUnified(item: UnifiedItem): boolean {
  if (item.kind === 'music') return true
  if (item.kind === 'video') {
    const show = sortedShows.value.find(s => `video:${s.siteId}:${s.videoId}` === item.key)
    return !!show && show.completedEpisodes > 0
  }
  return false
}

/** 统一行删除动作（按类型分流到各自删除链，全部带确认） */
async function deleteUnified(item: UnifiedItem) {
  if (item.kind === 'video') {
    const show = sortedShows.value.find(s => `video:${s.siteId}:${s.videoId}` === item.key)
    if (!show) return
    const ok = window.confirm(`删除「${show.videoName}」的全部本地缓存（共 ${show.totalEpisodes} 集）？此操作不可撤销。`)
    if (!ok) return
    removeShow(show.siteId, show.videoId)
    onRemoved()
    return
  }
  if (item.kind === 'music') {
    const entry = downloadedSongs.value.find(e => `music:${e.key}` === item.key)
    if (entry) await deleteDownload(entry)
    return
  }
  if (item.kind === 'novel') {
    const b = novelBooks.value.find(x => `novel:${x.key}` === item.key)
    if (b) await deleteNovelBook(b)
    return
  }
  const book = comicBooks.value.find(x => `comic:${x.key}` === item.key)
  if (book) await deleteComicBook(book)
}

function formatBytes(n: number): string {
  if (!n) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let i = 0
  let v = n
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

function formatDate(ts: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

async function openCacheFolder() {
  try {
    const err = await openCachePath('zplayer-cache')
    // 平台未开放（Tauri P2 等壳）时 err 为错误消息或 reject——给用户反馈而非静默（审核 I-P0）
    if (err) message.warning(err)
  }
  catch (err) {
    message.warning(err instanceof Error ? err.message : String(err))
  }
}

async function exportCache(scope: CacheExportScope = 'all') {
  if (exportingScope.value) return
  exportingScope.value = scope
  try {
    if (!(getDesktopPlatform().capabilities.videoCache || getDesktopPlatform().capabilities.legacyServices)) throw new Error('缓存导出仅支持桌面端')
    const result = await getDesktopPlatform().legacy.invoke('zplayer-cache:export', { scope }) as { canceled?: boolean, target?: string }
    if (result?.canceled) return
    if (!result?.target) throw new Error('缓存导出失败')
    message.success(`${scope === 'all' ? '全部缓存' : '该类型缓存'}已导出到：${result.target}`)
  }
  catch (error: unknown) {
    message.error(error instanceof Error ? error.message : '缓存导出失败')
  }
  finally {
    exportingScope.value = null
  }
}

function onRemoved() {
  void videoStore.refreshDiskInfo(true)
}

function playDownloaded(song: MusicSong) {
  player.playSong(song, downloadedSongs.value.map((d: DownloadedSong) => d.song))
}

async function deleteDownload(entry: DownloadedSong) {
  const ok = window.confirm(`删除「${entry.song.title}」的本地缓存？此操作不可撤销。`)
  if (!ok) return
  await removeDownloadedSong(entry.song)
}

async function openNovelBook(b: CachedNovelBook) {
  // 优先续读：本地阅读历史有上次章节（且该章已缓存，离线才能打开）
  const last = novelHistory.getLastChapter(b.site, b.bookId)
  if (last && novelStore.isChapterCached(b.site, b.bookId, last.chapterId)) {
    router.push({ path: '/novel/reader', query: { site: b.site, bookId: b.bookId, chapterId: last.chapterId, title: b.title, author: b.author || '' } })
    return
  }
  // 无历史：读缓存目录第一章（离线也能进阅读器）
  const catalog = await readNovelBookCatalog(b.site, b.bookId, b.title)
  const first = catalog?.chapters?.[0]
  if (first) {
    router.push({ path: '/novel/reader', query: { site: b.site, bookId: b.bookId, chapterId: first.id, title: b.title, author: b.author || '' } })
    return
  }
  router.push({ path: '/novel/detail', query: { site: b.site, bookId: b.bookId, title: b.title, author: b.author || '' } })
}

async function deleteNovelBook(b: CachedNovelBook) {
  const ok = window.confirm(`删除「${b.title}」的本地缓存？此操作不可撤销。`)
  if (!ok) return
  await removeNovelBook(b.site, b.bookId, b.title)
}

async function clearAllNovels() {
  const ok = window.confirm('清除全部小说缓存？此操作不可撤销。')
  if (!ok) return
  await clearNovelCache()
}

async function clearAllVideos() {
  const ok = window.confirm('清除全部视频缓存？此操作不可撤销。')
  if (!ok) return
  await clearAllVideosCache()
  onRemoved()
}

onMounted(() => {
  cleanupLegacyCache()
  void videoStore.refreshDiskInfo(true)
})
</script>

<template>
  <div class="cache-manager">
    <!-- 存储概览（设计稿 Storage Overview：大数值 + 分类分段条 + 任务统计） -->
    <CacheOverview
      :total-bytes="totalBytes"
      :disk-total-bytes="videoStore.diskTotalBytes"
      :disk-free-bytes="videoStore.diskFreeBytes"
      :segments="usageSegments"
      :stats="taskStats"
    />

    <!-- 工具栏（设计稿 Cache Toolbar：类型 chips + 搜索 + 导出清单） -->
    <div class="cache-toolbar">
      <div class="toolbar-tabs">
        <button
          v-for="t in tabDefs"
          :key="t.key"
          class="cache-tab"
          :class="{ active: activeTab === t.key }"
          @click="activeTab = t.key"
        >{{ t.label }} <span class="tab-count">{{ t.count }}</span></button>
      </div>
      <span class="toolbar-spacer" aria-hidden="true"></span>
      <div class="cache-search">
        <n-icon :size="14"><SearchOutline /></n-icon>
        <input
          v-model="searchKw"
          type="text"
          class="cache-search-input"
          placeholder="搜索缓存内容"
          aria-label="搜索缓存内容"
        >
      </div>
      <button
        class="toolbar-btn"
        :disabled="!totalBytes || exportingScope !== null"
        @click="exportCache()"
      >
        <n-icon :size="13"><DownloadOutline /></n-icon>
        {{ exportingScope === 'all' ? '导出中…' : '导出清单' }}
      </button>
    </div>

    <!-- 主体：条目面板 + 策略/建议侧栏（设计稿 Cache Body） -->
    <div class="cache-body">
      <section class="items-panel">
        <!-- 全部：四类统一扁平行 -->
        <div v-if="activeTab === 'all'" class="unified-list">
          <div class="list-header">
            <span class="lh-col lh-col--info">缓存内容</span>
            <span class="lh-col lh-col--size">大小</span>
            <span class="lh-col lh-col--status">状态 / 进度</span>
            <span class="lh-col lh-col--actions">操作</span>
          </div>
          <button
            v-for="item in unifiedItems"
            :key="item.key"
            class="u-row"
            :title="item.kind === 'video' ? '查看详情' : item.kind === 'music' ? '播放' : '打开'"
            @click="openUnified(item)"
          >
            <span class="u-icon" :class="`u-icon--${item.kind}`">
              <n-icon :size="15">
                <FilmOutline v-if="item.kind === 'video'" />
                <MusicalNotesOutline v-else-if="item.kind === 'music'" />
                <BookOutline v-else-if="item.kind === 'novel'" />
                <ImageOutline v-else />
              </n-icon>
            </span>
            <span class="u-info">
              <span class="u-title">{{ item.title }}</span>
              <span class="u-meta">{{ item.meta }}</span>
            </span>
            <span class="u-size">{{ formatBytes(item.size) }}</span>
            <span class="u-progress-col">
              <span class="u-status-row">
                <span class="u-status" :class="`u-status--${item.status.tone}`">{{ item.status.label }}</span>
                <span class="u-pct">{{ item.status.pct != null ? `${item.status.pct}%` : '—' }}</span>
              </span>
              <span class="u-progress-track">
                <span class="u-progress-fill" :class="`u-progress-fill--${item.status.tone}`" :style="{ width: `${item.status.pct ?? 0}%` }"></span>
              </span>
            </span>
            <span class="u-actions" @click.stop>
              <button
                v-if="item.kind === 'video' && canPlayUnified(item)"
                class="u-act"
                title="播放"
                aria-label="播放"
                @click="playUnified(item)"
              >
                <n-icon :size="14"><PlayOutline /></n-icon>
              </button>
              <button
                v-else-if="item.kind === 'music'"
                class="u-act"
                title="播放"
                aria-label="播放"
                @click="playUnified(item)"
              >
                <n-icon :size="14"><PlayOutline /></n-icon>
              </button>
              <button
                class="u-act u-act--danger"
                title="删除"
                aria-label="删除"
                @click="deleteUnified(item)"
              >
                <n-icon :size="14"><TrashOutline /></n-icon>
              </button>
            </span>
          </button>
          <EmptyState
            v-if="!unifiedItems.length"
            :icon="searchKw ? SearchOutline : FilmOutline"
            :title="searchKw ? '没有匹配的缓存' : '还没有缓存内容'"
            :hint="searchKw ? '换个关键词试试' : '视频、音乐、小说、漫画的离线内容都会出现在这里'"
          />
        </div>

        <!-- ===== 视频 ===== -->
        <div v-else-if="activeTab === 'video'" class="tab-pane-inner">
        <div class="tab-toolbar">
          <span class="tab-toolbar-label">视频缓存<span v-if="videoStore.totalBytes" class="tab-toolbar-meta"> · {{ formatBytes(videoStore.totalBytes) }}</span></span>
          <div class="toolbar-actions">
            <n-button
              size="small"
              quaternary
              :loading="exportingScope === 'video'"
              :disabled="!videoStore.totalBytes || (exportingScope !== null && exportingScope !== 'video')"
              @click="exportCache('video')"
            >导出本类</n-button>
          <n-button size="small" type="error" ghost :disabled="!sortedShows.length" @click="clearAllVideos">清除全部</n-button>
          </div>
        </div>
        <section v-if="downloadingShows.length" class="cache-section">
          <div class="section-header">
            <h3 class="section-title font-display">正在下载</h3>
            <span class="section-count">{{ downloadingShows.length }}</span>
          </div>
          <div class="show-list">
            <CacheShowCard
              v-for="show in downloadingShows"
              :key="`${show.siteId}::${show.videoId}`"
              :show="show"
              @removed="onRemoved"
            />
          </div>
        </section>

        <section v-if="cachedShows.length" class="cache-section">
          <div class="section-header">
            <h3 class="section-title font-display">已缓存</h3>
            <span class="section-count">{{ cachedShows.length }}</span>
          </div>
          <div class="show-list">
            <CacheShowCard
              v-for="show in cachedShows"
              :key="`${show.siteId}::${show.videoId}`"
              :show="show"
              @removed="onRemoved"
            />
          </div>
        </section>

        <!-- 导出 mp4（ffmpeg remux：manifest+分片 → 单文件，无转码）；无可导出项时整块隐藏，空态交给上方 EmptyState -->
        <section v-if="mp4Loading || mp4Items.length" class="cache-section mp4-export-section">
          <div class="section-header">
            <h3 class="section-title font-display">导出 MP4</h3>
            <span class="section-count">{{ mp4Items.length }}</span>
            <n-button class="mp4-refresh" size="small" quaternary :loading="mp4Loading" @click="loadMp4Exportables">刷新</n-button>
          </div>
          <div v-if="mp4Loading && !mp4Groups.length" class="mp4-skel-list">
            <div v-for="i in 3" :key="i" class="mp4-skel-row">
              <div class="mp4-skel mp4-skel-name"></div>
              <div class="mp4-skel mp4-skel-bar"></div>
            </div>
          </div>
          <div v-else class="mp4-groups">
            <div v-for="group in mp4Groups" :key="group.showName" class="mp4-group">
              <button
                class="mp4-group-head"
                type="button"
                :aria-expanded="!foldedShows.has(group.showName)"
                @click="toggleMp4Fold(group.showName)"
              >
                <n-icon class="mp4-fold" :class="{ folded: foldedShows.has(group.showName) }"><ChevronDownOutline /></n-icon>
                <span class="mp4-group-name">{{ group.showName }}</span>
                <span class="mp4-group-meta">{{ group.items.length }} 集 · {{ formatBytes(group.totalSize) }}</span>
              </button>
              <div v-if="!foldedShows.has(group.showName)" class="mp4-rows">
                <div v-for="item in group.items" :key="item.manifestAbs" class="mp4-row">
                  <div class="mp4-row-name" :title="item.epName">{{ item.epName }}</div>
                  <div v-if="isMp4Exporting(item)" class="mp4-row-progress">
                    <div class="mp4-row-track">
                      <div class="mp4-row-fill" :style="{ width: `${mp4Progress[item.manifestAbs] || 0}%` }"></div>
                    </div>
                    <span class="mp4-row-pct">{{ mp4Progress[item.manifestAbs] || 0 }}%</span>
                  </div>
                  <div v-else class="mp4-row-size">{{ formatBytes(item.sizeHint) }}</div>
                  <div class="mp4-row-actions">
                    <n-button v-if="!isMp4Exporting(item)" size="small" type="primary" ghost @click="exportMp4(item)">导出</n-button>
                    <n-button v-else size="small" type="warning" ghost @click="cancelMp4(item)">取消</n-button>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div class="set-hint">remux 无转码（速度约等于文件拷贝）；mkv 等容器直封装，个别编码不兼容播放器时属预期。</div>
        </section>

        <div v-if="!filteredShows.length" class="cache-empty">
          <EmptyState
            :icon="searchKw ? SearchOutline : FilmOutline"
            :title="searchKw ? '没有匹配的视频缓存' : '还没有视频缓存'"
            :hint="searchKw ? '换个关键词试试' : '在影片详情页或播放页点击「缓存」，下载后即可离线观看'"
            action-label="去浏览影片"
            :action-handler="() => router.push('/')"
          />
        </div>
      </div>

      <!-- ===== 音乐 ===== -->
      <div v-else-if="activeTab === 'music'" class="tab-pane-inner">
        <div class="tab-toolbar">
          <span class="tab-toolbar-label">本地下载<span v-if="downloadStore.totalDownloadedBytes" class="tab-toolbar-meta"> · {{ formatBytes(downloadStore.totalDownloadedBytes) }}</span></span>
          <n-button
            size="small"
            quaternary
            :loading="exportingScope === 'music'"
            :disabled="!downloadStore.totalDownloadedBytes || (exportingScope !== null && exportingScope !== 'music')"
            @click="exportCache('music')"
          >导出本类</n-button>
        </div>
        <div v-if="filteredSongs.length" class="download-list">
          <div
            v-for="entry in filteredSongs"
            :key="entry.key"
            class="download-item"
            @dblclick="playDownloaded(entry.song)"
          >
            <div class="dl-cover">
              <img v-if="entry.song.cover" :src="resolveImageSrc(entry.song.cover)" loading="lazy" :alt="entry.song.title" />
              <div v-else class="dl-cover-empty"><n-icon><MusicalNotesOutline /></n-icon></div>
              <span class="dl-play" @click.stop="playDownloaded(entry.song)"><n-icon size="16"><PlayOutline /></n-icon></span>
            </div>
            <div class="dl-meta">
              <div class="dl-title">{{ entry.song.title || '未知歌曲' }}</div>
              <div class="dl-sub">{{ entry.song.artist || '未知歌手' }} · {{ entry.song.source }}</div>
            </div>
            <div class="dl-info">
              <span class="dl-size">{{ formatBytes(entry.fileSize) }}</span>
              <span class="dl-quality">{{ QUALITY_LABEL[entry.quality] || entry.quality }}</span>
              <span class="dl-date">{{ formatDate(entry.downloadedAt) }}</span>
            </div>
            <n-button
              quaternary circle size="small"
              type="error"
              title="删除本地文件"
              aria-label="删除本地文件"
              @click.stop="deleteDownload(entry)"
            >
              <template #icon><n-icon><TrashOutline /></n-icon></template>
            </n-button>
          </div>
        </div>
        <div v-else class="cache-empty">
          <EmptyState
            :icon="searchKw ? SearchOutline : MusicalNotesOutline"
            :title="searchKw ? '没有匹配的音乐缓存' : '还没有音乐缓存'"
            :hint="searchKw ? '换个关键词试试' : '在歌曲列表里点下载按钮，文件会出现在这里方便离线播放'"
            action-label="去音乐库"
            :action-handler="() => router.push('/music')"
          />
        </div>
      </div>

      <!-- ===== 小说（Phase 2） ===== -->
      <div v-else-if="activeTab === 'novel'" class="tab-pane-inner">
        <div class="tab-toolbar">
          <span class="tab-toolbar-label">小说缓存<span v-if="novelStore.totalBytes" class="tab-toolbar-meta"> · {{ formatBytes(novelStore.totalBytes) }}</span></span>
          <div class="toolbar-actions">
            <n-button
              size="small"
              quaternary
              :loading="exportingScope === 'novel'"
              :disabled="!novelStore.totalBytes || (exportingScope !== null && exportingScope !== 'novel')"
              @click="exportCache('novel')"
            >导出本类</n-button>
          <n-button size="small" type="error" ghost :disabled="!novelBooks.length" @click="clearAllNovels">清除全部</n-button>
          </div>
        </div>
        <div v-if="filteredNovels.length" class="download-list">
          <div
            v-for="b in filteredNovels"
            :key="b.key"
            class="download-item"
            title="点击打开阅读"
            @click="openNovelBook(b)"
          >
            <div class="dl-cover">
              <img v-if="b.coverUrl" :src="resolveImageSrc(b.coverUrl)" loading="lazy" :alt="b.title" />
              <div v-else class="dl-cover-empty"><n-icon><BookOutline /></n-icon></div>
            </div>
            <div class="dl-meta">
              <div class="dl-title">{{ b.title }}</div>
              <div class="dl-sub">{{ b.author || '未知作者' }} · {{ b.chapterCount }} 章</div>
            </div>
            <div class="dl-info">
              <span class="dl-size">{{ formatBytes(b.totalBytes) }}</span>
              <span class="dl-date">{{ formatDate(b.lastAccessedAt || b.updatedAt) }}</span>
            </div>
            <n-button
              quaternary circle size="small"
              type="error"
              title="删除本地缓存"
              aria-label="删除本地缓存"
              @click.stop="deleteNovelBook(b)"
            >
              <template #icon><n-icon><TrashOutline /></n-icon></template>
            </n-button>
          </div>
        </div>
        <div v-else class="cache-empty">
          <EmptyState
            :icon="searchKw ? SearchOutline : BookOutline"
            :title="searchKw ? '没有匹配的小说缓存' : '还没有小说缓存'"
            :hint="searchKw ? '换个关键词试试' : '详情页可「缓存全书」，阅读页可「缓存本章」；开启自动缓存后开书直接读，不用再走流量'"
            action-label="去书架看看"
            :action-handler="() => router.push('/novel')"
          />
        </div>
      </div>

      <!-- ===== 漫画 ===== -->
      <div v-else-if="activeTab === 'comic'" class="tab-pane-inner">
        <ComicCachePanel
          :filter="searchKw"
          :exporting="exportingScope === 'comic'"
          :export-disabled="!comicStore.totalBytes || (exportingScope !== null && exportingScope !== 'comic')"
          @export="exportCache('comic')"
          @removed="onRemoved"
        />
      </div>
      </section>

      <aside class="cache-aside">
        <CachePolicyCard />
        <CacheAdviceCard @cleaned="onRemoved" />
      </aside>
    </div>
  </div>
</template>

<style scoped>
.cache-manager {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

/* 存储概览 */
.storage-card {
  padding: 16px 20px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.storage-row {
  display: flex;
  align-items: center;
  gap: 32px;
  margin-bottom: 12px;
}
.storage-stat {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.storage-action {
  margin-left: auto;
}
.storage-label {
  font-size: 11px;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.storage-value {
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
}
.storage-bar {
  height: 6px;
  border-radius: 999px;
  background: var(--bg-elevated);
  overflow: hidden;
}
.storage-bar-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--accent), var(--accent-pressed));
  transition: width 0.3s ease;
}

/* Tabs */
/* 分组 */
.cache-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.section-header {
  display: flex;
  align-items: center;
  gap: 10px;
}
.section-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
}
.section-count {
  min-width: 22px;
  text-align: center;
  font-size: 12px;
  font-weight: 600;
  color: var(--accent);
  background: var(--accent-bg);
  padding: 2px 8px;
  border-radius: 999px;
  font-variant-numeric: tabular-nums;
}
.show-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* 导出 mp4（按剧分组 + 集行；进度条复用全页 6px 胶囊语言） */
.mp4-export-section { gap: 10px; }
.mp4-refresh { margin-left: auto; }
.mp4-groups { display: flex; flex-direction: column; }
.mp4-group + .mp4-group { margin-top: 2px; }
.mp4-group-head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border: none;
  background: none;
  border-radius: 8px;
  cursor: pointer;
  text-align: left;
  color: inherit;
  font: inherit;
  transition: background 0.14s;
}
.mp4-group-head:hover { background: var(--bg-hover); }
.mp4-fold {
  color: var(--text-muted);
  font-size: 14px;
  transition: transform 0.15s;
  flex-shrink: 0;
}
.mp4-fold.folded { transform: rotate(-90deg); }
.mp4-group-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mp4-group-meta {
  margin-left: auto;
  font-size: 12px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.mp4-rows {
  display: flex;
  flex-direction: column;
  padding: 0 10px 4px 28px;
}
.mp4-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 190px auto;
  align-items: center;
  gap: 14px;
  padding: 6px 10px;
  border-radius: 8px;
  transition: background 0.14s;
}
.mp4-row:hover { background: var(--bg-hover); }
.mp4-row-name {
  font-size: 13px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mp4-row-size {
  font-size: 12px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
  text-align: right;
}
.mp4-row-progress { display: flex; align-items: center; gap: 8px; }
.mp4-row-track {
  flex: 1;
  height: 6px;
  border-radius: 999px;
  background: var(--bg-elevated);
  overflow: hidden;
}
.mp4-row-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--accent);
  transition: width 0.3s ease;
}
.mp4-row-pct {
  font-size: 12px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
  min-width: 34px;
  text-align: right;
}
.mp4-row-actions { display: flex; justify-content: flex-end; }
.mp4-skel-list { display: flex; flex-direction: column; gap: 2px; }
.mp4-skel-row { display: flex; align-items: center; gap: 14px; padding: 8px 10px; }
.mp4-skel { height: 12px; border-radius: 6px; background: var(--bg-elevated); }
.mp4-skel-name { width: 36%; }
.mp4-skel-bar { width: 18%; }
.set-hint { font-size: 12px; color: var(--text-muted); }

/* 音乐下载列表 */
.tab-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}
.toolbar-actions { display: flex; align-items: center; gap: 8px; }
.tab-toolbar-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
}
.tab-toolbar-meta {
  color: var(--text-muted);
  font-weight: 400;
}
.download-list { display: flex; flex-direction: column; gap: 4px; }
.download-item {
  display: grid;
  grid-template-columns: 46px minmax(0, 1fr) auto 32px;
  align-items: center;
  gap: 14px;
  padding: 7px 12px;
  border-radius: 8px;
  cursor: pointer;
  transition: background 0.14s;
}
.download-item:hover { background: var(--bg-hover); }
.dl-cover {
  position: relative;
  width: 46px;
  height: 46px;
  border-radius: 8px;
  overflow: hidden;
  background: var(--bg-elevated);
}
.dl-cover img { width: 100%; height: 100%; object-fit: cover; }
.dl-cover-empty {
  width: 100%; height: 100%;
  display: flex; align-items: center; justify-content: center;
  color: var(--text-muted);
  background: linear-gradient(145deg, var(--bg-elevated), var(--bg-active));
}
.dl-play {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.45);
  color: #fff;
  opacity: 0;
  transition: opacity 0.14s;
}
.download-item:hover .dl-play { opacity: 1; }
.dl-meta { min-width: 0; }
.dl-title {
  font-size: 14px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dl-sub {
  font-size: 12px;
  color: var(--text-muted);
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dl-info {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.dl-quality {
  color: var(--accent);
  background: var(--accent-bg);
  padding: 1px 8px;
  border-radius: 999px;
  font-weight: 600;
}
.dl-date {
  color: var(--text-muted);
}

/* 空状态（EmptyState 自带 56px 垂直留白与 hint，容器不再叠加） */
.cache-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
</style>

<style scoped>
/* ===== 设计稿对齐层（Storage Overview / Cache Toolbar / Cache Body / 统一行 / Aside） ===== */
.cache-manager {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

/* 工具栏 */
.cache-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}
.cache-tabs, .toolbar-tabs { display: flex; gap: 7px; flex-wrap: wrap; }
.cache-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 11px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: none;
  color: var(--text-muted);
  font-size: 12.5px;
  font-family: var(--font-body);
  cursor: pointer;
  white-space: nowrap;
  transition: all var(--duration-fast, 150ms);
}
.cache-tab:hover { color: var(--text-secondary); }
.cache-tab.active {
  background: var(--accent-bg);
  color: var(--accent);
  font-weight: 600;
}
.tab-count { font-size: 11px; opacity: 0.75; font-variant-numeric: tabular-nums; }
.toolbar-spacer { flex: 1; min-width: 8px; }
.cache-search {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 220px;
  height: 34px;
  padding: 0 10px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 8px;
  color: var(--text-muted);
  flex-shrink: 0;
}
.cache-search:focus-within { border-color: var(--border-active); }
.cache-search-input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 12.5px;
  font-family: var(--font-body);
}
.cache-search-input::placeholder { color: var(--text-muted); }
.toolbar-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12.5px;
  font-family: var(--font-body);
  cursor: pointer;
  white-space: nowrap;
  transition: all var(--duration-fast, 150ms);
}
.toolbar-btn:hover:not(:disabled) { color: var(--text-primary); border-color: var(--border-hover); }
.toolbar-btn:disabled { opacity: 0.4; cursor: not-allowed; }

/* 主体两栏 */
.cache-body {
  flex: 1;
  display: flex;
  gap: 24px;
  align-items: stretch;
}
.items-panel {
  flex: 1;
  min-width: 0;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 8px 16px 12px;
}
.tab-pane-inner { padding-top: 6px; }
.cache-aside {
  width: 380px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 20px;
}
.cache-aside > * { flex-shrink: 0; }

/* 全部 tab 统一行 */
.unified-list { display: flex; flex-direction: column; }
.list-header {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 10px 8px;
  border-bottom: 1px solid var(--border);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
}
.lh-col--info { flex: 1; min-width: 0; }
.lh-col--size { width: 88px; flex-shrink: 0; }
.lh-col--status { width: 300px; flex-shrink: 0; }
.lh-col--actions { width: 88px; flex-shrink: 0; text-align: right; }
.u-row {
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  padding: 9px 8px;
  border: 0;
  border-bottom: 1px solid var(--border);
  background: none;
  cursor: pointer;
  text-align: left;
  font-family: var(--font-body);
  transition: background var(--duration-fast, 150ms);
}
.u-row:hover { background: var(--bg-hover); }
.u-row:last-child { border-bottom: 0; }
.u-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 8px;
  background: var(--bg-elevated);
  color: var(--accent);
  flex-shrink: 0;
}
.u-icon--music { color: var(--accent-secondary); }
.u-icon--novel { color: #5B8FA8; }
.u-icon--comic { color: #42B8A0; }
.u-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.u-title {
  font-size: 13.5px;
  font-weight: 500;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.u-meta {
  font-size: 11.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.u-size {
  width: 88px;
  flex-shrink: 0;
  font-size: 12px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}
.u-progress-col { width: 300px; flex-shrink: 0; display: flex; flex-direction: column; gap: 5px; }
.u-status-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.u-status { font-size: 11.5px; font-weight: 500; white-space: nowrap; }
.u-status--busy { color: var(--accent); }
.u-status--ok { color: #34D399; }
.u-status--warn { color: var(--warning-fg); }
.u-pct { font-size: 11px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.u-progress-track {
  height: 4px;
  border-radius: 2px;
  background: var(--bg-elevated);
  overflow: hidden;
}
.u-progress-fill { height: 100%; border-radius: 2px; background: var(--accent); transition: width 0.3s ease; }
.u-progress-fill--ok { background: #34D399; }
.u-progress-fill--warn { background: color-mix(in oklab, var(--warning-fg) 80%, white); }
.u-actions { display: flex; align-items: center; justify-content: flex-end; gap: 6px; width: 88px; flex-shrink: 0; }
.u-act {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 7px;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
  transition: all var(--duration-fast, 150ms);
}
.u-act:hover { color: var(--text-primary); background: var(--bg-hover); }
.u-act--danger { color: color-mix(in oklab, var(--danger) 75%, var(--text-secondary)); }
.u-act--danger:hover { color: var(--danger); background: color-mix(in oklab, var(--danger) 10%, transparent); }

/* 窄面板：侧栏退到下方 */
@media (max-width: 1240px) {
  .cache-body { flex-direction: column; }
  .cache-aside {
    width: auto;
    flex-direction: row;
    flex-wrap: wrap;
  }
  .cache-aside > * { flex: 1 1 320px; }
}
</style>
