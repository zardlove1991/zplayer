<script setup lang="ts">
import { computed, watch, ref } from 'vue'
import { NModal, NIcon, NButton, NSlider } from 'naive-ui'
import {
  PlaySkipForwardOutline, PlaySkipBackOutline,
  ShuffleOutline, RepeatOutline, ListOutline,
  Heart, HeartOutline, ChevronDownOutline,
} from '@vicons/ionicons5'
import { useMusicStore, useMusicFavoriteStore, PLAY_MODE_LABEL, parseLyrics, findActiveLyricIndex, type PlayMode, type LyricLine } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'

const show = defineModel<boolean>('show', { default: false })
const musicStore = useMusicStore()
const favoriteStore = useMusicFavoriteStore()
const player = useMusicPlayer()

const lyricsContainer = ref<HTMLElement | null>(null)

const isFavorite = computed(() => {
  const s = musicStore.currentSong
  if (!s) return false
  return favoriteStore.isFavorite(s.id, s.source)
})

const lyrics = computed<LyricLine[]>(() => {
  return parseLyrics(musicStore.lyricText)
})

const activeLyricIdx = computed(() => {
  return findActiveLyricIndex(lyrics.value, musicStore.currentTime)
})

function toggleFavorite() {
  const s = musicStore.currentSong
  if (s) favoriteStore.toggle(s)
}

watch(activeLyricIdx, (idx) => {
  if (!lyricsContainer.value || idx < 0) return
  const el = lyricsContainer.value.querySelectorAll('.lyric-line')[idx] as HTMLElement | undefined
  if (el) {
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }
})

const progressPercent = computed(() => {
  if (!musicStore.duration) return 0
  return (musicStore.currentTime / musicStore.duration) * 100
})

function handleProgressChange(v: number) {
  player.seekTo((v / 100) * musicStore.duration)
}

