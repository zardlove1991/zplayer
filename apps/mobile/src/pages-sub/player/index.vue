<script setup lang="ts">
import type { VideoMiniSession } from '@/stores/video-mini-player';
import type { SourceSwitchCandidate } from '@zplayer/shared/video';
import { createAdapter, useFavoriteStore, useHistoryStore , usePlayerStore , useSiteStore , useSourceSwitch, compactRemarks  } from '@zplayer/shared/video';



import { isH5Dev, proxyResourceUrl, proxyUrl } from '@/api/http';
import { useCachedVideoPlayer } from '@/composables/useCachedVideoPlayer';
import { CANCELLED_REASON, deriveEpisodeKey, useVideoCache, useVideoCacheStore } from '@zplayer/shared/video-cache';
import { useVideoMiniPlayerStore } from '@/stores/video-mini-player';
import YbVideo from '@/uni_modules/yingbing-video/components/yb-video/yb-video.vue';
import { formatBytes } from '@/utils/cache';
import { buildPLoaderString } from '@/utils/m3u8-ad-strip/ploader-string';
import { takeHandoffPlayUrls } from '@/utils/player-handoff';
import { scheduleDataSync } from '@/utils/webdav';
definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
});

const siteStore = useSiteStore();
const historyStore = useHistoryStore();
const playerStore = usePlayerStore();
const videoMiniStore = useVideoMiniPlayerStore();
const cache = useVideoCache();
const cacheStore = useVideoCacheStore();
const cachedPlayer = useCachedVideoPlayer();
const currentSource = ref<'cache' | 'online'>('online');

/**
 * playUrl → preparedSrc 联动。统一后不再做 prep (fetch/strip/Blob), 直接透传 URL 给
 * yb-video。feifei/ffzy 的广告过滤由 hlsConfig 注入的 custom pLoader 在 hls.js 请求
 * playlist 时即时完成 (见 ploader-string.ts)。非 ad-CDN 源 pLoader 走纯 URI 重写透传。
 */
const preparedSrc = ref('')

/**
 * yb-video :hls-config 绑定。双端统一注入 custom pLoader 字符串 (buildPLoaderString),
 * 差异仅在 proxyPrefix: APP '' (webview 直连 CDN), H5 '/__proxy/' (走 vite proxy 绕 CORS)。
 * pLoader 在 hls.js 请求 master/variant playlist 时即时 stripM3u8Ads + URI 重写
 * (见 src/utils/m3u8-ad-strip/ploader-string.ts)。段请求 (.ts, responseType=arraybuffer)
 * 走 default loader 兜底。
 */
// 广告过滤开关: 用户在设置页控制 (playerStore.adStripEnabled), 默认 false。
// false → pLoader 只做 URI 重写, 跳过 strip, 避免 ffzy strip 后 hls.js 跨边界偶发画面冻结。
const hlsConfig = computed(() => {
  // #ifdef APP-VUE
  return { pLoader: buildPLoaderString('', playerStore.adStripEnabled) }
  // #endif
  // #ifndef APP-VUE
  // /__proxy/ 仅 dev server 存在;H5 生产构建拼上会让 pLoader 改写出 404 路径
  // (2026-09 审查相邻备注,与 http.ts isH5Dev 同一动机)
  return { pLoader: buildPLoaderString(isH5Dev ? '/__proxy/' : '', playerStore.adStripEnabled) }
  // #endif
})

/**
 * playUrl → preparedSrc: 直接透传 URL 给 yb-video, 不再做 fetch/strip/Blob。
 * 广告过滤统一由 hlsConfig 注入的 pLoader 在 hls.js 请求 playlist 时完成
 * (见 ploader-string.ts)。切集竞态天然消失 (同步赋值, 无 async fetch / Blob 生命周期)。
 */
function prepareSrc(originalUrl: string) {
  preparedSrc.value = originalUrl || ''
}

const filmId = ref('');
const filmName = ref('');
const filmPic = ref('');
const playFlag = ref('');

