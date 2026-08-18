<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NEmpty, NTabs, NTabPane, NIcon } from 'naive-ui'
import { MusicalNotesOutline, PlayOutline, TrashOutline, BookOutline } from '@vicons/ionicons5'
import type { MusicSong } from '@zplayer/shared/music'
import { QUALITY_LABEL } from '@zplayer/shared/music'
import { useVideoCacheStore } from '@/stores/video-cache'
import { useVideoCache } from '@/composables/useVideoCache'
import { useMusicDownloadStore } from '@/stores/music-download'
import type { DownloadedSong } from '@/stores/music-download'
import { removeDownloadedSong } from '@/utils/music-download'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { resolveImageSrc } from '@/composables/useFetchImage'
import { openCachePath } from '@/utils/video-cache/fs'
import { useNovelHistoryStore } from '@zplayer/shared/novel'
import { useNovelCacheStore } from '@/stores/novel-cache'
import type { CachedNovelBook } from '@/stores/novel-cache'
import { removeNovelBook, clearNovelCache, readNovelBookCatalog } from '@/utils/novel-cache'
import CacheShowCard from '@/components/CacheShowCard.vue'
import { clearComicCache, readComicBookCatalog, removeComicBook } from '@/utils/comic-cache'
import { useComicCacheStore } from '@/stores/comic-cache'

defineOptions({ name: 'CacheManager' })

const router = useRouter()
const videoStore = useVideoCacheStore()
const { shows, cleanupLegacyCache, clearAll: clearAllVideosCache } = useVideoCache()
const downloadStore = useMusicDownloadStore()
const player = useMusicPlayer()
const novelStore = useNovelCacheStore()
const novelHistory = useNovelHistoryStore()
const comicStore = useComicCacheStore()

const activeTab = ref<'video' | 'music' | 'novel' | 'comic'>('video')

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
const comicBooks = computed(() => comicStore.cachedBooks)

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
  const err = await openCachePath('zplayer-cache')
  if (err) console.warn('[cache] openCachePath:', err)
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

async function openComicBook(book: typeof comicBooks.value[number]) {
  const cached = comicStore.getCachedChapters(book.site, book.comicId)
  const catalog = await readComicBookCatalog(book.site, book.comicId, book.title)
  const ordered = catalog?.chapters?.length
    ? catalog.chapters.filter(chapter => cached.some(item => item.chapterId === chapter.id))
    : [...cached].sort((a, b) => a.updatedAt - b.updatedAt)
  const chapter = ordered[0]
  if (!chapter) {
    router.push({ path: '/comic/detail', query: { site: book.site, bookId: book.comicId, title: book.title } })
    return
  }
  router.push({
    path: '/comic/reader',
    query: {
      site: book.site,
      bookId: book.comicId,
      chapterId: 'id' in chapter ? chapter.id : chapter.chapterId,
      title: book.title,
      authors: book.author || '',
      groupId: ('groupId' in chapter ? chapter.groupId : '') || catalog?.book.groups[0]?.id || '',
    },
  })
}

async function deleteComicBook(book: typeof comicBooks.value[number]) {
  const ok = window.confirm(`删除「${book.title}」的本地缓存？此操作不可撤销。`)
  if (!ok) return
  await removeComicBook(book.site, book.comicId, book.title)
}

