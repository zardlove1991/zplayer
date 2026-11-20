<!-- 设置页（2026-10 桌面壳减重重写）：
     本文件只剩 SettingsNav + activeSection 渲染分发 + route.query.section 同步 +
     config-qr 需要的表单快照中转；各 section 的状态、模板与样式已下放到
     components/settings/<Section>Settings.vue（纯搬运，交互与视觉不变）。 -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useSettingStore } from '@zplayer/shared/video'
import { useAiStore } from '@zplayer/shared/ai'
import { useThemeColor } from '@zplayer/app-core/composables/useThemeColor'
import { DEFAULT_AGGREGATE_FILENAME } from '@/utils/aggregate-plugin'
import SettingsNav from '../components/SettingsNav.vue'
import SettingsHub from '../components/settings/SettingsHub.vue'
import WallpaperSettings from '../components/WallpaperSettings.vue'
import HomeSettings from '../components/settings/HomeSettings.vue'
import CacheManager from './cache/CacheManager.vue'
import AppearanceSettings from '../components/settings/AppearanceSettings.vue'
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
import EmbySettings from '../components/settings/EmbySettings.vue'
import ShareSettings from '../components/settings/ShareSettings.vue'
import ExtensionBridgeSettings from '../components/settings/ExtensionBridgeSettings.vue'
import NewsSettings from '../components/settings/NewsSettings.vue'
import NetworkSettings from '../components/settings/NetworkSettings.vue'
import AboutSettings from '../components/settings/AboutSettings.vue'
import type { AggregateTransferInput, AiTransferInput, SyncCoreSnapshot, SyncTransferSnapshot } from '../components/settings/config-transfer'
import { resolveSettingsSection, resolveSettingsTab, isSectionAvailable, type SettingsSection } from './settings-sections'
import { getDesktopPlatform } from '../platform/current'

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
const syncCore = ref<SyncCoreSnapshot>({
  webdav: {
    url: settingStore.webdavConfig.url,
    username: settingStore.webdavConfig.username,
    password: settingStore.webdavConfig.password,
    syncPassword: settingStore.webdavConfig.syncPassword || '',
    remotePath: settingStore.webdavConfig.remotePath || '/zplayer-sync',
  },
  github: {
    token: settingStore.githubConfig.token,
    gistId: settingStore.githubConfig.gistId,
    syncPassword: settingStore.githubConfig.syncPassword,
  },
})
const aggregateTransfer = ref<AggregateTransferInput>({
  enabled: settingStore.aggregatePlugin.enabled,
  filename: settingStore.aggregatePlugin.filename || DEFAULT_AGGREGATE_FILENAME,
})
/** config-qr 载荷形状不变：核心快照 + 聚合快照合并（两组件分属不同 hub） */
const syncTransfer = computed<SyncTransferSnapshot>(() => ({
  ...syncCore.value,
  aggregatePlugin: aggregateTransfer.value,
}))
const aiTransfer = ref<AiTransferInput>({
  presetId: aiStore.presetId,
  baseURL: aiStore.baseURL,
  model: aiStore.model,
  apiKey: aiStore.apiKey,
})
const tmdbTransfer = ref<string>(settingStore.tmdbApiKey)

// section 白名单与深链解析在 settings-sections.ts：旧 discover 深链解析为 null，
// 初始分区回退默认值（外观设置）。
const route = useRoute()
// capability 被过滤的 section（isSectionAvailable，P4 发布门槛）深链同样回退默认分区，
// 防死 section 经 ?section= URL 直达（导航已隐藏，深链是唯一入口）。
function availableSection(value: unknown): SettingsSection | null {
  const section = resolveSettingsSection(value)
  if (!section) return null
  return isSectionAvailable(section, getDesktopPlatform().capabilities) ? section : null
}
const activeSection = ref<SettingsSection>(availableSection(route.query.section) ?? 'appearance')

// hub 内 tab 导航双通道：tabOverride（goSection/组件内 navigate 覆盖）优先，
// 其次深链别名（?section=<旧id>）。null = hub 保持当前 tab（hub 内导航不重置）。
const tabOverride = ref<string | null>(null)
/** hub 初始 tab：导航覆盖优先，其次深链别名 */
const initialTab = computed(() => tabOverride.value ?? resolveSettingsTab(route.query.section))

