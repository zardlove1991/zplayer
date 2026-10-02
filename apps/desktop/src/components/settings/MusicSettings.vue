<!-- 音乐设置 section（原 Settings.vue 内联块，2026-10 桌面壳减重抽组件：纯搬运） -->
<script setup lang="ts">
import { NButton, NSlider, useMessage } from 'naive-ui'
import {
  useMusicStore, useMusicFavoriteStore, useMusicHistoryStore, useMusicSearchHistoryStore,
  PLAY_MODE_ORDER, PLAY_MODE_LABEL,
} from '@zplayer/shared/music'
import { scheduleDataSync } from '../../utils/webdav'

defineOptions({ name: 'MusicSettings' })

const message = useMessage()
const musicStore = useMusicStore()
const musicFavorite = useMusicFavoriteStore()
const musicHistory = useMusicHistoryStore()
const musicSearchHistory = useMusicSearchHistoryStore()

// === 音乐数据清理 ===
function clearMusicFavorites() {
  musicFavorite.clear()
  scheduleDataSync()
  message.success('已清除音乐收藏')
}
function clearMusicHistory() {
  musicHistory.clear()
  scheduleDataSync()
  message.success('已清除音乐播放历史')
}
function clearMusicSearchHistory() {
  musicSearchHistory.clear()
  scheduleDataSync()
  message.success('已清除音乐搜索历史')
}
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">音乐</h2>

    <section class="setting-section">
      <h3 class="section-title">默认播放模式</h3>
      <div class="rate-row">
        <n-button
          v-for="mode in PLAY_MODE_ORDER"
          :key="mode"
          size="small"
          :type="musicStore.playMode === mode ? 'primary' : 'default'"
          @click="musicStore.playMode = mode"
        >
          {{ PLAY_MODE_LABEL[mode] }}
        </n-button>
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">默认音量</h3>
      <div class="set-row">
        <span class="set-text">下次启动时记住音量</span>
        <div class="slider-wrap">
          <n-slider v-model:value="musicStore.volume" :min="0" :max="1" :step="0.01" style="width: 160px;" />
          <span class="set-val">{{ Math.round(musicStore.volume * 100) }}%</span>
        </div>
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">数据管理</h3>
      <div class="set-row">
        <span class="set-text">收藏歌曲</span>
        <div class="row-right">
          <span class="set-val">{{ musicFavorite.favorites.length }} 首</span>
          <n-button size="small" type="error" ghost :disabled="!musicFavorite.favorites.length" @click="clearMusicFavorites">清除</n-button>
        </div>
      </div>
      <div class="set-row">
        <span class="set-text">播放历史</span>
        <div class="row-right">
          <span class="set-val">{{ musicHistory.history.length }} 首</span>
          <n-button size="small" type="error" ghost :disabled="!musicHistory.history.length" @click="clearMusicHistory">清除</n-button>
        </div>
      </div>
      <div class="set-row">
        <span class="set-text">搜索历史</span>
        <div class="row-right">
          <span class="set-val">{{ musicSearchHistory.history.length }} 条</span>
          <n-button size="small" type="error" ghost :disabled="!musicSearchHistory.history.length" @click="clearMusicSearchHistory">清除</n-button>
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

.slider-wrap { display: flex; align-items: center; gap: 12px; }
.row-right { display: flex; align-items: center; gap: 12px; }
.rate-row { display: flex; gap: 8px; flex-wrap: wrap; }
</style>
