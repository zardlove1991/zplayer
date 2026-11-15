<script setup lang="ts">
import type { MusicArtist } from '@zplayer/shared/music'
import { resolveImageSrc } from '@/composables/useFetchImage'

/** 歌手 rail：chips（全部/华语/欧美/日本/韩国）+ 12 圆卡。
 *  chips 仅 netease 源渲染（categoryCode 地区语义只有 netease 实现——诚实边界）。 */
defineProps<{
  artists: MusicArtist[]
  showChips: boolean
  activeCategory: 'all' | 1001 | 1002 | 1003 | 1004
}>()

const emit = defineEmits<{ select: [cat: 'all' | 1001 | 1002 | 1003 | 1004] }>()

const CATEGORIES: Array<{ key: 'all' | 1001 | 1002 | 1003 | 1004, label: string }> = [
  { key: 'all', label: '全部' },
  { key: 1001, label: '华语' },
  { key: 1002, label: '欧美' },
  { key: 1003, label: '日本' },
  { key: 1004, label: '韩国' },
]
</script>

<template>
  <div v-if="showChips" class="chips">
    <button v-for="cat in CATEGORIES" :key="String(cat.key)" class="chip" :class="{ on: activeCategory === cat.key }" type="button" @click="emit('select', cat.key)">
      {{ cat.label }}
    </button>
  </div>
  <div class="artists">
    <RouterLink v-for="a in artists" :key="a.id" class="artist" :to="{ name: 'MusicArtistDetail', query: { source: a.source, id: a.id, name: a.name, avatar: a.avatar } }">
      <div class="artist-ava">
        <img v-if="a.avatar" :src="resolveImageSrc(a.avatar)" loading="lazy" :alt="a.name" />
        <span v-else class="artist-glyph">{{ a.name.slice(0, 1) }}</span>
      </div>
      <div class="artist-name" :title="a.name">{{ a.name }}</div>
    </RouterLink>
  </div>
</template>

<style scoped>
.chips { display: flex; gap: 8px; margin-bottom: 15px; }
.chip {
  height: 29px;
  padding: 0 14px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12.5px;
  cursor: pointer;
  transition: color 0.18s, border-color 0.18s, background 0.18s;
}
.chip:not(.on):hover { color: var(--text-primary); border-color: var(--border-hover); }
.chip.on { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }
.artists { display: flex; gap: 10px; }
.artist { width: 78px; text-align: center; text-decoration: none; color: inherit; }
.artist-ava {
  width: 76px;
  height: 76px;
  border-radius: 50%;
  margin: 0 auto;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-elevated);
  font-size: 23px;
  font-weight: 700;
  color: var(--text-primary);
  transition: transform 0.18s;
}
.artist:hover .artist-ava { transform: scale(1.04); }
.artist-ava img { width: 100%; height: 100%; object-fit: cover; display: block; }
.artist-glyph { color: var(--text-secondary); font-size: 22px; }
.artist-name { margin-top: 8px; font-size: 11.5px; color: var(--text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style>
