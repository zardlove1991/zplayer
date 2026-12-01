<script setup lang="ts">
// 极简壳根组件：固定侧栏 + 主面板（顶栏 + 内容区）。
// 与全量 App.vue 的边界：不渲染壁纸层、底栏、音乐播放器、视频小窗、海报分享、
// 种子剪贴板，也不做启动后台任务（WebDAV / 健康检测 / 聚合插件等由极简 bootstrap 决定）。
// 播放/详情页面完全复用共享视图，壳层只负责布局与顶栏接线。
import { watch } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import { NConfigProvider, NMessageProvider, NDialogProvider, NNotificationProvider } from 'naive-ui'
import ToastHost from '@zplayer/app-core/components/ToastHost.vue'
import { pageNav } from '@zplayer/app-core/composables/usePageNavTitle'
import { useThemeColor } from '@zplayer/app-core/composables/useThemeColor'
import { useThemeMode } from '@zplayer/app-core/composables/useThemeMode'
import { useThemeOverrides } from '@zplayer/app-core/composables/useThemeOverrides'
import WindowControls from '../components/WindowControls.vue'
import TopBarHistory from '../components/TopBarHistory.vue'
import TopBarTheme from '../components/TopBarTheme.vue'
import HomeSearchBox from '../components/home/HomeSearchBox.vue'
import MinimalSidebar from './MinimalSidebar.vue'

defineOptions({ name: 'MinimalApp' })

// 主题：与全量 App 同一套 composable（CSS 变量注入 + naive-ui 主题覆盖）
useThemeColor()
const { isDark, currentTheme, setDataTheme } = useThemeMode()
const { themeOverrides, primaryHex } = useThemeOverrides(() => ({
  common: { primaryColorSuppl: primaryHex.value },
}))

// 深浅色模式：<html data-theme> 驱动 style.css 里的 --bg-*/--text-* 变量
watch(isDark, dark => setDataTheme(dark), { immediate: true })

const route = useRoute()
const router = useRouter()

// 顶栏返回：有历史后退，无历史回首页（与全量 App 的 goDetailBack 同语义）
function goBack() {
  if (window.history.length > 1) router.back()
  else router.push('/')
}
</script>

<template>
  <NConfigProvider :theme="currentTheme" :theme-overrides="themeOverrides">
    <NMessageProvider>
      <NDialogProvider>
        <NNotificationProvider>
          <div class="app-layout">
            <MinimalSidebar />

            <div class="main-panel">
              <!-- 顶部栏：首页加高显示搜索，其余页面保持 48px 紧凑条 -->
              <header class="top-bar -drag" :class="{ 'top-bar--home': route.name === 'Home' }" data-tauri-drag-region>
                <!-- 首页搜索：v-show 而非 v-if，Ctrl/Cmd+K 监听需跨路由常驻 -->
                <div v-show="route.name === 'Home'" class="tb-home-context -no-drag">
                  <div class="tb-home-title">
                    <strong>首页</strong>
                    <span>聚合多源影片 · 按分类快速浏览</span>
                  </div>
                  <HomeSearchBox />
                </div>

                <!-- 非首页：返回 + 面包屑（pageNav 驱动，详情/播放/搜索页共用） -->
                <div v-show="pageNav.title || pageNav.midTitle" class="tb-detail-context -no-drag">
                  <button class="tb-back" aria-label="返回上一级" @click="goBack">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5" /><path d="m12 19-7-7 7-7" /></svg>
                  </button>
                  <nav class="tb-crumb">
                    <button class="tb-crumb-root" @click="router.push('/')">首页</button>
                    <template v-if="pageNav.midTitle">
                      <span class="tb-crumb-sep">/</span>
                      <button class="tb-crumb-mid" @click="pageNav.midTarget && router.push(pageNav.midTarget)">{{ pageNav.midTitle }}</button>
                    </template>
                    <span class="tb-crumb-sep">/</span>
                    <span class="tb-crumb-current">{{ pageNav.title || '当前页' }}</span>
                  </nav>
                </div>

                <!-- 页面注册的顶栏动态搜索组件（Search 页的输入框） -->
                <div v-if="pageNav.search" class="tb-page-search -no-drag">
                  <component :is="pageNav.search.component" />
                </div>

                <div v-show="route.name !== 'Home'" class="tb-spacer" data-tauri-drag-region></div>

                <!-- 页面注册的顶栏动作组件（收藏/片库等页头动作） -->
                <div v-if="pageNav.actions" class="tb-page-actions -no-drag">
                  <component :is="pageNav.actions.component" />
                </div>

                <div class="tb-controls -no-drag">
                  <TopBarHistory :expanded="route.name === 'Home'" />
                  <TopBarTheme />
                  <span class="tb-divider"></span>
                  <WindowControls />
                </div>
              </header>

              <!-- 路由内容：滚动容器沿用 .main-content（router/minimal.js 的 scrollBehavior 按它找容器） -->
              <div class="content-area -no-drag">
                <div class="main-content">
                  <RouterView v-slot="{ Component, route: currentRoute }">
                    <KeepAlive :include="['Home', 'Search', 'Library', 'Settings']">
                      <component :is="Component" :key="currentRoute.meta?.keepAlive ? currentRoute.name : currentRoute.fullPath" />
                    </KeepAlive>
                  </RouterView>
                </div>
              </div>
            </div>
          </div>

          <!-- 全局 toast 宿主（极简壳保留，页面错误提示依赖它） -->
          <ToastHost />
        </NNotificationProvider>
      </NDialogProvider>
    </NMessageProvider>
  </NConfigProvider>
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

