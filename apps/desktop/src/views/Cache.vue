<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NEmpty } from 'naive-ui'
import { useVideoCacheStore } from '@/stores/video-cache'
import { useVideoCache } from '@/composables/useVideoCache'
import CacheShowCard from '@/components/CacheShowCard.vue'
import { openCachePath } from '@/utils/video-cache/fs'

defineOptions({ name: 'Cache' })

const router = useRouter()
const store = useVideoCacheStore()
const { shows, cleanupLegacyCache } = useVideoCache()

async function openCacheFolder() {
  const err = await openCachePath('zplayer-cache')
  if (err) console.warn('[cache] openCachePath:', err)
}

const sortedShows = computed(() =>
  shows.value.slice().sort((a, b) => b.lastAccessedAt - a.lastAccessedAt),
)
const downloadingShows = computed(() =>
  sortedShows.value.filter(s => s.downloadingEpisodes > 0 || s.queuedEpisodes > 0),
)
const cachedShows = computed(() =>
  sortedShows.value.filter(s => s.downloadingEpisodes === 0 && s.queuedEpisodes === 0),
)
const totalCount = computed(() => sortedShows.value.length)

const diskPct = computed(() => {
  if (!store.diskTotalBytes) return 0
  return Math.min(100, Math.round((store.totalBytes / store.diskTotalBytes) * 100))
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

function onRemoved() {
  void store.refreshDiskInfo(true)
}

onMounted(() => {
  cleanupLegacyCache()
  void store.refreshDiskInfo(true)
})
</script>

<template>
  <div class="cache-page -no-drag">
    <div class="cache-header">
      <div class="cache-header-copy">
        <h2 class="page-title font-display">视频缓存</h2>
        <span class="cache-sep">/</span>
        <span class="cache-desc">已下载的视频可直接离线播放，缓存管理页支持继续下载与删除</span>
      </div>
      <div class="cache-header-actions">
        <n-button v-if="totalCount" size="small" quaternary @click="openCacheFolder">打开目录</n-button>
        <n-button v-if="totalCount" size="small" @click="router.push('/')">去下载</n-button>
      </div>
    </div>

    <!-- 存储概览 -->
    <div class="storage-card">
      <div class="storage-row">
        <div class="storage-stat">
          <span class="storage-label">已占用</span>
          <span class="storage-value">{{ formatBytes(store.totalBytes) }}</span>
        </div>
        <div class="storage-stat">
          <span class="storage-label">磁盘剩余</span>
          <span class="storage-value">{{ store.diskFreeBytes ? formatBytes(store.diskFreeBytes) : '--' }}</span>
        </div>
        <div class="storage-stat">
          <span class="storage-label">磁盘总容量</span>
          <span class="storage-value">{{ store.diskTotalBytes ? formatBytes(store.diskTotalBytes) : '--' }}</span>
        </div>
      </div>
      <div class="storage-bar">
        <div class="storage-bar-fill" :style="{ width: `${diskPct}%` }"></div>
      </div>
    </div>

    <!-- 正在下载 -->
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

    <!-- 已缓存 -->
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

    <!-- 空状态 -->
    <div v-if="!totalCount" class="cache-empty">
      <n-empty description="暂无缓存">
        <template #extra>
          <n-button size="small" type="primary" @click="router.push('/')">去浏览影片</n-button>
        </template>
      </n-empty>
      <p class="cache-empty-hint">在影片详情页或播放页点击「缓存」，下载后即可离线观看</p>
    </div>
  </div>
</template>

<style scoped>
.cache-page {
  padding: 24px;
  max-width: 980px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.cache-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.cache-header-copy {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}
.cache-header-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}
.page-title {
  margin: 0;
  font-size: 18px;
  font-weight: 800;
  color: var(--text-primary);
  flex-shrink: 0;
}
.cache-sep {
  color: var(--text-muted);
  flex-shrink: 0;
}
.cache-desc {
  font-size: 13px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
  gap: 32px;
  margin-bottom: 12px;
}
.storage-stat {
  display: flex;
  flex-direction: column;
  gap: 4px;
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
