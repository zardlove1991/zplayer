<script setup lang="ts">
import type { CmsVideo } from '@zplayer/shared/video'

defineProps<{
  films: CmsVideo[]
  columns?: number
}>()
</script>

<template>
  <view class="film-grid" :style="{ 'grid-template-columns': `repeat(${columns || 3}, 1fr)` }">
    <FilmCard v-for="film in films" :key="film.id" :film="film" />
  </view>
</template>

<style lang="scss" scoped>
.film-grid {
  display: grid;
  gap: 20rpx;
}
</style>