const favoriteStore = useFavoriteStore();
// 收藏（详情页同款口径：按 (id, siteId) 切换）
const isFav = computed(() => filmId.value ? favoriteStore.isFavorite(filmId.value, siteStore.currentSiteId) : false);
function toggleFavorite() {
  if (!filmId.value) return;
  favoriteStore.toggleFavorite({
    id: filmId.value,
    name: filmName.value,
    pic: filmPic.value,
    siteId: siteStore.currentSiteId,
    addedAt: Date.now(),
  });
  scheduleDataSync();
}
// 缓存归属站点：从缓存页进入时由路由带入（那条缓存记录当初存在哪个站点下），
// 详情页进入时为空 → 回退全局 currentSiteId。缓存查找必须用它，否则全局选中站点
// 与缓存记录站点不一致时会 lookup 落空 → 误播在线地址。
const routeSiteId = ref('');
const playUrls = ref<string[]>([]);
const playUrlNames = ref<string[]>([]);
const currentIndex = ref(0);
const playUrl = ref('');
const videoType = ref('auto');
const seekTime = ref(0);
const hasResumed = ref(false);
const loading = ref(true);
const showEpisodes = ref(false);
const episodesRendered = ref(false);
const scrollIntoEpisodeId = ref('');
const videoRef = ref<any>(null);
const videoReady = ref(false);
const hlsMuted = ref(false);
// 最近一次播放位置/时长：用于卸载时交接给小窗会话（yb-video 没有 getCurrentTime，靠 timeupdate 事件记录）
const lastPlayTime = ref(0);
const lastDuration = ref(0);
// 状态栏高度：custom 导航栏模式下需要手动给 .player-page 顶部留出 status bar 空间
const { statusBarHeight } = useStatusBar();

const episodes = computed(() => playUrls.value.map((raw, index) => {
  const separatorIndex = raw.indexOf('$');
  return {
    index,
    name: separatorIndex >= 0 ? raw.slice(0, separatorIndex) : `第${index + 1}集`,
  };
}));

// 「已看」角标（与 desktop 同一判定：history store 的阈值口径）
const watchedEpIndexes = computed(() => {
  if (!filmId.value) return new Set<number>();
  return historyStore.watchedEpisodeIndexes(filmId.value, siteStore.currentSiteId, playFlag.value);
});

// playUrl → preparedSrc 联动 (见 prepareSrc 注释)
// (注意: watch 必须在 playUrl 声明之后, 避免 TDZ 报 ReferenceError)
watch(() => playUrl.value, (newUrl) => {
  prepareSrc(newUrl)
}, { immediate: true })

let lastSaveTime = 0;
// hls 自动取消静音的 timer (HLS 初始静音规避自动播放策略, 500ms 后取消)。
// 切集 / 卸载时必须清理, 避免叠加多个 timer 继续修改已失效的 hlsMuted。
let unmuteTimer: ReturnType<typeof setTimeout> | null = null;
function clearUnmuteTimer() {
  if (unmuteTimer) {
    clearTimeout(unmuteTimer);
    unmuteTimer = null;
  }
}

async function detectVideoType(url: string): Promise<string> {
  if (url.includes('.m3u8')) return 'hls';
  if (url.includes('.flv')) return 'flv';
  if (/\.(?:mp4|webm|mkv|ogg)/.test(url)) return 'video';

  // Probe content type to avoid yingbing-video auto-detection noise
  // (auto-detection creates temp FLV player that produces audio artifacts)
  // APP 逻辑层无 fetch(AGENTS 7-bug #5 同款),HEAD 探测仅 H5 可用;
  // APP 端无扩展名 URL 按主流形态(hls)兜底(2026-09 审计 4.6)
  // #ifdef H5
  try {
    const resp = await fetch(proxyUrl(url), { method: 'HEAD' });
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('mpegurl') || ct.includes('m3u8')) return 'hls';
    if (ct.includes('flv')) return 'flv';
    if (ct.includes('video/') || ct.includes('octet-stream')) return 'video';
  } catch {}
  // #endif

  return 'hls';
}

function getEpisodeName(index: number): string {
  return playUrlNames.value[index] || episodes.value[index]?.name || `第${index + 1}集`;
}

onLoad((options: any) => {
  filmId.value = options.id || '';
  filmName.value = decodeURIComponent(options.name || '');
  filmPic.value = decodeURIComponent(options.pic || '');
  playFlag.value = decodeURIComponent(options.flag || '');
  routeSiteId.value = decodeURIComponent(options.siteId || '');
  currentIndex.value = Number(options.index || 0);
  // urls 优先取 handoff 直通(几百集长剧 JSON 超 URL 长度限制会 parse 失败,
  // 2026-09 审计 4.8),query 里的 urls 参数保留兼容(旧缓存路径)
  const handoffUrls = takeHandoffPlayUrls();
  const rawUrls = handoffUrls ? JSON.stringify(handoffUrls) : (options.urls || '');
  try {
    const raw = JSON.parse(decodeURIComponent(rawUrls || '[]'));
    playUrls.value = raw;
    playUrlNames.value = raw.map((u: string) => {
      const parts = u.split('$');
      return parts.length > 1 ? parts[0] : '';
    });
  } catch {
    playUrls.value = [];
    uni.showToast({ title: '剧集列表解析失败(超长或损坏)', icon: 'none' });
  }

  if (playUrls.value.length) {
    const saved = historyStore.getProgress(filmId.value, siteStore.currentSiteId, playFlag.value, currentIndex.value);
    resolveAndPlay(currentIndex.value, saved > 5 ? saved : 0);
  }
  else {
    loading.value = false;
    // 无集列表（收藏/历史旧数据路径）：换源是主要出路，给错误遮罩而不是黑屏
    errorMsg.value = '没有播放地址，可尝试换源播放';
  }
});

