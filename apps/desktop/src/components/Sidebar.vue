<script setup lang="ts">
import { RouterLink, useRouter } from 'vue-router'
import { computed } from 'vue'
import { NDropdown } from 'naive-ui'
import { useSiteStore } from '@zplayer/shared/video'
import { useSyncStore } from '@zplayer/shared/sync'
import { useAppUpdater } from '../composables/useAppUpdater'
import { useSidebarCollapsed } from '../composables/useSidebarCollapsed'
import { onMounted, onUnmounted } from 'vue'

const siteStore = useSiteStore()
const syncStore = useSyncStore()
const router = useRouter()

// 收起态：56px 图标栏（顶栏左侧按钮切换，localStorage 记忆）
const { collapsed } = useSidebarCollapsed()

// 更新红点：有新版本（可下载/下载中/已下载待装）时亮起，点击直达设置关于页
const updater = useAppUpdater()
const updatePending = computed(() =>
  ['available', 'downloading', 'downloaded'].includes(updater.state),
)

// macOS 原生红绿灯按钮在左上角，需要给品牌区留出避让空间
const isMac = /Mac|iPhone|iPad|iPod/.test(navigator.userAgent)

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
  { path: '/local', icon: 'folder', label: '本地播放' },
  { path: '/watch-room', icon: 'users', label: '观影室' },
]

const musicNavItems = [
  { path: '/music', icon: 'music', label: '音乐库' },
  { path: '/music/search', icon: 'search', label: '音乐搜索' },
  { path: '/music/mine', icon: 'heart', label: '我的音乐' },
]

const comicNavItems = [
  { path: '/comic', icon: 'book-open', label: '漫画库' },
  { path: '/comic/category', icon: 'layout-grid', label: '漫画分类' },
  { path: '/comic/search', icon: 'search', label: '漫画搜索' },
  { path: '/comic/ranking', icon: 'star', label: '漫画排行' },
  { path: '/comic/shelf', icon: 'library', label: '书架' },
  { path: '/comic/history', icon: 'clock', label: '阅读历史' },
]
const novelNavItems = [
  { path: '/novel', icon: 'book', label: '小说库' },
  { path: '/novel/search', icon: 'search', label: '小说搜索' },
  { path: '/novel/shelf', icon: 'library', label: '书架' },
  { path: '/novel/history', icon: 'clock', label: '阅读历史' },
]
const audioNavItems = [
  { path: '/audio', icon: 'headphones', label: '节目库' },
  { path: '/audio/search', icon: 'search', label: '音频搜索' },
]
const toolNavItems = [
  { path: '/pan', icon: 'cloud', label: '网盘搜索' },
  { path: '/magnet', icon: 'magnet', label: '磁力搜索' },
  { path: '/news', icon: 'newspaper', label: '新闻' },
]

// 线性图标（Lucide 风格）：stroke=currentColor 随主题色变化
const icons: Record<string, string> = {
  home: '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  star: '<path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/>',
  live: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M10 7.75a.75.75 0 0 1 1.142-.638l3.664 2.249a.75.75 0 0 1 0 1.278l-3.664 2.25a.75.75 0 0 1-1.142-.64z"/><path d="M12 17v4"/><path d="M8 21h8"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
  'book-open': '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
  headphones: '<path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-7a10 10 0 0 1 20 0v7a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/>',
  'layout-grid': '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>',
  library: '<path d="m16 6 4 14"/><path d="M12 6v14"/><path d="M8 8v12"/><path d="M4 4v16"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  magnet: '<path d="m6 15-4-4 6.75-6.77a7.79 7.79 0 0 1 11 11L13 22l-4-4 6.39-6.36a2.14 2.14 0 0 0-3-3L6 15"/><path d="m5 8 4 4"/><path d="m12 15 4 4"/>',
  newspaper: '<path d="M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-2 2Zm0 0a2 2 0 0 1-2-2v-9c0-1.1.9-2 2-2h2"/><path d="M18 14h-8"/><path d="M15 18h-5"/><path d="M10 6h8v4h-8V6Z"/>',
  book: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
}

// 换源下拉：所有已启用的源；当前源 disabled 标记
const siteOptions = computed(() =>
  siteStore.sites
    .filter(s => s.enabled)
    .map(s => ({
      label: s.name,
      key: s.id,
      disabled: s.id === siteStore.currentSiteId,
    })),
)

