<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { NIcon } from 'naive-ui'
import { DownloadOutline } from '@vicons/ionicons5'
import { useAppUpdater } from '../composables/useAppUpdater'

// 顶栏更新按钮：发现新版本时出现，点击直达设置关于页；下载中显示进度百分比
const router = useRouter()
const updater = useAppUpdater()

const pending = computed(() =>
  ['available', 'downloading', 'downloaded'].includes(updater.state),
)

const title = computed(() => {
  if (updater.state === 'downloading') return `新版本 v${updater.latestVersion} 下载中 ${Math.round(updater.progress)}%`
  if (updater.state === 'downloaded') return '新版本已下载完成，重启即可安装'
  return `发现新版本 v${updater.latestVersion}，点击查看`
})

const label = computed(() =>
  updater.state === 'downloading' ? `${Math.round(updater.progress)}%` : '更新',
)

function goAbout() {
  router.push('/settings?section=about')
}
</script>

<template>
  <button v-if="pending" class="tb-update" :title="title" @click="goAbout">
    <n-icon :component="DownloadOutline" size="15" />
    <span class="tb-update-label">{{ label }}</span>
    <span v-if="updater.state === 'available'" class="tb-update-dot"></span>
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