watch(() => route.query.section, (s) => {
  tabOverride.value = null
  activeSection.value = availableSection(s) ?? activeSection.value
})

function goSection(section: string) {
  const resolved = availableSection(section)
  if (!resolved) return
  tabOverride.value = resolveSettingsTab(section)
  activeSection.value = resolved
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
        <SettingsHub
          v-if="activeSection === 'content-sources'"
          :key="'content-sources'"
          hub-id="content-sources"
          :initial-tab="initialTab"
          @navigate="goSection"
          @aggregate-change="aggregateTransfer = $event"
        />
        <HomeSettings v-else-if="activeSection === 'home'" />
        <AppearanceSettings v-else-if="activeSection === 'appearance'" />
        <ShortcutsSettings v-else-if="activeSection === 'shortcuts'" />
        <div v-else-if="activeSection === 'wallpaper'">
          <h2 class="rz-panel-title font-display">壁纸</h2>
          <WallpaperSettings />
        </div>
        <SyncSettings v-else-if="activeSection === 'sync'" @transfer-change="syncCore = $event" />
        <ConfigQrSettings v-else-if="activeSection === 'config-qr'" :sync="syncTransfer" :ai="aiTransfer" :tmdb-key="tmdbTransfer" />
        <TmdbSettings v-else-if="activeSection === 'tmdb'" @tmdb-change="tmdbTransfer = $event" />
        <PlaybackSettings v-else-if="activeSection === 'playback'" />
        <VideoDataSettings v-else-if="activeSection === 'video-data'" @navigate="goSection" />
        <MusicSettings v-else-if="activeSection === 'music'" />
        <NovelSettings v-else-if="activeSection === 'novel'" />
        <NovelDataSettings v-else-if="activeSection === 'novel-data'" />
        <TorrentSettings v-else-if="activeSection === 'torrent'" />
        <div v-else-if="activeSection === 'cache'" class="settings-panel">
          <h2 class="rz-panel-title font-display">缓存管理</h2>
          <CacheManager />
        </div>
        <AiSettings v-else-if="activeSection === 'ai'" @ai-change="aiTransfer = $event" />
        <PanSettings v-else-if="activeSection === 'pan'" />
        <MagnetSearchSettings v-else-if="activeSection === 'magnet-search'" />
        <EmbySettings v-else-if="activeSection === 'emby'" />
        <ShareSettings v-else-if="activeSection === 'share'" />
        <ExtensionBridgeSettings v-else-if="activeSection === 'extension-bridge'" />
        <NewsSettings v-else-if="activeSection === 'news'" />
        <NetworkSettings v-else-if="activeSection === 'network'" />
        <AboutSettings v-else />
      </KeepAlive>
    </main>
  </div>
</template>

<style scoped>
/* 设置页两栏（zplayer.pen「ZPlayer 设置 Redesign」）：192px 设置 rail + 页面列。
   高度锁死在 content-area 内、两栏各自内滚：左导航（25 项，小窗口下高过视口）
   与右内容不再作为整体把外层 .content-area 撑出整页滚动。
   2026-11-15 修：模板类名是 settings-sidebar，此前样式却写在 .settings-rail 上——
   类名错配导致宽度和 overflow-y 都没挂上，导航高过视口时整段静默裁切不可滚。 */
.settings-page {
  display: flex;
  gap: 20px;
  padding: 20px 26px;
  height: 100%;
  overflow: hidden;
}

.settings-sidebar {
  width: 192px;
  flex-shrink: 0;
  overflow-y: auto;
}

.settings-main {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
}

/* panel 骨架样式：两个内联 wrapper（wallpaper / cache）仍在模板里直接使用；
   section 组件的根节点同吃这组样式（scoped 规则作用于子组件根节点），与拆分前一致。
   sources 不设 max-width：源卡是 auto-fill grid，宽窗口下按可用宽度自动加列 */
.settings-panel { padding: 4px 8px; max-width: 680px; }
</style>
