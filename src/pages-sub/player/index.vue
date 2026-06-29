<template>
  <view class="player-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <!-- Video Area：用 padding-top 56.25% 实现 16:9 aspect-ratio，比 aspect-ratio 在 flex 容器上更稳 -->
    <view class="player-area">
      <view class="video-wrap">
        <!-- #ifdef H5 -->
        <yb-video
          v-if="playUrl"
          ref="videoRef"
          :src="playUrl"
          :title="filmName"
          :type="videoType"
          :initial-time="seekTime"
          height="inherit"
          render-type="web"
          autoplay
          :muted="hlsMuted"
          header
          controls
          :playback-rate="playerStore.defaultPlaybackRate"
          :poster="filmPic"
          @loadedmetadata="handleLoaded"
          @timeupdate="handleTimeUpdate"
          @ended="handleEnded"
        />
        <!-- #endif -->
        <!-- #ifdef APP-VUE -->
        <yb-video
          v-if="playUrl"
          ref="videoRef"
          :src="playUrl"
          :title="filmName"
          :type="videoType"
          :initial-time="seekTime"
          height="inherit"
          render-type="renderjs"
          autoplay
          :muted="hlsMuted"
          header
          controls
          :playback-rate="playerStore.defaultPlaybackRate"
          :poster="filmPic"
          @loadedmetadata="handleLoaded"
          @timeupdate="handleTimeUpdate"
          @ended="handleEnded"
        />
        <!-- #endif -->

        <view v-if="loading" class="loading-mask">
          <view class="loading-spinner" />
          <text class="loading-text">加载中...</text>
        </view>

        <view class="back-btn" @tap="goBack">
          <wd-icon name="arrow-left" size="20px" color="var(--zy-text)" />
        </view>
        <!-- #ifdef APP-PLUS -->
        <view class="cast-btn" :class="{ 'is-casting': isCasting }" @tap="dlna.openPanel()">
          <wd-icon name="share" size="20px" :color="isCasting ? '#fff' : 'var(--zy-text)'" />
        </view>
        <!-- #endif -->
      </view>
    </view>

    <!-- Info Panel -->
    <view class="info-panel">
      <view class="info-card">
        <image v-if="filmPic" class="info-poster" :src="proxyResourceUrl(filmPic)" mode="aspectFill" />
        <view class="info-body">
          <text class="info-title">{{ filmName }}</text>
          <text class="info-ep">{{ getEpisodeName(currentIndex) }}</text>
          <text v-if="currentSource === 'cache'" class="info-source">本地缓存</text>
        </view>
        <!-- #ifdef APP-PLUS -->
        <view class="cache-btn" @tap="onCacheCurrent">
          <wd-icon :name="cacheCurrentIcon" size="20px" :color="cacheCurrentColor" />
          <text class="cache-btn-label">{{ cacheCurrentLabel }}</text>
        </view>
        <!-- #endif -->
      </view>

      <!-- 缓存进度条：仅当前剧集在 downloading 时显示 -->
      <view v-if="cacheProgress" class="cache-progress">
        <view class="cache-progress-header">
          <text class="cache-progress-label">下载中</text>
          <text class="cache-progress-stats">
            {{ cacheProgress.done }}/{{ cacheProgress.total }} · {{ cacheProgress.percent }}% · {{ formatBytes(cacheProgress.bytes) }}
          </text>
          <view class="cache-progress-cancel" @tap="onCacheCancel">
            <wd-icon name="close" size="14px" color="var(--zy-text-dim)" />
          </view>
        </view>
        <view class="cache-progress-bar">
          <view class="cache-progress-fill" :style="{ width: `${cacheProgress.percent}%` }" />
        </view>
      </view>

      <!-- Quick Nav -->
      <view class="quick-nav">
        <view class="nav-item prev" :class="{ disabled: currentIndex === 0 }" @tap="prevEpisode">
          <wd-icon name="arrow-left" size="16px" color="var(--zy-text-secondary)" />
          <text class="nav-label">上一集</text>
        </view>
        <view class="nav-item center" @tap="toggleEpisodes">
          <text class="nav-label-main">{{ showEpisodes ? '收起' : '选集' }}</text>
          <text class="nav-count">{{ currentIndex + 1 }}/{{ playUrls.length }}</text>
        </view>
        <view class="nav-item next" :class="{ disabled: currentIndex >= playUrls.length - 1 }" @tap="nextEpisode">
          <text class="nav-label">下一集</text>
          <wd-icon name="arrow-right" size="16px" color="var(--zy-text-secondary)" />
        </view>
      </view>

      <!-- Episode List -->
      <scroll-view v-if="showEpisodes" scroll-y class="ep-list">
        <view class="ep-grid">
          <view
            v-for="(_, i) in playUrls"
            :key="i"
            class="ep"
            :class="{ active: i === currentIndex }"
            @tap="switchEpisode(i)"
          >
            <text class="ep-name">{{ getEpisodeName(i) }}</text>
          </view>
        </view>
      </scroll-view>
    </view>
  </view>
