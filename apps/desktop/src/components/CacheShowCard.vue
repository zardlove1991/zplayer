<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, useMessage } from 'naive-ui'
import type { ShowAgg } from '@/composables/useVideoCache'
import { useVideoCache } from '@/composables/useVideoCache'
import { useSiteStore } from '@zplayer/shared/video'
import { proxyResourceUrl } from '@/api/http'
import { showDir, showCoverPath } from '@zplayer/shared/video-cache'
import { toFileUrl, openCachePath } from '@/utils/video-cache/fs'
import { useVideoCacheStore } from '@/stores/video-cache'

const props = defineProps<{
  show: ShowAgg
}>()
const emit = defineEmits<{
  (e: 'removed'): void
}>()

const router = useRouter()
const message = useMessage()
const siteStore = useSiteStore()
const cacheStore = useVideoCacheStore()
const { removeShow, resumeShow, cancelBatch, isBatchRunning } = useVideoCache()

const localCoverFailed = ref(false)
const onlineCoverFailed = ref(false)

const localCoverUrl = computed(() =>
  toFileUrl(showCoverPath(props.show.videoName, props.show.videoId)),
)
const onlineCoverUrl = computed(() =>
  props.show.pic ? proxyResourceUrl(props.show.pic) : '',
)
const fallbackStyle = computed(() => {
  let h = 0
  for (const ch of props.show.videoName) {
    h = (h * 31 + ch.charCodeAt(0)) % 360
  }
  return {
    background: `linear-gradient(135deg, hsl(${h} 58% 55%), hsl(${(h + 40) % 360} 62% 45%))`,
  }
})

const statusMeta = computed(() => {
  const s = props.show
  if (s.downloadingEpisodes > 0) return { label: `${s.downloadingEpisodes} 集下载中`, tone: 'busy' }
  if (s.queuedEpisodes > 0) return { label: `${s.queuedEpisodes} 集排队中`, tone: 'busy' }
  if (s.completedEpisodes === s.totalEpisodes) return { label: '全部已缓存', tone: 'ok' }
  if (s.partialEpisodes > 0) return { label: `${s.partialEpisodes} 集未完成`, tone: 'warn' }
  return { label: '部分已缓存', tone: 'idle' }
})

const progressPct = computed(() => {
  const total = props.show.totalEpisodes
  if (!total) return 0
  return Math.min(100, Math.round((props.show.completedEpisodes / total) * 100))
})

const progressColor = computed(() => {
  if (statusMeta.value.tone === 'warn') return '#f59e0b'
  if (statusMeta.value.tone === 'err') return '#ef4444'
  return ''
})

const canResume = computed(() => props.show.partialEpisodes > 0)
const busy = computed(() =>
  isBatchRunning(props.show.siteId, props.show.videoId)
  || props.show.downloadingEpisodes > 0
  || props.show.queuedEpisodes > 0,
)

async function onResume() {
  const results = await resumeShow(props.show.siteId, props.show.videoId)
  const ok = results.filter(r => r.ok).length
  if (ok > 0) message.success(`已续下 ${ok} 集`)
  const fail = results.length - ok
  if (fail > 0) message.warning(`${fail} 集续下失败，可稍后重试`)
}

function onCancel() {
  cancelBatch(props.show.siteId, props.show.videoId)
  message.info('已暂停批量下载')
}

function onRemove() {
  const ok = window.confirm(`删除「${props.show.videoName}」的全部本地缓存（共 ${props.show.totalEpisodes} 集）？此操作不可撤销。`)
  if (!ok) return
  removeShow(props.show.siteId, props.show.videoId)
  message.success('已删除')
  emit('removed')
}

function openDetail() {
  if (siteStore.currentSiteId !== props.show.siteId) {
    siteStore.setCurrentSite(props.show.siteId)
  }
  router.push(`/detail/${encodeURIComponent(props.show.videoId)}`)
}

/** 从缓存列表直接跳播放页。用缓存 entry 的 playUrl 构建 playUrls，
 *  数组下标 = epIndex，保证 Player 的 cache lookup（deriveEpisodeKey）能命中。 */
