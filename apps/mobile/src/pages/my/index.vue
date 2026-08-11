<template>
  <view class="my-page">
    <view class="my-header" :style="{ paddingTop: `${statusBarHeight + 12}px` }">
    </view>

    <view class="section">
      <view class="section-bar">
        <text class="section-label">数据源</text>
        <view class="section-bar-actions">
          <view class="add-btn" @tap="goToSourceManager">
            <wd-icon name="setting" size="18px" :color="currentThemeColor.primary" />
            <text class="add-text">管理</text>
          </view>
          <view v-if="includeDefaultSources" class="add-btn" @tap="loadDefaults">
            <wd-icon name="download" size="18px" :color="currentThemeColor.primary" />
            <text class="add-text">默认</text>
          </view>
          <view class="add-btn" @tap="goToSourceEdit()">
            <wd-icon name="add" size="18px" :color="currentThemeColor.primary" />
            <text class="add-text">添加</text>
          </view>
        </view>
      </view>

      <view v-if="siteStore.sites.length" class="source-list">
        <view v-for="site in siteStore.sites" :key="site.id" class="source-row" @tap="switchSite(site.id)">
          <view class="source-indicator" :class="{ on: site.id === siteStore.currentSiteId }" />
          <view class="source-detail">
            <text class="source-name">{{ site.name }}</text>
            <text class="source-type">{{ site.type }}</text>
          </view>
          <view
            class="health-dot"
            :class="dotClassFor(site.id, healthStore.results)"
            @tap.stop="onDotTap(site)"
          />
          <!-- 箭头包一层 native view：wd-icon 是自定义组件，@tap.stop 只在 emit 树生效，
               不能阻止原生 tap 冒泡到外层 source-row 导致误触发 switchSite -->
          <view class="source-arrow" @tap.stop="goToSourceEdit(site)">
            <wd-icon name="arrow-right" size="16px" color="var(--zy-text-dim)" />
          </view>
        </view>
      </view>

      <view v-else class="source-empty">
        <text class="source-empty-text">{{ includeDefaultSources ? '暂无数据源' : '暂无数据源，请通过「聚合插件」导入' }}</text>
      </view>
    </view>

    <wd-action-sheet
      v-model="dotPopoverVisible"
      :title="dotPopoverContent ? `${dotPopoverContent.siteName} 健康状态` : '健康状态'"
    >
      <view v-if="dotPopoverContent" class="health-detail">
        <view v-if="dotPopoverContent.status === 'healthy'" class="health-row health-ok">
          <text class="health-status">健康</text>
          <text class="health-metric">延迟 {{ dotPopoverContent.latencyMs }}ms · {{ dotPopoverContent.categoryCount }} 分类</text>
        </view>
        <view v-else-if="dotPopoverContent.status === 'degraded'" class="health-row health-warn">
          <text class="health-status">部分能力异常</text>
          <view v-if="dotPopoverContent.capabilities" class="health-caps">
            <text class="cap-item" :class="dotPopoverContent.capabilities.list === 'fail' ? 'cap-fail' : 'cap-ok'">
              列表 {{ dotPopoverContent.capabilities.list === 'fail' ? '✗' : '✓' }}
            </text>
            <text class="cap-item" :class="dotPopoverContent.capabilities.search === 'fail' ? 'cap-fail' : 'cap-ok'">
              搜索 {{ dotPopoverContent.capabilities.search === 'fail' ? '✗' : '✓' }}
            </text>
          </view>
          <text v-if="dotPopoverContent.error" class="health-error">{{ dotPopoverContent.error }}</text>
        </view>
        <view v-else-if="dotPopoverContent.status === 'unhealthy'" class="health-row health-bad">
          <text class="health-status">检测失败</text>
          <text class="health-error">{{ dotPopoverContent.error }}</text>
        </view>
        <view class="health-time">
          检测于 {{ formatRelativeTime(dotPopoverContent.checkedAt) }}
        </view>
        <view class="health-actions" @tap="onRefreshFromPopover">
          <wd-button size="small" plain :loading="healthStore.isSiteChecking(dotPopoverSiteId)">
            重新检测
          </wd-button>
        </view>
      </view>
      <view v-else class="health-empty">
        <text>未检测</text>
      </view>
    </wd-action-sheet>

    <view class="section">
      <view class="section-bar">
        <text class="section-label">工具</text>
      </view>
      <view class="setting-row" @tap="goToWeather">
        <view class="setting-label-with-icon">
          <wd-icon name="cloud" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">天气预报</text>
        </view>
        <view class="setting-value">
          <text class="setting-val-dim">7 天 · 24 小时 · 生活指数</text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
    </view>

    <view v-if="isMusicEnabled || isNovelEnabled || isComicEnabled" class="section">
      <view class="section-bar">
        <text class="section-label">功能</text>
      </view>
      <view v-if="isNovelEnabled" class="setting-row" @tap="goToNovel">
        <view class="setting-label-with-icon">
          <wd-icon name="read" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">小说阅读</text>
        </view>
        <view class="setting-value">
          <text class="setting-val-dim">{{ novelBookCount ? `书架 ${novelBookCount} 本` : '发现 · 书架 · 历史' }}</text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
      <view v-if="isComicEnabled" class="setting-row" @tap="goToComic">
        <view class="setting-label-with-icon">
          <wd-icon name="photo" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">漫画阅读</text>
        </view>
        <view class="setting-value">
          <text class="setting-val-dim">{{ comicBookCount ? `书架 ${comicBookCount} 本` : '发现 · 书架 · 历史' }}</text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
      <view v-if="isMusicEnabled" class="setting-row" @tap="goToMusic">
        <view class="setting-label-with-icon">
          <wd-icon name="sound" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">音乐</text>
        </view>
        <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
      </view>
      <view v-if="isMusicEnabled" class="setting-row" @tap="goToMusicPlugin">
        <view class="setting-label-with-icon">
          <wd-icon name="folder" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">音乐插件</text>
        </view>
        <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
      </view>
    </view>

    <!-- #ifdef APP-PLUS -->
    <view class="section">
      <view class="section-bar">
        <text class="section-label">数据</text>
      </view>
      <view class="setting-row" @tap="goToCacheManager">
        <view class="setting-label-with-icon">
          <wd-icon name="folder" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">缓存管理</text>
        </view>
        <view class="setting-value">
          <text class="setting-val-dim">{{ videoCacheSize }}</text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
      <view class="setting-row">
        <text class="setting-label">仅 WiFi 下载</text>
        <wd-switch
          v-model="settingStore.wifiOnlyDownload"
          size="22px"
          :active-color="currentThemeColor.primary"
        />
      </view>
    </view>
    <!-- #endif -->

    <!-- #ifdef H5 -->
    <!-- 临时预览入口（仅 H5 + mock 开关开启），还原时删除本 section -->
    <view v-if="videoCacheMockEnabled" class="section">
      <view class="section-bar">
        <text class="section-label">数据</text>
      </view>
      <view class="setting-row" @tap="goToVideoCache">
        <view class="setting-label-with-icon">
          <wd-icon name="video" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">视频缓存</text>
        </view>
        <view class="setting-value">
          <text class="setting-val-dim">预览</text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
    </view>
   <!-- #endif -->

    <view class="section">
      <view class="section-bar">
        <text class="section-label">同步</text>
      </view>
      <view class="setting-row" @tap="goToWebDAVConfig">
        <view class="setting-label-with-icon">
          <wd-icon name="cloud" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">WebDAV 同步</text>
        </view>
        <view class="setting-value">
          <text class="setting-val-dim">{{ webdavStatusText }}</text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
      <view class="setting-row" @tap="goToAggregatePlugin">
        <view class="setting-label-with-icon">
          <wd-icon name="cloud-download" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">聚合插件</text>
        </view>
        <view class="setting-value">
          <text class="setting-val-dim">{{ aggregatePluginStatusText }}</text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
      <view class="setting-row" @tap="goToTMDBConfig">
        <view class="setting-label-with-icon">
          <wd-icon name="video1" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">TMDB 配置</text>
        </view>
        <view class="setting-value">
          <text class="setting-val-dim">{{ tmdbStatusText }}</text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
    </view>

        <view class="section">
      <view class="section-bar">
        <text class="section-label">AI</text>
      </view>
      <view class="setting-row" @tap="goToAIChat">
        <view class="setting-label-with-icon">
          <wd-icon name="info-circle" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">AI 对话</text>
        </view>
        <view class="setting-value">
          <text class="setting-val-dim">{{ aiStatusText }}</text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
      <view class="setting-row" @tap="goToAIConfig">
        <view class="setting-label-with-icon">
          <wd-icon name="setting" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">AI 配置</text>
        </view>
        <view class="setting-value">
          <text class="setting-val-dim">{{ aiModelText }}</text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
    </view>
