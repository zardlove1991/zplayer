<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { NIcon } from 'naive-ui'
import {
  Play, Pause, PlaySkipBackOutline, PlaySkipForwardOutline, ChevronUpOutline, MusicalNotesOutline,
} from '@vicons/ionicons5'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { proxyResourceUrl } from '@/api/http'

// TV 版底部迷你播放条（对应 desktop FooterPlayer 的裁剪）：
// 封面 + 标题/歌手 + 进度细线 + 模式/上一首/播放/下一首/展开（→ /music/now-playing）。
// 砍：音质/倍速/睡眠/队列/音量 Popover（全部收进 now-playing 大播放页）、桌面歌词。
const router = useRouter()
const player = useMusicPlayer()
const musicStore = player.musicStore

const song = computed(() => musicStore.currentSong)
const show = computed(() => !!song.value)

const progressPercent = computed(() =>
  musicStore.duration > 0 ? Math.min(100, (musicStore.currentTime / musicStore.duration) * 100) : 0,
)

function expand() {
  router.push('/music/now-playing')
}
</script>

<template>
  <footer v-if="show" class="footer-player">
    <div class="fp-info" v-tv-focus @click="expand">
      <div class="fp-cover">
        <img v-if="song?.cover" :src="proxyResourceUrl(song.cover)" alt="" />
        <n-icon v-else :size="18"><MusicalNotesOutline /></n-icon>
      </div>
      <div class="fp-text">
        <span class="fp-title">{{ song?.title }}</span>
        <span class="fp-artist">{{ song?.artist }}</span>
      </div>
    </div>

    <div class="fp-progress"><div class="fp-progress-fill" :style="{ width: progressPercent + '%' }"></div></div>

    <div class="fp-controls">
      <button class="fp-btn" v-tv-focus title="上一首" @click="player.prev()">
        <n-icon :size="20"><PlaySkipBackOutline /></n-icon>
      </button>
      <button class="fp-btn fp-btn--play" v-tv-focus :title="musicStore.playing ? '暂停' : '播放'" @click="player.togglePlay()">
        <n-icon :size="22"><Pause v-if="musicStore.playing" /><Play v-else /></n-icon>
      </button>
      <button class="fp-btn" v-tv-focus title="下一首" @click="player.next()">
        <n-icon :size="20"><PlaySkipForwardOutline /></n-icon>
      </button>
      <button class="fp-btn" v-tv-focus title="展开大播放器" @click="expand">
        <n-icon :size="18"><ChevronUpOutline /></n-icon>
      </button>
    </div>
  </footer>
</template>

<style scoped>
.footer-player {
  height: 64px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 0 20px;
  background: var(--bg-surface);
  border-top: 1px solid var(--border);
}
.fp-info {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  cursor: pointer;
  border-radius: var(--radius-md);
  padding: 4px 8px 4px 4px;
}
.fp-info:hover, .fp-info.tv-focused { background: var(--bg-hover); }
.fp-cover {
  width: 40px;
  height: 40px;
  border-radius: 8px;
  overflow: hidden;
  flex-shrink: 0;
  background: var(--bg-elevated);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
}
.fp-cover img { width: 100%; height: 100%; object-fit: cover; }
.fp-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  max-width: 320px;
}
.fp-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.fp-artist {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.fp-progress {
  flex: 1;
  height: 3px;
  background: var(--bg-elevated);
  border-radius: 2px;
  overflow: hidden;
}
.fp-progress-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--accent), var(--accent-hover));
  transition: width 0.3s linear;
}

.fp-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.fp-btn {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.15s;
}
.fp-btn:hover, .fp-btn.tv-focused { border-color: var(--accent); color: var(--accent); }
.fp-btn--play {
  background: var(--accent);
  border-color: transparent;
  color: #fff;
}
.fp-btn--play:hover, .fp-btn--play.tv-focused { background: var(--accent-hover); color: #fff; }
</style>
