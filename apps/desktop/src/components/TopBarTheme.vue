<script setup lang="ts">
import { computed } from 'vue'
import { MorphIcon } from 'morphicons/vue'
import { useSettingStore } from '@zplayer/shared/video'
import { useThemeMode } from '@zplayer/app-core/composables/useThemeMode'

// 顶栏深浅色一键切换：图标显示切换目标（浅色时显示月亮 = 点击进深色）。
// morphicons 让 ☀↔☾ 用 spring physics 平滑形变过渡——这是 morphicons 的典型 A↔B 场景。
//
// 一对「9 subpath 同结构」图标让 morphicons 的 2D Procrustes 能稳定对齐：
// - 太阳（浅色态）：1 个圆心 + 8 条等距光芒
// - 月亮（深色态）：同一个圆心被截成月牙（圆弧），8 条光芒收缩成「月晕」短点
//
// 两端都是 1+8 个 subpath（中心元素 + 8 外围），形变时 morphicons 会一一对齐中心
// 圆 → 月牙 + 光芒 → 月晕短点，比 sun 9 段 / moon 1 段结构错位的过渡更连贯。
const SUN_ICON_D = [
  // 中心圆
  'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z',
  // 8 条光芒
  'M12 2v3',
  'M12 19v3',
  'M4.22 4.22l2.12 2.12',
  'M17.66 17.66l2.12 2.12',
  'M2 12h3',
  'M19 12h3',
  'M4.22 19.78l2.12-2.12',
  'M17.66 6.34l2.12-2.12',
].join('')
const MOON_ICON_D = [
  // 月牙（一段弧）—— 端点接近中心圆同一对角
  'M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z',
  // 8 段「月晕」短点——位置与太阳 8 条光芒尽量对齐（视觉上「光退化成月晕」）
  'M12 2v1.5',
  'M12 20.5v1.5',
  'M4.93 4.93l1.06 1.06',
  'M18.01 18.01l1.06 1.06',
  'M2 12h1.5',
  'M20.5 12h1.5',
  'M4.93 19.07l1.06-1.06',
  'M18.01 5.99l1.06-1.06',
].join('')

const settingStore = useSettingStore()
const { isDark } = useThemeMode()

const title = computed(() => (isDark.value ? '切换浅色模式' : '切换深色模式'))

function toggle() {
  settingStore.setThemeMode(isDark.value ? 'light' : 'dark')
}
</script>

<template>
  <button class="tb-btn" :title="title" @click="toggle">
    <MorphIcon
      :icon="isDark ? MOON_ICON_D : SUN_ICON_D"
      :size="16"
      :stroke-width="2"
      spring="snappy"
      reduced-motion="user"
    />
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