</template>
<script setup lang="ts">
definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
});
import { createAdapter } from '@/adapters/factory';
import { useHistoryStore } from '@/stores/history';
import { usePlayerStore } from '@/stores/player';
import { useSiteStore } from '@/stores/site';
import { proxyResourceUrl } from '@/api/http';
import YbVideo from '@/uni_modules/yingbing-video/components/yb-video/yb-video.vue';
import { useVideoCache } from '@/composables/useVideoCache';
import { useVideoCacheStore } from '@/stores/video-cache';
import { useCachedVideoPlayer } from '@/composables/useCachedVideoPlayer';
import { deriveEpisodeKey } from '@/utils/cache-video';
import { formatBytes } from '@/utils/cache';
import { useDlna, type CastMedia, type CastEpisodeItem } from '@/composables/useDlna';

const siteStore = useSiteStore();
const historyStore = useHistoryStore();
const playerStore = usePlayerStore();
const cache = useVideoCache();
const cacheStore = useVideoCacheStore();
const cachedPlayer = useCachedVideoPlayer();
const currentSource = ref<'cache' | 'online'>('online');

const filmId = ref('');
const filmName = ref('');
const filmPic = ref('');
const playFlag = ref('');
const playUrls = ref<string[]>([]);
const playUrlNames = ref<string[]>([]);
const currentIndex = ref(0);
const playUrl = ref('');
const videoType = ref('auto');
const seekTime = ref(0);
const hasResumed = ref(false);
const loading = ref(true);
const showEpisodes = ref(false);
const videoRef = ref<any>(null);
const videoReady = ref(false);
const hlsMuted = ref(false);
// 状态栏高度：custom 导航栏模式下需要手动给 .player-page 顶部留出 status bar 空间
const { statusBarHeight } = useStatusBar();
let lastSaveTime = 0;

const dlna = useDlna({
  getMedia: buildCastMedia,
  getEpisodes: getCastEpisodes,
  getCurrentIndex: () => currentIndex.value,
  onEpisodeChange: handleEpisodeChange,
  onCastingChange: handleCastingChange,
});
const isCasting = dlna.casting;

async function detectVideoType(url: string): Promise<string> {
  if (url.includes('.m3u8')) return 'hls';
  if (url.includes('.flv')) return 'flv';
  if (/\.(?:mp4|webm|mkv|ogg)/.test(url)) return 'video';

  // Probe content type to avoid yingbing-video auto-detection noise
  // (auto-detection creates temp FLV player that produces audio artifacts)
  try {
    const proxyUrl = `/__proxy/${encodeURIComponent(url)}`;
    const resp = await fetch(proxyUrl, { method: 'HEAD' });
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('mpegurl') || ct.includes('m3u8')) return 'hls';
    if (ct.includes('flv')) return 'flv';
    if (ct.includes('video/') || ct.includes('octet-stream')) return 'video';
  } catch {}

  return 'video';
}

function getEpisodeName(index: number): string {
  if (playUrlNames.value[index]) return playUrlNames.value[index];
  const raw = playUrls.value[index] || '';
  const parts = raw.split('$');
  return parts.length > 1 ? parts[0] : `第${index + 1}集`;
}

onLoad((options: any) => {
  filmId.value = options.id || '';
  filmName.value = decodeURIComponent(options.name || '');
  filmPic.value = decodeURIComponent(options.pic || '');
  playFlag.value = decodeURIComponent(options.flag || '');
  currentIndex.value = Number(options.index || 0);
  try {
    const raw = JSON.parse(decodeURIComponent(options.urls || '[]'));
    playUrls.value = raw;
    playUrlNames.value = raw.map((u: string) => {
      const parts = u.split('$');
      return parts.length > 1 ? parts[0] : '';
    });
  } catch {
    playUrls.value = [];
  }

  if (playUrls.value.length) {
    const saved = historyStore.getProgress(filmId.value, siteStore.currentSiteId, playFlag.value, currentIndex.value);
    resolveAndPlay(currentIndex.value, saved > 5 ? saved : 0);
  }
});

