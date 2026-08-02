<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import { getUniShimEmitter } from '../uni-shim/ui'

// 桌面端承载 uni.showToast 的渲染：订阅 uni-shim/ui 事件总线，展示浮动 toast。
const toasts = ref<{ id: number, title: string }[]>([])
let idSeq = 0
let handler: ((payload: any) => void) | null = null

function show(payload: any) {
  const item = { id: ++idSeq, title: payload?.title || '' }
  toasts.value.push(item)
  setTimeout(() => {
    toasts.value = toasts.value.filter(t => t.id !== item.id)
  }, 2500)
}

onMounted(() => {
  handler = show
  getUniShimEmitter().on('uni-toast', handler)
})
onUnmounted(() => {
  if (handler) getUniShimEmitter().off('uni-toast', handler)
})
</script>

<template>
  <div class="toast-host fixed top-16 right-4 z-[9999] flex flex-col gap-2 pointer-events-none">
    <div
      v-for="t in toasts"
      :key="t.id"
      class="toast-item px-4 py-2 rounded-lg bg-[var(--color-bg-elevated)] border border-[var(--color-border)] shadow-lg text-sm text-[var(--color-text-primary)] backdrop-blur-md"
    >
      {{ t.title }}
    </div>
  </div>
</template>

<style scoped>
.toast-item { animation: toast-in 0.2s ease; }
@keyframes toast-in {
  from { opacity: 0; transform: translateX(20px); }
  to { opacity: 1; transform: translateX(0); }
}
</style>
