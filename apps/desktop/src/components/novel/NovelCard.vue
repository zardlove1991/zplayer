<script setup lang="ts">
defineProps<{
  coverUrl?: string
  title: string
  author?: string
  latestChapter?: string
}>()
</script>

<template>
  <div class="novel-card group">
    <div class="novel-card__cover">
      <img v-if="coverUrl" :src="coverUrl" :alt="title" loading="lazy" />
      <div v-else class="novel-card__cover-fallback">
        <span class="novel-card__mark">文</span>
      </div>
    </div>
    <div class="novel-card__title">{{ title }}</div>
    <div class="novel-card__author">{{ author || '未知作者' }}</div>
    <div v-if="latestChapter" class="novel-card__latest">{{ latestChapter }}</div>
  </div>
</template>

<style scoped>
.novel-card {
  cursor: pointer;
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  transition: border-color 0.15s, transform 0.15s;
}
.novel-card:hover {
  border-color: var(--accent);
  transform: translateY(-2px);
}
.novel-card__cover {
  aspect-ratio: 3 / 4;
  background: var(--bg-hover);
  overflow: hidden;
}
.novel-card__cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.novel-card__cover-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}
.novel-card__mark {
  font-size: 28px;
  color: var(--accent);
  font-weight: 700;
}
.novel-card__title {
  padding: 8px 10px 2px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.novel-card__author {
  padding: 0 10px 6px;
  font-size: 12px;
  color: var(--text-muted);
}
.novel-card__latest {
  padding: 0 10px 8px;
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>