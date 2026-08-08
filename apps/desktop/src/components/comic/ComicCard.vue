<script setup lang="ts">
defineProps<{
  coverUrl?: string
  title: string
  authors?: string[]
  lastChapter?: string
}>()
</script>

<template>
  <div class="comic-card group">
    <div class="comic-card__cover">
      <img v-if="coverUrl" :src="coverUrl" :alt="title" loading="lazy" />
      <div v-else class="comic-card__cover-fallback">
        <span class="comic-card__mark">漫</span>
      </div>
    </div>
    <div class="comic-card__title">{{ title }}</div>
    <div class="comic-card__author">{{ authors?.join(' / ') || '未知作者' }}</div>
    <div v-if="lastChapter" class="comic-card__latest">{{ lastChapter }}</div>
  </div>
</template>

<style scoped>
.comic-card {
  cursor: pointer;
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  transition: border-color 0.15s, transform 0.15s;
}
.comic-card:hover {
  border-color: var(--accent);
  transform: translateY(-2px);
}
.comic-card__cover {
  aspect-ratio: 2 / 3;
  background: var(--bg-hover);
  overflow: hidden;
}
.comic-card__cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.comic-card__cover-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}
.comic-card__mark {
  font-size: 28px;
  color: var(--accent);
  font-weight: 700;
}
.comic-card__title {
  padding: 8px 10px 2px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.comic-card__author {
  padding: 0 10px 6px;
  font-size: 12px;
  color: var(--text-muted);
}
.comic-card__latest {
  padding: 0 10px 8px;
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>