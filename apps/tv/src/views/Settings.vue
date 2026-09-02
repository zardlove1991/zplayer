<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { NButton, NModal, NSwitch } from 'naive-ui'
import { useSettingStore, themeColorOptions, themeModeOptions } from '@zplayer/shared/video'
import type { ThemeMode } from '@zplayer/shared/video'
import { usePlayerStore } from '@zplayer/shared/video'
import {
  PLAY_MODE_LABEL,
  PLAY_MODE_ORDER,
  QUALITY_LABEL,
  useMusicFavoriteStore,
  useMusicHistoryStore,
  useMusicSearchHistoryStore,
  useMusicStore,
} from '@zplayer/shared/music'
import type { MusicQuality } from '@zplayer/shared/music'
import { isWebDAVConfigured } from '@zplayer/shared/core'
import { useRoute } from 'vue-router'
import { useThemeColor } from '@zplayer/app-core/composables/useThemeColor'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import TvTabs from '@zplayer/app-core/components/TabBar.vue'
import DesktopPairingPanel from '../components/DesktopPairingPanel.vue'
import SourcesView from './Sources.vue'

// TV 精简版设置页（desktop Settings.vue 的裁剪）。
// 音乐设置保留播放偏好与数据清理；桌面专属同步、快捷键、壁纸等能力不进 TV。
defineOptions({ name: 'Settings' })

useThemeColor()

const route = useRoute()
const settingStore = useSettingStore()
const playerStore = usePlayerStore()
const musicStore = useMusicStore()
const musicFavoriteStore = useMusicFavoriteStore()
const musicHistoryStore = useMusicHistoryStore()
const musicSearchHistoryStore = useMusicSearchHistoryStore()

const SECTIONS = ['setup', 'sources', 'playback', 'music', 'appearance'] as const
type Section = (typeof SECTIONS)[number]

function resolveSection(value: unknown): Section {
  return typeof value === 'string' && (SECTIONS as readonly string[]).includes(value) ? value as Section : 'setup'
}

const activeSection = ref<Section>(resolveSection(route.query.section))
watch(() => route.query.section, s => {
  if (s) activeSection.value = resolveSection(s)
})

const sectionTabs = computed(() => [
  { key: 'setup', label: '初始配对' },
  { key: 'sources', label: '源管理' },
  { key: 'playback', label: '播放设置' },
  { key: 'music', label: '音乐' },
  { key: 'appearance', label: '外观' },
])

const qualityOptions: MusicQuality[] = ['low', 'standard', 'high', 'super']
const volumeOptions = [0, 0.25, 0.5, 0.75, 1]
function adjustVolume(delta: number) {
  musicStore.volume = Math.min(1, Math.max(0, Math.round((musicStore.volume + delta) * 100) / 100))
}

const showClearMusicModal = ref(false)
const clearMusicTarget = ref<'favorites' | 'history' | 'search'>('favorites')
const clearMusicTitle = computed(() => ({
  favorites: '清空音乐收藏',
  history: '清空播放历史',
  search: '清空搜索历史',
}[clearMusicTarget.value]))
const clearMusicText = computed(() => ({
  favorites: `确定清空 ${musicFavoriteStore.favorites.length} 首收藏？`,
  history: `确定清空 ${musicHistoryStore.history.length} 条播放历史？`,
  search: `确定清空 ${musicSearchHistoryStore.history.length} 条搜索历史？`,
}[clearMusicTarget.value]))

function openClearMusicModal(target: 'favorites' | 'history' | 'search') {
  clearMusicTarget.value = target
  showClearMusicModal.value = true
}

function confirmClearMusic() {
  if (clearMusicTarget.value === 'favorites') musicFavoriteStore.clear()
  else if (clearMusicTarget.value === 'history') musicHistoryStore.clear()
  else musicSearchHistoryStore.clear()
  showClearMusicModal.value = false
}

const themeOptions = computed(() => themeColorOptions)
const current = computed(() => settingStore.themeColorValue)
function setTheme(value: string) { settingStore.setThemeColor(value) }

const themeMode = computed(() => settingStore.themeMode)
function setThemeMode(value: ThemeMode) { settingStore.setThemeMode(value) }

const webdavConfigured = computed(() => isWebDAVConfigured(settingStore.webdavConfig))
const webdavTarget = computed(() => {
  if (!webdavConfigured.value) return '尚未配置'
  return `${settingStore.webdavConfig.url}${settingStore.webdavConfig.remotePath}`
})
const aggregateStatus = computed(() => {
  if (!webdavConfigured.value) return '等待配对导入'
  if (!settingStore.aggregatePlugin.enabled) return '已禁用'
  return settingStore.aggregatePlugin.lastStats || '尚未拉取'
})
</script>

