<script lang="ts">
// WebDAV 图片全屏预览：左右切换 / 滚轮缩放 / 拖拽平移 / Esc 关闭。
// 地址由父组件给（本机 /dav 代理，带会话 token），这里只管展示与交互。
export interface DavImageItem {
  name: string
  url: string
  size?: number
}
</script>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'

const props = defineProps<{ items: DavImageItem[], index: number }>()
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'change', index: number): void
}>()

const MAX_SCALE = 4
const scale = ref(1)
const offset = ref({ x: 0, y: 0 })
const dragging = ref(false)
const loadFailed = ref(false)
let dragStart = { x: 0, y: 0, ox: 0, oy: 0 }

const current = computed(() => props.items[props.index])
const total = computed(() => props.items.length)
const imgStyle = computed(() => ({
  transform: `translate(${offset.value.x}px, ${offset.value.y}px) scale(${scale.value})`,
  cursor: scale.value > 1 ? (dragging.value ? 'grabbing' : 'grab') : 'zoom-in',
}))

function resetZoom() {
  scale.value = 1
  offset.value = { x: 0, y: 0 }
}

function go(delta: number) {
  if (total.value < 2) return
  emit('change', (props.index + delta + total.value) % total.value)
}

watch(() => props.index, () => {
  resetZoom()
  loadFailed.value = false
})

function onWheel(e: WheelEvent) {
  e.preventDefault()
  const next = Math.min(MAX_SCALE, Math.max(1, scale.value - e.deltaY * 0.002))
  scale.value = next
  if (next === 1) offset.value = { x: 0, y: 0 }
}

function toggleZoom() {
  if (scale.value > 1) resetZoom()
  else scale.value = 2
}

function onPointerDown(e: PointerEvent) {
  if (scale.value <= 1) return
  dragging.value = true
  dragStart = { x: e.clientX, y: e.clientY, ox: offset.value.x, oy: offset.value.y }
  ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
}

function onPointerMove(e: PointerEvent) {
  if (!dragging.value) return
  offset.value = { x: dragStart.ox + e.clientX - dragStart.x, y: dragStart.oy + e.clientY - dragStart.y }
}

function onPointerUp() {
  dragging.value = false
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close')
  else if (e.key === 'ArrowLeft') go(-1)
  else if (e.key === 'ArrowRight') go(1)
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => window.removeEventListener('keydown', onKeydown))

function fmtSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}
</script>

<template>
  <div class="dav-viewer" role="dialog" aria-modal="true" @click.self="emit('close')">
    <header class="dav-viewer-bar">
      <span class="dav-viewer-title" :title="current?.name">{{ current?.name }}</span>
      <span class="dav-viewer-meta">
        {{ index + 1 }} / {{ total }}
        <template v-if="fmtSize(current?.size)"> · {{ fmtSize(current?.size) }}</template>
      </span>
      <button class="dav-viewer-btn" type="button" title="关闭（Esc）" @click="emit('close')">✕</button>
    </header>

    <button
      v-if="total > 1"
      class="dav-viewer-nav dav-viewer-nav--prev"
      type="button"
      title="上一张（←）"
      @click="go(-1)"
    >‹</button>

    <div class="dav-viewer-stage" @wheel="onWheel">
      <img
        v-if="current && !loadFailed"
        class="dav-viewer-img"
        :src="current.url"
        :alt="current.name"
        :style="imgStyle"
        draggable="false"
        @dblclick="toggleZoom"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @error="loadFailed = true"
      >
      <p v-else class="dav-viewer-fallback">图片加载失败</p>
    </div>

    <button
      v-if="total > 1"
      class="dav-viewer-nav dav-viewer-nav--next"
      type="button"
      title="下一张（→）"
      @click="go(1)"
    >›</button>
  </div>
</template>

<style scoped>
.dav-viewer {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  flex-direction: column;
  background: rgb(0 0 0 / 88%);
  backdrop-filter: blur(6px);
}

.dav-viewer-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  color: #f3f4f6;
  font-size: 12.5px;
}

.dav-viewer-title {
  flex: 1;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.dav-viewer-meta { color: rgb(255 255 255 / 62%); white-space: nowrap; }

.dav-viewer-btn {
  width: 28px;
  height: 28px;
  color: #f3f4f6;
  cursor: pointer;
  background: rgb(255 255 255 / 10%);
  border: 0;
  border-radius: 8px;
}
.dav-viewer-btn:hover { background: rgb(255 255 255 / 20%); }

.dav-viewer-stage {
  position: relative;
  flex: 1;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}

.dav-viewer-img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  user-select: none;
  touch-action: none;
  transform-origin: center center;
}

.dav-viewer-fallback { color: rgb(255 255 255 / 62%); font-size: 13px; }

.dav-viewer-nav {
  position: absolute;
  top: 50%;
  width: 40px;
  height: 56px;
  margin-top: -28px;
  color: #f3f4f6;
  font-size: 26px;
  line-height: 1;
  cursor: pointer;
  background: rgb(255 255 255 / 10%);
  border: 0;
  border-radius: 10px;
}
.dav-viewer-nav:hover { background: rgb(255 255 255 / 20%); }
.dav-viewer-nav--prev { left: 14px; }
.dav-viewer-nav--next { right: 14px; }
</style>