onUnmounted(() => {
  saveProgress();
});

async function resolveAndPlay(index: number, seek: number = 0) {
  loading.value = true;
  seekTime.value = seek;
  hasResumed.value = false;
  hlsMuted.value = false;

  const rawUrl = playUrls.value[index];
  if (!rawUrl) return;

  const urlPart = rawUrl.includes('$') ? rawUrl.split('$').pop()! : rawUrl;

  if (/\.(?:m3u8|mp4|flv|mkv|webm)/.test(urlPart)) {
    videoType.value = await detectVideoType(urlPart);
    // 补丁 #2:接入本地缓存 — 命中则用 file:// 路径,未命中用在线 URL
    const epKey = deriveEpisodeKey({ epIndex: index, playFlag: playFlag.value });
    const playSource = cachedPlayer.resolve(
      siteStore.currentSiteId || '',
      filmId.value,
      epKey,
      urlPart,
    );
    playUrl.value = playSource.url;
    currentSource.value = playSource.source;
    if (videoType.value === 'hls') hlsMuted.value = true;
    return;
  }

  if (!siteStore.currentSite) {
    loading.value = false;
    return;
  }

  try {
    const adapter = createAdapter(siteStore.currentSite);
    const results = await adapter.getPlayUrl(playFlag.value, urlPart);
    if (results.length) {
      const resolved = results[0];
      // CDN requiring custom headers (e.g. Bilibili) needs proxy in H5
      const finalUrl = resolved.header ? proxyResourceUrl(resolved.url) : resolved.url;
      videoType.value = await detectVideoType(finalUrl);
      // 补丁 #2:接入本地缓存 — 命中则用 file:// 路径,未命中用在线 URL
      const epKey = deriveEpisodeKey({ epIndex: index, playFlag: playFlag.value });
      const playSource = cachedPlayer.resolve(
        siteStore.currentSiteId || '',
        filmId.value,
        epKey,
        finalUrl,
      );
      playUrl.value = playSource.url;
      currentSource.value = playSource.source;
      if (videoType.value === 'hls') hlsMuted.value = true;
    }
  } catch (e) {
    console.error('Failed to resolve play URL:', e);
    uni.showToast({ title: '解析失败', icon: 'none' });
  } finally {
    loading.value = false;
  }
}

function handleLoaded(_e: any) {
  loading.value = false;
  videoReady.value = true;
  if (hlsMuted.value) {
    setTimeout(() => { hlsMuted.value = false }, 500);
  }
}

function handleTimeUpdate(e: any) {
  const time = typeof e === 'number' ? e : e?.currentTime || 0;
  if (time <= 0) return;

  if (seekTime.value > 0 && !hasResumed.value) {
    if (time >= seekTime.value * 0.5) {
      hasResumed.value = true;
    }
    return;
  }

  const now = Date.now();
  if (now - lastSaveTime < 5000) return;
  lastSaveTime = now;
  const dur = videoRef.value?.getDuration?.() || 0;
  historyStore.upsert({
    id: filmId.value,
    name: filmName.value,
    pic: filmPic.value,
    siteId: siteStore.currentSiteId,
    playFlag: playFlag.value,
    episodeIndex: currentIndex.value,
    episodeName: getEpisodeName(currentIndex.value),
    playUrls: playUrls.value,
    progress: time,
    duration: dur,
    updatedAt: now,
  });
}

function handleEnded() {
  saveProgress();
  if (playerStore.autoPlayNext && currentIndex.value < playUrls.value.length - 1) {
    switchEpisode(currentIndex.value + 1);
  }
}

function saveProgress() {
  if (!filmId.value || !videoRef.value) return;
  try {
    const currentTime = videoRef.value.getCurrentTime?.() || 0;
    const duration = videoRef.value.getDuration?.() || 0;
    if (currentTime > 0) {
      historyStore.upsert({
        id: filmId.value,
        name: filmName.value,
        pic: filmPic.value,
        siteId: siteStore.currentSiteId,
        playFlag: playFlag.value,
        episodeIndex: currentIndex.value,
        episodeName: getEpisodeName(currentIndex.value),
        playUrls: playUrls.value,
        progress: currentTime,
        duration,
        updatedAt: Date.now(),
      });
    }
  } catch {
    // video ref might not be available
  }
}