async function clearAllComics() {
  const ok = window.confirm('清除全部漫画缓存？此操作不可撤销。')
  if (!ok) return
  await clearComicCache()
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
          <n-button size="small" quaternary @click="openCacheFolder">打开目录</n-button>
        </div>
      </div>
      <div class="storage-bar">
        <div class="storage-bar-fill" :style="{ width: `${diskPct}%` }"></div>
      </div>
    </div>

    <n-tabs v-model:value="activeTab" type="line" animated class="cache-tabs">
      <!-- ===== 视频 ===== -->
      <n-tab-pane name="video" :tab="`视频 (${sortedShows.length})`">
        <div class="tab-toolbar">
          <span class="tab-toolbar-label">视频缓存<span v-if="videoStore.totalBytes" class="tab-toolbar-meta"> · {{ formatBytes(videoStore.totalBytes) }}</span></span>
          <n-button size="small" type="error" ghost :disabled="!sortedShows.length" @click="clearAllVideos">清除全部</n-button>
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

        <div v-if="!sortedShows.length" class="cache-empty">
          <n-empty description="暂无视频缓存">
            <template #extra>
              <n-button size="small" type="primary" @click="router.push('/')">去浏览影片</n-button>
            </template>
          </n-empty>
          <p class="cache-empty-hint">在影片详情页或播放页点击「缓存」，下载后即可离线观看</p>
        </div>
      </n-tab-pane>

      <!-- ===== 音乐 ===== -->
      <n-tab-pane name="music" :tab="`音乐 (${downloadedSongs.length})`">
        <div class="tab-toolbar">
          <span class="tab-toolbar-label">本地下载<span v-if="downloadStore.totalDownloadedBytes" class="tab-toolbar-meta"> · {{ formatBytes(downloadStore.totalDownloadedBytes) }}</span></span>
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
          <n-empty description="暂无音乐缓存">
            <template #extra>
              <n-button size="small" type="primary" @click="router.push('/music')">去音乐库</n-button>
            </template>
          </n-empty>
          <p class="cache-empty-hint">在歌曲列表点击下载按钮，即可离线收听</p>
        </div>
      </n-tab-pane>

      <!-- ===== 小说（Phase 2） ===== -->
      <n-tab-pane name="novel" :tab="`小说 (${novelBooks.length})`">
        <div class="tab-toolbar">
          <span class="tab-toolbar-label">小说缓存<span v-if="novelStore.totalBytes" class="tab-toolbar-meta"> · {{ formatBytes(novelStore.totalBytes) }}</span></span>
          <n-button size="small" type="error" ghost :disabled="!novelBooks.length" @click="clearAllNovels">清除全部</n-button>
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
          <n-empty description="暂无小说缓存">
            <template #extra>
              <n-button size="small" type="primary" @click="router.push('/novel')">去小说库</n-button>
            </template>
          </n-empty>
          <p class="cache-empty-hint">详情页「缓存全书」批量缓存 / 阅读页「缓存本章」单章缓存</p>
        </div>
      </n-tab-pane>

      <!-- ===== 漫画 ===== -->
      <n-tab-pane name="comic" :tab="`漫画 (${comicBooks.length})`">
        <div class="tab-toolbar">
          <span class="tab-toolbar-label">漫画缓存<span v-if="comicStore.totalBytes" class="tab-toolbar-meta"> · {{ formatBytes(comicStore.totalBytes) }}</span></span>
          <n-button size="small" type="error" ghost :disabled="!comicBooks.length" @click="clearAllComics">清除全部</n-button>
        </div>
        <div v-if="comicBooks.length" class="download-list">
          <div
            v-for="book in comicBooks"
            :key="book.key"
            class="download-item"
            title="点击打开阅读"
            @click="openComicBook(book)"
          >
            <div class="dl-cover">
              <img v-if="book.coverUrl" :src="resolveImageSrc(book.coverUrl)" loading="lazy" :alt="book.title" />
              <div v-else class="dl-cover-empty"><n-icon><BookOutline /></n-icon></div>
            </div>
            <div class="dl-meta">
              <div class="dl-title">{{ book.title }}</div>
              <div class="dl-sub">{{ book.author || '未知作者' }} · {{ book.chapterCount }} 话</div>
            </div>
            <div class="dl-info">
              <span class="dl-size">{{ formatBytes(book.totalBytes) }}</span>
              <span class="dl-date">{{ formatDate(book.lastAccessedAt || book.updatedAt) }}</span>
            </div>
            <n-button
              quaternary circle size="small"
              type="error"
              title="删除本地缓存"
              aria-label="删除本地缓存"
              @click.stop="deleteComicBook(book)"
            >
              <template #icon><n-icon><TrashOutline /></n-icon></template>
            </n-button>
          </div>
        </div>
        <div v-else class="cache-empty">
          <n-empty description="暂无漫画缓存">
            <template #extra>
              <n-button size="small" type="primary" @click="router.push('/comic')">去漫画库</n-button>
            </template>
          </n-empty>
          <p class="cache-empty-hint">详情页「缓存全本」批量缓存 / 阅读页「缓存本章」单章缓存</p>
        </div>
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

/* 音乐下载列表 */
.tab-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}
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

/* 空状态 */
.cache-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 72px 24px;
}
.cache-empty-hint {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}
</style>