<view class="section">
      <view class="section-bar">
        <text class="section-label">外观</text>
      </view>
      <view class="setting-row" @tap="openThemeColorPicker">
        <text class="setting-label">主题色</text>
        <view class="setting-value">
          <view class="color-dot" :style="{ backgroundColor: currentThemeColor.primary }" />
          <text class="setting-val-text">{{ currentThemeColor.name }}</text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>

      <view class="setting-row" @tap="openThemeModePicker">
        <text class="setting-label">深色模式</text>
        <view class="setting-value">
          <text class="setting-val-text">{{ themeModeName }}</text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
    </view>

    <view class="section">
      <view class="section-bar">
        <text class="section-label">播放</text>
      </view>
      <view class="setting-row">
        <text class="setting-label">默认倍速</text>
        <view class="setting-value">
          <wd-picker
            :columns="playbackRates"
            :model-value="playerStore.defaultPlaybackRate"
            label-key="label"
            value-key="value"
            @confirm="onRateChange"
          >
            <text class="setting-val-text">{{ rateLabel }}</text>
          </wd-picker>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
      <view class="setting-row">
        <text class="setting-label">自动下一集</text>
        <wd-switch v-model="playerStore.autoPlayNext" size="22px" :active-color="currentThemeColor.primary" />
      </view>
    </view>

    <view class="section">
      <view class="setting-row" @tap="onClearCache">
        <text class="setting-label">清除缓存</text>
        <view class="setting-value">
          <text class="setting-val-dim">{{ cacheSize }}</text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
    </view>

    <view class="section">
      <view class="setting-row">
        <text class="setting-label">版本</text>
        <text class="setting-val-dim">0.1.0</text>
      </view>
    </view>

    <!-- Theme Color Picker ActionSheet -->
    <wd-action-sheet
      v-model="showThemeColorSheet"
      title="选择主题色"
      :close-on-click-action="true"
      @cancel="closeThemeColorPicker"
    >
      <view class="theme-picker-list">
        <view
          v-for="option in themeColorOptions"
          :key="option.value"
          class="theme-picker-item"
          @tap="handleThemeColorSelect(option)"
        >
          <view class="theme-picker-left">
            <view class="theme-color-dot" :style="{ backgroundColor: option.primary }" />
            <text class="theme-color-name">{{ option.name }}</text>
          </view>
          <wd-icon v-if="currentThemeColor.value === option.value" name="check" :color="option.primary" size="20px" />
        </view>
      </view>
      <wd-gap :height="50" />
    </wd-action-sheet>

    <!-- Theme Mode Picker ActionSheet -->
    <wd-action-sheet
      v-model="showThemeModeSheet"
      title="选择深色模式"
      :close-on-click-action="true"
      @cancel="closeThemeModePicker"
    >
      <view class="theme-picker-list">
        <view
          v-for="option in themeModeOptions"
          :key="option.value"
          class="theme-picker-item"
          @tap="handleThemeModeSelect(option)"
        >
          <view class="theme-picker-left">
            <text class="theme-color-name">{{ option.name }}</text>
          </view>
          <wd-icon v-if="themeMode === option.value" name="check" :color="currentThemeColor.primary" size="20px" />
        </view>
      </view>
      <wd-gap :height="50" />
    </wd-action-sheet>

  </view>