onUnmounted(() => {
  clearUnmuteTimer();
  saveProgress();
  scheduleDataSync();
  handoffToMiniPlayer();
});

/**
 * 卸载时把当前播放会话交接给全局小窗（VideoMiniPlayerHost），实现切页不中断。
 * 只在视频真正就绪时交接，避免秒进秒退也弹小窗。
 */
function handoffToMiniPlayer() {
  if (!videoReady.value || !playUrl.value) return
  videoMiniStore.start({
    filmId: filmId.value,
    filmName: filmName.value,
    filmPic: filmPic.value,
    playFlag: playFlag.value,
    siteId: siteStore.currentSiteId,
    episodeIndex: currentIndex.value,
    episodeName: getEpisodeName(currentIndex.value),
    playUrls: playUrls.value,
    src: playUrl.value,
    videoType: videoType.value as VideoMiniSession['videoType'],
    source: currentSource.value,
    currentTime: lastPlayTime.value,
    duration: lastDuration.value,
  })
}

async function resolveAndPlay(index: number, seek: number = 0) {
  clearUnmuteTimer();
  loading.value = true;
  // 发起新一次播放尝试即清错误态：上集失败留下的遮罩不能盖住正在加载的新集
  // （handleLoaded 的清除仍保留，兜 15s 超时后迟到成功的场景）
  errorMsg.value = '';
  armDirectLoadGuard();
  seekTime.value = seek;
  hasResumed.value = false;
  hlsMuted.value = false;
  // 复位最近播放位置：lastPlayTime 属于上一轮播放（可能是上一集），
  // 不复位的话换源/切集失败后的续播 seek 会拿到旧集的片尾位置
  lastPlayTime.value = 0;
  lastDuration.value = 0;

  // 单集跳转（缓存页只传 1 个 URL，但 index 用的是 epIndex）时 index 可能超界，fallback 到首条
  const rawUrl = playUrls.value[index] || playUrls.value[0];
  if (!rawUrl) {
    loading.value = false;
    errorMsg.value = '没有播放地址，可尝试换源播放';
    return;
  }

  // 集$URL 格式按第一个 $ 分割(与 desktop parseEpisodeUrl/episodes computed 一致;
  // split('$').pop() 在集名含 $ 时会拿到错段,2026-09 审计 2.3.5)
  const firstDollar = rawUrl.indexOf('$');
  const urlPart = firstDollar >= 0 ? rawUrl.slice(firstDollar + 1) : rawUrl;

  if (/\.(?:m3u8|mp4|flv|mkv|webm)/.test(urlPart)) {
    // 直链分支同样包 try/catch:detectVideoType/cachedPlayer.resolve reject 时
    // 不能 unhandled rejection + loading 永挂(与 adapter 分支行为对称,2026-09 审查 P2-3)
    try {
      videoType.value = await detectVideoType(urlPart);
      // 补丁 #2:接入本地缓存 — 命中则用 file:// 路径,未命中用在线 URL
      const epKey = deriveEpisodeKey({ epIndex: index, playFlag: playFlag.value });
      const playSource = await cachedPlayer.resolve(
        cacheSiteId(),
        filmId.value,
        epKey,
        urlPart,
      );
      // H5 端走 /__proxy/(vite dev server 中间件),让 m3u8 改写器(含 ad-strip)+ URI 重写生效;
      // APP 端 proxyResourceUrl 原样返回 URL(uni.request 不经 vite),零影响
      playUrl.value = proxyResourceUrl(playSource.url);
      currentSource.value = playSource.source;
      console.log(`[cache-play] 直链分支 source=${playSource.source} type=${videoType.value} playUrl=${playUrl.value.slice(0, 160)}`)
      if (videoType.value === 'hls') hlsMuted.value = true;
    }
    catch (e) {
      console.error('直链解析失败:', e);
      loading.value = false;
      errorMsg.value = '视频加载失败，可尝试换源播放';
    }
    return;
  }

  if (!siteStore.currentSite) {
    loading.value = false;
    errorMsg.value = '没有可用视频源，请先在「我的-源管理」添加';
    return;
  }

  try {
    const adapter = createAdapter(siteStore.currentSite);
    // capabilities 守卫：源不支持在线解析时降级为空结果（urlPart 本身可能是直链，走下方 fallback）
    const results = adapter.capabilities.playUrl && adapter.getPlayUrl
      ? await adapter.getPlayUrl(playFlag.value, urlPart)
      : [];
    if (results.length) {
      const resolved = results[0];
      // H5 端统一走 /__proxy/(vite dev server 中间件),让 m3u8 改写器(含 ad-strip)
      // + 自定义 header(B 站等)统一通过 proxy 注入。APP 端 proxyResourceUrl 原样返回
      const finalUrl = proxyResourceUrl(resolved.url);
      // detectVideoType 内部会再包一层 /__proxy/ 做 HEAD 探测,必须传原始 URL 避免双重前缀
      videoType.value = await detectVideoType(resolved.url);
      // 补丁 #2:接入本地缓存 — 命中则用 file:// 路径,未命中用在线 URL
      const epKey = deriveEpisodeKey({ epIndex: index, playFlag: playFlag.value });
      const playSource = await cachedPlayer.resolve(
        cacheSiteId(),
        filmId.value,
        epKey,
        finalUrl,
      );
      playUrl.value = playSource.url;
      currentSource.value = playSource.source;
      console.log(`[cache-play] adapter分支 source=${playSource.source} type=${videoType.value} playUrl=${playUrl.value.slice(0, 160)}`)
      if (videoType.value === 'hls') hlsMuted.value = true;
    }
    else {
      // 源返回了空解析结果：不报错但不播，给错误遮罩指路换源
      errorMsg.value = '未解析到可播放的地址，可尝试换源播放';
    }
  } catch (e) {
    console.error('Failed to resolve play URL:', e);
    errorMsg.value = '解析失败，可尝试换源播放';
  } finally {
    loading.value = false;
  }
}

