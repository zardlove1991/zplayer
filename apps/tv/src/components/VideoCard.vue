<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { NIcon } from 'naive-ui'
import { FilmOutline } from '@vicons/ionicons5'
import type { CmsVideo } from '@zplayer/shared/video'
import { resolveImageSrc } from '@/composables/useFetchImage'

// 从 desktop VideoCard.vue TV 化：hover 遮罩/播放按钮 → .tv-focused 态显示（style.css 全局焦点环）。
const props = defineProps<{ film: CmsVideo, siteId?: string }>()
const router = useRouter()
const posterSrc = computed(() => resolveImageSrc(props.film.pic))
function goDetail(id: string) {
  router.push({
    path: `/detail/${id}`,
    query: props.siteId ? { site: props.siteId } : undefined,
  })
}
</script>

<template>
  <div class="poster-card" v-tv-focus @click="goDetail(film.id)">
    <!-- 海报 -->
    <div class="poster-wrap">
      <div
        class="poster-img"
        :style="film.pic ? { backgroundImage: `url(${posterSrc})` } : {}"
      >
        <div v-if="!film.pic" class="poster-empty">
          <n-icon :size="30" class="empty-icon"><FilmOutline /></n-icon>
        </div>
        <!-- 焦点遮罩 + 播放按钮（.tv-focused / :hover 双态） -->
        <div class="poster-overlay">
          <div class="play-btn">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="#fff"><path d="M8 5v14l11-7z"/></svg>
          </div>
        </div>
      </div>
      <span v-if="film.last" class="poster-badge">{{ film.last }}</span>
    </div>
    <!-- 信息 -->
    <div class="meta">
      <div class="title font-display">{{ film.name }}</div>
      <div class="sub" v-if="film.year || film.area">{{ film.year }}<span v-if="film.year && film.area"> · </span>{{ film.area }}</div>
    </div>
  </div>
</template>

<style scoped>
.poster-card {
  display: flex;
  flex-direction: column;
  cursor: pointer;
  border-radius: var(--radius-lg);
  overflow: hidden;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  transition: transform 0.2s, box-shadow 0.2s, border-color 0.2s;
}
.poster-card:hover,
.poster-card.tv-focused {
  transform: translateY(-4px);
  box-shadow: var(--shadow-lg);
  border-color: var(--border-hover);
}

.poster-wrap {
  position: relative;
  width: 100%;
  aspect-ratio: 2 / 3;
  overflow: hidden;
}
.poster-img {
  width: 100%;
  height: 100%;
  background-color: var(--bg-elevated);
  background-size: cover;
  background-position: center;
  transition: transform 0.3s;
}
.poster-card:hover .poster-img,
.poster-card.tv-focused .poster-img {
  transform: scale(1.05);
}

.poster-empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-elevated);
}
.empty-icon { opacity: 0.2; color: var(--text-secondary); }

.poster-overlay {
  position: absolute;
  inset: 0;
  background: rgba(0,0,0,0.35);
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transition: opacity 0.2s;
}
.poster-card:hover .poster-overlay,
.poster-card.tv-focused .poster-overlay {
  opacity: 1;
}
.play-btn {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: var(--accent);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 4px 16px rgba(0,0,0,0.4);
  transform: scale(0.8);
  transition: transform 0.2s;
}
.poster-card:hover .play-btn,
.poster-card.tv-focused .play-btn {
  transform: scale(1);
}

.poster-badge {
  position: absolute;
  right: 6px;
  bottom: 6px;
  font-size: 10px;
  font-weight: 600;
  color: var(--accent);
  background: rgba(0,0,0,0.6);
  backdrop-filter: blur(4px);
  padding: 2px 7px;
  border-radius: 4px;
  max-width: 75%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 1.5;
}

.meta {
  padding: 10px 12px 12px;
}
.title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.35;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  margin-bottom: 3px;
}
.sub {
  font-size: 10.5px;
  color: var(--text-muted);
}
</style>
