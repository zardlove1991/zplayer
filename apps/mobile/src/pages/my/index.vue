<script setup lang="ts">
import type { ThemeColorOption, ThemeModeOption  } from '@zplayer/shared/video';

import { useAudioSubscriptionStore } from '@zplayer/shared/audio';
import { useComicBookshelfStore } from '@zplayer/shared/comic';
import { useNovelBookshelfStore } from '@zplayer/shared/novel';
import { usePlayerStore } from '@zplayer/shared/video';
import { useSettingStore } from '@zplayer/shared/video';
import { useTheme } from '@/composables/useTheme';
import { clearCache, formatBytes, getCacheSize } from '@/utils/cache';
import { importConfigFromQR } from '@/utils/config-import';
definePage({
  layout: 'tabbar',
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
});
// #ifdef H5
const videoCacheMockEnabled = import.meta.env.VITE_H5_MOCK_ENABLED === 'true';
// #endif

const playerStore = usePlayerStore();
const settingStore = useSettingStore();
const novelBookshelfStore = useNovelBookshelfStore();
const novelBookCount = computed(() => novelBookshelfStore.bookCount);
const comicBookshelfStore = useComicBookshelfStore();
const comicBookCount = computed(() => comicBookshelfStore.bookCount);
const isMusicEnabled = !!(__MUSIC__);
const isNovelEnabled = !!(__NOVEL__);
const isComicEnabled = !!(__COMIC__);
const isAudioEnabled = !!(__AUDIO__);
const audioSubStore = useAudioSubscriptionStore();
const audioSubCount = computed(() => audioSubStore.subscribedCount);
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

/** 进入聚合源管理（4 类源 tab：视频/小说/漫画/音乐） */
function goToSourceManager() {
  uni.navigateTo({ url: '/pages-sub/source-manager/index' });
}

function goToNovel() {
  uni.navigateTo({ url: '/pages-sub/novel-home/index' });
}

function goToComic() {
  uni.navigateTo({ url: '/pages-sub/comic-home/index' });
}
function goToMusic() {
  if (isMusicEnabled) uni.navigateTo({ url: '/pages-sub/music/index' });
}
function goToAudio() {
  if (isAudioEnabled) uni.navigateTo({ url: '/pages-sub/audio/index' });
}

// 配置二维码导入：APP 原生扫码；H5 打开粘贴弹层兜底。
const configImportVisible = ref(false)
const configImportText = ref('')

async function doImportConfig(raw: string) {
  try {
    const summary = await importConfigFromQR(raw)
    uni.showToast({ title: summary, icon: 'none' })
    return true
  }
  catch (e: any) {
    console.error('[config-import] 解码/导入失败:', e)
    uni.showToast({ title: e?.message || '配置导入失败', icon: 'none' })
    return false
  }
}

async function scanConfigImport() {
  // #ifdef APP-PLUS
  try {
    await ensureCameraPermission()
    const res = await uni.scanCode({ scanType: ['qrCode'] })
    if (res.result) await doImportConfig(res.result)
    else console.warn('[config-import] scanCode 成功但 result 为空')
  }
  catch (e: any) {
    // uni runtime 的 scanCode 失败是裸字符串 reject（'cancel' 或 message），需要兜住 string
    const errMsg = e?.message || e?.errMsg || (typeof e === 'string' ? e : '')
    console.error('[config-import] scanCode/权限 reject:', e, '| errMsg:', errMsg)
    if (errMsg.includes('cancel')) return
    if (errMsg.includes('相机') || errMsg.includes('权限')) {
      uni.showToast({ title: errMsg, icon: 'none' })
    }
    else {
      uni.showToast({ title: '扫码失败，请重试', icon: 'none' })
    }
  }
  // #endif
  // #ifdef H5
  configImportText.value = ''
  configImportVisible.value = true
  // #endif
}

// #ifdef APP-PLUS
/** Android 6+ 运行时相机权限：先申请再唤起扫码页，拒绝时给出明确引导。 */
function ensureCameraPermission(): Promise<void> {
  return new Promise((resolve, reject) => {
    // plus.android 仅 Android 存在；iOS 由 uni.scanCode 内部处理权限。
    if (!plus.android) {
      resolve()
      return
    }
    plus.android.requestPermissions(
      ['android.permission.CAMERA'],
      (result: any) => {
        if (result.granted && result.granted.length > 0) {
          resolve()
        }
        else {
          reject(new Error('相机权限被拒绝，请在系统设置中允许 ZPlayer 使用相机'))
        }
      },
      (err: any) => {
        console.error('[config-import] requestPermissions error:', err)
        reject(new Error(err?.message || '无法申请相机权限'))
      },
    )
  })
}
// #endif

