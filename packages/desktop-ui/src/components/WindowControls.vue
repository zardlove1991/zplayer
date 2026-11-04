<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { getDesktopPlatform } from '@/platform/current'

const isMaximized = ref(false)
const isMac = /Mac|iPhone|iPad|iPod/.test(navigator.userAgent)

async function refresh() { isMaximized.value = await getDesktopPlatform().window.isMaximized() || false }
onMounted(async () => {
  await refresh()
  // 与旧行为一致：订阅不退订（组件与窗口同生命周期）
  getDesktopPlatform().window.onMaximizedChange(refresh)
})

function minimize() { getDesktopPlatform().window.minimize() }
async function maximize() { getDesktopPlatform().window.maximize(); await refresh() }
function close() { getDesktopPlatform().window.close() }
</script>

<template>
  <div v-if="!isMac" class="win-controls">
    <button class="win-btn" @click="minimize" title="最小化">
      <svg width="10" height="10" viewBox="0 0 10 10"><path d="M1 5h8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
    </button>
    <button class="win-btn" @click="maximize" :title="isMaximized ? '还原' : '最大化'">
      <svg v-if="!isMaximized" width="10" height="10" viewBox="0 0 10 10"><rect x="1.5" y="1.5" width="7" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>
      <svg v-else width="10" height="10" viewBox="0 0 10 10"><rect x="2.5" y="1" width="6" height="6" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M4 2.5v-1a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-1" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>
    </button>
    <button class="win-btn win-close" @click="close" title="关闭">
      <svg width="10" height="10" viewBox="0 0 10 10"><path d="M2 2l6 6M8 2l-6 6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
    </button>
  </div>
</template>

<style scoped>
.win-controls { display: flex; }
.win-btn {
  width: 38px;
  height: 32px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-xs);
  transition: all 0.15s;
}
.win-btn:hover { background: var(--bg-hover); color: var(--text-secondary); }
.win-close:hover { background: #e81123; color: #fff; }
</style>
