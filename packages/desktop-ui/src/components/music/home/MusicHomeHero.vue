<script setup lang="ts">
import { NIcon, NSpin } from 'naive-ui'
import { MusicalNotesOutline, PlayOutline } from '@vicons/ionicons5'
import type { MusicSong, MusicPlaylist } from '@zplayer/shared/music'
import { useFetchImage } from '@/composables/useFetchImage'

const props = defineProps<{
  variant: 'continue' | 'featured' | 'none'
  song?: MusicSong
  playlist?: MusicPlaylist
  /** CTA 文案：continue 变体按播放态切换（播放中 → 暂停），featured 恒「播放歌单」 */
  ctaLabel: string
  ctaLoading?: boolean
}>()

const emit = defineEmits<{ cta: [] }>()

/** 封面用单图缝（IPC 图缓存桥） */
const { src: coverSrc } = useFetchImage(() => props.song?.cover || props.playlist?.cover)

function fmtDuration(s?: number): string {
  if (!s || s <= 0) return ''
  const m = Math.floor(s / 60)
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`
}
</script>

<template>
  <section v-if="variant !== 'none'" class="hero" :class="{ 'hero--featured': variant === 'featured' }">
    <div class="hero-cover">
      <img v-if="coverSrc" :src="coverSrc" :alt="variant === 'continue' ? song?.title : playlist?.name" />
      <div v-else class="hero-cover-empty"><n-icon size="34"><MusicalNotesOutline /></n-icon></div>
    </div>
    <div class="hero-body">
      <div class="hero-label">{{ variant === 'continue' ? '继续收听' : '为你精选' }}</div>
      <div class="hero-title" :title="variant === 'continue' ? song?.title : playlist?.name">
        {{ variant === 'continue' ? song?.title : playlist?.name }}
      </div>
      <div class="hero-meta">
        <template v-if="variant === 'continue' && song">
          <b>{{ song.artist }}</b>
          <template v-if="song.album"> · {{ song.album }}</template>
          <template v-if="song.duration > 0"> · {{ fmtDuration(song.duration) }}</template>
        </template>
        <template v-else-if="playlist">
          {{ playlist.trackCount || 0 }} 首 · {{ playlist.source === 'netease' ? '网易云音乐' : playlist.source }}
        </template>
      </div>
      <button class="hero-cta" :disabled="ctaLoading" type="button" @click="emit('cta')">
        <n-icon size="14"><PlayOutline v-if="!ctaLoading" /><NSpin v-else :size="14" /></n-icon>
        {{ ctaLabel }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.hero {
  display: flex;
  align-items: center;
  gap: 30px;
  height: 190px;
  padding: 0 32px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg, 14px);
  background: var(--bg-surface);
  overflow: hidden;
}
.hero-cover {
  flex: none;
  width: 158px;
  height: 158px;
  border-radius: 10px;
  overflow: hidden;
  background: var(--bg-elevated);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.4);
}
.hero-cover img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.hero-cover-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  color: var(--text-muted);
}
.hero-body { flex: 1; min-width: 0; }
.hero-label { font-size: 12px; font-weight: 600; color: var(--text-secondary); letter-spacing: 0.8px; }
.hero-title {
  margin-top: 9px;
  font-size: 29px;
  font-weight: 700;
  line-height: 1.2;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.hero-meta { margin-top: 7px; font-size: 13px; color: var(--text-secondary); }
.hero-meta b { color: var(--text-primary); font-weight: 600; }
.hero-cta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-top: 17px;
  height: 38px;
  padding: 0 20px;
  border: none;
  border-radius: 999px;
  /* 播放语义色跟随主题 accent（用户拍板：与全局播放栏主按钮同色，绿在蓝紫主题里打架） */
  background: var(--accent);
  color: #fff;
  font-size: 13.5px;
  font-weight: 700;
  cursor: pointer;
  transition: filter 0.18s, transform 0.18s;
}
.hero-cta:hover:not(:disabled) { filter: brightness(1.08); }
.hero-cta:active:not(:disabled) { transform: scale(0.97); }
.hero-cta:disabled { opacity: 0.6; cursor: default; }
</style>
