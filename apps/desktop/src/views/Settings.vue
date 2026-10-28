<!-- 设置页（2026-10 桌面壳减重重写）：
     本文件只剩 SettingsNav + activeSection 渲染分发 + route.query.section 同步 +
     config-qr 需要的表单快照中转；各 section 的状态、模板与样式已下放到
     components/settings/<Section>Settings.vue（纯搬运，交互与视觉不变）。 -->
<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useSettingStore } from '@zplayer/shared/video'
import { useAiStore } from '@zplayer/shared/ai'
import { useThemeColor } from '@zplayer/app-core/composables/useThemeColor'
import { DEFAULT_AGGREGATE_FILENAME } from '@/utils/aggregate-plugin'
import SettingsNav from '../components/SettingsNav.vue'
import SourceManager from '../components/sources/SourceManager.vue'
import WallpaperSettings from '../components/WallpaperSettings.vue'
import CacheManager from './cache/CacheManager.vue'
import AppearanceSettings from '../components/settings/AppearanceSettings.vue'
import RuleDebugSettings from '../components/settings/RuleDebugSettings.vue'
import ShortcutsSettings from '../components/settings/ShortcutsSettings.vue'
import SyncSettings from '../components/settings/SyncSettings.vue'
import ConfigQrSettings from '../components/settings/ConfigQrSettings.vue'
import TmdbSettings from '../components/settings/TmdbSettings.vue'
import PlaybackSettings from '../components/settings/PlaybackSettings.vue'
import VideoDataSettings from '../components/settings/VideoDataSettings.vue'
import MusicSettings from '../components/settings/MusicSettings.vue'
import NovelSettings from '../components/settings/NovelSettings.vue'
import NovelDataSettings from '../components/settings/NovelDataSettings.vue'
import TorrentSettings from '../components/settings/TorrentSettings.vue'
import AiSettings from '../components/settings/AiSettings.vue'
import PanSettings from '../components/settings/PanSettings.vue'
import MagnetSearchSettings from '../components/settings/MagnetSearchSettings.vue'
import TvboxSettings from '../components/settings/TvboxSettings.vue'
import EmbySettings from '../components/settings/EmbySettings.vue'
import ShareSettings from '../components/settings/ShareSettings.vue'
import ExtensionBridgeSettings from '../components/settings/ExtensionBridgeSettings.vue'
import NewsSettings from '../components/settings/NewsSettings.vue'
import DiscoverSettings from '../components/settings/DiscoverSettings.vue'
import NetworkSettings from '../components/settings/NetworkSettings.vue'
import AboutSettings from '../components/settings/AboutSettings.vue'
import type { AiTransferInput, SyncTransferSnapshot } from '../components/settings/config-transfer'

defineOptions({ name: 'Settings' })

useThemeColor()
const settingStore = useSettingStore()
const aiStore = useAiStore()

// === config-qr 的表单快照中转 ===
// 原单文件实现里 buildConfigTransferPayload 直接读 sync/ai/tmdb 各 section 的表单 ref；
// 拆分后各 section 以 transferChange/aiChange/tmdbChange 上报实时表单值（watch immediate），
// 经这三个 ref 传给 ConfigQrSettings——「生成时读当前表单（含未保存编辑）」的语义不变。
// 初值取各 store（与原表单 ref 的初始化表达式一致），兜住深链直达 config-qr、
// sync/ai/tmdb 尚未挂载过的场景。
const syncTransfer = ref<SyncTransferSnapshot>({
  webdav: {
    url: settingStore.webdavConfig.url,
    username: settingStore.webdavConfig.username,
    password: settingStore.webdavConfig.password,
    syncPassword: settingStore.webdavConfig.syncPassword || '',
    remotePath: settingStore.webdavConfig.remotePath || '/zplayer-sync',
  },
  aggregatePlugin: {
    enabled: settingStore.aggregatePlugin.enabled,
    filename: settingStore.aggregatePlugin.filename || DEFAULT_AGGREGATE_FILENAME,
  },
  github: {
    token: settingStore.githubConfig.token,
    gistId: settingStore.githubConfig.gistId,
    syncPassword: settingStore.githubConfig.syncPassword,
  },
})
const aiTransfer = ref<AiTransferInput>({
  presetId: aiStore.presetId,
  baseURL: aiStore.baseURL,
  model: aiStore.model,
  apiKey: aiStore.apiKey,
})
const tmdbTransfer = ref<string>(settingStore.tmdbApiKey)

const SETTINGS_SECTIONS = [
  'sources', 'rule-debug', 'appearance', 'shortcuts', 'wallpaper', 'sync', 'config-qr', 'tmdb', 'playback', 'video-data',
  'music', 'novel', 'novel-data', 'cache', 'ai', 'pan', 'torrent', 'magnet-search', 'tvbox', 'discover', 'news', 'emby', 'share', 'extension-bridge', 'network', 'about',
] as const
type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

