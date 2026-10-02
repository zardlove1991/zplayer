<!-- 视频数据管理 section（原 Settings.vue 内联块，2026-10 桌面壳减重抽组件：纯搬运）。
     「数据同步」按钮需要切到 sync section：经 navigate 事件交 Settings.vue 改 activeSection。 -->
<script setup lang="ts">
import { computed } from 'vue'
import { NButton, useMessage } from 'naive-ui'
import { useSiteStore, useHistoryStore, useFavoriteStore } from '@zplayer/shared/video'
import { useVideoCache } from '../../composables/useVideoCache'
import { useVideoCacheStore } from '../../stores/video-cache'
import { scheduleDataSync } from '../../utils/webdav'

defineOptions({ name: 'VideoDataSettings' })

const emit = defineEmits<{ navigate: [section: string] }>()

const message = useMessage()
const siteStore = useSiteStore()
const historyStore = useHistoryStore()
const favoriteStore = useFavoriteStore()
const cacheStore = useVideoCacheStore()
const { clearAll: clearAllCache } = useVideoCache()

// === 视频搜索历史（Search.vue 存在 localStorage） ===
const VIDEO_SEARCH_HISTORY_KEY = 'zplayer:search-history'
function clearVideoSearchHistory() {
  localStorage.removeItem(VIDEO_SEARCH_HISTORY_KEY)
  message.success('已清除视频搜索历史')
}

// === 视频源管理 ===
function clearAllSites() {
  siteStore.clearSites()
  scheduleDataSync()
  message.success('已清除全部视频源')
}

// === 视频数据清理 ===
const cacheEntryCount = computed(() => cacheStore.lookupAll().length)
function clearVideoHistory() {
  historyStore.clearHistory()
  scheduleDataSync()
  message.success('已清除播放历史')
}
function clearVideoFavorites() {
  favoriteStore.clearFavorites()
  scheduleDataSync()
  message.success('已清除全部收藏')
}
async function clearVideoCache() {
  await clearAllCache()
  message.success('已清除全部视频缓存')
}

function formatBytes(n: number): string {
  if (!n) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let i = 0
  let v = n
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">视频数据管理</h2>

    <section class="setting-section">
      <h3 class="section-title">视频源</h3>
      <div class="set-row">
        <span class="set-text">{{ siteStore.sites.length }} 个视频源</span>
        <div class="row-right">
          <n-button size="small" @click="emit('navigate', 'sync')">数据同步</n-button>
          <n-button size="small" type="error" ghost :disabled="!siteStore.sites.length" @click="clearAllSites">全部清除</n-button>
        </div>
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">播放历史</h3>
      <div class="set-row">
        <span class="set-text">{{ historyStore.history.length }} 条记录</span>
        <n-button size="small" type="error" ghost :disabled="!historyStore.history.length" @click="clearVideoHistory">清除</n-button>
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">收藏</h3>
      <div class="set-row">
        <span class="set-text">{{ favoriteStore.favorites.length }} 部影片</span>
        <n-button size="small" type="error" ghost :disabled="!favoriteStore.favorites.length" @click="clearVideoFavorites">清除</n-button>
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">搜索历史</h3>
      <div class="set-row">
        <span class="set-text">关键词搜索记录</span>
        <n-button size="small" type="error" ghost @click="clearVideoSearchHistory">清除</n-button>
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">视频缓存</h3>
      <div class="set-row">
        <span class="set-text">{{ cacheEntryCount }} 集 · {{ formatBytes(cacheStore.totalBytes) }}</span>
        <n-button size="small" type="error" ghost :disabled="!cacheEntryCount" @click="clearVideoCache">清除全部</n-button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.settings-panel { padding: 4px 8px; max-width: 680px; }
.panel-title { font-size: 24px; font-weight: 800; color: var(--text-primary); margin: 0 0 28px; letter-spacing: -0.02em; }

.setting-section { margin-bottom: 32px; }
.section-title { font-size: 14px; font-weight: 600; color: var(--text-secondary); margin: 0 0 14px; }

.set-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.set-text { font-size: 13px; color: var(--text-primary); }
.row-right { display: flex; align-items: center; gap: 12px; }
</style>