</template>
<script setup lang="ts">
definePage({
  layout: 'tabbar',
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
});
import { useTheme } from '@/composables/useTheme';
// #ifdef H5
const videoCacheMockEnabled = import.meta.env.VITE_H5_MOCK_ENABLED === 'true';
// #endif
import { usePlayerStore } from '@zplayer/shared/video';
import { useSettingStore } from '@zplayer/shared/video';
import type { ThemeColorOption } from '@zplayer/shared/video';
import type { ThemeModeOption } from '@zplayer/shared/video';
import type { Site } from '@zplayer/shared/video';
import { useSiteStore } from '@zplayer/shared/video';
import { useNovelBookshelfStore } from '@zplayer/shared/novel';
import { useComicBookshelfStore } from '@zplayer/shared/comic';
import { useAiStore } from '@zplayer/shared/ai';
import { scheduleDataSync } from '@/utils/webdav';
import { clearCache, formatBytes, getCacheSize } from '@/utils/cache';

const siteStore = useSiteStore();
/** 构建期开关：false 时 App 为空壳，不内置默认源（资源由聚合插件导入） */
const includeDefaultSources = __INCLUDE_DEFAULT_SOURCES__;
const playerStore = usePlayerStore();
const settingStore = useSettingStore();
const novelBookshelfStore = useNovelBookshelfStore();
const novelBookCount = computed(() => novelBookshelfStore.bookCount);
const comicBookshelfStore = useComicBookshelfStore();
const comicBookCount = computed(() => comicBookshelfStore.bookCount);
const isMusicEnabled = !!(__MUSIC__);
const isNovelEnabled = !!(__NOVEL__);
const isComicEnabled = !!(__COMIC__);
const { statusBarHeight } = useStatusBar();
const {
  currentThemeColor,
  theme,
  themeMode,
  themeModeOptions,
  showThemeColorSheet,
  showThemeModeSheet,
  themeColorOptions,
  openThemeColorPicker,
  closeThemeColorPicker,
  selectThemeColor,
  openThemeModePicker,
  closeThemeModePicker,
  selectThemeMode,
} = useTheme();