function playCachedShow() {
  const eps = cacheStore.lookupShow(props.show.siteId, props.show.videoId)
  if (!eps.length) return
  const playFlag = eps[0].playFlag
  const maxIndex = Math.max(...eps.map(e => e.epIndex))
  const arr = new Array(maxIndex + 1).fill('')
  for (const e of eps) {
    arr[e.epIndex] = `${e.epName}$${e.playUrl}`
  }
  const firstCompleted = eps.find(e => e.status === 'completed')
  const startIndex = firstCompleted?.epIndex ?? eps[0].epIndex
  if (siteStore.currentSiteId !== props.show.siteId) {
    siteStore.setCurrentSite(props.show.siteId)
  }
  router.push({
    path: '/player',
    query: {
      id: props.show.videoId,
      name: encodeURIComponent(props.show.videoName),
      pic: encodeURIComponent(props.show.pic || ''),
      flag: encodeURIComponent(playFlag),
      index: String(startIndex),
      urls: encodeURIComponent(JSON.stringify(arr)),
    },
  })
}

async function openShowFolder() {
  const err = await openCachePath(showDir(props.show.videoName, props.show.videoId))
  if (err) message.error(`无法打开目录: ${err}`)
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
</script>

<template>
  <div class="cache-show">
    <div class="cache-cover" @click="openDetail">
      <img
        v-if="!localCoverFailed"
        :src="localCoverUrl"
        alt=""
        class="cover-img"
        loading="lazy"
        @error="localCoverFailed = true"
      >
      <img
        v-else-if="onlineCoverUrl && !onlineCoverFailed"
        :src="onlineCoverUrl"
        alt=""
        class="cover-img"
        loading="lazy"
        @error="onlineCoverFailed = true"
      >
      <div v-else class="cover-fallback" :style="fallbackStyle">
        {{ show.videoName.slice(0, 1) }}
      </div>
    </div>

    <div class="cache-main">
      <div class="cache-title-row">
        <div class="cache-title font-display" @click="openDetail">{{ show.videoName }}</div>
        <span class="cache-status" :class="statusMeta.tone">{{ statusMeta.label }}</span>
      </div>

      <div class="cache-stats">
        <span>{{ show.completedEpisodes }}/{{ show.totalEpisodes }} 集已缓存</span>
        <span>{{ formatBytes(show.totalBytes) }}</span>
      </div>

      <div class="cache-progress">
        <div class="cache-progress-fill" :style="{ width: `${progressPct}%`, background: progressColor || 'var(--accent)' }"></div>
      </div>

      <div class="cache-actions">
        <n-button v-if="show.completedEpisodes > 0" size="small" type="primary" @click="playCachedShow">播放</n-button>
        <n-button size="small" @click="openDetail">详情</n-button>
        <n-button size="small" quaternary @click="openShowFolder">打开目录</n-button>
        <n-button v-if="canResume && !busy" size="small" type="primary" @click="onResume">继续下载</n-button>
        <n-button v-if="busy" size="small" type="warning" ghost @click="onCancel">暂停</n-button>
        <n-button size="small" type="error" ghost @click="onRemove">删除</n-button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cache-show {
  display: flex;
  gap: 14px;
  padding: 14px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  transition: border-color 0.15s;
}
.cache-show:hover { border-color: var(--border-hover); }

.cache-cover {
  width: 92px;
  height: 128px;
  border-radius: var(--radius-sm);
  overflow: hidden;
  background: var(--bg-elevated);
  flex-shrink: 0;
  cursor: pointer;
}
.cover-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.cover-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  font-size: 30px;
  font-weight: 700;
}

.cache-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.cache-title-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.cache-title {
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.cache-title:hover { color: var(--accent); }
.cache-status {
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 600;
  padding: 3px 9px;
  border-radius: 999px;
}
.cache-status.ok { color: var(--accent); background: var(--accent-bg); }
.cache-status.busy { color: #38bdf8; background: rgba(56, 189, 248, 0.12); }
.cache-status.warn { color: var(--warning); background: color-mix(in oklab, var(--warning) 12%, transparent); }
.cache-status.err { color: var(--danger); background: color-mix(in oklab, var(--danger) 12%, transparent); }
.cache-status.idle { color: var(--text-secondary); background: var(--bg-elevated); }

.cache-stats {
  display: flex;
  gap: 14px;
  font-size: 12px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}
.cache-progress {
  height: 6px;
  border-radius: 999px;
  background: var(--bg-elevated);
  overflow: hidden;
}
.cache-progress-fill {
  height: 100%;
  border-radius: 999px;
  transition: width 0.3s ease;
}
.cache-actions {
  display: flex;
  gap: 8px;
  margin-top: auto;
}
</style>
