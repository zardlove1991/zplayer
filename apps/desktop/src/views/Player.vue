<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from 'vue'
import { useRoute } from 'vue-router'
import DPlayer from 'dplayer'
import { NSpin, NEmpty } from 'naive-ui'
import { useHistoryStore } from '@/stores/history'
import { usePlayerStore } from '@/stores/player'
import { useSiteStore } from '@/stores/site'
import { proxyResourceUrl } from '@/api/http'
import { useFilm } from '@/composables/useFilm'

const route = useRoute()
const historyStore = useHistoryStore()
const playerStore = usePlayerStore()
const siteStore = useSiteStore()
const { getPlayUrl } = useFilm()

// === 路由参数 ===
const filmId = ref('')
const filmName = ref('')
const filmPic = ref('')
const playFlag = ref('')
const playUrls = ref<string[]>([])
const playUrlNames = ref<string[]>([])
const currentIndex = ref(0)
const seekTime = ref(0)
const hasResumed = ref(false)

// === 播放器状态 ===
const loading = ref(true)
const error = ref('')
const showEpisodes = ref(false)
const dp = ref<DPlayer | null>(null)
const playerContainer = ref<HTMLDivElement | null>(null)
const currentPlayUrl = ref('')

// === 派生 ===
const episodes = computed(() => playUrls.value.map((raw, i) => {
  const parts = raw.split('$')
  return { index: i, name: parts.length > 1 ? parts[0] : `第${i + 1}集}`, url: parts.length > 1 ? parts[1] : parts[0] }
}))

function getEpisodeName(index: number): string {
  return playUrlNames.value[index] || episodes.value[index]?.name || `第${index + 1}集`
}

// === 初始化 ===
onMounted(() => {
  // 解析路由参数
  filmId.value = (route.query.id as string) || (route.params.id as string) || ''
  filmName.value = decodeURIComponent((route.query.name as string) || '')
  filmPic.value = decodeURIComponent((route.query.pic as string) || '')
  playFlag.value = decodeURIComponent((route.query.flag as string) || '')
  currentIndex.value = Number(route.query.index || 0)

  const rawUrls = (route.query.urls as string) || ''
  try {
    const raw = JSON.parse(decodeURIComponent(rawUrls || '[]'))
    playUrls.value = raw
    playUrlNames.value = raw.map((u: string) => {
      const parts = u.split('$')
      return parts.length > 1 ? parts[0] : ''
    })
  } catch { playUrls.value = [] }

  if (playUrls.value.length) {
    const saved = historyStore.getProgress(filmId.value, siteStore.currentSiteId, playFlag.value, currentIndex.value)
    resolveAndPlay(currentIndex.value, saved > 5 ? saved : 0)
  } else {
    error.value = '没有播放地址'
    loading.value = false
  }
})

onUnmounted(() => {
  saveProgress()
  if (dp.value) {
    dp.value.destroy()
    dp.value = null
  }
})

// === 解析播放地址 ===
async function resolveAndPlay(index: number, seek = 0) {
  loading.value = true
  error.value = ''
  hasResumed.value = false
  seekTime.value = seek

  const ep = episodes.value[index]
  if (!ep) { loading.value = false; return }

  try {
    let url = ep.url
    // 如果 url 不是直链，需要调 adapter 解析
    if (!/\.(?:m3u8|mp4|flv|mkv|webm)/i.test(url) && siteStore.currentSite) {
      const results = await getPlayUrl(playFlag.value, url)
      url = results?.[0]?.url || url
    }
    currentPlayUrl.value = proxyResourceUrl(url)
    await nextTick()
    initPlayer(url, seek)
  } catch (e: any) {
    error.value = e.message || '解析失败'
    loading.value = false
  }
}

// === 初始化 DPlayer ===
function initPlayer(url: string, seek = 0) {
  if (!playerContainer.value) return
  if (dp.value) {
    dp.value.destroy()
    dp.value = null
  }

  const dpInstance = new DPlayer({
    container: playerContainer.value,
    autoplay: true,
    theme: '#10b981',
    lang: 'zh-cn',
    screenshot: false,
    hotkey: true,
    preload: 'auto',
    volume: 0.8,
    playbackSpeed: [0.5, 0.75, 1, 1.25, 1.5, 2],
    video: {
      url,
      pic: filmPic.value || undefined,
      type: getVideoType(url),
      customType: {
        hls: (video: HTMLVideoElement, _player: DPlayer) => {
          // DPlayer 内置 hls.js 支持，type=hls 即可
        },
      },
    },
  })

  dpInstance.on('loadedmetadata', () => {
    loading.value = false
    // 恢复进度
    if (seek > 0) {
      dpInstance.seek(seek)
    }
    // 播放速率
    dpInstance.speed(playerStore.defaultPlaybackRate)
  })

  dpInstance.on('timeupdate', () => {
    const time = dpInstance.video.currentTime
    if (time <= 0) return

    // 等待 seek 完成
    if (seekTime.value > 0 && !hasResumed.value) {
      if (time >= seekTime.value * 0.5) hasResumed.value = true
      return
    }

    // 每 5s 保存进度
    const now = Date.now()
    if (now - lastSaveTime < 5000) return
    lastSaveTime = now
    persistProgress(time, dpInstance.video.duration || 0)
  })

  dpInstance.on('ended', () => {
    saveProgress()
    if (playerStore.autoPlayNext && currentIndex.value < playUrls.value.length - 1) {
      switchEpisode(currentIndex.value + 1)
    }
  })

  dpInstance.on('error', () => {
    error.value = '播放出错'
    loading.value = false
  })

  dp.value = dpInstance
  loading.value = false
}

