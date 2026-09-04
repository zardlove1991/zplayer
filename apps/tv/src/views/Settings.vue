<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { NButton, NModal } from 'naive-ui'
import { useSettingStore } from '@zplayer/shared/video'
import {
  useMusicFavoriteStore,
  useMusicHistoryStore,
  useMusicSearchHistoryStore,
  useMusicStore,
} from '@zplayer/shared/music'
import { isWebDAVConfigured } from '@zplayer/shared/core'
import { useRoute } from 'vue-router'
import { useThemeColor } from '@zplayer/app-core/composables/useThemeColor'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import TvTabs from '@zplayer/app-core/components/TabBar.vue'
import DesktopPairingPanel from '../components/DesktopPairingPanel.vue'
import { loadAggregatePluginFromWebDAV } from '../utils/aggregate-plugin'
import { markPairingPullFail, markPairingPullOk, usePairingHealth } from '../composables/usePairingHealth'

// TV 精简版设置页。TV 定位为桌面端的纯跟随端：主题/播放/音乐音质等偏好由
// 「初始配对 + WebDAV 跟随文件」从桌面端实时同步（useFollowedConfig），本页
// 只保留两块 —— ① 初始配对（唯一引导入口）② 本机偏好（音量/数据清理这类
// 和客厅硬件绑定的 TV 本地状态）。源管理/播放设置/外观等编辑入口全部移除。
defineOptions({ name: 'Settings' })

useThemeColor()

const route = useRoute()
const settingStore = useSettingStore()
const musicStore = useMusicStore()
const musicFavoriteStore = useMusicFavoriteStore()
const musicHistoryStore = useMusicHistoryStore()
const musicSearchHistoryStore = useMusicSearchHistoryStore()

const SECTIONS = ['setup', 'local'] as const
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
  { key: 'local', label: '本机偏好' },
])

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

// === 数据链路三态：未配对 / 正常 / 配对已失效（凭据被拒）/ 拉取失败 ===
const pairingHealth = usePairingHealth()

type LinkState = 'unpaired' | 'disabled' | 'pending' | 'ok' | 'stale' | 'error'
const linkState = computed<LinkState>(() => {
  if (!webdavConfigured.value) return 'unpaired'
  if (!settingStore.aggregatePlugin.enabled) return 'disabled'
  if (pairingHealth.health === 'unpaired') return 'pending'
  return pairingHealth.health
})

const linkMeta = computed(() => {
  const map: Record<LinkState, { tone: 'muted' | 'ok' | 'warn' | 'bad', label: string, desc: string }> = {
    unpaired: { tone: 'muted', label: '等待配对', desc: '在上方面板完成桌面端配对后自动导入' },
    disabled: { tone: 'muted', label: '正常', desc: '聚合插件已禁用，源数据不走跟随链路' },
    pending: { tone: 'muted', label: '已配对 · 等待首次拉取', desc: '' },
    ok: {
      tone: 'ok',
      label: '正常',
      desc: pairingHealth.lastOkAt ? `上次拉取成功：${new Date(pairingHealth.lastOkAt).toLocaleTimeString()}` : '',
    },
    stale: {
      tone: 'bad',
      label: '配对已失效',
      desc: `${pairingHealth.message || 'WebDAV 凭据被拒'}——桌面端改过密码或换号后，需在下方重新配对`,
    },
    error: { tone: 'warn', label: '拉取失败', desc: `${pairingHealth.message || '网络异常'}，稍后回前台会自动重试` },
  }
  return map[linkState.value]
})

const pairingAnchor = ref<HTMLElement | null>(null)
function goRepairPairing() {
  pairingAnchor.value?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  window.dispatchEvent(new CustomEvent('zplayer-tv:rescan'))
}

const retryingLink = ref(false)
async function retryDataLink() {
  if (retryingLink.value) return
  retryingLink.value = true
  try {
    await loadAggregatePluginFromWebDAV()
    markPairingPullOk()
  }
  catch (error) {
    markPairingPullFail(error)
  }
  finally {
    retryingLink.value = false
  }
}
</script>

<template>
  <div class="settings-page">
    <PageHeader kicker="系统" title="设置" description="配对桌面端后，播放与外观偏好自动跟随；本页只管配对与本机状态" />

    <div class="page-toolbar">
      <TvTabs :tabs="sectionTabs" v-model="activeSection" />
    </div>

    <!-- ============ 初始配对 ============ -->
    <div v-if="activeSection === 'setup'" class="settings-panel">
      <h2 class="panel-title font-display">初始配对</h2>
      <div ref="pairingAnchor">
        <DesktopPairingPanel />
      </div>

      <section class="setting-section">
        <h3 class="section-title">当前数据链路</h3>
        <div class="link-status">
          <span class="link-dot" :class="`link-dot--${linkMeta.tone}`"></span>
          <div class="link-copy">
            <span class="link-label" :class="{ 'link-label--bad': linkMeta.tone === 'bad', 'link-label--warn': linkMeta.tone === 'warn' }">{{ linkMeta.label }}</span>
            <span v-if="linkMeta.desc" class="link-desc">{{ linkMeta.desc }}</span>
          </div>
          <n-button v-if="linkState === 'stale'" size="small" type="error" v-tv-focus @click="goRepairPairing">重新配对</n-button>
          <n-button v-else-if="linkState === 'error'" size="small" v-tv-focus :loading="retryingLink" @click="retryDataLink">重试</n-button>
        </div>
        <div class="set-row">
          <span class="set-text">WebDAV</span>
          <span class="set-val">{{ webdavTarget }}</span>
        </div>
        <div class="set-row">
          <span class="set-text">聚合插件</span>
          <span class="set-val">{{ aggregateStatus }}</span>
        </div>
        <div class="set-hint">
          主题、播放行为、音乐偏好由桌面端发布、TV 自动跟随；本机不重复提供这些设置。
        </div>
      </section>
    </div>

    <!-- ============ 本机偏好 ============ -->
    <div v-else-if="activeSection === 'local'" class="settings-panel">
      <h2 class="panel-title font-display">本机偏好</h2>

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
        <div class="set-hint">当前 {{ Math.round(musicStore.volume * 100) }}%，下次启动继续使用。音量是本机状态，不跟随桌面端。</div>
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

/* === 数据链路状态行 === */
.link-status {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  margin-bottom: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
}
.link-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex-shrink: 0;
}
.link-dot--muted { background: var(--text-muted); }
.link-dot--ok { background: var(--accent); box-shadow: 0 0 0 3px var(--accent-bg); }
.link-dot--warn { background: #f59e0b; box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.18); }
.link-dot--bad { background: var(--danger, #ef4444); box-shadow: 0 0 0 3px color-mix(in oklab, var(--danger, #ef4444) 18%, transparent); }
.link-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.link-label { font-size: 13px; font-weight: 600; color: var(--text-primary); }
.link-label--bad { color: var(--danger, #ef4444); }
.link-label--warn { color: #f59e0b; }
.link-desc {
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.5;
}

.clear-confirm {
  margin: 0;
  color: var(--text-secondary);
  font-size: 13px;
}
</style>