function switchEpisode(index: number) {
  if (index === currentIndex.value) return;
  saveProgress();
  currentIndex.value = index;
  videoReady.value = false;
  resolveAndPlay(index);
}

// —— 投屏数据适配 ——
function videoTypeToMime(type: string): string {
  if (type === 'hls') return 'application/vnd.apple.mpegurl';
  if (type === 'flv') return 'video/x-flv';
  return 'video/mp4';
}

function buildCastMedia(): CastMedia {
  return {
    url: playUrl.value,
    title: `${filmName.value} · ${getEpisodeName(currentIndex.value)}`,
    mimeType: videoTypeToMime(videoType.value),
  };
}

function getCastEpisodes(): CastEpisodeItem[] {
  return playUrls.value.map((_, i) => ({
    title: getEpisodeName(i),
    // 仅当前集带真实 URL；其他集留空 → 面板点击时派发 customAction 回传业务解析
    url: i === currentIndex.value ? playUrl.value : '',
    episodeIndex: i,
  }));
}

// 面板内切集：切到目标集 + 解析真实 URL，返回新集 media 供投屏
async function handleEpisodeChange(index: number): Promise<CastMedia> {
  if (index !== currentIndex.value) {
    saveProgress();
    currentIndex.value = index;
    videoReady.value = false;
    await resolveAndPlay(index); // 等 playUrl 更新为新集真实地址
  }
  return buildCastMedia();
}

// 投屏期间本地播放器暂停（避免手机/电视两个声音），停止后恢复
function handleCastingChange(casting: boolean) {
  if (casting) {
    videoRef.value?.pause?.();
  } else {
    videoRef.value?.play?.();
  }
}

function goBack() {
  saveProgress();
  uni.navigateBack();
}

function toggleEpisodes() {
  showEpisodes.value = !showEpisodes.value;
}

function prevEpisode() {
  if (currentIndex.value > 0) switchEpisode(currentIndex.value - 1);
}

function nextEpisode() {
  if (currentIndex.value < playUrls.value.length - 1) switchEpisode(currentIndex.value + 1);
}

watch(
  () => playerStore.defaultPlaybackRate,
  (rate) => {
    if (videoRef.value) videoRef.value.setVideo('playbackRate', rate);
  },
);

// 视频缓存:info-card 右上角按钮 + 缓存当前集
function currentEpKey(): string {
  return deriveEpisodeKey({ epIndex: currentIndex.value, playFlag: playFlag.value })
}

function cacheCurrentEntry() {
  return cacheStore.lookup(siteStore.currentSiteId || '', filmId.value, currentEpKey())
}

const cacheCurrentIcon = computed(() => {
  const e = cacheCurrentEntry()
  if (!e) return 'download'
  if (e.status === 'downloading') return 'refresh'
  if (e.status === 'completed') return 'check'
  return 'download'
})

const cacheCurrentColor = computed(() => {
  const e = cacheCurrentEntry()
  if (e?.status === 'completed' || e?.status === 'downloading') return 'var(--zy-accent)'
  return 'var(--zy-text-secondary)'
})

const cacheCurrentLabel = computed(() => {
  if (currentSource.value === 'cache') return '本地缓存播放'
  const e = cacheCurrentEntry()
  if (!e) return '缓存此集'
  if (e.status === 'downloading') return '下载中…'
  if (e.status === 'completed') return '已缓存'
  return '缓存此集'
})