const route = useRoute()
function resolveSettingsSection(value: unknown): SettingsSection | null {
  if (typeof value !== 'string') return null
  // 兼容旧版「聚合插件」独立设置页深链。
  const section = value === 'aggregate-plugin' ? 'sync' : value
  return (SETTINGS_SECTIONS as readonly string[]).includes(section) ? section as SettingsSection : null
}

const activeSection = ref<SettingsSection>(resolveSettingsSection(route.query.section) ?? 'appearance')

watch(() => route.query.section, (s) => {
  activeSection.value = resolveSettingsSection(s) ?? activeSection.value
})

function goSection(section: string) {
  activeSection.value = resolveSettingsSection(section) ?? activeSection.value
}
</script>

<template>
  <div class="settings-page -no-drag">
    <aside class="settings-sidebar">
      <SettingsNav v-model="activeSection" />
    </aside>

    <main class="settings-main">
      <!-- 内层 KeepAlive：section 组件缓存复用。原单文件实现里所有 section 状态都活在
           Settings.vue（App 层 KeepAlive 下 setup 只跑一次），拆分后状态归属各 section 组件，
           用 KeepAlive 保持「未保存的表单编辑 / torrent 事件订阅 / TV 配对会话跨 section 切换
           存活」的等价行为。sources / wallpaper / cache 三个分支是内联 div + 既有子组件
           （SourceManager 等），KeepAlive 对元素 vnode 直接透传不缓存（runtime-core KeepAlive
           render 只处理组件分支），子组件照旧每次进入重新挂载——与拆分前行为一致。 -->
      <KeepAlive>
        <div v-if="activeSection === 'sources'" class="settings-panel settings-panel--wide">
          <h2 class="panel-title font-display">源管理</h2>
          <SourceManager />
        </div>
        <RuleDebugSettings v-else-if="activeSection === 'rule-debug'" />
        <AppearanceSettings v-else-if="activeSection === 'appearance'" />
        <ShortcutsSettings v-else-if="activeSection === 'shortcuts'" />
        <div v-else-if="activeSection === 'wallpaper'" class="settings-panel">
          <h2 class="panel-title font-display">壁纸</h2>
          <WallpaperSettings />
        </div>
        <SyncSettings v-else-if="activeSection === 'sync'" @transfer-change="syncTransfer = $event" />
        <ConfigQrSettings v-else-if="activeSection === 'config-qr'" :sync="syncTransfer" :ai="aiTransfer" :tmdb-key="tmdbTransfer" />
        <TmdbSettings v-else-if="activeSection === 'tmdb'" @tmdb-change="tmdbTransfer = $event" />
        <PlaybackSettings v-else-if="activeSection === 'playback'" />
        <VideoDataSettings v-else-if="activeSection === 'video-data'" @navigate="goSection" />
        <MusicSettings v-else-if="activeSection === 'music'" />
        <NovelSettings v-else-if="activeSection === 'novel'" />
        <NovelDataSettings v-else-if="activeSection === 'novel-data'" />
        <TorrentSettings v-else-if="activeSection === 'torrent'" />
        <div v-else-if="activeSection === 'cache'" class="settings-panel">
          <h2 class="panel-title font-display">缓存管理</h2>
          <CacheManager />
        </div>
        <AiSettings v-else-if="activeSection === 'ai'" @ai-change="aiTransfer = $event" />
        <PanSettings v-else-if="activeSection === 'pan'" />
        <MagnetSearchSettings v-else-if="activeSection === 'magnet-search'" />
        <TvboxSettings v-else-if="activeSection === 'tvbox'" />
        <EmbySettings v-else-if="activeSection === 'emby'" />
        <ShareSettings v-else-if="activeSection === 'share'" />
        <ExtensionBridgeSettings v-else-if="activeSection === 'extension-bridge'" />
        <DiscoverSettings v-else-if="activeSection === 'discover'" />
        <NewsSettings v-else-if="activeSection === 'news'" />
        <NetworkSettings v-else-if="activeSection === 'network'" />
        <AboutSettings v-else />
      </KeepAlive>
    </main>
  </div>
</template>

<style scoped>
/* 高度锁死在 content-area 内、两栏各自内滚：左导航（23 项，小窗口下高过视口）
   与右内容不再作为整体把外层 .content-area 撑出整页滚动 */
.settings-page {
  display: flex;
  gap: 24px;
  padding: 24px;
  height: 100%;
  overflow: hidden;
}

.settings-sidebar {
  width: 196px;
  flex-shrink: 0;
  overflow-y: auto;
}

.settings-main {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
}

/* panel 骨架样式：三个内联 wrapper（sources / wallpaper / cache）仍在模板里直接使用；
   section 组件的根节点同吃这组样式（scoped 规则作用于子组件根节点），与拆分前一致 */
.settings-panel { padding: 4px 8px; max-width: 680px; }
.settings-panel--wide { max-width: 960px; }
.panel-title { font-size: 24px; font-weight: 800; color: var(--text-primary); margin: 0 0 28px; letter-spacing: -0.02em; }
</style>
