<script setup lang="ts">
// 极简壳侧栏：只有 4 个导航入口 + 顶部紧凑源选择器。
// 与全量 Sidebar 的职责边界：不引入 useSyncStore（无同步角标）、无更新红点、
// 无品牌 WebGL 玻璃揭示——这些都属于全量构建的增强能力。
import { computed, onMounted, onUnmounted } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { NDropdown } from 'naive-ui'
import { useSiteStore } from '@zplayer/shared/video'

defineOptions({ name: 'MinimalSidebar' })

const siteStore = useSiteStore()
const router = useRouter()

// macOS 原生红绿灯浮在内容上（Tauri Overlay 标题栏 / Electron titleBarStyle:hidden），
// 品牌区让出 36px，避免 logo 被红绿灯压住（与全量 Sidebar 的 brand--mac 同口径）。
const isMac = /Mac|iPhone|iPad|iPod/.test(navigator.userAgent)

// 导航表（唯一事实源）：新增极简入口只改这一处。
const navItems = [
  { path: '/', icon: 'home', label: '首页' },
  { path: '/search', icon: 'search', label: '搜索' },
  { path: '/favorites', icon: 'star', label: '收藏' },
  { path: '/settings', icon: 'settings', label: '设置' },
] as const

// 线性图标（Lucide 风格）：stroke=currentColor 随主题色变化。
// 只保留极简壳用到的 4 个，避免内联全量表。
const icons: Record<string, string> = {
  home: '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  star: '<path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
}

// 源选择器：仅已启用源参与；当前源在下拉里置灰（与全量 Sidebar 一致）。
const siteOptions = computed(() =>
  siteStore.enabledSites.map(s => ({
    label: s.name,
    key: s.id,
    disabled: s.id === siteStore.currentSiteId,
  })),
)

function handleSiteSelect(key: string | number) {
  siteStore.setCurrentSite(String(key))
}

// 事件总线：首页空态 CTA / 共享页导航经 window 事件跳到目标路由
// （与全量 Sidebar 同职责；极简壳不额外注册 router 桥）。
function onNav(e: Event) {
  const url = (e as CustomEvent).detail
  if (typeof url === 'string' && url) router.push(url)
}
onMounted(() => window.addEventListener('zplayer-nav', onNav))
onUnmounted(() => window.removeEventListener('zplayer-nav', onNav))
</script>

<template>
  <aside class="sidebar -no-drag">
    <!-- 品牌区：内联 SVG + 文字（不做全量的 WebGL 玻璃揭示） -->
    <div class="brand" :class="{ 'brand--mac': isMac }">
      <svg class="brand-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="4" />
        <path d="M10 9.2a.8.8 0 0 1 1.21-.68l3.9 2.8a.8.8 0 0 1 0 1.36l-3.9 2.8A.8.8 0 0 1 10 14.8z" fill="currentColor" stroke="none" />
      </svg>
      <span class="brand-name">ZPlayer</span>
    </div>

    <!-- 顶部紧凑源选择器：无启用源时退化为「添加源」入口 -->
    <div class="source-slot">
      <NDropdown
        v-if="siteStore.enabledSites.length > 0"
        trigger="click"
        :options="siteOptions"
        placement="bottom-start"
        @select="handleSiteSelect"
      >
        <button class="source-card" type="button" :title="siteStore.currentSite?.name || '选择源'">
          <span class="source-dot"></span>
          <span class="source-name">{{ siteStore.currentSite?.name || '选择源' }}</span>
          <svg width="12" height="12" viewBox="0 0 16 16" class="source-chevron" aria-hidden="true"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
      </NDropdown>
      <RouterLink v-else to="/settings?section=content-sources" class="source-card source-card--add" title="添加 CMS 源">
        <span class="source-add">+</span>
        <span class="source-name">添加源</span>
      </RouterLink>
    </div>

    <!-- 4 个导航入口 -->
    <nav class="nav">
      <RouterLink v-for="item in navItems" :key="item.path" :to="item.path" class="nav-item">
        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="icons[item.icon]"></svg>
        <span class="nav-label">{{ item.label }}</span>
      </RouterLink>
    </nav>
  </aside>
</template>

<style scoped>
.sidebar {
  width: 200px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 20px 14px 16px;
  background: var(--bg-surface);
  border-right: 1px solid var(--border);
}

/* === 品牌 === */
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 8px 16px;
}
.brand--mac { padding-top: 36px; }
.brand-mark {
  width: 26px;
  height: 26px;
  flex: none;
  color: var(--accent);
}
.brand-name {
  font-size: 16px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--text-primary);
}

/* === 源选择器（顶部紧凑形态） === */
.source-slot {
  padding: 0 0 14px;
}
.source-card {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  color: var(--text-secondary);
  font: inherit;
  font-size: 12px;
  text-align: left;
  text-decoration: none;
  cursor: pointer;
  transition: border-color 0.15s, background-color 0.15s;
}
.source-card:hover {
  border-color: var(--accent);
  background: var(--bg-hover);
}
.source-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  flex-shrink: 0;
}
.source-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.source-chevron {
  flex-shrink: 0;
  color: var(--text-muted);
}
.source-card--add .source-add {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  font-size: 13px;
  color: var(--accent);
}

/* === 导航 === */
.nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.nav-item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 34px;
  padding: 8px 12px;
  border-radius: var(--radius-md);
  text-decoration: none;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  transition: background-color var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.nav-item:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
/* 选中态吃主题色渐变令牌（与全量 Sidebar 同款） */
.nav-item.router-link-active {
  background: var(--accent-gradient);
  color: var(--on-primary);
  box-shadow: 0 4px 14px var(--accent-glow);
}
.nav-item:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.nav-icon {
  width: 17px;
  height: 17px;
  flex-shrink: 0;
}
.nav-label { flex: 1; }
</style>