async function onCacheCurrent() {
  const rawUrl = playUrls.value[currentIndex.value]
  if (!rawUrl) return
  if (!cache.isSupported()) {
    uni.showToast({ title: '仅 APP 端支持', icon: 'none' })
    return
  }
  const urlPart = rawUrl.includes('$') ? rawUrl.split('$').pop()! : rawUrl
  let finalPlayUrl = urlPart
  if (!/\.(?:m3u8|mp4|flv|mkv|webm)/.test(urlPart) && siteStore.currentSite) {
    try {
      const adapter = createAdapter(siteStore.currentSite)
      const results = await adapter.getPlayUrl(playFlag.value, urlPart)
      if (results.length) finalPlayUrl = results[0].url
    } catch {
      uni.showToast({ title: '获取链接失败', icon: 'none' })
      return
    }
  }
  const result = await cache.download({
    siteId: siteStore.currentSiteId || '',
    videoId: filmId.value,
    videoName: filmName.value,
    epIndex: currentIndex.value,
    epName: getEpisodeName(currentIndex.value),
    epKey: currentEpKey(),
    playUrl: finalPlayUrl,
  })
  // [vcache-dbg] 诊断代码 — 定位「下载成功但列表找不到」根因，定位后删除本块(含标记)
  if (result.ok) {
    const dbgKeys = Object.keys(cacheStore.entries)
    const dbgRaw = uni.getStorageSync('video-cache')
    setTimeout(() => {
      uni.showModal({
        title: '诊断[1]下载后',
        content: `内存entries: ${dbgKeys.length}条\nkeys: ${(dbgKeys.join(', ') || '(无)').slice(0, 120)}\nstorage: ${dbgRaw ? `有 ${String(dbgRaw).length}字符` : '空'}`,
        showCancel: false,
        confirmText: '知道了',
      })
    }, 200)
  }
  else {
    uni.showToast({ title: result.reason, icon: 'none' })
  }
  // [vcache-dbg] end
}

// 实时进度：当前剧集 entry 处于 downloading 时显示，completed/partial/failed 隐藏
// useVideoCache 在每个分片完成时直接 mutate entry 的 cachedBytes / downloadedSegments / segmentCount
// （entries.value 内部 reactive proxy，computed 通过 cacheCurrentEntry() 自动 track 这些属性）
const cacheProgress = computed(() => {
  const e = cacheCurrentEntry()
  if (!e || e.status !== 'downloading') return null
  const total = e.segmentCount || 0
  const done = e.downloadedSegments || 0
  if (total === 0) return null
  // 0~100 整数百分比。done 可能短暂超过 total（master playlist 解析前后 segmentCount 更新），
  // Math.min 兜底防止进度条溢出
  const percent = Math.min(100, Math.floor((done / total) * 100))
  return {
    percent,
    done,
    total,
    bytes: e.cachedBytes,
  }
})

function onCacheCancel() {
  cache.cancel(siteStore.currentSiteId || '', filmId.value, currentEpKey())
}
</script>
<style lang="scss" scoped>
.player-page {
  min-height: 100vh;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
}

/* Video */
.player-area {
  position: relative;
  width: 100%;
  // padding-top: 56.25% 实现 16:9 aspect-ratio，比 CSS aspect-ratio 在 flex 容器 + 安卓 webview 上更稳定
  padding-top: 56.25%;
  background: #000;
}

.video-wrap {
  position: absolute;
  inset: 0;
}

.loading-mask {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 20rpx;
  background: rgba(0, 0, 0, 0.85);
  z-index: 5;
}

.loading-spinner {
  width: 48rpx;
  height: 48rpx;
  border: 4rpx solid rgba(var(--zy-accent-rgb), 0.2);
  border-top-color: var(--zy-accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.loading-text {
  font-size: 24rpx;
  color: rgba(255, 255, 255, 0.5);
}

.back-btn {
  position: absolute;
  top: 24rpx;
  left: 24rpx;
  width: 68rpx;
  height: 68rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, 0.9);
  border: 1rpx solid var(--zy-border);
  border-radius: 50%;
  box-shadow: 0 2rpx 12rpx rgba(0, 0, 0, 0.08);
  backdrop-filter: blur(16px);
  z-index: 10;
}

.cast-btn {
  position: absolute;
  top: 24rpx;
  right: 24rpx;
  width: 68rpx;
  height: 68rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, 0.9);
  border: 1rpx solid var(--zy-border);
  border-radius: 50%;
  box-shadow: 0 2rpx 12rpx rgba(0, 0, 0, 0.08);
  backdrop-filter: blur(16px);
  z-index: 10;
}

.cast-btn.is-casting {
  background: var(--zy-accent);
  border-color: var(--zy-accent);
  animation: cast-pulse 1.8s ease-in-out infinite;
}

@keyframes cast-pulse {
  0%,
  100% {
    box-shadow: 0 2rpx 12rpx rgba(0, 0, 0, 0.08), 0 0 0 0 rgba(var(--zy-accent-rgb), 0.5);
  }
  50% {
    box-shadow: 0 2rpx 12rpx rgba(0, 0, 0, 0.08), 0 0 0 12rpx rgba(var(--zy-accent-rgb), 0);
  }
}

/* Info Panel */
.info-panel {
  flex: 1;
  padding: 28rpx 32rpx 48rpx;
  background: var(--zy-bg);
}