<template>
  <div class="settings-page">
    <PageHeader kicker="系统" title="设置" description="初始配对 · 源管理 · 播放 · 音乐 · 外观">
    </PageHeader>

    <div class="page-toolbar">
      <TvTabs :tabs="sectionTabs" v-model="activeSection" />
    </div>

    <!-- ============ 初始配对 ============ -->
    <div v-if="activeSection === 'setup'" class="settings-panel">
      <h2 class="panel-title font-display">初始配对</h2>
      <DesktopPairingPanel />

      <section class="setting-section">
        <h3 class="section-title">当前数据链路</h3>
        <div class="set-row">
          <span class="set-text">WebDAV</span>
          <span class="set-val">{{ webdavTarget }}</span>
        </div>
        <div class="set-row">
          <span class="set-text">聚合插件</span>
          <span class="set-val">{{ aggregateStatus }}</span>
        </div>
      </section>
    </div>

    <!-- ============ 音乐设置 ============ -->
    <div v-if="activeSection === 'music'" class="settings-panel">
      <h2 class="panel-title font-display">音乐</h2>

      <section class="setting-section">
        <h3 class="section-title">默认音质</h3>
        <div class="rate-row">
          <n-button
            v-for="quality in qualityOptions"
            :key="quality"
            size="small"
            v-tv-focus
            :type="musicStore.preferredQuality === quality ? 'primary' : 'default'"
            @click="musicStore.setPreferredQuality(quality)"
          >{{ QUALITY_LABEL[quality] }}</n-button>
        </div>
        <div class="set-hint">新播放的歌曲会按该音质取流；已播放队列不会自动重取。</div>
      </section>

      <section class="setting-section">
        <h3 class="section-title">播放模式</h3>
        <div class="rate-row">
          <n-button
            v-for="mode in PLAY_MODE_ORDER"
            :key="mode"
            size="small"
            v-tv-focus
            :type="musicStore.playMode === mode ? 'primary' : 'default'"
            @click="musicStore.setPlayMode(mode)"
          >{{ PLAY_MODE_LABEL[mode] }}</n-button>
        </div>
      </section>

      <section class="setting-section">
        <h3 class="section-title">默认音量</h3>
        <div class="rate-row">
          <n-button size="small" v-tv-focus @click="adjustVolume(-0.1)">-10%</n-button>
          <n-button
            v-for="volume in volumeOptions"
            :key="volume"
            size="small"
            v-tv-focus
            :type="Math.abs(musicStore.volume - volume) < 0.01 ? 'primary' : 'default'"
            @click="musicStore.volume = volume"
          >{{ Math.round(volume * 100) }}%</n-button>
          <n-button size="small" v-tv-focus @click="adjustVolume(0.1)">+10%</n-button>
        </div>
        <div class="set-hint">当前 {{ Math.round(musicStore.volume * 100) }}%，下次启动继续使用。</div>
      </section>

      <section class="setting-section">
        <h3 class="section-title">数据管理</h3>
        <div class="set-row">
          <span class="set-text">收藏歌曲（{{ musicFavoriteStore.favorites.length }} 首）</span>
          <n-button
            size="small"
            type="error"
            ghost
            v-tv-focus
            :disabled="!musicFavoriteStore.favorites.length"
            @click="openClearMusicModal('favorites')"
          >清空</n-button>
        </div>
        <div class="set-row">
          <span class="set-text">播放历史（{{ musicHistoryStore.history.length }} 首）</span>
          <n-button
            size="small"
            type="error"
            ghost
            v-tv-focus
            :disabled="!musicHistoryStore.history.length"
            @click="openClearMusicModal('history')"
          >清空</n-button>
        </div>
        <div class="set-row">
          <span class="set-text">搜索历史（{{ musicSearchHistoryStore.history.length }} 条）</span>
          <n-button
            size="small"
            type="error"
            ghost
            v-tv-focus
            :disabled="!musicSearchHistoryStore.history.length"
            @click="openClearMusicModal('search')"
          >清空</n-button>
        </div>
      </section>
    </div>

    <!-- ============ 源管理 ============ -->
    <div v-if="activeSection === 'sources'" class="settings-panel">
      <SourcesView embedded />
    </div>

    <!-- ============ 播放设置 ============ -->
    <div v-else-if="activeSection === 'playback'" class="settings-panel">
      <h2 class="panel-title font-display">播放设置</h2>

      <section class="setting-section">
        <h3 class="section-title">播放行为</h3>
        <div class="set-row">
          <span class="set-text">自动播放下一集</span>
          <n-switch v-model:value="playerStore.autoPlayNext" v-tv-focus />
        </div>
        <div class="set-row">
          <span class="set-text">自动跳过片头片尾</span>
          <n-switch v-model:value="playerStore.autoSkipIntroOutro" v-tv-focus />
        </div>
        <div class="set-row">
          <span class="set-text">过滤视频广告（ffzy/feifei/量子资源）</span>
          <n-switch v-model:value="playerStore.adStripEnabled" v-tv-focus />
        </div>
        <div class="set-hint">
          关闭时保留广告段，避免部分资源跨片段拼接时画面冻结；开启后过滤广告，个别剧集可能出现短暂卡顿。
        </div>
      </section>

      <section class="setting-section">
        <h3 class="section-title">跳过时长（秒）</h3>
        <div class="rate-row">
          <n-button
            v-for="sec in [60, 75, 80, 85, 90, 100, 120]"
            :key="sec"
            size="small"
            v-tv-focus
            :type="playerStore.skipHeadSeconds === sec ? 'primary' : 'default'"
            @click="playerStore.skipHeadSeconds = sec"
          >片头 {{ sec }}s</n-button>
        </div>
        <div class="rate-row">
          <n-button
            v-for="sec in [60, 90, 100, 110, 120, 150, 180]"
            :key="sec"
            size="small"
            v-tv-focus
            :type="playerStore.skipEndSeconds === sec ? 'primary' : 'default'"
            @click="playerStore.skipEndSeconds = sec"
          >片尾 {{ sec }}s</n-button>
        </div>
        <div class="set-hint">跳过时长为 0 时不跳过。播放器内可用 ←/→ 手动快退快进 10 秒。</div>
      </section>

      <section class="setting-section">
        <h3 class="section-title">默认播放速率</h3>
        <div class="rate-row">
          <n-button
            v-for="rate in [0.75, 1, 1.25, 1.5, 2]"
            :key="rate"
            size="small"
            v-tv-focus
            :type="playerStore.defaultPlaybackRate === rate ? 'primary' : 'default'"
            @click="playerStore.defaultPlaybackRate = rate"
          >{{ rate }}x</n-button>
        </div>
      </section>
    </div>

    <!-- ============ 外观主题 ============ -->
    <div v-else-if="activeSection === 'appearance'" class="settings-panel">
      <h2 class="panel-title font-display">外观主题</h2>

      <section class="setting-section">
        <h3 class="section-title">主题色</h3>
        <div class="swatch-row">
          <div
            v-for="opt in themeOptions"
            :key="opt.value"
            class="swatch"
            v-tv-focus
            :class="{ active: current === opt.value }"
            :style="{ background: opt.primary }"
            :title="opt.name"
            @click="setTheme(opt.value)"
          ></div>
        </div>
        <div class="set-hint">当前：{{ themeOptions.find(c => c.value === current)?.name }}</div>
      </section>

      <section class="setting-section">
        <h3 class="section-title">显示模式</h3>
        <div class="rate-row">
          <n-button
            v-for="opt in themeModeOptions"
            :key="opt.value"
            size="small"
            v-tv-focus
            :type="themeMode === opt.value ? 'primary' : 'default'"
            @click="setThemeMode(opt.value)"
          >{{ opt.name }}</n-button>
        </div>
        <div class="set-hint">「跟随系统」将根据设备的深浅色自动切换</div>
      </section>
    </div>

    <n-modal
      v-model:show="showClearMusicModal"
      preset="dialog"
      :title="clearMusicTitle"
      positive-text="清空"
      negative-text="取消"
      @positive-click="confirmClearMusic"
      @negative-click="showClearMusicModal = false"
    >
      <p class="clear-confirm">{{ clearMusicText }}</p>
    </n-modal>
  </div>
