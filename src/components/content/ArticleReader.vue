<template>
  <scroll-view
    class="article-reader"
    scroll-y
    :scroll-top="0"
    @scroll="onScroll"
  >
    <view class="article-body">
      <text v-for="page in pages" :key="page.index" class="paragraph">
        {{ page.payload }}
      </text>
    </view>
  </scroll-view>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import type { ContentDetail, ContentPage } from '@/content/types'

const props = defineProps<{
  detail: ContentDetail | null
  pages: ContentPage[]
  sourceId: string
  resourceId: string
}>()

const emit = defineEmits<{
  (e: 'progress', p: { page: number, progress: number }): void
}>()

const lastEmit = ref(0)

function onScroll(e: any) {
  const now = Date.now()
  if (now - lastEmit.value < 1000) return
  const scrollTop = e.detail?.scrollTop ?? 0
  const scrollHeight = e.detail?.scrollHeight ?? 1
  const progress = Math.min(1, scrollTop / Math.max(1, scrollHeight - 600))
  emit('progress', { page: 0, progress })
  lastEmit.value = now
}
</script>

<style lang="scss" scoped>
.article-reader {
  width: 100%;
  height: 100vh;
  background: var(--zy-bg);
}
.article-body {
  padding: 32rpx 40rpx 120rpx;
  display: flex;
  flex-direction: column;
  gap: 24rpx;
}
.paragraph {
  font-size: 30rpx;
  line-height: 1.8;
  color: var(--zy-text);
}
</style>
