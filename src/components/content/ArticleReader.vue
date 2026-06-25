<template>
  <view class="reader-stub">ArticleReader（待 Task 11 填充）</view>
</template>

<script setup lang="ts">
import type { ContentDetail, ContentPage } from '@/content/types'

defineProps<{
  detail: ContentDetail | null
  pages: ContentPage[]
  sourceId: string
  resourceId: string
}>()

defineEmits<{
  (e: 'progress', p: { page: number, progress: number }): void
}>()
</script>

<style lang="scss" scoped>
.reader-stub {
  padding: 40rpx;
  color: var(--zy-text-dim);
  text-align: center;
}
</style>