</template>

<style scoped>
.settings-page { padding: 24px 28px 32px; }

.page-toolbar {
  position: sticky;
  top: 0;
  z-index: 10;
  padding: 4px 0 14px;
  background: var(--bg-base);
}

.settings-panel {
  max-width: 760px;
  animation: fadeIn 0.25s;
}

.panel-title { font-size: 16px; font-weight: 700; margin: 0 0 14px; }

.setting-section {
  padding: 16px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  margin-bottom: 14px;
}
.section-title { font-size: 13px; font-weight: 600; margin: 0 0 12px; color: var(--text-secondary); }

.set-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 0;
}
.set-text { font-size: 13px; color: var(--text-primary); }

.set-hint {
  margin-top: 10px;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.6;
}

.rate-row { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 10px; }

.swatch-row { display: flex; flex-wrap: wrap; gap: 12px; }
.swatch {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  cursor: pointer;
  border: 2px solid transparent;
  transition: transform 0.15s, box-shadow 0.15s;
}
.swatch:hover, .swatch.tv-focused { transform: scale(1.15); }
.swatch.active {
  border-color: var(--text-primary);
  box-shadow: 0 0 0 3px var(--bg-surface), 0 0 12px var(--accent-glow);
}
.clear-confirm {
  margin: 0;
  color: var(--text-secondary);
  font-size: 13px;
}
</style>
