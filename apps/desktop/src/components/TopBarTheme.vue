<script setup lang="ts">
import { computed } from 'vue'
import { NIcon } from 'naive-ui'
import { MoonOutline, SunnyOutline } from '@vicons/ionicons5'
import { useSettingStore } from '@zplayer/shared/video'
import { useThemeMode } from '@zplayer/app-core/composables/useThemeMode'

// 顶栏深浅色一键切换：图标显示切换目标（浅色时显示月亮 = 点击进深色）
const settingStore = useSettingStore()
const { isDark } = useThemeMode()

const title = computed(() => (isDark.value ? '切换浅色模式' : '切换深色模式'))

function toggle() {
  settingStore.setThemeMode(isDark.value ? 'light' : 'dark')
}
</script>

<template>
  <button class="tb-btn" :title="title" @click="toggle">
    <n-icon :component="isDark ? SunnyOutline : MoonOutline" size="16" />
  </button>
</template>

<style scoped>
.tb-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background-color 0.15s, color 0.15s, box-shadow 0.15s;
  flex-shrink: 0;
}
.tb-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
  box-shadow: inset 0 0 0 1px var(--border-hover);
}
</style>
