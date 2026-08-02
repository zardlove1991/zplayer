<script setup lang="ts">
import { computed } from 'vue'
import { NButton } from 'naive-ui'
import { useSettingStore } from '@/stores/setting'
import { usePlayerStore } from '@/stores/player'
import { useHistoryStore } from '@/stores/history'
import { useThemeColor } from '../composables/useThemeColor'

const settingStore = useSettingStore()
const playerStore = usePlayerStore()
const historyStore = useHistoryStore()
useThemeColor()

const themeOptions = computed(() => settingStore.themeColorOptions || [])
const current = computed(() => settingStore.themeColorValue)

function setTheme(value: string) { settingStore.setThemeColor(value) }
function clearHistory() { historyStore.clearHistory() }
</script>

<template>
  <div class="settings -no-drag">
    <h1 class="page-title font-display">设置</h1>

    <div class="set-list">
      <!-- 主题色 -->
      <div class="set-card">
        <div class="set-label">主题色</div>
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
      </div>

      <!-- 播放 -->
      <div class="set-card">
        <div class="set-label">播放</div>
        <div class="set-row">
          <span class="set-text">自动播放下一集</span>
          <ns-switch v-model:value="playerStore.autoPlayNext" />
        </div>
        <div class="set-row">
          <span class="set-text">跳过片头</span>
          <span class="set-val">{{ playerStore.skipHeadSeconds }}s</span>
        </div>
        <div class="set-row">
          <span class="set-text">跳过片尾</span>
          <span class="set-val">{{ playerStore.skipEndSeconds }}s</span>
        </div>
      </div>

      <!-- 数据 -->
      <div class="set-card">
        <div class="set-label">数据</div>
        <div class="set-row">
          <div>
            <span class="set-text">播放历史</span>
            <div class="set-hint">共 {{ historyStore.history.length }} 条</div>
          </div>
          <n-button size="small" type="error" ghost @click="clearHistory">清除</n-button>
        </div>
      </div>

      <!-- 关于 -->
      <div class="set-card">
        <div class="set-label">关于</div>
        <div class="set-hint">ZPlayer Desktop v0.1.0 · Electron + Vue 3</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings { padding: 24px; }
.page-title { font-size: 20px; font-weight: 700; color: var(--text-primary); margin: 0 0 18px; letter-spacing: -0.02em; }

.set-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 580px;
}
.set-card {
  padding: 16px 18px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.set-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  margin-bottom: 12px;
}
.set-hint { font-size: 11px; color: var(--text-muted); margin-top: 2px; }
.swatch-row { display: flex; gap: 8px; flex-wrap: wrap; }

.set-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 0;
}
.set-text { font-size: 12.5px; color: var(--text-secondary); }
.set-val { font-size: 12.5px; color: var(--text-primary); font-weight: 500; }
</style>
