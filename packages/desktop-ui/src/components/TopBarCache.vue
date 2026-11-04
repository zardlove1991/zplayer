<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { NIcon } from 'naive-ui'
import { CloudDownloadOutline } from '@vicons/ionicons5'
import { useVideoCacheStore } from '@zplayer/shared/video-cache'
import { useMusicDownloadStore } from '@/stores/music-download'
import { useNovelCacheStore } from '@/stores/novel-cache'
import { useComicCacheStore } from '@/stores/comic-cache'

// 顶栏缓存入口：四类离线下载（视频/音乐/小说/漫画）有进行中任务时显示数量角标
const router = useRouter()
const videoStore = useVideoCacheStore()
const musicStore = useMusicDownloadStore()
const novelStore = useNovelCacheStore()
const comicStore = useComicCacheStore()

const activeCount = computed(() => {
  const video = Object.values(videoStore.entries).filter(e => e.status === 'downloading').length
  const music = musicStore.activeDownloads.filter(d => d.status === 'downloading').length
  const novel = novelStore.activeBooks.filter(b => b.status === 'downloading').length
  const comic = comicStore.activeBooks.filter(b => b.status === 'downloading').length
  return video + music + novel + comic
})

const title = computed(() =>
  activeCount.value > 0 ? `缓存管理 · ${activeCount.value} 个下载中` : '缓存管理',
)

function goCache() {
  router.push('/cache')
}
</script>

<template>
  <button class="tb-btn" :title="title" @click="goCache">
    <n-icon :component="CloudDownloadOutline" size="16" />
    <span v-if="activeCount > 0" class="tb-badge">{{ activeCount > 99 ? '99+' : activeCount }}</span>
  </button>
</template>

<style scoped>
.tb-btn {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background-color 0.15s, color 0.15s, box-shadow 0.15s;
  flex-shrink: 0;
}
.tb-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
  box-shadow: inset 0 0 0 1px var(--border-hover);
}
.tb-badge {
  position: absolute;
  top: 2px;
  right: 0;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 7px;
  background: var(--accent);
  color: #fff;
  font-size: 9px;
  font-weight: 700;
  line-height: 14px;
  text-align: center;
  pointer-events: none;
}
</style>
