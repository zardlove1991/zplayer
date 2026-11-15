<script setup lang="ts">
import { NIcon } from 'naive-ui'
import { HeartOutline } from '@vicons/ionicons5'
import type { MusicSong } from '@zplayer/shared/music'
import { isSameSong } from '@zplayer/shared/music'
import { resolveImageSrc } from '@/composables/useFetchImage'

/** 最近在听 rail：我喜欢的音乐头卡 + 历史 8 卡 + 在播 EQ。
 *  在播判定（EQ 一致性红线）：isSameSong(currentSong, item) && playing 才渲染 EQ。 */
const props = defineProps<{
  favoritesCount: number
  items: Array<{ song: MusicSong, timeLabel: string }>
  playingSong: MusicSong | null
  playing: boolean
}>()

const emit = defineEmits<{ play: [song: MusicSong], openMine: [] }>()

function isPlayingCard(song: MusicSong): boolean {
  return !!props.playingSong && props.playing && isSameSong(props.playingSong, song)
}
</script>

<template>
  <div class="rail">
    <button v-if="favoritesCount > 0" class="fav-card" type="button" @click="emit('openMine')">
      <n-icon size="19" class="fav-heart"><HeartOutline /></n-icon>
      <span class="fav-body">
        <span class="fc-name">我喜欢的音乐</span>
        <span class="fc-meta">{{ favoritesCount }} 首</span>
        <span class="fc-go">查看全部</span>
      </span>
    </button>
    <div v-for="item in items" :key="`${item.song.id}:${item.song.source}`" class="recent-card" role="button" tabindex="0" @click="emit('play', item.song)" @keyup.enter="emit('play', item.song)">
      <div class="recent-cover">
        <img v-if="item.song.cover" :src="resolveImageSrc(item.song.cover)" loading="lazy" :alt="item.song.title" />
        <span v-if="isPlayingCard(item.song)" class="eq"><i /><i /><i /><i /></span>
      </div>
      <div class="recent-title" :title="item.song.title">{{ item.song.title }}</div>
      <div class="recent-artist" :title="item.song.artist">{{ item.song.artist }}</div>
      <div class="recent-time">{{ item.timeLabel }}</div>
</div>
  </div>
</template>

<style scoped>
.rail { display: flex; gap: 12px; overflow: hidden; }
.fav-card {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: space-between;
  width: 176px;
  height: 150px;
  padding: 15px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-surface);
  color: inherit;
  cursor: pointer;
  text-align: left;
  transition: border-color 0.18s, background 0.18s;
}
.fav-card:hover { border-color: var(--border-hover); background: var(--bg-elevated); }
.fav-heart { color: var(--accent); }
.fc-name { font-size: 14px; font-weight: 600; color: var(--text-primary); }
.fc-meta { margin-top: 4px; font-size: 11.5px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.fc-go { margin-top: 10px; font-size: 11.5px; color: var(--text-secondary); }
.recent-card { flex: none; width: 100px; cursor: pointer; }
.recent-cover {
  position: relative;
  width: 100px;
  height: 100px;
  border-radius: 9px;
  overflow: hidden;
  background: var(--bg-elevated);
  transition: transform 0.18s;
}
.recent-card:hover .recent-cover { transform: scale(1.03); }
.recent-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
.recent-title {
  margin-top: 8px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.recent-artist {
  margin-top: 3px;
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.recent-time { margin-top: 3px; font-size: 10px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.eq { position: absolute; left: 8px; bottom: 8px; display: flex; align-items: flex-end; gap: 2px; height: 13px; }
.eq i { width: 2.5px; border-radius: 1px; background: var(--accent); transform-origin: bottom; animation: eq 1s ease-in-out infinite; }
.eq i:nth-child(2) { animation-delay: 0.2s; }
.eq i:nth-child(3) { animation-delay: 0.4s; }
.eq i:nth-child(4) { animation-delay: 0.6s; }
@keyframes eq { 0%, 100% { height: 4px; } 50% { height: 13px; } }
</style>