function goToSourceEdit(site?: Site) {
  const params = site ? `?id=${site.id}` : '';
  uni.navigateTo({ url: `/pages-sub/source-edit/index${params}` });
}

/** 进入聚合源管理（4 类源 tab：视频/小说/漫画/音乐） */
function goToSourceManager() {
  uni.navigateTo({ url: '/pages-sub/source-manager/index' });
}

function loadDefaults() {
  if (!includeDefaultSources) {
    uni.showToast({ title: '内置源已关闭，请通过「聚合插件」导入资源', icon: 'none' });
    return;
  }
  const { added } = siteStore.loadDefaultSites();
  scheduleDataSync();
  uni.showToast({
    title: added > 0 ? `已导入 ${added} 个默认源` : '默认源已存在',
    icon: 'none',
  });
}

function goToNovel() {
  uni.navigateTo({ url: '/pages-sub/novel-home/index' });
}

function goToComic() {
  uni.navigateTo({ url: '/pages-sub/comic-home/index' });
}
function goToWeather() {
  uni.navigateTo({ url: '/pages-sub/weather/index' });
}

function goToMusic() {
  if (isMusicEnabled) uni.navigateTo({ url: '/pages-sub/music/index' });
}

function goToMusicPlugin() {
  if (isMusicEnabled) uni.navigateTo({ url: '/pages-sub/music-plugin/index' });
}

function goToWebDAVConfig() {
  uni.navigateTo({ url: '/pages-sub/webdav-config/index' });
}

const webdavStatusText = computed(() =>
  settingStore.webdavConfig.url ? '已配置' : '未配置',
);

const aggregatePluginStatusText = computed(() => {
  if (!settingStore.aggregatePlugin.enabled) return '未启用';
  return settingStore.aggregatePlugin.lastStats || '已启用';
});

function goToAggregatePlugin() {
  uni.navigateTo({ url: '/pages-sub/aggregate-plugin/index' });
}

function goToTMDBConfig() {
  uni.navigateTo({ url: '/pages-sub/tmdb-config/index' });
}

const tmdbStatusText = computed(() =>
  settingStore.tmdbApiKey ? '已配置' : '未配置',
);

const aiStore = useAiStore();
const aiStatusText = computed(() =>
  aiStore.isConfigured ? `${aiStore.model} 已配置` : '未配置',
);
const aiModelText = computed(() =>
  aiStore.preset ? aiStore.preset.name : aiStore.model || '未配置',
);

function goToAIChat() {
  uni.navigateTo({ url: '/pages-sub/ai-chat/index' });
}

function goToAIConfig() {
  uni.navigateTo({ url: '/pages-sub/ai-config/index' });
}

function switchSite(id: string) {
  siteStore.setCurrentSite(id);
  scheduleDataSync();
  uni.switchTab({ url: '/pages/index/index' });
}

const playbackRates = [
  { label: '0.5x', value: 0.5 },
  { label: '0.75x', value: 0.75 },
  { label: '1.0x', value: 1.0 },
  { label: '1.25x', value: 1.25 },
  { label: '1.5x', value: 1.5 },
  { label: '2.0x', value: 2.0 },
];

