<script setup lang="ts">
import { computed, ref } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import { NConfigProvider, NMessageProvider, NDialogProvider, NNotificationProvider, darkTheme } from 'naive-ui'
import Sidebar from './components/Sidebar.vue'
import ToastHost from './components/ToastHost.vue'
import SearchInput from './components/SearchInput.vue'
import WindowControls from './components/WindowControls.vue'
import FooterPlayer from './components/FooterPlayer.vue'
import MusicPlayer from './components/music/MusicPlayer.vue'
import { useThemeColor } from './composables/useThemeColor'
import { useSettingStore } from '@zplayer/shared/video'
import { useMusicStore } from '@zplayer/shared/music'

useThemeColor()

const route = useRoute()
const musicStore = useMusicStore()
const musicPlayerShow = ref(false)

const showPlayerBar = computed(() =>
  route.name !== 'Home' || !!musicStore.currentSong,
)

const settingStore = useSettingStore()
const currentTheme = computed(() => darkTheme)

const primaryHex = computed(() =>
  settingStore.themeColorOptions?.find(c => c.value === settingStore.themeColorValue)?.primary || '#10b981',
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
</script>

<template>
  <n-config-provider :theme="currentTheme" :theme-overrides="themeOverrides">
    <n-message-provider>
      <n-dialog-provider>
        <n-notification-provider>
          <!-- 整个应用：左右分栏 -->
          <div class="app-layout">
            <!-- 左侧边栏 -->
            <Sidebar />

            <!-- 右侧主面板 -->
            <div class="main-panel">
              <!-- 顶部栏 -->
              <header class="top-bar -drag">
                <div class="tb-spacer"></div>
                <div class="tb-search"><SearchInput /></div>
                <div class="tb-controls -no-drag"><WindowControls /></div>
              </header>

              <!-- 路由内容 -->
              <div class="content-area -no-drag">
                <RouterView v-slot="{ Component, route: currentRoute }">
                  <KeepAlive :include="['Home', 'Search', 'Sources', 'Favorites', 'Settings', 'Music', 'MusicSearch', 'MusicMine', 'Novel', 'NovelSearch', 'NovelShelf', 'NovelHistory']">
                    <component :is="Component" :key="currentRoute.meta?.keepAlive ? currentRoute.name : currentRoute.fullPath" />
                  </KeepAlive>
                </RouterView>
              </div>

              <!-- 底部播放栏 -->
              <footer v-if="showPlayerBar" class="player-bar"><FooterPlayer @expand="musicPlayerShow = true" /></footer>
            </div>
          </div>

          <ToastHost />
          <MusicPlayer v-model:show="musicPlayerShow" />
        </n-notification-provider>
      </n-dialog-provider>
    </n-message-provider>
  </n-config-provider>
</template>

<style scoped>
.app-layout {
  display: flex;
  width: 100vw;
  height: 100vh;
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
  height: 48px;
  padding: 0 12px;
  background: var(--bg-base);
  border-bottom: 1px solid var(--border);
  gap: 12px;
  flex-shrink: 0;
}
.tb-spacer { width: 0; }
.tb-search { flex: 1; display: flex; justify-content: center; }
.tb-controls { display: flex; align-items: center; flex-shrink: 0; }
.content-area { flex: 1; overflow-y: auto; overflow-x: hidden; min-height: 0; }
.player-bar {
  height: 64px;
  flex-shrink: 0;
  background: var(--bg-surface);
  border-top: 1px solid var(--border);
}
</style>
