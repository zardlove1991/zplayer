<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NTabs, NTabPane, NIcon, useMessage } from 'naive-ui'
import { MusicalNotesOutline, PlayOutline, TrashOutline, BookOutline, FilmOutline, ChevronDownOutline } from '@vicons/ionicons5'
import type { MusicSong } from '@zplayer/shared/music'
import { QUALITY_LABEL } from '@zplayer/shared/music'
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
import CacheShowCard from '@/components/CacheShowCard.vue'
import EmptyState from '@zplayer/app-core/components/EmptyState.vue'
import CachePolicyCard from '@/components/cache/CachePolicyCard.vue'
import ComicCachePanel from '@/components/cache/ComicCachePanel.vue'
import { useComicCacheStore } from '@/stores/comic-cache'

defineOptions({ name: 'CacheManager' })

type CacheExportScope = 'all' | 'video' | 'music' | 'novel' | 'comic'

const router = useRouter()
const message = useMessage()
const videoStore = useVideoCacheStore()
const { shows, cleanupLegacyCache, clearAll: clearAllVideosCache } = useVideoCache()
const downloadStore = useMusicDownloadStore()
const player = useMusicPlayer()
const novelStore = useNovelCacheStore()
const novelHistory = useNovelHistoryStore()
const comicStore = useComicCacheStore()

const activeTab = ref<'video' | 'music' | 'novel' | 'comic'>('video')
const exportingScope = shallowRef<CacheExportScope | null>(null)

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
    // capability 判定（原 window 桥判定收编）：legacy 不可用时 res=undefined，列表静默为空（原降级语义）
    const legacy = getDesktopPlatform().capabilities.legacyServices ? getDesktopPlatform().legacy : undefined
    const res = await legacy?.invoke<any>('zplayer-cache:mp4:list')
    mp4Items.value = res?.ok ? res.items : []
    if (res?.ok === false) message.error(res.error || '扫描失败')
  } finally {
    mp4Loading.value = false
  }
}

async function exportMp4(item: Mp4Exportable) {
  if (!getDesktopPlatform().capabilities.legacyServices) return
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
const downloadingShows = computed(() =>
  sortedShows.value.filter(s => s.downloadingEpisodes > 0 || s.queuedEpisodes > 0),
)
const cachedShows = computed(() =>
  sortedShows.value.filter(s => s.downloadingEpisodes === 0 && s.queuedEpisodes === 0),
)

// === 音乐 ===
const downloadedSongs = computed<DownloadedSong[]>(() =>
  downloadStore.downloadedSongs.slice().sort((a: DownloadedSong, b: DownloadedSong) => b.downloadedAt - a.downloadedAt),
)

// === 小说 ===
const novelBooks = computed(() => novelStore.cachedBooks)

// === 存储概览 ===
const totalBytes = computed(() =>
  videoStore.totalBytes + downloadStore.totalDownloadedBytes + novelStore.totalBytes + comicStore.totalBytes,
)

const diskPct = computed(() => {
  if (!videoStore.diskTotalBytes) return 0
  return Math.min(100, Math.round((totalBytes.value / videoStore.diskTotalBytes) * 100))
})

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
    if (!getDesktopPlatform().capabilities.legacyServices) throw new Error('缓存导出仅支持桌面端')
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
    <!-- 存储概览 -->
    <div class="storage-card">
      <div class="storage-row">
        <div class="storage-stat">
          <span class="storage-label">已占用</span>
          <span class="storage-value">{{ formatBytes(totalBytes) }}</span>
        </div>
        <div class="storage-stat">
          <span class="storage-label">磁盘剩余</span>
          <span class="storage-value">{{ videoStore.diskFreeBytes ? formatBytes(videoStore.diskFreeBytes) : '--' }}</span>
        </div>
        <div class="storage-stat">
          <span class="storage-label">磁盘总容量</span>
          <span class="storage-value">{{ videoStore.diskTotalBytes ? formatBytes(videoStore.diskTotalBytes) : '--' }}</span>
        </div>
        <div class="storage-action">
          <n-button
            size="small"
            quaternary
            :loading="exportingScope === 'all'"
            :disabled="!totalBytes || (exportingScope !== null && exportingScope !== 'all')"
            @click="exportCache()"
          >导出</n-button>
          <n-button size="small" quaternary @click="openCacheFolder">打开目录</n-button>
        </div>
      </div>
      <div class="storage-bar">
        <div class="storage-bar-fill" :style="{ width: `${diskPct}%` }"></div>
      </div>
    </div>

    <CachePolicyCard @cleaned="onRemoved" />

    <n-tabs v-model:value="activeTab" type="line" animated class="cache-tabs">
      <!-- ===== 视频 ===== -->
      <n-tab-pane name="video" :tab="`视频 (${sortedShows.length})`">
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

        <div v-if="!sortedShows.length" class="cache-empty">
          <EmptyState
            :icon="FilmOutline"
            title="还没有视频缓存"
            hint="在影片详情页或播放页点击「缓存」，下载后即可离线观看"
            action-label="去浏览影片"
            :action-handler="() => router.push('/')"
          />
        </div>
      </n-tab-pane>

      <!-- ===== 音乐 ===== -->
      <n-tab-pane name="music" :tab="`音乐 (${downloadedSongs.length})`">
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
        <div v-if="downloadedSongs.length" class="download-list">
          <div
            v-for="entry in downloadedSongs"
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
            :icon="MusicalNotesOutline"
            title="还没有音乐缓存"
            hint="在歌曲列表里点下载按钮，文件会出现在这里方便离线播放"
            action-label="去音乐库"
            :action-handler="() => router.push('/music')"
          />
        </div>
      </n-tab-pane>

      <!-- ===== 小说（Phase 2） ===== -->
      <n-tab-pane name="novel" :tab="`小说 (${novelBooks.length})`">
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
        <div v-if="novelBooks.length" class="download-list">
          <div
            v-for="b in novelBooks"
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
            :icon="BookOutline"
            title="还没有小说缓存"
            hint="详情页可「缓存全书」，阅读页可「缓存本章」；开启自动缓存后开书直接读，不用再走流量"
            action-label="去书架看看"
            :action-handler="() => router.push('/novel')"
          />
        </div>
      </n-tab-pane>

      <!-- ===== 漫画 ===== -->
      <n-tab-pane name="comic" tab="漫画">
        <ComicCachePanel
          :exporting="exportingScope === 'comic'"
          :export-disabled="!comicStore.totalBytes || (exportingScope !== null && exportingScope !== 'comic')"
          @export="exportCache('comic')"
          @removed="onRemoved"
        />
      </n-tab-pane>
    </n-tabs>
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
.cache-tabs {
  min-height: 300px;
}
.cache-tabs :deep(.n-tabs-nav) {
  margin-bottom: 16px;
}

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
