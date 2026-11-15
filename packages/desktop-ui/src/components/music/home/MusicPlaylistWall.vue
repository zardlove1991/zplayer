<script setup lang="ts">
import { NIcon } from 'naive-ui'
import { ShareSocialOutline } from '@vicons/ionicons5'
import type { MusicPlaylist } from '@zplayer/shared/music'
import { resolveImageSrc } from '@/composables/useFetchImage'
import { formatPlayCount } from '@/composables/useMusicHome'

/** 为你推荐卡墙（6 列网格）：歌单卡 + 悬浮分享（canShare 才渲染）。
 *  meta 诚实降级：有 playCount 显示「N 次播放」，缺省回退「N 首 · 源名」。 */
defineProps<{
  playlists: MusicPlaylist[]
  canShare: boolean
  sharingKey: string
}>()

const emit = defineEmits<{ share: [playlist: MusicPlaylist] }>()

function metaOf(p: MusicPlaylist): string {
  const plays = formatPlayCount(p.playCount)
  if (plays) return `${plays} 次播放`
  return `${p.trackCount || 0} 首 · ${p.source === 'netease' ? '网易云音乐' : p.source}`
}
</script>

<template>
  <div class="pwall">
    <RouterLink
      v-for="item in playlists"
      :key="item.id"
      class="pw-card"
      :to="{ name: 'MusicPlaylistDetail', query: { source: item.source || 'netease', id: item.id, title: item.name } }"
    >
      <div class="pw-cover">
        <img v-if="item.cover" :src="resolveImageSrc(item.cover)" loading="lazy" decoding="async" :alt="item.name" />
      </div>
      <div class="pw-title" :title="item.name">{{ item.name }}</div>
      <div class="pw-meta">{{ metaOf(item) }}</div>
      <button
        v-if="canShare"
        class="card-share"
        title="分享歌单，手机扫码选歌"
        :disabled="sharingKey === item.id"
        @click.stop.prevent="emit('share', item)"
      >
        <n-icon size="14"><ShareSocialOutline /></n-icon>
      </button>
    </RouterLink>
  </div>
</template>

<style scoped>
/* 自适应列宽（老库页同款 auto-fill）：窄窗口自动减列防挤压；标题两行钳位 + min-height 定高
   ——混排 1/2 行标题时行内卡底对齐（用户真机反馈：窄宽度下高度差） */
.pwall { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 14px; }
.pw-card { position: relative; display: block; color: inherit; text-decoration: none; }
.pw-cover {
  aspect-ratio: 1 / 1;
  border-radius: 9px;
  overflow: hidden;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
}
.pw-cover img { width: 100%; height: 100%; object-fit: cover; display: block; transition: transform 0.18s; }
.pw-card:hover .pw-cover img { transform: scale(1.03); }
.pw-title {
  margin-top: 9px;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.45;
  color: var(--text-primary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  min-height: 2.9em;
}
.pw-meta { margin-top: 3px; font-size: 11.5px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
/* 悬浮分享：与旧库页 .card-share 同族 hover 双态（右上角，@click.stop.prevent 防跳转） */
.card-share {
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  cursor: pointer;
  opacity: 0;
  transform: scale(0.8);
  transition: opacity 0.18s, transform 0.18s, background 0.15s;
}
.pw-card:hover .card-share, .pw-card:focus-visible .card-share { opacity: 1; transform: scale(1); }
.card-share:hover:not(:disabled) { background: var(--accent); }
.card-share:disabled { opacity: 0.6; cursor: default; }
</style>
