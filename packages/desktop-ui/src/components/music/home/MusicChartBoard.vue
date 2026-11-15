<script setup lang="ts">
import { NIcon } from 'naive-ui'
import { isSameSong, type MusicSong, type MusicPlaylist } from '@zplayer/shared/music'
import { resolveImageSrc } from '@/composables/useFetchImage'

/** 排行榜三卡（每榜 5 行）：榜名 → 榜单详情，行点击播放整榜队列；在播行 EQ（一致性红线）。 */
const props = defineProps<{
  charts: Array<{ playlist: MusicPlaylist, tracks: MusicSong[] }>
  playingSong: MusicSong | null
  playing: boolean
}>()

const emit = defineEmits<{ play: [song: MusicSong, list: MusicSong[]] }>()

function isPlayingRow(song: MusicSong): boolean {
  return !!props.playingSong && props.playing && isSameSong(props.playingSong, song)
}

function fmt(s?: number): string {
  if (!s || s <= 0) return ''
  const m = Math.floor(s / 60)
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`
}
</script>

<template>
  <div class="charts">
    <div v-for="c in charts" :key="c.playlist.id" class="chart">
      <RouterLink
        class="ch-name"
        :to="{ name: 'MusicChartDetail', query: { source: c.playlist.source || 'netease', id: c.playlist.id, name: c.playlist.name } }"
      >{{ c.playlist.name }}</RouterLink>
      <div
        v-for="(t, i) in c.tracks"
        :key="`${c.playlist.id}:${t.id}:${t.source}`"
        class="ch-row"
        role="button"
        tabindex="0"
        @click="emit('play', t, c.tracks)"
        @keyup.enter="emit('play', t, c.tracks)"
      >
        <span class="ch-rank" :class="{ top: i < 3 }">{{ i + 1 }}</span>
        <img v-if="t.cover" class="ch-cv" :src="resolveImageSrc(t.cover)" loading="lazy" :alt="''" />
        <div v-else class="ch-cv ch-cv--empty" />
        <div class="ch-info">
          <div class="ch-title" :title="t.title">{{ t.title }}</div>
          <div class="ch-artist" :title="t.artist">{{ t.artist }}</div>
        </div>
        <span v-if="isPlayingRow(t)" class="eq"><i /><i /><i /><i /></span>
        <span class="ch-time">{{ fmt(t.duration) }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.charts { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
.chart {
  padding: 13px 10px 6px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-surface);
}
.ch-name {
  display: inline-block;
  margin: 0 8px 7px;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--text-primary);
  text-decoration: none;
}
.ch-name:hover { color: var(--accent); }
.ch-row {
  display: flex;
  align-items: center;
  gap: 11px;
  height: 43px;
  padding: 0 8px;
  border-radius: 8px;
  cursor: pointer;
  transition: background 0.18s;
}
.ch-row:hover { background: var(--bg-elevated); }
.ch-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.ch-rank { width: 18px; text-align: center; font-size: 13px; font-weight: 600; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.ch-rank.top { color: var(--accent); }
.ch-cv { width: 32px; height: 32px; border-radius: 6px; object-fit: cover; flex: none; }
.ch-cv--empty { background: var(--bg-active, var(--bg-elevated)); }
.ch-info { flex: 1; min-width: 0; }
.ch-title { font-size: 12.5px; font-weight: 500; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ch-artist { margin-top: 2px; font-size: 10.5px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ch-time { font-size: 10.5px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.eq { display: flex; align-items: flex-end; gap: 2px; height: 13px; flex: none; }
.eq i { width: 2.5px; border-radius: 1px; background: var(--accent); transform-origin: bottom; animation: eq 1s ease-in-out infinite; }
.eq i:nth-child(2) { animation-delay: 0.2s; }
.eq i:nth-child(3) { animation-delay: 0.4s; }
.eq i:nth-child(4) { animation-delay: 0.6s; }
@keyframes eq { 0%, 100% { height: 4px; } 50% { height: 13px; } }
</style>