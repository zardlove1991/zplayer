<template>
  <view
    class="comic-reader"
    @touchstart="onTouchStart"
    @touchmove="onTouchMove"
    @touchend="onTouchEnd"
  >
    <view
      v-for="page in pages"
      :key="page.index"
      class="page-cell"
      :class="{ visible: page.index === currentIndex }"
    >
      <view
        class="page-img"
        :style="{
          backgroundImage: `url(${proxyResourceUrl(page.payload)})`,
          transform: `scale(${scale}) translate(${tx}px, ${ty}px)`,
        }"
      />
    </view>
  </view>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import type { ContentDetail, ContentPage } from '@/content/types'
import { proxyResourceUrl } from '@/api/http'
import { usePinchZoom } from '@/composables/usePinchZoom'

const props = defineProps<{
  detail: ContentDetail | null
  pages: ContentPage[]
  sourceId: string
  resourceId: string
}>()

const emit = defineEmits<{
  (e: 'progress', p: { page: number, progress: number }): void
}>()

const currentIndex = ref(0)
let touchStartX = 0
let touchStartY = 0
const { scale, tx, ty, onTouchStart: onPinchStart, onTouchMove: onPinchMove, onTouchEnd: onPinchEnd, reset } = usePinchZoom()

function onTouchStart(e: any) {
  if (e.touches.length >= 2) {
    onPinchStart(e)
    return
  }
  touchStartX = e.touches[0]?.x ?? 0
  touchStartY = e.touches[0]?.y ?? 0
}

function onTouchMove(e: any) {
  if (e.touches.length >= 2) {
    onPinchMove(e)
  }
}

function onTouchEnd(e: any) {
  if (e.touches.length >= 2) {
    onPinchEnd()
    return
  }
  if (scale.value > 1) {
    reset()
    return
  }
  const endX = e.changedTouches[0]?.x ?? 0
  const endY = e.changedTouches[0]?.y ?? 0
  const dx = endX - touchStartX
  const dy = endY - touchStartY
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) {
    if (dx < 0 && currentIndex.value < props.pages.length - 1) {
      currentIndex.value++
    } else if (dx > 0 && currentIndex.value > 0) {
      currentIndex.value--
    }
    reset()
  }
}

watch(currentIndex, (idx) => {
  const total = props.pages.length
  const progress = total > 0 ? (idx + 1) / total : 0
  emit('progress', { page: idx, progress })
})
</script>

<style lang="scss" scoped>
.comic-reader {
  position: relative;
  width: 100%;
  min-height: 100vh;
  background: #000;
  overflow: hidden;
}
.page-cell {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transition: opacity 0.2s;
  pointer-events: none;
  &.visible {
    opacity: 1;
    pointer-events: auto;
  }
}
.page-img {
  width: 100%;
  height: 100vh;
  background-color: #000;
  background-size: contain;
  background-repeat: no-repeat;
  background-position: center;
  transform-origin: center center;
}
</style>