function onRateChange(e: any) {
  playerStore.defaultPlaybackRate = e.value;
}

const rateLabel = computed(
  () => playbackRates.find((r) => r.value === playerStore.defaultPlaybackRate)?.label || '1.0x',
);

function handleThemeColorSelect(option: ThemeColorOption) {
  selectThemeColor(option);
}

const themeModeName = computed(
  () => themeModeOptions.find((o) => o.value === themeMode.value)?.name || '跟随系统',
);

function handleThemeModeSelect(option: ThemeModeOption) {
  selectThemeMode(option.value);
}

// 缓存管理：显示临时缓存大小，一键清除（不影响站点/收藏/历史等用户数据）
const cacheSize = ref('计算中…');
async function refreshCacheSize() {
  cacheSize.value = formatBytes(await getCacheSize());
}
async function onClearCache() {
  const { confirm } = await uni.showModal({
    title: '清除缓存',
    content: '将清除临时缓存（排行榜解析、搜索历史等），不影响站点、收藏、历史等数据。',
    confirmText: '清除',
  });
  if (!confirm) return;
  await clearCache();
  await refreshCacheSize();
  uni.showToast({ title: '缓存已清除', icon: 'none' });
}
onMounted(refreshCacheSize);

// 视频缓存(仅 APP 端),动态 import 避免 H5 端构建时引用 plus.io
const videoCacheSize = ref('--')
function goToVideoCache() {
  uni.navigateTo({ url: '/pages-sub/my-video-cache/index' })
}

/** 缓存管理聚合页（4 tab：视频/音乐/小说/漫画，对齐 desktop） */
function goToCacheManager() {
  uni.navigateTo({ url: '/pages-sub/cache-manager/index' })
}
onMounted(async () => {
  // #ifdef APP-PLUS
  const { useVideoCacheStore } = await import('@/stores/video-cache')
  const { formatBytes } = await import('@/utils/cache')
  const store = useVideoCacheStore()
  videoCacheSize.value = formatBytes(store.totalBytes)
  // #endif
})

// 数据源健康色点 + 详情弹层
import { useSiteHealthStore } from '@/stores/site-health'
import { useSiteHealth } from '@/composables/useSiteHealth'
import { dotClassFor, formatRelativeTime } from '@/utils/site-health'

const healthStore = useSiteHealthStore()
const { checkOne } = useSiteHealth()

const dotPopoverVisible = ref(false)
const dotPopoverSiteId = ref('')

const dotPopoverContent = computed(() => {
  if (!dotPopoverSiteId.value) return null
  const r = healthStore.results[dotPopoverSiteId.value]
  if (!r) return null
  return {
    siteName: siteStore.sites.find(s => s.id === dotPopoverSiteId.value)?.name ?? '',
    status: r.status,
    latencyMs: r.latencyMs,
    categoryCount: r.categoryCount,
    error: r.error,
    capabilities: r.capabilities,
    checkedAt: r.checkedAt,
  }
})

function onDotTap(site: { id: string, enabled: boolean }) {
  if (!site.enabled) {
    uni.showToast({ title: '此源已禁用，无需检测', icon: 'none' })
    return
  }
  dotPopoverSiteId.value = site.id
  dotPopoverVisible.value = true
}

async function onRefreshFromPopover() {
  if (!dotPopoverSiteId.value) return
  await checkOne(dotPopoverSiteId.value)
}
</script>
<style lang="scss" scoped>
.my-page {
  min-height: 100vh;
  background: var(--zy-bg);
}

.my-header {
  padding: 12rpx 32rpx 20rpx;
}

.my-title {
  font-size: 44rpx;
  font-weight: 800;
  color: var(--zy-text);
}

.section {
  margin: 20rpx 32rpx;
  background: var(--zy-bg-card);
  border-radius: 16rpx;
  overflow: hidden;
  border: 1rpx solid var(--zy-border);
}

.section-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 28rpx 28rpx 12rpx;
}

.section-label {
  font-size: 22rpx;
  font-weight: 600;
  color: var(--zy-text-dim);
  letter-spacing: 2px;
  text-transform: uppercase;
}