function handleSiteSelect(key: string | number) {
  siteStore.setCurrentSite(String(key))
}
</script>

<template>
  <aside class="sidebar -no-drag" :class="{ 'sidebar--collapsed': collapsed }">
    <!-- 品牌 -->
    <div class="brand" :class="{ 'brand--mac': isMac }">
      <span class="brand-mark">Z</span>
      <span class="brand-name font-display">ZPlayer</span>
    </div>

    <!-- 可滚动导航区：窗口过矮时内部滚动，底部设置/换源固定 -->
    <div class="sidebar-scroll">
      <!-- 导航 -->
      <nav class="nav">
        <RouterLink v-for="item in navItems" :key="item.path" :to="item.path" class="nav-item" :title="collapsed ? item.label : undefined">
          <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="icons[item.icon]"></svg>
          <span class="nav-label">{{ item.label }}</span>
        </RouterLink>
      </nav>

      <!-- 音乐导航 -->
      <div class="nav-group-label">音乐</div>
      <nav class="nav">
        <RouterLink v-for="item in musicNavItems" :key="item.path" :to="item.path" class="nav-item" :title="collapsed ? item.label : undefined">
          <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="icons[item.icon]"></svg>
          <span class="nav-label">{{ item.label }}</span>
        </RouterLink>
      </nav>

      <!-- 漫画导航 -->
      <div class="nav-group-label">漫画</div>
      <nav class="nav">
        <RouterLink v-for="item in comicNavItems" :key="item.path" :to="item.path" class="nav-item" :title="collapsed ? item.label : undefined">
          <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="icons[item.icon]"></svg>
          <span class="nav-label">{{ item.label }}</span>
        </RouterLink>
      </nav>

      <!-- 小说导航 -->
      <div class="nav-group-label">小说</div>
      <nav class="nav">
        <RouterLink v-for="item in novelNavItems" :key="item.path" :to="item.path" class="nav-item" :title="collapsed ? item.label : undefined">
          <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="icons[item.icon]"></svg>
          <span class="nav-label">{{ item.label }}</span>
        </RouterLink>
      </nav>

      <!-- 听 -->
      <div class="nav-group-label">听</div>
      <nav class="nav">
        <RouterLink v-for="item in audioNavItems" :key="item.path" :to="item.path" class="nav-item" :title="collapsed ? item.label : undefined">
          <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="icons[item.icon]"></svg>
          <span class="nav-label">{{ item.label }}</span>
        </RouterLink>
      </nav>

      <!-- 资源（网盘聚合搜索） -->
      <div class="nav-group-label">资源</div>
      <nav class="nav">
        <RouterLink v-for="item in toolNavItems" :key="item.path" :to="item.path" class="nav-item" :title="collapsed ? item.label : undefined">
          <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="icons[item.icon]"></svg>
          <span class="nav-label">{{ item.label }}</span>
        </RouterLink>
      </nav>
    </div>

    <!-- 固定底部：设置 + 当前源/换源 -->
    <div class="sidebar-footer">
      <div class="settings-bottom">
        <RouterLink :to="updatePending ? '/settings?section=about' : '/settings'" class="nav-item" :title="collapsed ? '设置' : undefined">
          <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="icons.settings"></svg>
          <span class="nav-label">设置</span>
          <!-- 更新红点：发现新版本时提示（不与同步异常 ! 徽标互斥） -->
          <span v-if="updatePending" class="nav-dot" title="发现新版本，点击查看"></span>
          <!-- 同步异常指示：quota 满 / 上次失败 -->
          <span v-if="syncStore.quotaExceeded" class="nav-badge nav-badge--error" title="远端存储配额已满，自动同步已停用">
            !
          </span>
          <span v-else-if="syncStore.error" class="nav-badge nav-badge--warn" title="同步失败：打开设置查看详情">
            !
          </span>
        </RouterLink>
      </div>

      <!-- 当前源 / 换源 -->
      <div class="source-footer">
        <!-- 无源：引导添加 -->
        <div v-if="!siteStore.currentSite" class="source-card source-card--add" title="添加 CMS 源" @click="router.push('/settings?section=sources')">
          <span class="source-add">+</span>
          <span class="source-name source-name--add">添加 CMS 源</span>
        </div>

        <!-- 有源：hover 弹出换源下拉 -->
        <n-dropdown v-else trigger="hover" :options="siteOptions" placement="top" @select="handleSiteSelect">
          <div class="source-card source-card--switch" :title="siteStore.currentSite.name">
            <span class="source-dot"></span>
            <span class="source-name">{{ siteStore.currentSite.name }}</span>
            <svg width="12" height="12" viewBox="0 0 16 16" class="source-chevron"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </div>
        </n-dropdown>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.sidebar {
  width: 210px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--bg-surface);
  border-right: 1px solid var(--border);
  padding: 14px 10px;
  transition: width 0.2s ease;
}

