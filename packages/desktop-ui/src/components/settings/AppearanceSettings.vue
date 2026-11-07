<!-- 外观主题 section（原 Settings.vue 内联块，2026-10 桌面壳减重抽组件：纯搬运，不改交互与视觉） -->
<script setup lang="ts">
import { computed } from 'vue'
import { NButton, NSlider } from 'naive-ui'
import { useSettingStore, themeColorOptions, themeModeOptions } from '@zplayer/shared/video'
import type { ThemeMode } from '@zplayer/shared/video'

defineOptions({ name: 'AppearanceSettings' })

const settingStore = useSettingStore()

const themeOptions = computed(() => themeColorOptions)
const current = computed(() => settingStore.themeColorValue)
function setTheme(value: string) { settingStore.setThemeColor(value) }
function swatchBackground(opt: { primary: string, secondary?: string }) {
  return opt.secondary
    ? `linear-gradient(135deg, ${opt.primary} 0 50%, ${opt.secondary} 50% 100%)`
    : opt.primary
}

const themeMode = computed(() => settingStore.themeMode)
function setThemeMode(value: ThemeMode) { settingStore.setThemeMode(value) }
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">外观主题</h2>

    <section class="setting-section">
      <h3 class="section-title">主题色</h3>
      <div class="swatch-row">
        <button
          v-for="opt in themeOptions"
          :key="opt.value"
          type="button"
          class="swatch"
          :class="{ active: current === opt.value }"
          :style="{ background: swatchBackground(opt) }"
          :aria-label="opt.name"
          :aria-pressed="current === opt.value"
          :title="opt.name"
          @click="setTheme(opt.value)"
        ></button>
      </div>
      <div class="set-hint">当前：{{ themeOptions.find(c => c.value === current)?.name }}</div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">显示模式</h3>
      <div class="rate-row">
        <n-button
          v-for="opt in themeModeOptions"
          :key="opt.value"
          size="small"
          :type="themeMode === opt.value ? 'primary' : 'default'"
          @click="setThemeMode(opt.value)"
        >{{ opt.name }}</n-button>
      </div>
      <div class="set-hint">「跟随系统」将根据操作系统的深浅色自动切换</div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">壁纸效果</h3>
      <div class="set-row">
        <span class="set-text">背景暗度</span>
        <div class="slider-wrap">
          <n-slider v-model:value="settingStore.wallpaperMask" :min="0" :max="0.9" :step="0.05" style="width: 160px;" />
          <span class="set-val">{{ Math.round(settingStore.wallpaperMask * 100) }}%</span>
        </div>
      </div>
      <div class="set-row">
        <span class="set-text">背景模糊</span>
        <div class="slider-wrap">
          <n-slider v-model:value="settingStore.wallpaperBlur" :min="0" :max="20" :step="1" style="width: 160px;" />
          <span class="set-val">{{ settingStore.wallpaperBlur }}px</span>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.settings-panel { padding: 4px 8px; max-width: 680px; }
.panel-title { font-size: 24px; font-weight: 800; color: var(--text-primary); margin: 0 0 28px; letter-spacing: -0.02em; }

.setting-section { margin-bottom: 32px; }
.section-title { font-size: 14px; font-weight: 600; color: var(--text-secondary); margin: 0 0 14px; }

.set-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.set-text { font-size: 13px; color: var(--text-primary); }
.set-val { font-size: 13px; color: var(--text-secondary); font-weight: 500; font-variant-numeric: tabular-nums; }
.set-hint { font-size: 12px; color: var(--text-muted); margin-top: 10px; }

.slider-wrap { display: flex; align-items: center; gap: 12px; }

.swatch-row { display: flex; gap: 10px; flex-wrap: wrap; }
.swatch {
  width: 34px; height: 34px;
  padding: 0;
  border-radius: var(--radius-md);
  border: 2px solid transparent;
  color: transparent;
  font: inherit;
  cursor: pointer;
  transition: transform 0.15s, box-shadow 0.15s, border-color 0.15s;
  position: relative;
}
.swatch:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
.swatch:hover { transform: scale(1.1); }
.swatch.active {
  border-color: var(--text-primary);
  box-shadow: 0 0 0 2px var(--bg-base), 0 0 0 3px var(--accent);
}

.rate-row { display: flex; gap: 8px; flex-wrap: wrap; }
</style>