.info-card {
  display: flex;
  gap: 24rpx;
  margin-bottom: 28rpx;
}

.info-poster {
  width: 100rpx;
  height: 140rpx;
  border-radius: 12rpx;
  flex-shrink: 0;
  border: 1rpx solid rgba(var(--zy-accent-rgb), 0.1);
  background: var(--zy-bg-card-hover);
}

.info-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 8rpx;
  overflow: hidden;
}

.info-title {
  font-size: 32rpx;
  font-weight: 700;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.info-source {
  font-size: 22rpx;
  color: var(--zy-accent);
  font-family: 'SF Mono', monospace;
  letter-spacing: 0.5rpx;
}

/* Cache button (info-card right side) */
.cache-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4rpx;
  padding: 12rpx 16rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 12rpx;
  flex-shrink: 0;
  align-self: center;

  &:active {
    background: rgba(var(--zy-accent-rgb), 0.08);
    border-color: rgba(var(--zy-accent-rgb), 0.2);
  }
}

.cache-btn-label {
  font-size: 20rpx;
  color: var(--zy-text-secondary);
  font-family: 'SF Mono', monospace;
  white-space: nowrap;
}

/* 缓存实时进度条：当前剧集在 downloading 时显示在 info-card 下方 */
.cache-progress {
  margin-bottom: 28rpx;
  padding: 16rpx 20rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 12rpx;
}
.cache-progress-header {
  display: flex;
  align-items: center;
  gap: 12rpx;
  margin-bottom: 10rpx;
}
.cache-progress-label {
  font-size: 22rpx;
  color: var(--zy-accent);
  font-weight: 600;
  flex: 1;
}
.cache-progress-stats {
  font-size: 20rpx;
  color: var(--zy-text-dim);
  font-family: 'SF Mono', monospace;
}
.cache-progress-cancel {
  padding: 4rpx 8rpx;
  margin-right: -8rpx;
}
.cache-progress-bar {
  height: 6rpx;
  background: var(--zy-border);
  border-radius: 3rpx;
  overflow: hidden;
}
.cache-progress-fill {
  height: 100%;
  background: var(--zy-accent);
  border-radius: 3rpx;
  // width 用 :style 动态绑定，CSS transition 让分片完成时的跳变更平滑
  transition: width 0.3s ease;
}

.info-ep {
  font-size: 24rpx;
  color: var(--zy-accent);
  font-weight: 500;
}

/* Quick Nav */
.quick-nav {
  display: flex;
  align-items: center;
  margin-bottom: 24rpx;
  padding: 0 8rpx;
}

.nav-item {
  display: flex;
  align-items: center;
  gap: 6rpx;
  padding: 16rpx 24rpx;
  border-radius: 12rpx;
  transition: all 0.15s;

  &.disabled {
    opacity: 0.3;
    pointer-events: none;
  }

  &:active:not(.disabled):not(.center) {
    background: rgba(0, 0, 0, 0.04);
  }

  &.center {
    flex: 1;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4rpx;
    margin: 0 12rpx;
    background: var(--zy-bg-card);
    border: 1rpx solid var(--zy-border);
    border-radius: 14rpx;

    &:active {
      background: rgba(var(--zy-accent-rgb), 0.08);
      border-color: rgba(var(--zy-accent-rgb), 0.15);
    }
  }
}

.nav-label {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

.nav-label-main {
  font-size: 26rpx;
  font-weight: 600;
  color: var(--zy-text);
}

.nav-count {
  font-size: 20rpx;
  color: var(--zy-text-dim);
}

/* Episode List */
.ep-list {
  max-height: 420rpx;
}

.ep-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160rpx, 1fr));
  gap: 14rpx;
}

.ep {
  padding: 20rpx 0;
  text-align: center;
  background: var(--zy-bg-card);
  border-radius: 12rpx;
  border: 1rpx solid var(--zy-border);
  transition: all 0.15s;

  &.active {
    background: rgba(var(--zy-accent-rgb), 0.12);
    border-color: rgba(var(--zy-accent-rgb), 0.3);

    .ep-name {
      color: var(--zy-accent);
      font-weight: 600;
    }
  }

  &:active:not(.active) {
    background: rgba(0, 0, 0, 0.04);
    transform: scale(0.96);
  }
}

.ep-name {
  font-size: 24rpx;
  color: var(--zy-text);
  line-height: 1.3;
}
</style>
