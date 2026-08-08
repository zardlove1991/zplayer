<script setup lang="ts">
import { RouterLink, useRouter } from 'vue-router'
import { computed } from 'vue'
import { NDropdown } from 'naive-ui'
import { useSiteStore } from '@zplayer/shared/video'
import { onMounted, onUnmounted } from 'vue'

const siteStore = useSiteStore()
const router = useRouter()

// macOS 原生红绿灯按钮在左上角，需要给品牌区留出避让空间
const isMac = /Mac|iPhone|iPad|iPod/.test(navigator.userAgent)

function onNav(e: Event) {
  const url = (e as CustomEvent).detail
  if (typeof url === 'string' && url) router.push(url)
}
onMounted(() => window.addEventListener('zplayer-nav', onNav))
onUnmounted(() => window.removeEventListener('zplayer-nav', onNav))

const navItems = [
  { path: '/', icon: '⌂', label: '首页' },
  { path: '/search', icon: '⌕', label: '搜索' },
  { path: '/favorites', icon: '♥', label: '收藏' },
  { path: '/cache', icon: '⬇', label: '缓存' },
  { path: '/watch-room', icon: '👥', label: '观影室' },
  { path: '/sources', icon: '⊞', label: '源管理' },
]

const musicNavItems = [
  { path: '/music', icon: '♪', label: '音乐库' },
  { path: '/music/search', icon: '⌕', label: '音乐搜索' },
  { path: '/music/mine', icon: '♫', label: '我的音乐' },
]

const comicNavItems = [
  { path: '/comic', icon: '📚', label: '漫画库' },
  { path: '/comic/search', icon: '🔍', label: '漫画搜索' },
  { path: '/comic/shelf', icon: '🗃️', label: '书架' },
  { path: '/comic/history', icon: '🕘', label: '阅读历史' },
]
const novelNavItems = [
  { path: '/novel', icon: '书', label: '小说库' },
  { path: '/novel/search', icon: '⌕', label: '小说搜索' },
  { path: '/novel/shelf', icon: '≣', label: '书架' },
  { path: '/novel/history', icon: '↺', label: '阅读历史' },
]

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
  <aside class="sidebar -no-drag">
    <!-- 品牌 -->
    <div class="brand" :class="{ 'brand--mac': isMac }">
      <span class="brand-mark">Z</span>
      <span class="brand-name font-display">ZPlayer</span>
    </div>

    <!-- 可滚动导航区：窗口过矮时内部滚动，底部设置/换源固定 -->
    <div class="sidebar-scroll">
      <!-- 导航 -->
      <nav class="nav">
        <RouterLink v-for="item in navItems" :key="item.path" :to="item.path" class="nav-item">
          <span class="nav-icon">{{ item.icon }}</span>
          <span class="nav-label">{{ item.label }}</span>
        </RouterLink>
      </nav>

      <!-- 音乐导航 -->
      <div class="nav-group-label">音乐</div>
      <nav class="nav">
        <RouterLink v-for="item in musicNavItems" :key="item.path" :to="item.path" class="nav-item">
          <span class="nav-icon">{{ item.icon }}</span>
          <span class="nav-label">{{ item.label }}</span>
        </RouterLink>
      </nav>

      <!-- 漫画导航 -->
      <div class="nav-group-label">漫画</div>
      <nav class="nav">
        <RouterLink v-for="item in comicNavItems" :key="item.path" :to="item.path" class="nav-item">
          <span class="nav-icon">{{ item.icon }}</span>
          <span class="nav-label">{{ item.label }}</span>
        </RouterLink>
      </nav>

      <!-- 小说导航 -->
      <div class="nav-group-label">小说</div>
      <nav class="nav">
        <RouterLink v-for="item in novelNavItems" :key="item.path" :to="item.path" class="nav-item">
          <span class="nav-icon">{{ item.icon }}</span>
          <span class="nav-label">{{ item.label }}</span>
        </RouterLink>
      </nav>
    </div>

    <!-- 固定底部：设置 + 当前源/换源 -->
    <div class="sidebar-footer">
      <div class="settings-bottom">
        <RouterLink to="/settings" class="nav-item">
          <span class="nav-icon">⚙</span>
          <span class="nav-label">设置</span>
        </RouterLink>
      </div>

      <!-- 当前源 / 换源 -->
      <div class="source-footer">
        <!-- 无源：引导添加 -->
        <div v-if="!siteStore.currentSite" class="source-card source-card--add" @click="router.push('/sources')">
          <span class="source-add">+</span>
          <span class="source-name source-name--add">添加 CMS 源</span>
        </div>

        <!-- 有源：hover 弹出换源下拉 -->
        <n-dropdown v-else trigger="hover" :options="siteOptions" placement="top" @select="handleSiteSelect">
          <div class="source-card source-card--switch">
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
}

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
  box-shadow: 0 2px 10px var(--accent-glow);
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
  width: 18px;
  text-align: center;
  font-size: 15px;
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
</style>
