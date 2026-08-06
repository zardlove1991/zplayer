<script setup lang="ts">
import { computed, ref } from 'vue'
import { NButton } from 'naive-ui'
import { useSettingStore, themeColorOptions } from '@zplayer/shared/video'
import { usePlayerStore } from '@zplayer/shared/video'
import { useHistoryStore } from '@zplayer/shared/video'
import { useThemeColor } from '../composables/useThemeColor'
import SettingsNav from '../components/SettingsNav.vue'
import WallpaperSettings from '../components/WallpaperSettings.vue'

defineOptions({ name: 'Settings' })

const settingStore = useSettingStore()
const playerStore = usePlayerStore()
const historyStore = useHistoryStore()
useThemeColor()

const activeSection = ref('appearance')

const themeOptions = computed(() => themeColorOptions)
const current = computed(() => settingStore.themeColorValue)

function setTheme(value: string) { settingStore.setThemeColor(value) }
function clearHistory() { historyStore.clearHistory() }
</script>

<template>
  <div class="settings-page -no-drag">
    <aside class="settings-sidebar">
      <SettingsNav v-model="activeSection" />
    </aside>

    <main class="settings-main">
      <!-- 外观 -->
      <div v-if="activeSection === 'appearance'" class="settings-panel">
        <h2 class="panel-title font-display">外观</h2>

        <section class="setting-section">
          <h3 class="section-title">主题色</h3>
          <div class="swatch-row">
            <div
              v-for="opt in themeOptions"
              :key="opt.value"
              class="swatch"
              :class="{ active: current === opt.value }"
              :style="{ background: opt.primary }"
              :title="opt.name"
              @click="setTheme(opt.value)"
            ></div>
          </div>
          <div class="set-hint">当前：{{ themeOptions.find(c => c.value === current)?.name }}</div>
        </section>
      </div>

      <!-- 壁纸 -->
      <div v-else-if="activeSection === 'wallpaper'" class="settings-panel">
        <h2 class="panel-title font-display">壁纸</h2>
        <WallpaperSettings />
      </div>

      <!-- 播放 -->
      <div v-else-if="activeSection === 'playback'" class="settings-panel">
        <h2 class="panel-title font-display">播放</h2>

        <section class="setting-section">
          <h3 class="section-title">行为</h3>
          <div class="set-row">
            <span class="set-text">自动播放下一集</span>
            <ns-switch v-model:value="playerStore.autoPlayNext" />
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">跳过</h3>
          <div class="set-row">
            <span class="set-text">跳过片头</span>
            <span class="set-val">{{ playerStore.skipHeadSeconds }}s</span>
          </div>
          <div class="set-row">
            <span class="set-text">跳过片尾</span>
            <span class="set-val">{{ playerStore.skipEndSeconds }}s</span>
          </div>
        </section>

        <section class="setting-section">
          <h3 class="section-title">默认倍速</h3>
          <div class="rate-row">
            <n-button
              v-for="rate in [0.5, 0.75, 1, 1.25, 1.5, 2]"
              :key="rate"
              size="small"
              :type="playerStore.defaultPlaybackRate === rate ? 'primary' : 'default'"
              @click="playerStore.defaultPlaybackRate = rate"
            >
              {{ rate }}x
            </n-button>
          </div>
        </section>
      </div>

      <!-- 数据 -->
      <div v-else-if="activeSection === 'data'" class="settings-panel">
        <h2 class="panel-title font-display">数据</h2>

        <section class="setting-section">
          <h3 class="section-title">播放历史</h3>
          <div class="set-row">
            <span class="set-text">共 {{ historyStore.history.length }} 条记录</span>
            <n-button size="small" type="error" ghost @click="clearHistory">清除</n-button>
          </div>
        </section>
      </div>

      <!-- 关于 -->
      <div v-else class="settings-panel">
        <h2 class="panel-title font-display">关于</h2>

        <section class="setting-section">
          <div class="about-card">
            <div class="about-logo">Z</div>
            <div class="about-name font-display">ZPlayer Desktop</div>
            <div class="about-ver">v0.1.0 · Electron + Vue 3</div>
          </div>
        </section>
      </div>
    </main>
  </div>
</template>

<style scoped>
.settings-page {
  display: flex;
  gap: 24px;
  padding: 24px;
  height: 100%;
}

.settings-sidebar { width: 200px; flex-shrink: 0; }

.settings-main {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
}

.settings-panel { padding: 4px 8px; }
.panel-title { font-size: 24px; font-weight: 800; color: var(--text-primary); margin: 0 0 28px; letter-spacing: -0.02em; }

.setting-section { margin-bottom: 32px; }
.section-title { font-size: 15px; font-weight: 600; color: var(--text-secondary); margin: 0 0 14px; letter-spacing: -0.01em; }

.set-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.set-text { font-size: 13px; color: var(--text-primary); }
.set-val { font-size: 13px; color: var(--text-secondary); font-weight: 500; }
.set-hint { font-size: 12px; color: var(--text-muted); margin-top: 10px; }

.swatch-row { display: flex; gap: 10px; flex-wrap: wrap; }
.swatch {
  width: 34px; height: 34px;
  border-radius: 10px;
  border: 2px solid transparent;
  cursor: pointer;
  transition: transform 0.15s, box-shadow 0.15s, border-color 0.15s;
  position: relative;
}
.swatch:hover { transform: scale(1.1); }
.swatch.active {
  border-color: var(--text-primary);
  box-shadow: 0 0 0 2px var(--bg-base), 0 0 0 3px var(--accent);
}

.rate-row { display: flex; gap: 8px; flex-wrap: wrap; }

.about-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 40px 20px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
}
.about-logo {
  width: 56px; height: 56px;
  border-radius: 16px;
  background: var(--accent);
  color: #fff;
  font-family: var(--font-display);
  font-size: 28px;
  font-weight: 800;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 4px 20px var(--accent-glow);
}
.about-name { font-size: 16px; font-weight: 700; color: var(--text-primary); }
.about-ver { font-size: 12px; color: var(--text-muted); }
</style>
