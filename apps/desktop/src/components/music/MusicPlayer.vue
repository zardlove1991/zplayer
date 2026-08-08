<script setup lang="ts">
import { computed, watch, ref, onMounted, onUnmounted } from 'vue'
import { NIcon, NButton } from 'naive-ui'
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

const lyricsRef = ref<HTMLElement | null>(null)
const progressRef = ref<HTMLElement | null>(null)
const isDragging = ref(false)
const albumColor = ref('#c8a87c')
const coverVisible = ref(false)
const lyricLoading = ref(false)

// ── 计算属性 ──
const isFav = computed(() => {
  const s = musicStore.currentSong
  return s ? favoriteStore.isFavorite(s.id, s.source) : false
})
const lyrics = computed<LyricLine[]>(() => parseLyrics(musicStore.lyricText))
const activeIdx = computed(() => findActiveLyricIndex(lyrics.value, musicStore.currentTime))
const coverSrc = computed(() => musicStore.currentSong?.cover || '')
const hasSong = computed(() => !!musicStore.currentSong)

const modeIcon = computed(() => {
  const m: Record<PlayMode, any> = { sequence: ListOutline, 'repeat-one': RepeatOutline, shuffle: ShuffleOutline }
  return m[musicStore.playMode] || ListOutline
})
const progressPct = computed(() =>
  musicStore.duration ? (musicStore.currentTime / musicStore.duration) * 100 : 0,
)

// ── 歌词空态手动重试（多源兜底后仍无歌词时点击再试）──
function retryLyrics() {
  if (lyricLoading.value) return
  const s = musicStore.currentSong
  if (s) player.loadLyrics(s)
}

// ── 全屏打开时歌词为空 → 自动多源获取（走 10 分钟缓存；手动点击才 force）──
watch(show, (v) => {
  if (v && !lyrics.value.length && musicStore.currentSong) {
    lyricLoading.value = true
    player.loadLyrics(musicStore.currentSong, false).finally(() => { lyricLoading.value = false })
  }
}, { immediate: true })

// ── 封面取色 ──
function extractColor(url: string) {
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.src = url
  img.onload = () => {
    coverVisible.value = true
    try {
      const c = document.createElement('canvas')
      const ctx = c.getContext('2d')
      if (!ctx) return
      c.width = c.height = 80
      ctx.drawImage(img, 0, 0, 80, 80)
      const d = ctx.getImageData(0, 0, 80, 80).data
      const bins: Record<string, number> = {}
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 100) continue
        const r = Math.round(d[i] / 40) * 40
        const g = Math.round(d[i + 1] / 40) * 40
        const b = Math.round(d[i + 2] / 40) * 40
        const k = `${r},${g},${b}`
        bins[k] = (bins[k] || 0) + 1
      }
      let max = 0, best = '200,168,124'
      for (const [k, v] of Object.entries(bins)) {
        if (v > max) { max = v; best = k }
      }
      albumColor.value = `rgb(${best})`
    }
    catch { /* CORS tainted */ }
  }
}
watch(coverSrc, (s) => { coverVisible.value = false; if (s) extractColor(s) }, { immediate: true })

// ── 歌词滚动 ──
watch(activeIdx, (i) => {
  if (!lyricsRef.value || i < 0) return
  const el = lyricsRef.value.children[i] as HTMLElement | undefined
  el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
})

// ── 工具函数 ──
function fmt(t: number): string {
  if (!t || t <= 0 || !isFinite(t)) return '00:00'
  const m = Math.floor(t / 60)
  const s = Math.floor(t % 60)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}
function toggleFav() { const s = musicStore.currentSong; if (s) favoriteStore.toggle(s) }

// ── 进度条拖拽 ──
function seekFromEvent(e: MouseEvent | TouchEvent) {
  if (!progressRef.value || !musicStore.duration) return
  const r = progressRef.value.getBoundingClientRect()
  const x = 'touches' in e ? e.touches[0].clientX : e.clientX
  player.seekTo(Math.max(0, Math.min(1, (x - r.left) / r.width)) * musicStore.duration)
}
function onProgressDown(e: MouseEvent | TouchEvent) {
  isDragging.value = true; seekFromEvent(e)
  document.addEventListener('mousemove', onProgressMove)
  document.addEventListener('mouseup', onProgressUp)
  document.addEventListener('touchmove', onProgressMove, { passive: false })
  document.addEventListener('touchend', onProgressUp)
}
function onProgressMove(e: MouseEvent | TouchEvent) { if (isDragging.value) seekFromEvent(e) }
function onProgressUp() {
  isDragging.value = false
  document.removeEventListener('mousemove', onProgressMove)
  document.removeEventListener('mouseup', onProgressUp)
  document.removeEventListener('touchmove', onProgressMove)
  document.removeEventListener('touchend', onProgressUp)
}