async function submitConfigImport() {
  const raw = configImportText.value.trim()
  if (!raw) return
  if (await doImportConfig(raw)) configImportVisible.value = false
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
  const { useVideoCacheStore } = await import('@zplayer/shared/video-cache')
  const { formatBytes } = await import('@/utils/cache')
  const store = useVideoCacheStore()
  videoCacheSize.value = formatBytes(store.totalBytes)
  // #endif
})
</script>
<template>
  <view class="my-page">
    <view class="my-header" :style="{ paddingTop: `${statusBarHeight + 12}px` }" />

    <view class="section">
      <view class="section-bar">
        <text class="section-label">
          功能
        </text>
      </view>
      <view class="setting-row" @tap="goToSourceManager">
        <view class="setting-label-with-icon">
          <wd-icon name="setting" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">
            源管理
          </text>
        </view>
        <view class="setting-value">
          <text class="setting-val-dim">
            视频 · 小说 · 漫画 · 音乐
          </text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
      <view v-if="isNovelEnabled" class="setting-row" @tap="goToNovel">
        <view class="setting-label-with-icon">
          <wd-icon name="read" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">
            小说阅读
          </text>
        </view>
        <view class="setting-value">
          <text class="setting-val-dim">
            {{ novelBookCount ? `书架 ${novelBookCount} 本` : '发现 · 书架 · 历史' }}
          </text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
      <view v-if="isComicEnabled" class="setting-row" @tap="goToComic">
        <view class="setting-label-with-icon">
          <wd-icon name="photo" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">
            漫画阅读
          </text>
        </view>
        <view class="setting-value">
          <text class="setting-val-dim">
            {{ comicBookCount ? `书架 ${comicBookCount} 本` : '发现 · 书架 · 历史' }}
          </text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
      <view v-if="isMusicEnabled" class="setting-row" @tap="goToMusic">
        <view class="setting-label-with-icon">
          <text class="music-note-glyph">
            ♪
          </text>
          <text class="setting-label">
            音乐
          </text>
        </view>
        <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
      </view>
      <view v-if="isAudioEnabled" class="setting-row" @tap="goToAudio">
        <view class="setting-label-with-icon">
          <wd-icon name="books" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">
            节目库
          </text>
        </view>
        <view class="setting-value">
          <text class="setting-val-dim">
            {{ audioSubCount ? `订阅 ${audioSubCount} 档` : '听书 · 播客' }}
          </text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
    </view>

    <view class="section">
      <view class="section-bar">
        <text class="section-label">
          配置导入
        </text>
      </view>
      <view class="setting-row" @tap="scanConfigImport">
        <view class="setting-label-with-icon">
          <wd-icon name="scan" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">
            配置导入
          </text>
        </view>
        <view class="setting-value">
          <text class="setting-val-dim">
            WebDAV · 聚合插件 · TMDB · AI
          </text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
    </view>

    <!-- #ifdef APP-PLUS -->
    <view class="section">
      <view class="section-bar">
        <text class="section-label">
          数据
        </text>
      </view>
      <view class="setting-row" @tap="goToCacheManager">
        <view class="setting-label-with-icon">
          <wd-icon name="folder" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">
            缓存管理
          </text>
        </view>
        <view class="setting-value">
          <text class="setting-val-dim">
            {{ videoCacheSize }}
          </text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
      <view class="setting-row">
        <text class="setting-label">
          仅 WiFi 下载
        </text>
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
        <text class="section-label">
          数据
        </text>
      </view>
      <view class="setting-row" @tap="goToVideoCache">
        <view class="setting-label-with-icon">
          <wd-icon name="video" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">
            视频缓存
          </text>
        </view>
        <view class="setting-value">
          <text class="setting-val-dim">
            预览
          </text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
    </view>
    <!-- #endif -->

    <view class="section">
      <view class="section-bar">
        <text class="section-label">
          外观
        </text>
      </view>
      <view class="setting-row" @tap="openThemeColorPicker">
        <text class="setting-label">
          主题色
        </text>
        <view class="setting-value">
          <view class="color-dot" :style="{ backgroundColor: currentThemeColor.primary }" />
          <text class="setting-val-text">
            {{ currentThemeColor.name }}
          </text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>

      <view class="setting-row" @tap="openThemeModePicker">
        <text class="setting-label">
          深色模式
        </text>
        <view class="setting-value">
          <text class="setting-val-text">
            {{ themeModeName }}
          </text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
    </view>

    <view class="section">
      <view class="section-bar">
        <text class="section-label">
          播放
        </text>
      </view>
      <view class="setting-row">
        <text class="setting-label">
          默认倍速
        </text>
        <view class="setting-value">
          <wd-picker
            :columns="playbackRates"
            :model-value="playerStore.defaultPlaybackRate"
            label-key="label"
            value-key="value"
            @confirm="onRateChange"
          >
            <text class="setting-val-text">
              {{ rateLabel }}
            </text>
          </wd-picker>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
      <view class="setting-row">
        <text class="setting-label">
          自动下一集
        </text>
        <wd-switch v-model="playerStore.autoPlayNext" size="22px" :active-color="currentThemeColor.primary" />
      </view>
      <view class="setting-row">
        <text class="setting-label">
          过滤视频广告（ffzy/feifei/量子资源）
        </text>
        <wd-switch v-model="playerStore.adStripEnabled" size="22px" :active-color="currentThemeColor.primary" />
      </view>
      <view class="setting-row" style="align-items: flex-start;">
        <text class="setting-val-dim" style="font-size: 12px; line-height: 1.4;">
          关闭时不过滤注入广告段, 避免 ffzy 资源 strip 后 hls.js 跨边界偶发画面冻结。开启后去掉广告但部分剧集可能短暂卡顿。WebDAV 跨端同步。
        </text>
      </view>
    </view>

    <view class="section">
      <view class="setting-row" @tap="onClearCache">
        <text class="setting-label">
          清除缓存
        </text>
        <view class="setting-value">
          <text class="setting-val-dim">
            {{ cacheSize }}
          </text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
    </view>

    <view class="section">
      <view class="setting-row">
        <text class="setting-label">
          版本
        </text>
        <text class="setting-val-dim">
          0.1.0
        </text>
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
            <text class="theme-color-name">
              {{ option.name }}
            </text>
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
            <text class="theme-color-name">
              {{ option.name }}
            </text>
          </view>
          <wd-icon v-if="themeMode === option.value" name="check" :color="currentThemeColor.primary" size="20px" />
        </view>
      </view>
      <wd-gap :height="50" />
    </wd-action-sheet>

    <!-- #ifdef H5 -->
    <view v-if="configImportVisible" class="config-import-mask" @tap.self="configImportVisible = false">
      <view class="config-import-dialog">
        <text class="config-import-title">
          粘贴配置内容
        </text>
        <textarea
          v-model="configImportText"
          class="config-import-textarea"
          placeholder="粘贴桌面端「配置二维码」复制的内容"
          :maxlength="4096"
        />
        <view class="config-import-actions">
          <wd-button size="small" plain @tap="configImportVisible = false">
            取消
          </wd-button>
          <wd-button size="small" type="primary" :disabled="!configImportText.trim()" @tap="submitConfigImport">
            导入
          </wd-button>
        </view>
      </view>
    </view>
    <!-- #endif -->
  </view>
