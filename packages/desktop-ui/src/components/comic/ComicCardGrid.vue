<script setup lang="ts">
// 漫画卡片网格（浏览类 tab 共用）：ComicCard 网格 + 悬浮分享按钮 + 排名徽标 + 骨架屏/空态。
// 聚合自漫画库/分类/排行三页各自复制的同款网格——新增浏览类 tab 直接复用，勿再手抄。
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { NEmpty } from 'naive-ui'
import type { ComicListItem } from '@zplayer/shared/comic'
import ComicCard from '@/components/comic/ComicCard.vue'
import { openComicCardShare } from '@/composables/useSharePoster'
import { getDesktopPlatform } from '@/platform/current'

const RANK_TOP_COUNT = 3
const SKELETON_COUNT = 12

const router = useRouter()
const canShare = getDesktopPlatform().capabilities.legacyServices
const sharingComicKey = ref('')

defineProps<{
  items: ComicListItem[]
  ranked?: boolean
  loading?: boolean
  emptyText?: string
}>()

function openComic(item: ComicListItem) {
  router.push({
    path: '/comic/detail',
    query: {
      site: item.site,
      bookId: item.bookId,
      title: item.title || '',
      authors: item.authors?.join(' / ') || '',
    },
  })
}

function shareComic(item: ComicListItem, key: string) {
  if (sharingComicKey.value) return
  sharingComicKey.value = key
  void openComicCardShare(item).finally(() => { sharingComicKey.value = '' })
}
</script>

<template>
  <div v-if="loading" class="comic-grid">
    <div v-for="i in SKELETON_COUNT" :key="'sk' + i" class="comic-skel" />
  </div>

  <n-empty v-else-if="!items.length" :description="emptyText" class="grid-empty" />

  <div v-else class="comic-grid">
    <div
      v-for="(item, index) in items"
      :key="`${item.site}:${item.bookId}`"
      class="comic-item"
      @click="openComic(item)"
    >
      <span
        v-if="ranked"
        class="rank-no"
        :class="{ 'rank-no--top': index < RANK_TOP_COUNT }"
      >{{ index + 1 }}</span>
      <ComicCard
        :cover-url="item.coverUrl"
        :title="item.title"
        :authors="item.authors"
        :last-chapter="item.lastChapter"
      />
      <button
        v-if="canShare"
        class="comic-share"
        title="分享漫画，手机扫码选话阅读"
        :disabled="sharingComicKey === `${item.site}:${item.bookId}`"
        @click.stop="shareComic(item, `${item.site}:${item.bookId}`)"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="#fff"><path d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92 1.61 0 2.92-1.31 2.92-2.92s-1.31-2.92-2.92-2.92z"/></svg>
      </button>
    </div>
  </div>
</template>

<style scoped>
.comic-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 14px; }
.comic-item { cursor: pointer; position: relative; }
/* 悬浮分享入口（desktop 专属 canShare 零渲染）：右上角，hover 浮现 */
.comic-share {
  position: absolute;
  top: 6px;
  right: 6px;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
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
.comic-item:hover .comic-share,
.comic-item:focus-within .comic-share {
  opacity: 1;
  transform: scale(1);
}
.comic-share:hover:not(:disabled) { background: var(--accent); }
.comic-share:disabled { opacity: 0.6; cursor: default; }
/* 排名徽标：TOP3 渐变+辉光，4 名以后深底（redesign 家族语言） */
.rank-no {
  position: absolute;
  z-index: 1;
  top: 8px;
  left: 8px;
  min-width: 26px;
  height: 22px;
  padding: 0 7px;
  border-radius: var(--radius-sm);
  background: rgba(0, 0, 0, 0.62);
  color: #fff;
  font-size: 12px;
  font-weight: 700;
  line-height: 22px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.rank-no--top {
  background: var(--accent-gradient);
  color: #fff;
  box-shadow: 0 4px 12px var(--accent-glow);
}
.grid-empty { padding: 56px 0; }
.comic-skel { aspect-ratio: 2 / 3; border-radius: var(--radius-md); background: var(--bg-elevated); }
</style>
