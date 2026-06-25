<template>
  <view
    class="content-cover"
    :style="cover ? { backgroundImage: `url(${proxyResourceUrl(cover)})` } : {}"
  >
    <view v-if="!cover" class="cover-fallback">
      <wd-icon name="photo" size="48px" color="var(--zy-text-dim)" />
    </view>
  </view>
</template>

<script setup lang="ts">
import { proxyResourceUrl } from '@/api/http'

const props = withDefaults(defineProps<{
  cover?: string
  aspectRatio?: string
}>(), {
  aspectRatio: '2 / 3',
})
</script>

<style lang="scss" scoped>
.content-cover {
  position: relative;
  width: 100%;
  background-color: var(--zy-bg-card-hover);
  background-size: cover;
  background-position: center;
  background-repeat: no-repeat;
  aspect-ratio: v-bind('props.aspectRatio');
  overflow: hidden;
  border-radius: 8rpx;
}
.cover-fallback {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}
</style>
