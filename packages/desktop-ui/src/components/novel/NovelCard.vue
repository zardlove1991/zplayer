<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { resolveImageSrc } from '@/composables/useFetchImage'

const props = defineProps<{
  coverUrl?: string
  title: string
  author?: string
  latestChapter?: string
}>()

// 封面双兜底：受限域名走 IPC data URL（resolveImageSrc），死链/防盗链 @error 回退占位——
// 作者页/书架的聚合封面来自各书源，死图常见（实测唐家三少页多张裂图）。
// error 解锁看 coverSrc（非 coverUrl）：IPC 占位期原图直连失败先落占位，
// data URL 到达后 src 变化解锁重试；data URL 再失败才定格占位。
const coverFailed = shallowRef(false)
const coverSrc = computed(() => {
  if (!props.coverUrl || coverFailed.value) return ''
  return resolveImageSrc(props.coverUrl)
})

watch(coverSrc, () => {
  coverFailed.value = false
})

function onCoverError() {
  if (coverSrc.value) coverFailed.value = true
}
</script>

<template>
  <div class="novel-card group card-pressable">
    <div class="novel-card__cover">
      <img v-if="coverSrc" :src="coverSrc" :alt="title" loading="lazy" @error="onCoverError" />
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
.novel-card:hover { border-color: var(--accent); }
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