function handleLoaded(e: any) {
  // 迟到成功（15s 超时已置错误遮罩后视频才加载出来）：先清错误态，遮罩不能盖住正在播的画面
  errorMsg.value = '';
  loading.value = false;
  videoReady.value = true;
  lastDuration.value = typeof e === 'object' && e ? e.duration || 0 : 0;
  if (directLoadGuard) {
    clearTimeout(directLoadGuard);
    directLoadGuard = null;
  }
  if (hlsMuted.value) {
    clearUnmuteTimer();
    unmuteTimer = setTimeout(() => {
      hlsMuted.value = false;
      unmuteTimer = null;
    }, 500);
  }
}

// 直链加载失败兜底(2026-09 审计 4.7):loading 由 handleLoaded 关闭,直链 404/断流时
// mask 永挂 —— @error 事件 + 15s 超时双保险清 mask 并提示
let directLoadGuard: ReturnType<typeof setTimeout> | null = null;

function armDirectLoadGuard() {
  if (directLoadGuard) clearTimeout(directLoadGuard);
  directLoadGuard = setTimeout(() => {
    directLoadGuard = null;
    if (!loading.value || videoReady.value) return;
    loading.value = false;
    errorMsg.value = '视频加载超时，可尝试换源播放';
  }, 15000);
}

function handleVideoError() {
  if (directLoadGuard) {
    clearTimeout(directLoadGuard);
    directLoadGuard = null;
  }
  loading.value = false;
  errorMsg.value = '视频加载失败，可尝试换源播放';
}

function handleTimeUpdate(e: any) {
  const time = typeof e === 'number' ? e : e?.currentTime || 0;
  if (time <= 0) return;
  lastPlayTime.value = time;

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
  // 先停旧视频再改 currentIndex：身份改写后旧播放器若还在 timeupdate / 卸载保存，
  // 会把旧集进度写进新集的 episodeProgressMap 槽位（成功路径 1~3s 窗口，失败路径无界）
  playUrl.value = '';
  currentIndex.value = index;
  videoReady.value = false;
  // 恢复目标集已存进度（与初次挂载一致），否则切回看过的集会从头播
  const saved = historyStore.getProgress(filmId.value, siteStore.currentSiteId, playFlag.value, index);
  resolveAndPlay(index, saved > 5 ? saved : 0);
}

function goBack() {
  saveProgress();
  uni.navigateBack();
}

function toggleEpisodes() {
  showEpisodes.value = !showEpisodes.value;
  if (showEpisodes.value) {
    episodesRendered.value = true;
    const target = `player-ep-${currentIndex.value}`;
    if (scrollIntoEpisodeId.value !== target) scrollCurrentEpisodeIntoView();
  }
}

function scrollCurrentEpisodeIntoView() {
  scrollIntoEpisodeId.value = '';
  nextTick(() => {
    scrollIntoEpisodeId.value = `player-ep-${currentIndex.value}`;
  });
}

function prevEpisode() {
  if (currentIndex.value > 0) switchEpisode(currentIndex.value - 1);
}

function nextEpisode() {
  if (currentIndex.value < playUrls.value.length - 1) switchEpisode(currentIndex.value + 1);
}

watch(currentIndex, () => {
  if (showEpisodes.value) scrollCurrentEpisodeIntoView();
});

watch(
  () => playerStore.defaultPlaybackRate,
  (rate) => {
    if (videoRef.value) videoRef.value.setVideo('playbackRate', rate);
  },
);

