<script setup lang="ts">
import { RouterLink, useRouter } from 'vue-router'
import { useSiteStore } from '@zplayer/shared/video'
import { onMounted, onUnmounted } from 'vue'

// 从 desktop Sidebar.vue 裁剪 TV 版：
// - 导航只留 视频 MVP 路由（砍 直播/观影室/音乐/漫画/小说）
// - 换源 n-dropdown trigger="hover" → 改为跳设置页源管理（TV 无 hover，弹层焦点管理复杂，MVP 从简）
// - nav-item 加 v-tv-focus，:hover 高亮保留（浏览器 dev 仍可用）+ .tv-focused 态
const siteStore = useSiteStore()
const router = useRouter()

function onNav(e: Event) {
  const url = (e as CustomEvent).detail
  if (typeof url === 'string' && url) router.push(url)
}
onMounted(() => window.addEventListener('zplayer-nav', onNav))
onUnmounted(() => window.removeEventListener('zplayer-nav', onNav))

const navItems = [
  { path: '/', icon: 'home', label: '首页' },
  { path: '/search', icon: 'search', label: '搜索' },
  { path: '/favorites', icon: 'star', label: '收藏' },
  { path: '/live', icon: 'live', label: '直播' },
]

const musicNavItems = [
  { path: '/music', icon: 'music', label: '音乐库' },
  { path: '/music/search', icon: 'search', label: '音乐搜索' },
  { path: '/music/mine', icon: 'heart', label: '我的音乐' },
]

// 线性图标（Lucide 风格）：stroke=currentColor 随主题色变化
const icons: Record<string, string> = {
  home: '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  star: '<path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/>',
  live: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M10 7.75a.75.75 0 0 1 1.142-.638l3.664 2.249a.75.75 0 0 1 0 1.278l-3.664 2.25a.75.75 0 0 1-1.142-.64z"/><path d="M12 17v4"/><path d="M8 21h8"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
}

function goSourceManage() {
  router.push('/settings?section=sources')
}
</script>

<template>
  <aside class="sidebar">
    <!-- 品牌 -->
    <div class="brand">
      <span class="brand-mark">Z</span>
      <span class="brand-name font-display">ZPlayer <span class="brand-tv">TV</span></span>
    </div>

    <!-- 导航 -->
    <div class="sidebar-scroll">
      <nav class="nav">
        <RouterLink v-for="item in navItems" :key="item.path" :to="item.path" class="nav-item" v-tv-focus>
          <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="icons[item.icon]"></svg>
          <span class="nav-label">{{ item.label }}</span>
        </RouterLink>
      </nav>

      <div class="nav-group-label">音乐</div>
      <nav class="nav">
        <RouterLink v-for="item in musicNavItems" :key="item.path" :to="item.path" class="nav-item" v-tv-focus>
          <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="icons[item.icon]"></svg>
          <span class="nav-label">{{ item.label }}</span>
        </RouterLink>
      </nav>
    </div>

    <!-- 固定底部：设置 + 当前源/换源 -->
    <div class="sidebar-footer">
      <div class="settings-bottom">
        <RouterLink to="/settings" class="nav-item" v-tv-focus>
          <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="icons.settings"></svg>
          <span class="nav-label">设置</span>
        </RouterLink>
      </div>

      <div class="source-footer">
        <!-- 无源：引导添加 -->
        <div v-if="!siteStore.currentSite" class="source-card source-card--add" v-tv-focus @click="goSourceManage">
          <span class="source-add">+</span>
          <span class="source-name source-name--add">添加 CMS 源</span>
        </div>

        <!-- 有源：Enter 跳源管理换源（TV 无 hover 下拉） -->
        <div v-else class="source-card source-card--switch" v-tv-focus @click="goSourceManage">
          <span class="source-dot"></span>
          <span class="source-name">{{ siteStore.currentSite.name }}</span>
          <svg width="12" height="12" viewBox="0 0 16 16" class="source-chevron"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </div>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.sidebar {
  width: 220px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--bg-surface);
  border-right: 1px solid var(--border);
  padding: 16px 10px;
}

.sidebar-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}

.sidebar-footer {
  flex-shrink: 0;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 8px 20px;
}
.brand-mark {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: var(--accent);
  color: #fff;
  font-family: var(--font-display);
  font-weight: 800;
  font-size: 17px;
  box-shadow: 0 2px 10px var(--accent-glow);
}
.brand-name {
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary);
  letter-spacing: -0.02em;
}
.brand-tv {
  font-size: 11px;
  font-weight: 700;
  color: var(--accent);
  margin-left: 2px;
}

.nav {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.nav-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 12px;
  border-radius: var(--radius-md);
  text-decoration: none;
  color: var(--text-secondary);
  font-size: 14px;
  font-weight: 500;
  transition: background 0.15s, color 0.15s;
  position: relative;
}
.nav-item:hover,
.nav-item.tv-focused {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.nav-item.router-link-active {
  background: var(--accent-bg);
  color: var(--accent);
}
.nav-item.router-link-active::before {
  content: '';
  position: absolute;
  left: 0; top: 50%;
  transform: translateY(-50%);
  width: 3px; height: 20px;
  border-radius: 0 3px 3px 0;
  background: var(--accent);
}
.nav-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}
.nav-label { flex: 1; }

.settings-bottom {
  padding-top: 8px;
}
.source-footer {
  padding-top: 12px;
}
.source-card {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  cursor: pointer;
}
.source-card--switch { transition: border-color 0.15s, background 0.15s; }
.source-card--switch:hover,
.source-card--switch.tv-focused { border-color: var(--accent); background: var(--bg-hover); }
.source-chevron { color: var(--text-muted); flex-shrink: 0; }
.source-dot {
  width: 6px; height: 6px;
  border-radius: 50%;
  background: var(--accent);
  flex-shrink: 0;
}
.source-add {
  width: 16px; height: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  color: var(--accent);
  flex-shrink: 0;
}
.source-name {
  font-size: 12.5px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
  min-width: 0;
}
.source-name--add { color: var(--accent); flex: none; }
</style>
