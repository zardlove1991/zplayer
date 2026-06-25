<template>
  <scroll-view scroll-x class="cat-scroll" :show-scrollbar="false">
    <view class="cat-row">
      <view
        v-for="c in categories"
        :key="c.id"
        class="cat-chip"
        :class="{ active: c.id === modelValue }"
        @tap="emit('update:modelValue', c.id)"
      >
        <text class="cat-text">{{ c.name }}</text>
      </view>
    </view>
  </scroll-view>
</template>

<script setup lang="ts">
import type { ContentCategory } from '@/content/types'

defineProps<{
  categories: ContentCategory[]
  modelValue: string
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: string): void
}>()
</script>

<style lang="scss" scoped>
.cat-scroll { white-space: nowrap; }
.cat-row {
  display: inline-flex;
  gap: 16rpx;
  padding: 16rpx 24rpx;
}
.cat-chip {
  padding: 8rpx 24rpx;
  border-radius: 32rpx;
  background: var(--zy-bg-card);
  &.active {
    background: var(--zy-accent);
    .cat-text { color: #fff; }
  }
}
.cat-text {
  font-size: 24rpx;
  color: var(--zy-text);
}
</style>