// === 换源（当前源资源播不出来时，切到其他启用站点的同款资源） ===
// UI 用 wd-popup 底部弹层（惯例同 novel-reader 换源/live 源管理）；提示走 uni.showToast。
const errorMsg = ref('');
const showSourceSwitch = ref(false);
const switchingSource = ref(false);
const sourceKeyword = ref('');
const sourceSearching = ref(false);
const sourceSearchDone = ref(false);
const sourceCandidates = ref<SourceSwitchCandidate[]>([]);
const pickedSiteId = ref('');
const { searchAlternatives, loadSwitchTarget } = useSourceSwitch();

function scoreLabel(score: number): string {
  if (score >= 100) return '完全匹配';
  if (score >= 70) return '同名';
  if (score >= 40) return '可能相关';
  return '';
}

function openSourceSwitch() {
  sourceKeyword.value = filmName.value || sourceKeyword.value;
  showSourceSwitch.value = true;
  // 打开即以当前片名搜一次（空结果/换关键词可重搜）
  if (!sourceCandidates.value.length && !sourceSearching.value) void doSourceSearch();
}

async function doSourceSearch() {
  const kw = sourceKeyword.value.trim();
  if (!kw || sourceSearching.value) return;
  sourceSearching.value = true;
  sourceSearchDone.value = false;
  sourceCandidates.value = [];
  try {
    sourceCandidates.value = await searchAlternatives({
      title: kw,
      excludeSiteId: siteStore.currentSiteId,
    });
  }
  catch {
    uni.showToast({ title: '搜索失败，请稍后重试', icon: 'none' });
  }
  finally {
    sourceSearching.value = false;
    sourceSearchDone.value = true;
  }
}

function retryPlayback() {
  errorMsg.value = '';
  videoReady.value = false;
  // 清 playUrl（watch 同步清 preparedSrc 卸载 yb-video）：同 URL 重试时只有值变化才会
  // 触发 watch 重建播放器，只清 preparedSrc 会在 resolveAndPlay 拿到相同 URL 时不重建
  playUrl.value = '';
  const saved = historyStore.getProgress(filmId.value, siteStore.currentSiteId, playFlag.value, currentIndex.value);
  resolveAndPlay(currentIndex.value, saved > 5 ? saved : 0);
}

async function handleSwitchSource(candidate: SourceSwitchCandidate) {
  if (switchingSource.value) return;
  switchingSource.value = true;
  pickedSiteId.value = candidate.siteId;
  uni.showLoading({ title: '正在换源…' });
  try {
    // 续播点：timeupdate 记录的最近播放位置（视频挂了也有值），必须在改 currentIndex 之前取
    const seek = lastPlayTime.value || 0;
    // 旧源进度先落旧 (id, siteId) 历史键，再切站点语义；新源进度后续自然落新键。
    // saveProgress 读的是当时的 currentIndex（换源路径在所有 refs 变更前调用），无写错集风险
    saveProgress();
    const target = await loadSwitchTarget(candidate, {
      name: getEpisodeName(currentIndex.value),
      index: currentIndex.value,
    });
    if (!target) {
      uni.hideLoading();
      uni.showToast({ title: `「${candidate.siteName}」详情加载失败，换源未生效`, icon: 'none' });
      return;
    }

    // 先停掉旧视频（清 playUrl → watch 卸载 yb-video）：改写身份 refs 后旧播放器若还在播，
    // 其 timeupdate/卸载 saveProgress 会把旧集进度写进新 (siteId, filmId, episode) 历史键
    playUrl.value = '';

    siteStore.setCurrentSite(candidate.siteId);
    filmId.value = target.detail.id;
    filmName.value = target.detail.name || filmName.value;
    filmPic.value = target.detail.pic || '';
    playFlag.value = target.detail.playFlags?.[target.flagIndex] || '';
    playUrls.value = target.detail.playUrls[target.flagIndex] || [];
    playUrlNames.value = playUrls.value.map((raw: string) => {
      const parts = raw.split('$');
      return parts.length > 1 ? parts[0] : '';
    });
    currentIndex.value = target.episodeIndex;
    // 缓存归属站点跟随路由带入的旧 siteId 会指回旧源，清掉回退新 currentSiteId
    routeSiteId.value = '';
    videoReady.value = false;
    errorMsg.value = '';
    // 候选列表已过期（当前站已切走、片名可能已变）：清空让下次打开强制重搜
    sourceCandidates.value = [];
    sourceSearchDone.value = false;
    showSourceSwitch.value = false;
    uni.hideLoading();
    uni.showToast({ title: `已换源：${candidate.siteName} · ${target.episodeName}`, icon: 'none' });
    await resolveAndPlay(target.episodeIndex, seek);
  }
  catch {
    uni.hideLoading();
    uni.showToast({ title: '换源失败，请重试其他源', icon: 'none' });
  }
  finally {
    switchingSource.value = false;
  }
}