/* === 收起态：56px 图标栏（顶栏左侧按钮切换） === */
.sidebar--collapsed {
  width: 56px;
  padding-left: 6px;
  padding-right: 6px;
}
.sidebar--collapsed .brand {
  justify-content: center;
  gap: 0;
  padding-left: 0;
  padding-right: 0;
}
.sidebar--collapsed .brand-name { display: none; }
.sidebar--collapsed .nav-item {
  justify-content: center;
  padding: 9px 0;
}
.sidebar--collapsed .nav-label { display: none; }
/* 分组标题变分隔线 */
.sidebar--collapsed .nav-group-label {
  height: 1px;
  padding: 0;
  margin: 14px 6px 6px;
  background: var(--border);
  font-size: 0;
  overflow: hidden;
}
/* 角标/红点悬浮到图标右上角 */
.sidebar--collapsed .nav-badge,
.sidebar--collapsed .nav-dot {
  position: absolute;
  top: 3px;
  right: 4px;
  margin-left: 0;
}
.sidebar--collapsed .source-card {
  padding: 8px 0;
  justify-content: center;
}
.sidebar--collapsed .source-name,
.sidebar--collapsed .source-chevron { display: none; }

/* === 滚动导航区：窗口过矮时内部滚动，底部设置/换源固定 === */
.sidebar-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}

/* === 固定底部：设置 + 当前源 === */
.sidebar-footer {
  flex-shrink: 0;
}

/* === 品牌 === */
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 8px 18px;
}
/* macOS 红绿灯按钮在左上角，品牌区下移避让 */
.brand--mac {
  padding-top: 36px;
}
.brand-mark {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: var(--accent);
  color: #fff;
  font-family: var(--font-display);
  font-weight: 800;
  font-size: 16px;
  box-shadow: inset 0 1px 0 rgba(255,255,255,.18), 0 2px 8px color-mix(in oklab, var(--accent) 30%, transparent);
}
.brand-name {
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary);
  letter-spacing: -0.02em;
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
  padding: 9px 12px;
  border-radius: var(--radius-md);
  text-decoration: none;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  transition: all 0.15s;
  position: relative;
}
.nav-item:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.nav-item.router-link-active {
  background: var(--accent-bg);
  color: var(--accent);
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--accent) 30%, transparent);
}
.nav-item.router-link-active::before {
  content: '';
  position: absolute;
  left: 0; top: 50%;
  transform: translateY(-50%);
  width: 3px; height: 18px;
  border-radius: 0 3px 3px 0;
  background: var(--accent);
}
.nav-icon {
  width: 17px;
  height: 17px;
  flex-shrink: 0;
}
.nav-label { flex: 1; }

.nav-group-label {
  font-size: 11px; font-weight: 600; color: var(--text-muted);
  text-transform: uppercase; letter-spacing: 0.05em;
  padding: 18px 12px 6px;
}

/* === 当前源 === */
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
  padding: 8px 12px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  cursor: default;
}
.source-card--add { cursor: pointer; transition: border-color 0.15s; }
.source-card--add:hover { border-color: var(--accent); }
.source-card--switch { cursor: pointer; transition: border-color 0.15s, background 0.15s; }
.source-card--switch:hover { border-color: var(--accent); background: var(--bg-hover); }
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
  font-size: 13px;
  color: var(--accent);
  flex-shrink: 0;
}
.source-name {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
  min-width: 0;
}
.source-name--add { color: var(--accent); flex: none; }

/* === 更新红点 === */
.nav-dot {
  flex-shrink: 0;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--danger, #e74c3c);
  margin-left: auto;
}

/* === 设置项同步异常红点 === */
.nav-badge {
  flex-shrink: 0;
  width: 16px; height: 16px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
  color: #fff;
  margin-left: auto;
}
.nav-badge--error { background: var(--danger, #e74c3c); }
.nav-badge--warn  { background: var(--warning, #f0a020); }
</style>
