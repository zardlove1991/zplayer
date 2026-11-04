<script setup lang="ts">
import { computed } from 'vue'
import { NIcon } from 'naive-ui'
import { PlayOutline, CheckmarkCircle, LockClosed } from '@vicons/ionicons5'
import type { AudioEpisode, AudioShow } from '@zplayer/shared/audio'
import { useAudioHistoryStore } from '@zplayer/shared/audio'

const props = defineProps<{ episode: AudioEpisode, show: AudioShow }>()
const emit = defineEmits<{ play: [AudioEpisode] }>()

const historyStore = useAudioHistoryStore()
const entry = computed(() => historyStore.get(props.show.id, props.episode.id))

const progressPercent = computed(() => {
  if (!entry.value) return 0
  if (entry.value.completedAt) return 100
  if (!entry.value.duration) return 0
  return Math.round((entry.value.position / entry.value.duration) * 100)
})

const isCompleted = computed(() => !!entry.value?.completedAt)
const inProgress = computed(() => progressPercent.value > 0 && progressPercent.value < 100)
const isVipLocked = computed(() => props.episode.isVip === true)

function fmtDuration(s?: number): string {
  if (!s || !Number.isFinite(s)) return ''
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = Math.floor(s % 60)
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
  return `${m}:${String(sec).padStart(2, '0')}`
}

function fmtPubDate(t?: number): string {
  if (!t) return ''
  const d = new Date(t)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}
</script>

<template>
  <div
    class="ep-row"
    :class="{ 'ep-row--done': isCompleted, 'ep-row--active': inProgress, 'ep-row--locked': isVipLocked }"
    role="button"
    tabindex="0"
    :aria-label="isVipLocked ? `${episode.title}（需开通 VIP）` : `播放 ${episode.title}`"
    @click="!isVipLocked && emit('play', episode)"
    @keydown.enter="!isVipLocked && emit('play', episode)"
    @keydown.space.prevent="!isVipLocked && emit('play', episode)"
  >
    <button class="play-btn" type="button" tabindex="-1" :aria-label="`播放 ${episode.title}`">
      <n-icon v-if="isVipLocked" size="16"><LockClosed /></n-icon>
      <n-icon v-else-if="isCompleted" size="16"><CheckmarkCircle /></n-icon>
      <n-icon v-else size="16"><PlayOutline /></n-icon>
    </button>
    <div class="meta">
      <div class="title-row">
        <span class="title" :title="episode.title">{{ episode.title }}</span>
        <span v-if="isVipLocked" class="vip-badge">VIP</span>
      </div>
      <div class="sub">
        <span v-if="isVipLocked" class="locked-tip">需开通 VIP 后播放</span>
        <span v-if="episode.pubDate" class="pub-date">{{ fmtPubDate(episode.pubDate) }}</span>
        <span v-if="episode.pubDate && episode.durationSec" class="dot">·</span>
        <span v-if="episode.durationSec" class="duration">{{ fmtDuration(episode.durationSec) }}</span>
      </div>
      <div v-if="inProgress" class="progress-track">
        <div class="progress-fill" :style="{ width: `${progressPercent}%` }"></div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ep-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  cursor: pointer;
  transition: background 0.12s;
  outline: none;
}
.ep-row:hover { background: var(--bg-hover); }
.ep-row:focus-visible { background: var(--accent-bg); }
.ep-row--done .title { color: var(--text-muted); }
.ep-row--active { background: var(--accent-bg); }
.ep-row--locked { cursor: not-allowed; opacity: 0.55; }
.ep-row--locked:hover { background: transparent; }
.ep-row--locked .play-btn { color: var(--text-muted); }
.ep-row--locked:hover .play-btn { background: var(--bg-elevated); color: var(--text-muted); transform: none; }

.play-btn {
  flex-shrink: 0;
  width: 36px; height: 36px;
  display: flex; align-items: center; justify-content: center;
  border: none; border-radius: 50%;
  background: var(--bg-elevated);
  color: var(--text-primary);
  cursor: pointer;
  transition: background 0.12s, transform 0.12s, color 0.12s;
}
.ep-row:hover .play-btn { background: var(--accent); color: #fff; transform: scale(1.05); }
.ep-row--done .play-btn { color: var(--accent); }

.meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.title-row { display: flex; align-items: center; gap: 8px; }
.title {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
  min-width: 0;
}
.vip-badge {
  flex-shrink: 0;
  padding: 1px 6px;
  font-size: 10px;
  font-weight: 700;
  color: #b9800d;
  background: rgba(245, 158, 11, 0.15);
  border-radius: 4px;
  letter-spacing: 0.5px;
}
.locked-tip { color: var(--text-muted); }
.sub {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
.dot { opacity: 0.6; }

.progress-track {
  width: 100%;
  height: 3px;
  background: var(--bg-hover);
  border-radius: 999px;
  overflow: hidden;
  margin-top: 2px;
}
.progress-fill {
  height: 100%;
  background: var(--accent);
  transition: width 0.2s ease;
}
</style>
