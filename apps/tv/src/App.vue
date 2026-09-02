<script setup lang="ts">
import { computed, onMounted, onUnmounted, watch } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import { NConfigProvider, NMessageProvider, NDialogProvider, NNotificationProvider } from 'naive-ui'
import Sidebar from './components/Sidebar.vue'
import ToastHost from '@zplayer/app-core/components/ToastHost.vue'
import SearchInput from '@zplayer/app-core/components/SearchInput.vue'
import FooterPlayer from './components/FooterPlayer.vue'
import { useMusicPlayer } from './composables/useMusicPlayer'
import { createAggregatePluginAutoRefresher, loadAggregatePluginFromWebDAV } from './utils/aggregate-plugin'
import { useThemeColor } from '@zplayer/app-core/composables/useThemeColor'
import { useThemeMode } from '@zplayer/app-core/composables/useThemeMode'
import { useSettingStore, themeColorOptions } from '@zplayer/shared/video'
import { isWebDAVConfigured } from '@zplayer/shared/core'

// 从 desktop App.vue 裁剪：砍掉 WindowControls/TopBarWeather/FooterPlayer/MusicPlayer/
// MiniVideoPlayer/壁纸层/宠物/全局快捷键/自动更新/健康检测。保留 WebDAV 聚合插件链路，
// 配置由「设置 → 初始配对」从 desktop 导入。
useThemeColor()
const route = useRoute()
// 音乐播放器单例在 App 层初始化（FooterPlayer 据此常驻；无歌时迷你条自身隐藏）
const musicPlayer = useMusicPlayer()
const musicBarVisible = computed(() => !!musicPlayer.musicStore.currentSong && route.name !== 'MusicNowPlaying')

const { isDark, currentTheme } = useThemeMode()
const settingStore = useSettingStore()

const aggregatePluginRefresher = createAggregatePluginAutoRefresher({
  load: loadAggregatePluginFromWebDAV,
  onError: error => console.warn('[aggregate-plugin] refresh failed:', error),
})

function refreshAggregatePlugin(force = false) {
  if (!settingStore.aggregatePlugin.enabled || !isWebDAVConfigured(settingStore.webdavConfig)) return
  void aggregatePluginRefresher.refresh(force)
}

const primaryHex = computed(() =>
  themeColorOptions.find(c => c.value === settingStore.themeColorValue)?.primary || '#10b981',
)

const themeOverrides = computed(() => {
  const hex = primaryHex.value
  return {
    common: {
      primaryColor: hex,
      primaryColorHover: hex,
      primaryColorPressed: hex,
      borderRadius: '10px',
      borderRadiusSmall: '6px',
    },
    Button: {
      textColorPrimary: '#fff',
      colorPrimary: hex,
      colorHoverPrimary: hex,
      colorPressedPrimary: hex,
      textColor: 'var(--text-primary)',
      color: 'var(--bg-elevated)',
      colorHover: 'var(--bg-hover)',
      colorPressed: 'var(--bg-hover)',
      borderColor: 'var(--border)',
      borderColorHover: 'var(--border-hover)',
      borderRadiusMedium: '10px',
      borderRadiusSmall: '6px',
      fontWeight: '500',
    },
    Input: {
      borderRadius: '10px',
      color: 'var(--bg-elevated)',
      colorFocus: 'var(--bg-elevated)',
      borderColor: 'var(--border)',
      borderColorHover: 'var(--border-hover)',
      borderColorFocus: hex,
      textColor: 'var(--text-primary)',
    },
    Card: {
      borderRadius: '10px',
      color: 'var(--bg-surface)',
      borderColor: 'var(--border)',
      textColor: 'var(--text-primary)',
    },
    Tag: { borderRadius: '999px' },
    Tabs: { tabTextColorActive: hex, tabTextColorHover: hex, barColor: hex },
    Switch: { railColorActive: hex },
    Empty: { textColor: 'var(--text-muted)' },
    Spin: { textColor: 'var(--text-secondary)' },
  }
})

// 深浅色模式：<html data-theme> 驱动 style.css 里的 --bg-*/--text-* 变量
watch(
  isDark,
  (dark) => {
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light')
  },
  { immediate: true },
)

function refreshOnForeground() {
  if (document.visibilityState === 'visible') refreshAggregatePlugin()
}

onMounted(() => {
  refreshAggregatePlugin(true)
  window.addEventListener('focus', refreshOnForeground)
  document.addEventListener('visibilitychange', refreshOnForeground)
})

onUnmounted(() => {
  window.removeEventListener('focus', refreshOnForeground)
  document.removeEventListener('visibilitychange', refreshOnForeground)
})
</script>

<template>
  <n-config-provider :theme="currentTheme" :theme-overrides="themeOverrides">
    <n-message-provider>
      <n-dialog-provider>
        <n-notification-provider>
          <div class="app-layout">
            <!-- 左侧边栏（TV：导航项 v-tv-focus 可聚焦） -->
            <Sidebar />

            <!-- 右侧主面板 -->
            <div class="main-panel">
              <!-- 顶部栏：仅保留搜索入口 -->
              <header class="top-bar">
                <div class="tb-search"><SearchInput /></div>
              </header>

              <!-- 路由内容（滚动容器：focusFirst 的 scrollIntoView 会滚这里） -->
              <div class="content-area">
                <RouterView v-slot="{ Component, route: currentRoute }">
                  <KeepAlive :include="['Home', 'Search', 'Favorites', 'Settings', 'Live', 'Music', 'MusicSearch', 'MusicMine']">
                    <component :is="Component" :key="currentRoute.meta?.keepAlive ? currentRoute.name : currentRoute.fullPath" />
                  </KeepAlive>
                </RouterView>
              </div>

              <!-- 音乐迷你播放条（有歌时常驻；大播放页隐藏） -->
              <footer v-if="musicBarVisible" class="player-bar"><FooterPlayer /></footer>
            </div>
          </div>

          <ToastHost />
        </n-notification-provider>
      </n-dialog-provider>
    </n-message-provider>
  </n-config-provider>
</template>

<style scoped>
.app-layout {
  position: relative;
  display: flex;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--bg-base);
  color: var(--text-primary);
}
.main-panel {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: var(--bg-base);
}
.top-bar {
  display: flex;
  align-items: center;
  height: 52px;
  padding: 0 16px;
  background: var(--bg-base);
  border-bottom: 1px solid var(--border);
  gap: 12px;
  flex-shrink: 0;
}
.tb-search { flex: 1; display: flex; justify-content: center; }
.content-area { flex: 1; overflow-y: auto; overflow-x: hidden; min-height: 0; }
.player-bar {
  height: 64px;
  flex-shrink: 0;
  background: var(--bg-surface);
  border-top: 1px solid var(--border);
}
</style>
