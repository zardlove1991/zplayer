<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'
import { NIcon } from 'naive-ui'
import { DownloadOutline } from '@vicons/ionicons5'
import { useAppUpdateStore } from '../stores/app-update'

// 顶栏更新按钮：发现新版本时出现，点击直达设置关于页；下载中显示进度百分比
const router = useRouter()
const updater = useAppUpdateStore()
const { state, latestVersion, progress } = storeToRefs(updater)

const pending = computed(() => updater.pending)

const title = computed(() => {
  if (state.value === 'downloading') return `新版本 v${latestVersion.value} 下载中 ${Math.round(progress.value)}%`
  if (state.value === 'downloaded') return '新版本已下载完成，重启即可安装'
  return `发现新版本 v${latestVersion.value}，点击查看`
})

const label = computed(() =>
  state.value === 'downloading' ? `${Math.round(progress.value)}%` : '更新',
)

function goAbout() {
  router.push('/settings?section=about')
}
</script>

<template>
  <button v-if="pending" class="tb-update" :title="title" @click="goAbout">
    <n-icon :component="DownloadOutline" size="15" />
    <span class="tb-update-label">{{ label }}</span>
    <span v-if="state === 'available'" class="tb-update-dot"></span>
  </button>
</template>

<style scoped>
.tb-update {
  position: relative;
  display: flex;
  align-items: center;
  gap: 5px;
  height: 32px;
  padding: 0 10px;
  border: none;
  background: var(--accent-bg);
  color: var(--accent);
  border-radius: var(--radius-md);
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--accent) 30%, transparent);
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
  transition: background-color 0.15s, filter 0.15s;
  flex-shrink: 0;
}
.tb-update:hover { filter: brightness(1.08); }
.tb-update-label {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.tb-update-dot {
  position: absolute;
  top: -2px;
  right: -2px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--danger, #e74c3c);
  pointer-events: none;
}
</style>