// 视频缓存:info-card 右上角按钮 + 缓存当前集
function currentEpKey(): string {
  return deriveEpisodeKey({ epIndex: currentIndex.value, playFlag: playFlag.value })
}

/** 缓存归属站点：优先路由带入的 siteId（缓存页进入），否则全局当前站点。 */
function cacheSiteId(): string {
  return routeSiteId.value || siteStore.currentSiteId || ''
}

function cacheCurrentEntry() {
  return cacheStore.lookup(cacheSiteId(), filmId.value, currentEpKey())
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
  // 第一个 $ 分割,同上(2026-09 审计 2.3.5)
  const firstDollar = rawUrl.indexOf('$')
  const urlPart = firstDollar >= 0 ? rawUrl.slice(firstDollar + 1) : rawUrl
  let finalPlayUrl = urlPart
  if (!/\.(?:m3u8|mp4|flv|mkv|webm)/.test(urlPart) && siteStore.currentSite) {
    try {
      const adapter = createAdapter(siteStore.currentSite)
      const results = adapter.capabilities.playUrl && adapter.getPlayUrl
        ? await adapter.getPlayUrl(playFlag.value, urlPart)
        : []
      if (results.length) finalPlayUrl = results[0].url
    } catch {
      uni.showToast({ title: '获取链接失败', icon: 'none' })
      return
    }
  }
  const result = await cache.download({
    siteId: cacheSiteId(),
    videoId: filmId.value,
    videoName: filmName.value,
    epIndex: currentIndex.value,
    epName: getEpisodeName(currentIndex.value),
    epKey: currentEpKey(),
    playFlag: playFlag.value,
    playUrl: finalPlayUrl,
    pic: filmPic.value,
  })
  if (result.ok) {
    uni.showToast({ title: '已加入下载', icon: 'success' })
  }
  else if (result.reason !== CANCELLED_REASON) {
    // scope A 取消不 toast——用户主动操作
    uni.showToast({ title: result.reason, icon: 'none' })
  }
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
  cache.cancel(cacheSiteId(), filmId.value, currentEpKey())
}
</script>
<template>
  <view class="player-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <!-- Video Area：用 padding-top 56.25% 实现 16:9 aspect-ratio，比 aspect-ratio 在 flex 容器上更稳 -->
    <view class="player-area">
      <view class="video-wrap">
        <!-- #ifdef H5 -->
        <yb-video
          v-if="preparedSrc"
          ref="videoRef"
          :src="preparedSrc"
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
          :hls-config="hlsConfig"
          @loadedmetadata="handleLoaded"
          @timeupdate="handleTimeUpdate"
          @ended="handleEnded"
          @error="handleVideoError"
        />
        <!-- #endif -->
        <!-- #ifdef APP-VUE -->
        <yb-video
          v-if="preparedSrc"
          ref="videoRef"
          :src="preparedSrc"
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
          :hls-config="hlsConfig"
          @loadedmetadata="handleLoaded"
          @timeupdate="handleTimeUpdate"
          @ended="handleEnded"
          @error="handleVideoError"
        />
        <!-- #endif -->

        <view v-if="loading" class="loading-mask">
          <view class="loading-spinner" />
          <text class="loading-text">
            加载中...
          </text>
        </view>

        <!-- 错误遮罩：视频加载失败 / 解析失败时的两条出路（重试 / 换源） -->
        <view v-else-if="errorMsg" class="loading-mask">
          <text class="error-mask-text">
            {{ errorMsg }}
          </text>
          <view class="error-actions">
            <wd-button size="small" plain @tap="retryPlayback">
              重试
            </wd-button>
            <wd-button size="small" type="primary" @tap="openSourceSwitch">
              换源播放
            </wd-button>
          </view>
        </view>

        <view class="back-btn" @tap="goBack">
          <wd-icon name="arrow-left" size="20px" color="var(--zy-text)" />
        </view>
      </view>
    </view>

    <!-- Info Panel -->
    <view class="info-panel">
      <view class="info-card">
        <image v-if="filmPic" class="info-poster" :src="proxyResourceUrl(filmPic)" mode="aspectFill" />
        <view class="info-body">
          <text class="info-title">
            {{ filmName }}
          </text>
          <text class="info-ep">
            {{ getEpisodeName(currentIndex) }}
          </text>
          <text v-if="currentSource === 'cache'" class="info-source">
            本地缓存
          </text>
        </view>
        <view class="cache-btn fav-btn" :class="{ 'is-fav': isFav }" @tap="toggleFavorite">
          <wd-icon :name="isFav ? 'star-filled' : 'star'" size="20px" :color="isFav ? '#ffffff' : 'var(--zy-text-secondary)'" />
          <text class="cache-btn-label">
            {{ isFav ? '已收藏' : '收藏' }}
          </text>
        </view>
        <view class="switch-btn cache-btn" @tap="openSourceSwitch">
          <wd-icon name="refresh" size="20px" color="var(--zy-accent)" />
          <text class="cache-btn-label switch-btn-label">
            换源
          </text>
        </view>
        <!-- #ifdef APP-PLUS -->
        <view class="cache-btn" @tap="onCacheCurrent">
          <wd-icon :name="cacheCurrentIcon" size="20px" :color="cacheCurrentColor" />
          <text class="cache-btn-label">
            {{ cacheCurrentLabel }}
          </text>
        </view>
        <!-- #endif -->
      </view>

      <!-- 缓存进度条：仅当前剧集在 downloading 时显示 -->
      <view v-if="cacheProgress" class="cache-progress">
        <view class="cache-progress-header">
          <text class="cache-progress-label">
            下载中
          </text>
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
          <text class="nav-label">
            上一集
          </text>
        </view>
        <view class="nav-item center" @tap="toggleEpisodes">
          <text class="nav-label-main">
            {{ showEpisodes ? '收起' : '选集' }}
          </text>
          <text class="nav-count">
            {{ currentIndex + 1 }}/{{ playUrls.length }}
          </text>
        </view>
        <view class="nav-item next" :class="{ disabled: currentIndex >= playUrls.length - 1 }" @tap="nextEpisode">
          <text class="nav-label">
            下一集
          </text>
          <wd-icon name="arrow-right" size="16px" color="var(--zy-text-secondary)" />
        </view>
      </view>

      <!-- Episode List -->
      <scroll-view
        v-if="episodesRendered"
        v-show="showEpisodes"
        scroll-y
        class="ep-list"
        :scroll-into-view="scrollIntoEpisodeId"
        scroll-with-animation
      >
        <view class="ep-grid">
          <view
            v-for="ep in episodes"
            :id="`player-ep-${ep.index}`"
            :key="ep.index"
            class="ep"
            :class="{ active: ep.index === currentIndex }"
            @tap="switchEpisode(ep.index)"
          >
            <text class="ep-name">
              {{ ep.name }}
            </text>
            <view v-if="watchedEpIndexes.has(ep.index)" class="ep-watched">
              <text>已看</text>
            </view>
          </view>
        </view>
      </scroll-view>
    </view>

    <!-- 换源弹层：wd-popup bottom（平板铺满形态由 App.vue 全局 .wd-popup--bottom 规则自动限宽） -->
    <wd-popup
      v-model="showSourceSwitch"
      position="bottom"
      :safe-area-inset-bottom="true"
      :z-index="500"
      custom-style="border-radius: 24rpx 24rpx 0 0; max-height: 80vh;"
      @close="showSourceSwitch = false"
    >
      <view class="source-sheet">
        <view class="source-sheet-header">
          <text class="source-sheet-title">
            换源播放
          </text>
          <view class="source-sheet-close" @tap="showSourceSwitch = false">
            <wd-icon name="close" size="20px" color="var(--zy-text-dim)" />
          </view>
        </view>
        <text class="source-sheet-current">
          当前源：{{ siteStore.currentSite?.name || '未知' }}{{ switchingSource ? ' · 正在切换…' : '' }}
        </text>
        <view class="source-sheet-search">
          <view class="source-sheet-input">
            <wd-input
              v-model="sourceKeyword"
              placeholder="片名关键词"
              clearable
              :cursor-spacing="20"
              confirm-type="search"
              @confirm="doSourceSearch"
            />
          </view>
          <wd-button size="small" type="primary" :disabled="sourceSearching || !sourceKeyword.trim()" @tap="doSourceSearch">
            搜索
          </wd-button>
        </view>

        <view v-if="sourceSearching" class="source-sheet-loading">
          <view class="loading-spinner" />
          <text class="loading-text">
            正在搜索其他站点…
          </text>
        </view>
        <view v-else-if="!sourceCandidates.length" class="source-sheet-empty">
          {{ sourceSearchDone ? '其他站点没有搜到同款资源，可修改关键词重试' : '输入片名关键词后搜索' }}
        </view>
        <view v-else class="source-list">
          <view
            v-for="c in sourceCandidates"
            :key="`${c.siteId}|${c.video.id}`"
            class="source-item"
            :class="{ busy: switchingSource && pickedSiteId === c.siteId }"
            @tap="handleSwitchSource(c)"
          >
            <text class="site-badge">
              {{ c.siteName }}
            </text>
            <view class="source-meta">
              <text class="source-name">
                {{ c.video.name }}
              </text>
              <text class="source-sub">
                {{ c.video.year || '' }}{{ compactRemarks(c.video.last || c.video.note) ? ` · ${compactRemarks(c.video.last || c.video.note)}` : '' }}
              </text>
            </view>
            <text v-if="scoreLabel(c.score)" class="source-score">
              {{ scoreLabel(c.score) }}
            </text>
            <text v-if="switchingSource && pickedSiteId === c.siteId" class="source-busy">
              切换中…
            </text>
          </view>
        </view>
      </view>
    </wd-popup>
  </view>
