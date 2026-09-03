<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import { getUniShimEmitter } from '../uni-shim/ui'

// 承载 uni.showToast 的渲染：订阅 uni-shim/ui 事件总线，展示浮动 toast。
// 样式用内联 + 两端同名 CSS 变量（--bg-elevated/--border/--text-primary/--shadow-lg，
// desktop 与 tv 的 style.css 均已定义）。原 desktop 版写的 --color-bg-elevated 等
// 变量在两端都不存在，背景/边框/文字色实际全部失效——此处以 TV 内联版为准即视为修复。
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
  <div class="toast-host">
    <div
      v-for="t in toasts"
      :key="t.id"
      class="toast-item"
    >
      {{ t.title }}
    </div>
  </div>
</template>

<style scoped>
.toast-host {
  position: fixed;
  top: 64px;
  right: 16px;
  z-index: 9999;
  display: flex;
  flex-direction: column;
  gap: 8px;
  pointer-events: none;
}
.toast-item {
  padding: 8px 16px;
  border-radius: 10px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  box-shadow: var(--shadow-lg);
  font-size: 13px;
  color: var(--text-primary);
  backdrop-filter: blur(8px);
  animation: toast-in 0.2s ease;
}
@keyframes toast-in {
  from { opacity: 0; transform: translateX(20px); }
  to { opacity: 1; transform: translateX(0); }
}
</style>