</template>
<style lang="scss" scoped>
.my-page {
  min-height: 100vh;
  // 底部固定 wd-tabbar(fixed 不占文档流)的占位:100rpx(≈50px 主体) + 底部安全区,
  // 否则页面最底部入口被 tabbar 永久遮挡(2026-09 审计 P0 同款)
  padding-bottom: calc(100rpx + env(safe-area-inset-bottom));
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

  .music-note-glyph {
    /* wot 图标库没有音符，音乐入口用系统 ♪ 字形（对齐其他入口 wd-icon 20px 的观感） */
    font-size: 20px;
    line-height: 1;
    color: var(--zy-accent);
  }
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

/* 配置导入（H5 粘贴兜底弹层） */
.config-import-mask {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 48rpx;
  background: rgba(0, 0, 0, 0.5);
}
.config-import-dialog {
  width: 100%;
  max-width: 640rpx;
  display: flex;
  flex-direction: column;
  gap: 24rpx;
  padding: 32rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 16rpx;
}
.config-import-title {
  font-size: 32rpx;
  font-weight: 700;
  color: var(--zy-text);
}
.config-import-textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 200rpx;
  padding: 16rpx;
  font-size: 24rpx;
  line-height: 1.5;
  color: var(--zy-text);
  background: var(--zy-bg);
  border: 1rpx solid var(--zy-border);
  border-radius: 12rpx;
}
.config-import-actions {
  display: flex;
  justify-content: flex-end;
  gap: 16rpx;
}
</style>