// ── 键盘 ──
function onKey(e: KeyboardEvent) {
  if (!show.value) return
  if (e.key === 'Escape') show.value = false
  else if (e.key === ' ') { e.preventDefault(); player.togglePlay() }
  else if (e.key === 'ArrowLeft') player.seekTo(musicStore.currentTime - 5)
  else if (e.key === 'ArrowRight') player.seekTo(musicStore.currentTime + 5)
}
onMounted(() => window.addEventListener('keydown', onKey))
onUnmounted(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <Teleport to="body">
    <Transition name="room">
      <div v-if="show" class="room">
        <!-- 深空背景 + 缓慢呼吸光 -->
        <div class="room-sky" />
        <div
          class="room-aurora"
          :style="{ '--glow': albumColor }"
        />

        <!-- ── 顶栏 ── -->
        <header class="room-top">
          <button class="room-back" @click="show = false" aria-label="关闭">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M18 6L6 18M6 6l12 12"/></svg>
          </button>
          <span class="room-source" v-if="hasSong">{{ musicStore.currentSong?.source?.toUpperCase() }}</span>
          <div style="width:36px" />
        </header>

        <!-- ── 主体：封面 + 歌词 ── -->
        <main class="room-body">
          <!-- 封面：像被暖灯照亮的文物 -->
          <section class="room-cover-stage">
            <div class="room-cover-pedestal" :style="{ '--glow': albumColor }">
              <div class="room-cover-frame" :class="{ visible: coverVisible }">
                <img v-if="coverSrc" :src="coverSrc" class="room-cover-img" />
                <div v-else class="room-cover-placeholder">
                  <svg viewBox="0 0 24 24" width="40" height="40" fill="currentColor" opacity="0.25"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg>
                </div>
              </div>
            </div>
            <!-- 封面上方微光 -->
            <div class="room-spotlight" :style="{ '--glow': albumColor }" />
          </section>

          <!-- 右侧：歌曲信息 + 歌词 -->
          <section class="room-lyric-col">
            <!-- 歌曲标题 -->
            <div class="room-song-meta">
              <h1 class="room-title" :class="{ empty: !hasSong }">
                {{ hasSong ? musicStore.currentSong?.title : '准备聆听' }}
              </h1>
              <p class="room-artist" v-if="hasSong && musicStore.currentSong?.artist">
                {{ musicStore.currentSong.artist }}
              </p>
            </div>

            <!-- 歌词 -->
            <div class="room-lyric-box" ref="lyricsRef">
              <div v-if="!lyrics.length" class="room-lyric-empty" :class="{ clickable: hasSong && !lyricLoading }" @click="retryLyrics">
                {{ hasSong ? (lyricLoading ? '正在获取歌词…' : '暂无歌词 · 点击重新获取') : '' }}
              </div>
              <p
                v-for="(line, i) in lyrics"
                :key="i"
                class="room-lyric-line"
                :class="{ on: i === activeIdx }"
                @click="player.seekTo(line.time)"
              >
                {{ line.text }}
              </p>
            </div>
          </section>
        </main>

        <!-- ── 底部控制 ── -->
        <footer class="room-ctrl">
          <!-- 进度条（细金线） -->
          <div class="room-progress-row">
            <time class="room-time">{{ fmt(musicStore.currentTime) }}</time>
            <div
              ref="progressRef"
              class="room-progress-track"
              @mousedown="onProgressDown"
              @touchstart.prevent="onProgressDown"
            >
              <div class="room-progress-thread" :style="{ width: progressPct + '%', '--glow': albumColor }" />
              <div class="room-progress-knob" :style="{ left: progressPct + '%', '--glow': albumColor }" />
            </div>
            <time class="room-time">{{ fmt(musicStore.duration) }}</time>
          </div>

          <!-- 按钮组 -->
          <div class="room-actions">
            <button class="room-aux" @click="toggleFav" :title="isFav ? '取消收藏' : '收藏'">
              <svg v-if="isFav" width="16" height="16" viewBox="0 0 24 24" :fill="albumColor"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
              <svg v-else width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
            </button>
            <button class="room-aux" @click="player.cyclePlayMode()" :title="PLAY_MODE_LABEL[musicStore.playMode]">
              <n-icon size="18"><component :is="modeIcon" /></n-icon>
            </button>
            <button class="room-aux" @click="player.prev()">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M19 20L9 12l10-8v16zM5 19V5"/></svg>
            </button>
            <button
              class="room-play"
              :style="{ '--glow': albumColor }"
              @click="player.togglePlay()"
            >
              <svg v-if="!musicStore.playing" width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
              <svg v-else width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>
            </button>
            <button class="room-aux" @click="player.next()">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M5 4l10 8-10 8V4zM19 5v14"/></svg>
            </button>
          </div>
        </footer>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
/* ═══════════════════════════════════════════
   MIDNIGHT LISTENING ROOM
   配色：深空黑 + 封面取色暖光 + 琥珀金
   ═══════════════════════════════════════════ */

/* ── 容器 ── */
.room {
  position: fixed; inset: 0; z-index: 9999;
  display: flex; flex-direction: column;
  background: #08080d;
  color: rgba(255,255,255,0.85);
  font-family: -apple-system, 'Noto Serif SC', 'Source Han Serif SC', Georgia, serif;
  user-select: none; -webkit-user-select: none;
}

/* ── 深空背景 ── */
.room-sky {
  position: absolute; inset: 0;
  background:
    radial-gradient(ellipse 80% 60% at 50% 30%, rgba(25,20,35,1) 0%, transparent 70%),
    radial-gradient(ellipse 40% 50% at 20% 80%, rgba(15,15,30,1) 0%, transparent 60%),
    radial-gradient(ellipse 30% 40% at 80% 20%, rgba(20,15,25,1) 0%, transparent 50%),
    #08080d;
}

/* 封面取色光晕——巨大而缓慢呼吸 */
.room-aurora {
  position: absolute;
  inset: 0;
  background: radial-gradient(ellipse 50% 50% at 35% 40%, var(--glow, #c8a87c) 0%, transparent 70%);
  opacity: 0.12;
  animation: aurora-breathe 12s ease-in-out infinite;
  pointer-events: none;
}
@keyframes aurora-breathe {
  0%, 100% { opacity: 0.08; }
  50% { opacity: 0.18; }
}

/* ── 顶栏 ── */
.room-top {
  position: relative; z-index: 3;
  display: flex; align-items: center; justify-content: space-between;
  padding: clamp(10px, 2vh, 20px) clamp(20px, 3vw, 40px); flex-shrink: 0;
}
.room-back {
  width: 36px; height: 36px; border-radius: 50%;
  border: none; background: rgba(255,255,255,0.04);
  color: rgba(255,255,255,0.5); cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: all 0.25s;
}
.room-back:hover { background: rgba(255,255,255,0.1); color: rgba(255,255,255,0.85); }
.room-source {
  font-size: 10px; letter-spacing: 0.2em; opacity: 0.35; font-weight: 500;
  font-family: -apple-system, system-ui, sans-serif;
}

/* ── 主体：封面 + 歌词 ── */
.room-body {
  position: relative; z-index: 2;
  flex: 1; display: flex; align-items: center; justify-content: center;
  width: 100%; max-width: 1100px; margin: 0 auto;
  padding: 0 clamp(24px, 4vw, 64px);
  min-height: 0; overflow: hidden;
  gap: clamp(32px, 5vw, 80px);
}

/* ── 封面舞台 ── */
.room-cover-stage { position: relative; flex-shrink: 0; }
.room-spotlight {
  position: absolute; top: -60px; left: 50%; transform: translateX(-50%);
  width: 200px; height: 100px;
  background: radial-gradient(ellipse at center, var(--glow, #c8a87c) 0%, transparent 70%);
  opacity: 0.08; pointer-events: none;
}
.room-cover-pedestal {
  padding: 6px;
  border-radius: 18px;
  background: linear-gradient(135deg, rgba(255,255,255,0.04), rgba(255,255,255,0.02));
  box-shadow:
    0 0 0 1px rgba(255,255,255,0.04),
    0 32px 64px rgba(0,0,0,0.6),
    0 0 80px -20px var(--glow, #c8a87c);
}
.room-cover-frame {
  width: clamp(200px, 42vh, 360px); aspect-ratio: 1;
  border-radius: 12px; overflow: hidden;
  background: #14141a;
  opacity: 0; transition: opacity 0.6s ease;
}
.room-cover-frame.visible { opacity: 1; }
.room-cover-img { width: 100%; height: 100%; object-fit: cover; display: block; }
.room-cover-placeholder {
  width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;
}

/* ── 歌曲元信息 ── */
.room-song-meta { margin-bottom: clamp(20px, 4vh, 44px); }
.room-title {
  font-size: clamp(20px, 2.6vh, 30px); font-weight: 400; line-height: 1.3; margin: 0;
  letter-spacing: 0.01em;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%;
  transition: color 0.4s;
}
.room-title.empty { color: rgba(255,255,255,0.2); }
.room-artist {
  margin: 8px 0 0; font-size: clamp(12px, 1.4vh, 15px); opacity: 0.4; font-weight: 300;
  font-family: -apple-system, system-ui, sans-serif;
  letter-spacing: 0.04em;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

/* ── 歌词 ── */
.room-lyric-col { flex: 1; min-width: 0; overflow: hidden; display: flex; flex-direction: column; }
.room-lyric-box {
  flex: 1; min-height: 0;
  overflow-y: auto; scroll-behavior: smooth;
  mask-image: linear-gradient(180deg, transparent 0%, black 8%, black 92%, transparent 100%);
  -webkit-mask-image: linear-gradient(180deg, transparent 0%, black 8%, black 92%, transparent 100%);
  padding: 20px 0;
}
.room-lyric-box::-webkit-scrollbar { display: none; }
.room-lyric-empty { text-align: center; font-size: 14px; opacity: 0.2; letter-spacing: 0.2em; padding: 40px 0; }
.room-lyric-empty.clickable { cursor: pointer; opacity: 0.45; }
.room-lyric-empty.clickable:hover { opacity: 0.8; color: var(--zy-accent, #e8b46a); }
.room-lyric-line {
  font-size: clamp(14px, 1.7vh, 17px); line-height: 2.5; padding: 0 12px; margin: 0;
  color: rgba(255,255,255,0.2);
  cursor: pointer; border-radius: 4px;
  transition: all 0.45s ease;
  font-family: -apple-system, 'Noto Sans SC', system-ui, sans-serif;
  font-weight: 300;
}
.room-lyric-line:hover { color: rgba(255,255,255,0.4); }
.room-lyric-line.on {
  color: #fff;
  font-weight: 500;
  text-shadow: 0 0 24px rgba(255,255,255,0.15);
}

/* ── 底部控制 ── */
.room-ctrl {
  position: relative; z-index: 3;
  flex-shrink: 0;
  padding: 0 clamp(20px, 4vw, 48px) clamp(20px, 4vh, 40px);
  background: linear-gradient(180deg, transparent, rgba(0,0,0,0.3));
}

/* 进度条 */
.room-progress-row {
  display: flex; align-items: center; gap: 14px;
  max-width: 560px; margin: 0 auto clamp(16px, 2.5vh, 28px);
}
.room-time {
  font-size: 11px; opacity: 0.3; font-variant-numeric: tabular-nums; letter-spacing: 0.06em;
  min-width: 40px; text-align: center;
  font-family: -apple-system, 'SF Mono', 'Cascadia Code', monospace;
}
.room-progress-track {
  flex: 1; height: 2px; border-radius: 1px;
  background: rgba(255,255,255,0.06);
  position: relative; cursor: pointer;
  transition: height 0.2s;
}
.room-progress-track:hover { height: 3px; }
.room-progress-thread {
  height: 100%; border-radius: inherit;
  background: var(--glow, #c8a87c);
  transition: width 0.08s linear;
  box-shadow: 0 0 6px var(--glow, #c8a87c);
}
.room-progress-knob {
  position: absolute; top: 50%; transform: translate(-50%, -50%);
  width: 10px; height: 10px; border-radius: 50%;
  background: var(--glow, #c8a87c);
  opacity: 0; transition: opacity 0.2s;
  pointer-events: none;
  box-shadow: 0 0 8px var(--glow, #c8a87c);
}
.room-progress-track:hover .room-progress-knob { opacity: 1; }

/* 按钮组 */
.room-actions {
  display: flex; align-items: center; justify-content: center; gap: 20px;
}
.room-aux {
  width: 38px; height: 38px; border-radius: 50%;
  border: none; background: transparent;
  color: rgba(255,255,255,0.4); cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: all 0.25s;
}
.room-aux:hover { color: rgba(255,255,255,0.8); background: rgba(255,255,255,0.04); }

.room-play {
  width: 56px; height: 56px; border-radius: 50%;
  border: 1px solid rgba(255,255,255,0.1);
  background: rgba(255,255,255,0.06);
  color: #fff; cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: all 0.3s ease;
  box-shadow: 0 0 0 0 var(--glow, #c8a87c);
}
.room-play:hover {
  background: var(--glow, #c8a87c);
  border-color: transparent;
  box-shadow: 0 0 32px -4px var(--glow, #c8a87c);
  transform: scale(1.05);
}
.room-play:active { transform: scale(0.96); }

/* ── 过渡动画 ── */
.room-enter-active { transition: opacity 0.5s ease; }
.room-leave-active { transition: opacity 0.3s ease; }
.room-enter-from, .room-leave-to { opacity: 0; }
</style>