</template>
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

/* 错误遮罩（复用 loading-mask 布局） */
.error-mask-text {
  font-size: 26rpx;
  color: var(--zy-danger, #e88080);
  padding: 0 40rpx;
  text-align: center;
  line-height: 1.5;
}

.error-actions {
  display: flex;
  align-items: center;
  gap: 24rpx;
  margin-top: 8rpx;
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

/* 收藏按钮：cache-btn 盒型 + 详情页点亮语言（渐变底 + 星星弹跳） */
.cache-btn.fav-btn {
  &.is-fav {
    background: linear-gradient(135deg, var(--zy-accent) 0%, var(--zy-accent-dark) 100%);
    border-color: transparent;
    box-shadow: 0 2rpx 12rpx rgba(var(--zy-accent-rgb), 0.4);

    .cache-btn-label {
      color: rgba(255, 255, 255, 0.9);
    }

    /* 收藏点亮瞬间星星弹跳（收藏图标全局统一） */
    :deep(.wd-icon) {
      animation: fav-pop 0.35s cubic-bezier(0.34, 1.56, 0.64, 1);
    }
  }
}

@keyframes fav-pop {
  0% { transform: scale(0.4); }
  60% { transform: scale(1.25); }
  100% { transform: scale(1); }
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
  position: relative;
  min-height: 78rpx;
  /* 顶部留白给「已看」胶囊（160rpx 窄卡片放角落会撞居中集名，垂直分层避让） */
  padding: 28rpx 12rpx 14rpx;
  display: flex;
  align-items: center;
  justify-content: center;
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
  text-align: center;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}

/* 「已看」胶囊（与 desktop/详情页同款语义）：绿色文字直给，避免小勾图标被误读成「已缓存」 */
.ep-watched {
  position: absolute;
  top: 5rpx;
  left: 6rpx;
  padding: 3rpx 8rpx;
  font-size: 18rpx;
  line-height: 1.2;
  font-weight: 600;
  color: #22c55e;
  background: rgba(34, 197, 94, 0.14);
  border: 1rpx solid rgba(34, 197, 94, 0.4);
  border-radius: 999rpx;
  pointer-events: none;
}

/* 换源入口（复用 cache-btn 竖排样式） */
.switch-btn-label {
  color: var(--zy-accent);
}

/* 换源弹层（wd-popup bottom） */
.source-sheet {
  padding: 28rpx 32rpx 36rpx;
  display: flex;
  flex-direction: column;
  gap: 20rpx;
}

.source-sheet-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.source-sheet-title {
  font-size: 30rpx;
  font-weight: 700;
  color: var(--zy-text);
}

.source-sheet-close {
  padding: 6rpx;
  margin-right: -6rpx;
}

.source-sheet-current {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}

.source-sheet-search {
  display: flex;
  align-items: center;
  gap: 16rpx;
}

.source-sheet-input {
  flex: 1;
  min-width: 0;
}

.source-sheet-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16rpx;
  padding: 40rpx 0;
}

.source-sheet-empty {
  padding: 32rpx 0;
  text-align: center;
  font-size: 24rpx;
  color: var(--zy-text-dim);
}

.source-list {
  max-height: 56vh;
  overflow-y: auto;
}

.source-item {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 18rpx 8rpx;
  border-bottom: 1rpx solid var(--zy-border);

  &:last-child {
    border-bottom: none;
  }

  &.busy {
    opacity: 0.55;
    pointer-events: none;
  }

  &:active:not(.busy) {
    background: rgba(var(--zy-accent-rgb), 0.06);
  }
}

.site-badge {
  flex-shrink: 0;
  max-width: 160rpx;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 20rpx;
  font-weight: 600;
  color: var(--zy-accent);
  background: rgba(var(--zy-accent-rgb), 0.1);
  border: 1rpx solid rgba(var(--zy-accent-rgb), 0.3);
  border-radius: 999rpx;
  padding: 4rpx 16rpx;
}

.source-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4rpx;
}

.source-name {
  font-size: 26rpx;
  font-weight: 600;
  color: var(--zy-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.source-sub {
  font-size: 20rpx;
  color: var(--zy-text-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.source-score {
  flex-shrink: 0;
  font-size: 20rpx;
  color: var(--zy-text-secondary);
  background: var(--zy-bg-card-hover, rgba(0, 0, 0, 0.04));
  border-radius: 999rpx;
  padding: 4rpx 14rpx;
}

.source-busy {
  flex-shrink: 0;
  font-size: 20rpx;
  color: var(--zy-accent);
}
</style>