.add-btn {
  display: flex;
  align-items: center;
  gap: 4rpx;
  padding: 8rpx 20rpx;
  background: rgba(var(--wot-color-theme-rgb, 232, 168, 56), 0.1);
  border-radius: 24rpx;
  border: 1rpx solid rgba(var(--wot-color-theme-rgb, 232, 168, 56), 0.2);
}

.add-text {
  font-size: 24rpx;
  color: var(--zy-accent);
}

.section-bar-actions {
  display: flex;
  align-items: center;
  gap: 12rpx;
}

.source-list {
  padding: 0 28rpx 12rpx;
}

.source-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 20rpx 0;
  border-bottom: 1rpx solid var(--zy-border);

  &:last-child {
    border-bottom: none;
  }
}

.source-indicator {
  width: 12rpx;
  height: 12rpx;
  border-radius: 50%;
  background: var(--zy-text-dim);

  &.on {
    background: var(--zy-accent);
    box-shadow: 0 0 12rpx rgba(var(--wot-color-theme-rgb, 232, 168, 56), 0.4);
  }
}

.source-detail {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4rpx;
}

/* 右侧箭头点击区 —— 独立 native view 包 wd-icon 才能可靠 stopPropagation */
.source-arrow {
  padding: 8rpx 12rpx;
  margin: -8rpx -12rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.source-name {
  font-size: 28rpx;
  color: var(--zy-text);
}

.source-type {
  font-size: 22rpx;
  color: var(--zy-text-secondary);
  font-family: 'SF Mono', 'Menlo', monospace;
}

.source-empty {
  padding: 24rpx 28rpx;
}

.source-empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

.setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 24rpx 28rpx;
  border-bottom: 1rpx solid var(--zy-border);

  &:last-child {
    border-bottom: none;
  }
}

.setting-label {
  font-size: 28rpx;
  color: var(--zy-text);
}

.setting-label-icon {
  display: flex;
  align-items: center;
  gap: 12rpx;
}

.setting-value {
  display: flex;
  align-items: center;
  gap: 8rpx;
}

.setting-val-text {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
}

.setting-label-with-icon {
  display: flex;
  align-items: center;
  gap: 16rpx;
}

.setting-val-dim {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

.color-dot {
  width: 24rpx;
  height: 24rpx;
  border-radius: 50%;
  border: 1rpx solid var(--zy-border);
}

/* Theme Picker */
.theme-picker-list {
  padding: 0 32rpx;
}

.theme-picker-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 28rpx 0;
  border-bottom: 1rpx solid var(--zy-border);

  &:last-child {
    border-bottom: none;
  }
}

.theme-picker-left {
  display: flex;
  align-items: center;
  gap: 24rpx;
}

.theme-color-dot {
  width: 40rpx;
  height: 40rpx;
  border-radius: 50%;
  border: 2rpx solid var(--zy-border);
}

.theme-color-name {
  font-size: 28rpx;
  color: var(--zy-text);
}

.health-dot {
  width: 16rpx;
  height: 16rpx;
  border-radius: 50%;
  margin-right: 16rpx;
  flex-shrink: 0;
  transition: background-color 0.2s;
}
.dot-healthy { background: #4caf50; }
.dot-degraded { background: #ffa726; }
.dot-unhealthy { background: #f44336; }
.dot-unknown { background: var(--zy-text-dim); }

.health-detail {
  padding: 24rpx 32rpx 32rpx;
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}
.health-row {
  display: flex;
  flex-direction: column;
  gap: 8rpx;
}
.health-status { font-size: 32rpx; font-weight: 600; }
.health-ok .health-status { color: #4caf50; }
.health-warn .health-status { color: #ffa726; }
.health-bad .health-status { color: #f44336; }
.health-caps { display: flex; gap: 24rpx; }
.cap-item { font-size: 26rpx; }
.cap-ok { color: #4caf50; }
.cap-fail { color: #f44336; }
.health-metric { font-size: 26rpx; color: var(--zy-text-secondary); }
.health-error { font-size: 26rpx; color: var(--zy-text-secondary); word-break: break-all; }
.health-time { font-size: 22rpx; color: var(--zy-text-dim); }
.health-actions {
  margin-top: 8rpx;
  display: flex;
  justify-content: center;
}
.health-empty {
  padding: 60rpx 32rpx;
  text-align: center;
  color: var(--zy-text-dim);
  font-size: 26rpx;
}
</style>
