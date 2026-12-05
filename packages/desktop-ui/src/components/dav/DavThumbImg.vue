<script setup lang="ts">
// 列表视图里的缩略图：进视口才请求生成（与海报墙卡片同一套懒加载），
// 否则长列表会把整个目录的原图都拉一遍。
import { computed, onMounted, onUnmounted, ref } from 'vue'
import type { DavImageThumb } from '@/composables/useDavImageThumbs'

const props = defineProps<{ src: string, thumb?: DavImageThumb }>()
const emit = defineEmits<{ (e: 'request'): void }>()

const root = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null
let requested = false
let unmounted = false

const url = computed(() => {
  if (!props.thumb) return props.src
  if (props.thumb.url) return props.thumb.url
  return props.thumb.state === 'failed' ? props.src : ''
})

function requestOnce() {
  if (requested || unmounted) return
  requested = true
  emit('request')
}

onMounted(() => {
  if (props.thumb?.url) return
  if (typeof IntersectionObserver === 'undefined') {
    requestOnce()
    return
  }
  observer = new IntersectionObserver((entries) => {
    if (!entries.some(entry => entry.isIntersecting)) return
    requestOnce()
    observer?.disconnect()
    observer = null
  })
  if (root.value) observer.observe(root.value)
  else requestOnce()
})

onUnmounted(() => {
  unmounted = true
  observer?.disconnect()
  observer = null
})
</script>

<template>
  <span ref="root" class="dav-thumb">
    <img v-if="url" class="lp-thumb-img" :src="url" alt="" loading="lazy" decoding="async">
    <span v-else class="dav-thumb-skeleton" aria-hidden="true" />
  </span>
</template>

<style scoped>
.dav-thumb {
  display: block;
  width: 100%;
  height: 100%;
}

.dav-thumb-skeleton {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 6px;
  background: linear-gradient(100deg, var(--bg-elevated) 28%, var(--bg-hover) 48%, var(--bg-elevated) 68%);
  background-size: 240% 100%;
  animation: dav-thumb-shimmer 1.5s ease-in-out infinite;
}

@keyframes dav-thumb-shimmer {
  0% { background-position: 130% 0; }
  100% { background-position: -30% 0; }
}

@media (prefers-reduced-motion: reduce) {
  .dav-thumb-skeleton { animation: none; }
}
</style>