function fmtTime(s: number): string {
  if (!s || s <= 0) return '0:00'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${String(sec).padStart(2, '0')}`
}

const modeIcon = computed(() => {
  const m: Record<PlayMode, any> = { sequence: ListOutline, 'repeat-one': RepeatOutline, shuffle: ShuffleOutline }
  return m[musicStore.playMode] || ListOutline
})
</script>

<template>
  <n-modal
    v-model:show="show"
    :mask-closable="true"
    transform-origin="center"
    :show-close="false"
    content-class="!p-0 !max-w-none !w-screen !h-screen !rounded-none"
    :content-style="{ background: 'var(--bg-base)' }"
  >
    <div class="mp-root">
      <div class="mp-topbar">
        <n-button quaternary circle @click="show = false">
          <template #icon><n-icon size="20"><ChevronDownOutline /></n-icon></template>
        </n-button>
        <span class="mp-source">{{ musicStore.currentSong?.source?.toUpperCase() || '' }}</span>
      </div>

      <div class="mp-body">
        <div class="mp-cover-section">
          <div class="mp-cover-wrap">
            <img v-if="musicStore.currentSong?.cover" :src="musicStore.currentSong.cover" class="mp-cover" />
            <div v-else class="mp-cover-empty">
              <n-icon size="48" color="var(--text-muted)"><svg viewBox="0 0 24 24" width="48" height="48" fill="currentColor"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg></n-icon>
            </div>
          </div>
        </div>

        <div class="mp-lyrics" ref="lyricsContainer">
          <div v-if="!lyrics.length" class="mp-lyrics-empty">
            <p v-if="musicStore.currentSong">暂无歌词</p>
            <p v-else>选择歌曲开始播放</p>
          </div>
          <p
            v-for="(line, i) in lyrics"
            :key="i"
            class="lyric-line"
            :class="{ active: i === activeLyricIdx }"
          >
            {{ line.text }}
          </p>
        </div>
      </div>

      <div class="mp-controls">
        <div class="mpc-info">
          <div class="mpc-title">{{ musicStore.currentSong?.title || '未在播放' }}</div>
          <div class="mpc-artist">{{ musicStore.currentSong?.artist || '' }}</div>
        </div>

        <div class="mpc-progress">
          <span class="mpc-time">{{ fmtTime(musicStore.currentTime) }}</span>
          <n-slider :value="progressPercent" :tooltip="false" @update:value="handleProgressChange" :style="{ flex: 1 }" />
          <span class="mpc-time">{{ fmtTime(musicStore.duration) }}</span>
        </div>

        <div class="mpc-actions">
          <n-button quaternary circle @click="toggleFavorite" :title="isFavorite ? '取消收藏' : '收藏'">
            <template #icon><n-icon size="18" :color="isFavorite ? 'var(--accent)' : undefined"><Heart v-if="isFavorite" /><HeartOutline v-else /></n-icon></template>
          </n-button>
          <n-button quaternary circle @click="player.cyclePlayMode()" :title="PLAY_MODE_LABEL[musicStore.playMode]">
            <template #icon><n-icon size="20"><component :is="modeIcon" /></n-icon></template>
          </n-button>
          <n-button quaternary circle size="large" @click="player.prev()">
            <template #icon><n-icon size="24"><PlaySkipBackOutline /></n-icon></template>
          </n-button>
          <button class="mpc-play" @click="player.togglePlay()">
            <svg v-if="!musicStore.playing" width="24" height="24" viewBox="0 0 24 24" fill="#fff"><path d="M8 5v14l11-7z"/></svg>
            <svg v-else width="24" height="24" viewBox="0 0 24 24" fill="#fff"><path d="M6 4h4v16H6zm8 0h4v16h-4z"/></svg>
          </button>
          <n-button quaternary circle size="large" @click="player.next()">
            <template #icon><n-icon size="24"><PlaySkipForwardOutline /></n-icon></template>
          </n-button>
        </div>
      </div>
    </div>
  </n-modal>
</template>

<style scoped>
.mp-root { display: flex; flex-direction: column; height: 100vh; }
.mp-topbar {
  display: flex; align-items: center; justify-content: space-between;
  padding: 12px 16px; flex-shrink: 0;
}
.mp-source { font-size: 12px; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.05em; }
.mp-body {
  flex: 1; display: flex; align-items: center; justify-content: center;
  gap: 48px; padding: 0 40px; min-height: 0; overflow: hidden;
}
.mp-cover-section { flex-shrink: 0; }
.mp-cover-wrap { width: 280px; height: 280px; border-radius: 12px; overflow: hidden; box-shadow: 0 8px 32px rgba(0,0,0,.4); }
.mp-cover { width: 100%; height: 100%; object-fit: cover; }
.mp-cover-empty { width: 100%; height: 100%; background: var(--bg-elevated); display: flex; align-items: center; justify-content: center; }

.mp-lyrics { flex: 1; max-width: 400px; max-height: 280px; overflow-y: auto; scroll-behavior: smooth; padding: 20px 0; }
.mp-lyrics::-webkit-scrollbar { display: none; }
.mp-lyrics-empty { text-align: center; color: var(--text-muted); padding: 40px 0; }
.lyric-line { font-size: 14px; color: var(--text-muted); padding: 6px 0; transition: all 0.3s; text-align: center; }
.lyric-line.active { color: var(--text-primary); font-size: 16px; font-weight: 500; }

.mp-controls { flex-shrink: 0; padding: 16px 40px 24px; }
.mpc-info { text-align: center; margin-bottom: 12px; }
.mpc-title { font-size: 16px; font-weight: 600; }
.mpc-artist { font-size: 12px; color: var(--text-muted); margin-top: 2px; }
.mpc-progress { display: flex; align-items: center; gap: 10px; max-width: 500px; margin: 0 auto 16px; }
.mpc-time { font-size: 11px; color: var(--text-muted); font-variant-numeric: tabular-nums; min-width: 36px; text-align: center; }
.mpc-actions { display: flex; align-items: center; justify-content: center; gap: 12px; }
.mpc-play {
  width: 52px; height: 52px; border-radius: 50%; border: none;
  background: var(--accent); color: #fff; cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  box-shadow: 0 4px 16px var(--accent-glow); transition: transform 0.15s;
}
.mpc-play:hover { transform: scale(1.08); }
</style>