/* === 顶栏 === */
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
.top-bar--home { height: 64px; gap: 16px; }
.tb-spacer { flex: 1; }

.tb-home-context {
  display: flex;
  align-items: center;
  gap: 20px;
  flex: 1;
  min-width: 0;
}
.tb-home-title {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
  white-space: nowrap;
}
.tb-home-title strong {
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
}
.tb-home-title span {
  font-size: 12px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 详情顶栏：返回 + 面包屑 */
.tb-detail-context {
  display: flex;
  align-items: center;
  gap: 12px;
}
.tb-page-search {
  display: flex;
  align-items: center;
  margin-left: 16px;
  min-width: 0;
  max-width: 430px;
  flex: 0 1 430px;
}
.tb-page-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  margin-left: 12px;
}
.tb-back {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  color: var(--text-secondary);
  cursor: pointer;
  transition: border-color var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.tb-back:hover {
  border-color: var(--border-hover);
  color: var(--text-primary);
}
.tb-crumb {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
}
.tb-crumb-root,
.tb-crumb-mid {
  border: 0;
  background: none;
  padding: 2px 4px;
  border-radius: 6px;
  color: var(--text-secondary);
  font: inherit;
  cursor: pointer;
  white-space: nowrap;
}
.tb-crumb-root:hover,
.tb-crumb-mid:hover {
  color: var(--text-primary);
}
.tb-crumb-mid {
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tb-crumb-sep { color: var(--text-muted); }
.tb-crumb-current {
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 4px 10px;
  border-radius: 7px;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: color-mix(in srgb, var(--accent) 70%, var(--text-primary));
}
.tb-controls {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}
.tb-divider {
  width: 1px;
  height: 16px;
  margin: 0 6px;
  background: var(--border);
  flex-shrink: 0;
}

/* 窄窗口收缩：先隐藏首页副标题 */
@media (max-width: 1200px) {
  .tb-home-title span { display: none; }
}
@media (max-width: 1000px) {
  .tb-home-context { gap: 12px; }
}

/* === 内容区：.main-content 是 router scrollBehavior 的滚动容器 === */
.content-area {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.main-content {
  height: 100%;
  overflow-y: auto;
  overflow-x: hidden;
}
</style>