function getVideoType(url: string): string {
  if (url.includes('.m3u8')) return 'hls'
  if (url.includes('.flv')) return 'flv'
  if (/\.(?:mp4|webm|mkv|ogg)/.test(url)) return 'auto'
  return 'auto'
}

// === 进度保存 ===
let lastSaveTime = 0

function persistProgress(time: number, duration: number) {
  if (!filmId.value) return
  historyStore.upsert({
    id: filmId.value,
    name: filmName.value,
    pic: filmPic.value,
    siteId: siteStore.currentSiteId,
    playFlag: playFlag.value,
    episodeIndex: currentIndex.value,
    episodeName: getEpisodeName(currentIndex.value),
    playUrls: playUrls.value,
    progress: time,
    duration,
    updatedAt: Date.now(),
  })
}

function saveProgress() {
  if (!dp.value) return
  const time = dp.value.video.currentTime || 0
  const duration = dp.value.video.duration || 0
  if (time > 0) persistProgress(time, duration)
}

// === 切集 ===
function switchEpisode(index: number) {
  if (index === currentIndex.value) return
  saveProgress()
  currentIndex.value = index
  resolveAndPlay(index)
}

function prevEpisode() { if (currentIndex.value > 0) switchEpisode(currentIndex.value - 1) }
function nextEpisode() { if (currentIndex.value < playUrls.value.length - 1) switchEpisode(currentIndex.value + 1) }
function toggleEpisodes() { showEpisodes.value = !showEpisodes.value }

// === 播放速率同步 ===
watch(() => playerStore.defaultPlaybackRate, (rate) => {
  if (dp.value) dp.value.speed(rate)
})
</script>

<template>
  <div class="player-page -no-drag">
    <n-spin v-if="loading" size="large" class="mt-24" />
    <n-empty v-else-if="error" :description="error" class="mt-24" />

    <div v-else class="player-layout">
      <!-- 左侧播放器 -->
      <div class="player-main">
        <div ref="playerContainer" class="dp-container"></div>

        <!-- 信息卡 -->
        <div class="info-card">
          <div class="info-poster" :style="filmPic ? { backgroundImage: `url(${proxyResourceUrl(filmPic)})` } : {}">
            <div v-if="!filmPic" class="info-poster-empty">🎬</div>
          </div>
          <div class="info-body">
            <div class="info-title font-display">{{ filmName }}</div>
            <div class="info-ep">{{ getEpisodeName(currentIndex) }}</div>
          </div>
        </div>

        <!-- 快捷导航 -->
        <div class="quick-nav">
          <button class="nav-item prev" :class="{ disabled: currentIndex === 0 }" @click="prevEpisode">
            <svg width="16" height="16" viewBox="0 0 16 16"><path d="M10 3L5 8l5 5" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>
            <span>上一集</span>
          </button>
          <button class="nav-item center" @click="toggleEpisodes">
            <span class="nav-label-main">{{ showEpisodes ? '收起' : '选集' }}</span>
            <span class="nav-count">{{ currentIndex + 1 }}/{{ playUrls.length }}</span>
          </button>
          <button class="nav-item next" :class="{ disabled: currentIndex >= playUrls.length - 1 }" @click="nextEpisode">
            <span>下一集</span>
            <svg width="16" height="16" viewBox="0 0 16 16"><path d="M6 3l5 5-5 5" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>
          </button>
        </div>

        <!-- 选集列表 -->
        <div v-if="showEpisodes" class="ep-list">
          <div class="ep-grid">
            <button
              v-for="ep in episodes"
              :key="ep.index"
              class="ep"
              :class="{ active: ep.index === currentIndex }"
              @click="switchEpisode(ep.index)"
            >
              {{ ep.name || `第${ep.index + 1}集` }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.player-page { padding: 24px; }
.mt-24 { margin-top: 96px; }
.player-layout { max-width: 1100px; margin: 0 auto; }
.player-main { display: flex; flex-direction: column; gap: 16px; }

.dp-container {
  width: 100%;
  aspect-ratio: 16 / 9;
  border-radius: var(--radius-lg);
  overflow: hidden;
  background: #000;
  box-shadow: var(--shadow-lg);
}

/* 信息卡 */
.info-card {
  display: flex;
  gap: 16px;
  padding: 16px 20px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.info-poster {
  width: 60px;
  height: 84px;
  border-radius: var(--radius-sm);
  background-color: var(--bg-elevated);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}
.info-poster-empty { font-size: 22px; opacity: 0.15; }
.info-body { display: flex; flex-direction: column; justify-content: center; gap: 4px; }
.info-title { font-size: 16px; font-weight: 700; color: var(--text-primary); letter-spacing: -0.01em; }
.info-ep { font-size: 12px; color: var(--accent); font-weight: 500; }

/* 快捷导航 */
.quick-nav { display: flex; gap: 10px; }
.nav-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 16px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 13px;
  cursor: pointer;
  transition: all 0.15s;
}
.nav-item:hover:not(.disabled) { border-color: var(--accent); color: var(--accent); }
.nav-item.disabled { opacity: 0.35; pointer-events: none; }
.nav-item.center { flex: 1; flex-direction: column; gap: 2px; }
.nav-label-main { font-size: 14px; font-weight: 600; color: var(--text-primary); }
.nav-count { font-size: 11px; color: var(--text-muted); }

/* 选集列表 */
.ep-list { max-height: 320px; overflow-y: auto; }
.ep-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
  gap: 8px;
}
.ep {
  padding: 10px 8px;
  text-align: center;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ep:hover { border-color: var(--accent); color: var(--accent); }
.ep.active {
  background: var(--accent-bg);
  border-color: var(--accent);
  color: var(--accent);
  font-weight: 600;
}
</style>
