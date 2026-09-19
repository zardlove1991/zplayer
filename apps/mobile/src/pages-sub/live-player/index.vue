<script setup lang="ts">
import type { Channel, ChannelRoute, EpgProgram } from '@zplayer/shared/live'
import {
  epgTitleToSearchKeyword,
  isCatchupSupported,
  renderCatchupUrl,
  useChannelStore,
  useEpgStore ,
  useIptvStore  ,
} from '@zplayer/shared/live'


import { usePlayerStore } from '@zplayer/shared/video'
import { proxyResourceUrl, proxyUrl } from '@/api/http'
import YbVideo from '@/uni_modules/yingbing-video/components/yb-video/yb-video.vue'

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const playerStore = usePlayerStore()
const channelStore = useChannelStore()
const epgStore = useEpgStore()
const iptvStore = useIptvStore()

const { statusBarHeight } = useStatusBar()
const channelName = ref('')
const channelId = ref('')
const channelTvgId = ref('')
const channelGroup = ref('')
const routes = ref<ChannelRoute[]>([])
const activeTab = ref<'epg' | 'channels'>('epg')
const programList = computed(() => {
  if (!channelTvgId.value) return []
  void nowTick.value // 显式读 nowTick 触发响应式
  return epgStore.programsOf(channelTvgId.value)
})
const currentProgramInList = computed(() => {
  void nowTick.value
  return programList.value.find(p => p.start <= Date.now() && p.end > Date.now())
})

function isPastProgram(p: EpgProgram): boolean {
  void nowTick.value
  return p.end <= Date.now() && !(currentProgramInList.value && p.start === currentProgramInList.value.start)
}

function isReplayTarget(p: EpgProgram): boolean {
  return !!replayProgram.value && replayProgram.value.start === p.start
}
// 节目单面板加载/失败态：以 store 状态为准，避免拉取期间把空列表当成「暂无节目数据」
const epgPanelLoading = computed(() =>
  !!channelTvgId.value && !programList.value.length && epgStore.loading,
)
const epgPanelError = computed(() =>
  !!channelTvgId.value && !programList.value.length && !epgStore.loading && !!epgStore.error,
)
const routeIndex = ref(0)
const playUrl = ref('')
const videoType = ref('hls')
const loading = ref(true)
const hlsMuted = ref(false)
const drawerVisible = ref(false)
const videoRef = ref<any>(null)
// 每 60s 触发一次响应式更新（节目切换 / 进度前进）
const nowTick = ref(Date.now())

// 时移回看（catchup）：与桌面端同一门控策略 —— 源声明了 catchup 模板（Channel.playback）
// 才放开过去节目回看，模板渲染 + 上游校验见 startReplay；无模板源维持「暂不支持时移」
const replayProgram = ref<EpgProgram | null>(null)
const playbackTemplate = computed(() => channelStore.getChannelById(channelId.value)?.playback || '')
const canReplay = computed(() => isCatchupSupported(playbackTemplate.value))
// 加载代数：loadStream 每次切流自增；在途回看校验结果若不匹配当前代数则整体丢弃
// （校验最长 10s，期间切台/回直播/换线的用户操作不能被过期结果覆盖 —— 对齐桌面端 loadToken 守卫）
let loadGen = 0
// 回看校验序号：新的 startReplay 使旧的在途校验过期（双击两个过去节目 / 回看中换线）
let replaySeq = 0

const channelsInGroup = computed(() => {
  if (!channelGroup.value) return []
  return channelStore.getChannelsByGroup(channelGroup.value)
})

onLoad((options: any) => {
  channelName.value = decodeURIComponent(options.name || '')
  channelId.value = decodeURIComponent(options.channelId || '')
  channelGroup.value = decodeURIComponent(options.group || '')
  try {
    routes.value = JSON.parse(decodeURIComponent(options.routes || '[]'))
  }
  catch {
    routes.value = [{ url: decodeURIComponent(options.url || '') }]
  }
  routeIndex.value = 0
  channelTvgId.value = decodeURIComponent(options.tvgId || '')
  startPlay()
  bootstrapEpg()
})

/**
 * 节目单自举：列表页 sync 源时会预热 EPG，但冷启动直达播放页 /
 * 切源清空 store 后进来可能还没拉过，这里自行 ensureLoaded
 * （store 内部有缓存 TTL 与「同 URL 已加载即跳过」去重，重复调用无副作用）。
 */
function bootstrapEpg() {
  const epgUrl = iptvStore.currentSource?.epgUrl
  if (channelTvgId.value && epgUrl) void epgStore.ensureLoaded(epgUrl)
}

function startPlay() {
  const route = routes.value[routeIndex.value]
  if (!route?.url) return
  loadStream(route.url)
}

/**
 * 切源核心：根据 URL 判定 videoType + 初始静音策略，再走 v-if swap
 * 强制 yb-video 卸载再挂载（CLAUDE.md 警告过 v-if swap 会导致音频残留，但同
 * URL 时 Vue ref 相等不 fire src watcher 是更麻烦的问题，权衡后保留 v-if swap）。
 * playProgramAt 复用此函数处理 tap 跳转。
 */
function loadStream(url: string) {
  loadGen++
  loading.value = true
  loadFailed.value = false
  hlsMuted.value = false
  armLoadGuard()

  if (url.includes('.m3u8') || url.includes('.m3u')) {
    videoType.value = 'hls'
    hlsMuted.value = true
  }
  else if (url.includes('.flv')) {
    videoType.value = 'flv'
  }
  else if (/\.(?:mp4|webm|mkv)/.test(url)) {
    videoType.value = 'video'
  }
  else {
    videoType.value = 'hls'
    hlsMuted.value = true
  }

  // v-if swap：unmount → nextTick remount 强制 yb-video 重新拉流
  playUrl.value = ''
  nextTick(() => {
    playUrl.value = url
  })
}

/**
 * 点节目单 item 跳播：
 * - 当前节目（p.start <= now < p.end）：回到直播流
 * - 未来节目（p.start > now）：toast 提示未开播
 * - 过去节目（p.end <= now）：源声明了 catchup 模板（Channel.playback）才回看 ——
 *   renderCatchupUrl 渲染模板 → uni.request 校验上游返回 #EXTM3U → loadStream 热切换；
 *   无模板维持「暂不支持时移」：旧签名拼新时间窗口会被上游 403（AGENTS.md「节目单
 *   tap-jump 跳到过去节目不生效」），不做客户端硬拼。与桌面端（app-core LivePlayer）
 *   同一门控策略。
 */
function playProgramAt(p: EpgProgram) {
  const now = Date.now()
  const route = routes.value[routeIndex.value]
  if (!route?.url) {
    uni.showToast({ title: '无可用线路', icon: 'none' })
    return
  }

  if (p.start <= now && p.end > now) {
    // 当前节目：回到直播流
    uni.showToast({ title: '正在播放', icon: 'none' })
    replayProgram.value = null
    loadStream(route.url)
    return
  }
  if (p.start > now) {
    uni.showToast({ title: '节目未开播，到点再看', icon: 'none' })
    return
  }
  if (!canReplay.value) {
    uni.showToast({ title: '当前源未声明时移回看（catchup），仅支持当前/未来节目', icon: 'none' })
    return
  }
  void startReplay(p)
}

/** uni.request 取回放清单（APP 逻辑层无 fetch；H5 走 /__proxy/ 免 CORS） */
function fetchPlaylistText(url: string): Promise<{ statusCode: number; text: string }> {
  return new Promise((resolve, reject) => {
    uni.request({
      url: proxyUrl(url),
      timeout: 10_000,
      success: res => resolve({ statusCode: res.statusCode || 0, text: typeof res.data === 'string' ? res.data : '' }),
      fail: err => reject(new Error(err.errMsg || 'request failed')),
    })
  })
}

/**
 * 回看指定节目：渲染 catchup 模板生成回放 URL，先请求一次校验上游真的返回了
 * 合法 m3u8 清单（403 HTML 之类不喂给 yb-video），通过后走 v-if swap 切流。
 * 过期守卫：校验期间任何 loadStream（切台/回直播）或更新的 startReplay（换线/
 * 点其他过去节目）都会使在途结果作废，过期分支不动 loading/不弹 toast。
 */
async function startReplay(p: EpgProgram) {
  const template = playbackTemplate.value
  const route = routes.value[routeIndex.value]
  if (!template || !route?.url) {
    uni.showToast({ title: '当前源不支持时移回看', icon: 'none' })
    // 回看中模板被源重同步清掉时会走到这：回退直播，别把回放徽标留在冻结画面上
    if (replayProgram.value) {
      replayProgram.value = null
      startPlay()
    }
    return
  }
  const rendered = renderCatchupUrl(template, p.start, p.end, route.url)
  if (!rendered) {
    uni.showToast({ title: '该源回看模板暂不支持，仅支持当前/未来节目', icon: 'none' })
    if (replayProgram.value) {
      replayProgram.value = null
      startPlay()
    }
    return
  }
  const seq = ++replaySeq
  const gen = loadGen
  loading.value = true
  loadFailed.value = false
  try {
    const { statusCode, text } = await fetchPlaylistText(rendered)
    if (seq !== replaySeq || gen !== loadGen) return
    if (!text.trimStart().startsWith('#EXTM3U')) {
      // 真机排查靠这行：request:fail 本身不区分超时/明文拦截，status + body 头才是关键
      console.warn(`[live-catchup] 上游未返回有效回看清单: status=${statusCode} body=${text.slice(0, 60)}`)
      loading.value = false
      uni.showToast({ title: '上游未返回有效回看流，该时段可能不支持时移', icon: 'none' })
      if (replayProgram.value) {
        replayProgram.value = null
        startPlay()
      }
      return
    }
    replayProgram.value = p
    loadStream(rendered)
  }
  catch (e) {
    if (seq !== replaySeq || gen !== loadGen) return
    console.warn('[live-catchup] 校验请求失败:', rendered, e)
    loading.value = false
    uni.showToast({ title: '回看请求失败，暂不支持时移', icon: 'none' })
    if (replayProgram.value) {
      replayProgram.value = null
      startPlay()
    }
  }
}

function backToLive() {
  replayProgram.value = null
  startPlay()
}

/** 无 catchup 的过去节目兜底：去点播源搜这期（标题剥掉日期/期号后缀提高命中） */
function searchProgramOnDemand(p: EpgProgram) {
  const keyword = epgTitleToSearchKeyword(p.title) || p.title
  uni.navigateTo({ url: `/pages-sub/search/index?keyword=${encodeURIComponent(keyword)}` })
}

let playerTick: ReturnType<typeof setInterval> | null = null

function formatTime(ts: number): string {
  const d = new Date(ts)
  const h = d.getHours().toString().padStart(2, '0')
  const m = d.getMinutes().toString().padStart(2, '0')
  return `${h}:${m}`
}

onMounted(() => {
  // 60s 触发节目单响应式更新（进度前进 / 节目切换）
  playerTick = setInterval(() => {
    nowTick.value = Date.now()
  }, 60_000)
})

onUnmounted(() => {
  if (playerTick) {
    clearInterval(playerTick)
    playerTick = null
  }
  clearLoadGuard()
})

// ─── 拉流失败判定(2026-09 审计 4.2;事故#4 重写) ──────────────────
// IPTV 签名过期/断流高频,原实现只听 loadedmetadata,失败黑屏转圈无提示。
// 失败判定用**确定性超时**:loadStream 后 15s 没等到 loadedmetadata 即判失败,
// 显示错误 + 重试入口。
// 刻意不监听 @hlserror:yb-player 的 hlserror 不区分致命与否,直播正常的分片
// 重试也会触发,外部 reload 会打断 hls.js 自愈 —— 实测播放明明正常却反复
// 「自动重连」+ remount 期间框架报 nodeId null(2026-09 事故#4)。
// @error(video 元素真错误)仍保留,立即判失败。
const loadFailed = ref(false)
let loadGuardTimer: ReturnType<typeof setTimeout> | null = null

function armLoadGuard() {
  if (loadGuardTimer) clearTimeout(loadGuardTimer)
  loadGuardTimer = setTimeout(() => {
    loadGuardTimer = null
    if (!loading.value || loadFailed.value) return
    loading.value = false
    loadFailed.value = true
  }, 15000)
}

function clearLoadGuard() {
  if (loadGuardTimer) {
    clearTimeout(loadGuardTimer)
    loadGuardTimer = null
  }
}

function handleLoaded() {
  loading.value = false
  loadFailed.value = false
  clearLoadGuard()
  if (hlsMuted.value) {
    setTimeout(() => { hlsMuted.value = false }, 500)
  }
}

function handleVideoError() {
  clearLoadGuard()
  loading.value = false
  loadFailed.value = true
}

function retryCurrentStream() {
  loadFailed.value = false
  if (playUrl.value) loadStream(playUrl.value)
}

function switchRoute(index: number) {
  if (index === routeIndex.value) return
  routeIndex.value = index
  // 回看中换线：用新线路重新渲染同一节目（与桌面端一致）
  if (replayProgram.value) void startReplay(replayProgram.value)
  else startPlay()
}

function switchChannel(ch: Channel) {
  if (ch.id === channelId.value) {
    drawerVisible.value = false
    return
  }

  channelName.value = ch.name
  channelId.value = ch.id
  channelGroup.value = ch.group
  routes.value = ch.routes
  routeIndex.value = 0
  channelTvgId.value = ch.tvgId || ''
  replayProgram.value = null
  startPlay()
  bootstrapEpg()
  drawerVisible.value = false
}

function toggleDrawer() {
  drawerVisible.value = !drawerVisible.value
}

function goBack() {
  uni.navigateBack()
}

watch(
  () => playerStore.defaultPlaybackRate,
  (rate) => {
    if (videoRef.value) videoRef.value.setVideo('playbackRate', rate)
  },
)
</script>

<template>
  <view class="live-player-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <!-- Video Area -->
    <view class="player-area">
      <view class="video-wrap">
        <!-- #ifdef H5 -->
        <yb-video
          v-if="playUrl"
          ref="videoRef"
          :src="proxyResourceUrl(playUrl)"
          :title="channelName"
          :type="videoType"
          height="inherit"
          render-type="web"
          autoplay
          :muted="hlsMuted"
          header
          controls
          :playback-rate="playerStore.defaultPlaybackRate"
          @loadedmetadata="handleLoaded"
          @error="handleVideoError"
        />
        <!-- #endif -->
        <!-- #ifdef APP-VUE -->
        <yb-video
          v-if="playUrl"
          ref="videoRef"
          :src="playUrl"
          :title="channelName"
          :type="videoType"
          height="inherit"
          render-type="renderjs"
          autoplay
          :muted="hlsMuted"
          header
          controls
          :playback-rate="playerStore.defaultPlaybackRate"
          @loadedmetadata="handleLoaded"
          @error="handleVideoError"
        />
        <!-- #endif -->

        <view v-if="loading || loadFailed" class="loading-mask">
          <template v-if="!loadFailed">
            <view class="loading-spinner" />
            <text class="loading-text">
              加载中...
            </text>
          </template>
          <template v-else>
            <text class="loading-text">
              拉流失败，该频道可能已失效或签名过期
            </text>
            <view class="retry-btn" @tap="retryCurrentStream">
              <text class="retry-text">
                重试
              </text>
            </view>
          </template>
        </view>

        <view class="back-btn" @tap="goBack">
          <wd-icon name="arrow-left" size="20px" color="var(--zy-text)" />
        </view>

        <view class="channel-btn" @tap="toggleDrawer">
          <wd-icon name="list" size="20px" color="var(--zy-text)" />
        </view>
      </view>
    </view>

    <!-- EPG Tab Switch -->
    <view class="epg-tabs">
      <view
        class="epg-tab"
        :class="{ active: activeTab === 'epg' }"
        @tap="activeTab = 'epg'"
      >
        <text class="epg-tab-text">
          节目单
        </text>
      </view>
      <view
        class="epg-tab"
        :class="{ active: activeTab === 'channels' }"
        @tap="activeTab = 'channels'"
      >
        <text class="epg-tab-text">
          频道列表
        </text>
      </view>
    </view>

    <!-- EPG Panel -->
    <scroll-view
      v-if="activeTab === 'epg'"
      scroll-y
      class="epg-panel"
      :scroll-into-view="currentProgramInList ? 'epg-current' : ''"
    >
      <!-- EPG 拉取中 → 行骨架；失败 → 点击重试；都基于 store 状态而非空列表猜测 -->
      <view v-if="epgPanelLoading" class="epg-skel">
        <view v-for="i in 8" :key="i" class="epg-skel-row">
          <view class="zy-skel epg-skel-time" />
          <view class="zy-skel epg-skel-title" />
        </view>
      </view>
      <view v-else-if="epgPanelError" class="epg-empty" @tap="bootstrapEpg">
        <text class="epg-empty-text">
          节目单加载失败，点击重试
        </text>
      </view>
      <view v-else-if="programList.length === 0" class="epg-empty">
        <text class="epg-empty-text">
          {{ channelTvgId ? '暂无节目数据' : '当前频道无 EPG' }}
        </text>
      </view>
      <view
        v-for="p in programList"
        v-else
        :id="currentProgramInList && p.start === currentProgramInList.start ? 'epg-current' : ''"
        :key="`${p.start }-${ p.end}`"
        class="epg-item epg-item-clickable"
        :class="{
          current: currentProgramInList && p.start === currentProgramInList.start,
          past: isPastProgram(p),
          replayable: isPastProgram(p) && canReplay,
          replaying: isReplayTarget(p),
          future: p.start > Date.now(),
        }"
        @tap="playProgramAt(p)"
      >
        <view class="epg-time">
          <text class="epg-time-text">
            {{ formatTime(p.start) }} - {{ formatTime(p.end) }}
          </text>
        </view>
        <view class="epg-title-wrap">
          <text class="epg-title">
            {{ p.title }}
          </text>
          <view
            v-if="currentProgramInList && p.start === currentProgramInList.start"
            class="epg-progress"
          >
            <view
              class="epg-progress-bar"
              :style="{ width: `${epgStore.progress(p) * 100 }%` }"
            />
          </view>
        </view>
        <view v-if="currentProgramInList && p.start === currentProgramInList.start" class="epg-now-badge">
          <text class="epg-now-text">
            ▶ 直播中
          </text>
        </view>
        <view v-else-if="isReplayTarget(p)" class="epg-replay-badge">
          <text class="epg-replay-text replaying">
            ⟲ 回放中
          </text>
        </view>
        <view v-else-if="isPastProgram(p) && canReplay" class="epg-replay-badge">
          <text class="epg-replay-text">
            ⟲ 回看
          </text>
        </view>
        <view v-else-if="isPastProgram(p)" class="epg-vod-badge" @tap.stop="searchProgramOnDemand(p)">
          <text class="epg-vod-text">
            搜点播
          </text>
        </view>
      </view>
    </scroll-view>

    <!-- Channel List Panel (placeholder, drawer is on right) -->
    <view v-else class="epg-panel-placeholder">
      <text class="epg-empty-text">
        频道列表见右侧抽屉
      </text>
    </view>

    <!-- Channel info bar -->
    <view class="info-bar">
      <view v-if="replayProgram" class="live-badge replay-badge">
        <view class="live-dot" />
        <text class="live-text">
          回放
        </text>
      </view>
      <view v-else class="live-badge">
        <view class="live-dot" />
        <text class="live-text">
          直播
        </text>
      </view>
      <view class="info-text-wrap">
        <text class="info-name">
          {{ channelName }}
        </text>
        <text v-if="replayProgram" class="info-replay-title">
          {{ replayProgram.title }}（{{ formatTime(replayProgram.start) }}-{{ formatTime(replayProgram.end) }}）
        </text>
      </view>
      <view v-if="replayProgram" class="back-live-btn" @tap="backToLive">
        <text class="back-live-text">
          回到直播
        </text>
      </view>
      <text v-if="routeIndex > 0" class="info-route">
        线路{{ routeIndex + 1 }}
      </text>
    </view>

    <!-- Route switcher (multi-route) -->
    <view v-if="routes.length > 1" class="route-bar">
      <scroll-view scroll-x class="route-scroll">
        <view
          v-for="(r, i) in routes"
          :key="i"
          class="route-chip"
          :class="{ active: i === routeIndex }"
          @tap="switchRoute(i)"
        >
          <text class="route-chip-text">
            线路{{ i + 1 }}
          </text>
        </view>
      </scroll-view>
    </view>

    <!-- Right drawer: channel list -->
    <wd-popup
      v-model="drawerVisible"
      position="right"
      :style="{ width: '520rpx', height: '100%' }"
      custom-style="border-radius: 0;"
    >
      <view class="drawer" :style="{ paddingTop: `${statusBarHeight}px` }">
        <view class="drawer-header">
          <text class="drawer-title">
            {{ channelGroup }}
          </text>
          <view class="drawer-close" @tap="drawerVisible = false">
            <wd-icon name="close" size="20px" color="var(--zy-text-dim)" />
          </view>
        </view>

        <scroll-view scroll-y class="drawer-body">
          <view
            v-for="ch in channelsInGroup"
            :key="ch.id"
            class="drawer-channel"
            :class="{ active: ch.id === channelId }"
            @tap="switchChannel(ch)"
          >
            <view v-if="ch.id === channelId" class="drawer-playing-dot" />
            <text class="drawer-channel-name">
              {{ ch.name }}
            </text>
          </view>
        </scroll-view>
      </view>
    </wd-popup>
  </view>
</template>

<style lang="scss" scoped>
.live-player-page {
  min-height: 100vh;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
}

.player-area {
  position: relative;
  width: 100%;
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

.retry-btn {
  margin-top: 8rpx;
  padding: 12rpx 48rpx;
  border: 1rpx solid rgba(255, 255, 255, 0.6);
  border-radius: 999rpx;

  .retry-text {
    color: #fff;
    font-size: 26rpx;
  }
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
  to { transform: rotate(360deg); }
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

.channel-btn {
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

/* Info bar */
.info-bar {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 20rpx 32rpx;
  background: var(--zy-bg);
}

.live-badge {
  display: flex;
  align-items: center;
  gap: 6rpx;
  padding: 4rpx 14rpx;
  background: rgba(239, 68, 68, 0.1);
  border-radius: 8rpx;

  &.replay-badge {
    background: rgba(245, 158, 11, 0.12);

    .live-dot {
      background: #f59e0b;
      animation: none;
    }

    .live-text {
      color: #f59e0b;
    }
  }
}

.live-dot {
  width: 12rpx;
  height: 12rpx;
  border-radius: 50%;
  background: #ef4444;
  animation: pulse 1.5s ease-in-out infinite;
}

@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}

.live-text {
  font-size: 22rpx;
  font-weight: 600;
  color: #ef4444;
}

.info-text-wrap {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2rpx;
}

.info-name {
  font-size: 30rpx;
  font-weight: 600;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.info-replay-title {
  font-size: 22rpx;
  color: var(--zy-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.back-live-btn {
  flex-shrink: 0;
  padding: 8rpx 24rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 24rpx;

  &:active {
    background: rgba(var(--zy-accent-rgb), 0.12);
  }
}

.back-live-text {
  font-size: 24rpx;
  color: var(--zy-accent);
}

.info-route {
  font-size: 22rpx;
  color: var(--zy-accent);
  background: rgba(var(--zy-accent-rgb), 0.1);
  padding: 4rpx 14rpx;
  border-radius: 8rpx;
}

/* Route bar */
.route-bar {
  padding: 0 32rpx 16rpx;
}

.route-scroll {
  white-space: nowrap;
}

.route-chip {
  display: inline-flex;
  padding: 12rpx 28rpx;
  margin-right: 12rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 24rpx;

  &.active {
    background: rgba(var(--zy-accent-rgb), 0.12);
    border-color: rgba(var(--zy-accent-rgb), 0.3);

    .route-chip-text {
      color: var(--zy-accent);
      font-weight: 600;
    }
  }
}

.route-chip-text {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

/* Drawer */
.drawer {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--zy-bg);
}

.drawer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20rpx 32rpx;
  border-bottom: 1rpx solid var(--zy-border);
}

.drawer-title {
  font-size: 30rpx;
  font-weight: 700;
  color: var(--zy-text);
}

.drawer-close {
  width: 56rpx;
  height: 56rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.drawer-body {
  flex: 1;
}

.drawer-channel {
  display: flex;
  align-items: center;
  gap: 12rpx;
  padding: 24rpx 32rpx;
  border-bottom: 1rpx solid var(--zy-border);

  &.active {
    background: rgba(var(--zy-accent-rgb), 0.06);

    .drawer-channel-name {
      color: var(--zy-accent);
      font-weight: 600;
    }
  }
}

.drawer-playing-dot {
  width: 10rpx;
  height: 10rpx;
  border-radius: 50%;
  background: #ef4444;
  flex-shrink: 0;
  animation: pulse 1.5s ease-in-out infinite;
}

.drawer-channel-name {
  font-size: 28rpx;
  color: var(--zy-text);
}

/* EPG Tab Switch */
.epg-tabs {
  display: flex;
  background: var(--zy-bg-card);
  border-bottom: 1rpx solid var(--zy-border);
  flex-shrink: 0;
}

.epg-tab {
  flex: 1;
  padding: 24rpx 0;
  text-align: center;
  position: relative;

  &.active {
    .epg-tab-text {
      color: var(--zy-accent);
      font-weight: 600;
    }

    &::after {
      content: '';
      position: absolute;
      left: 50%;
      bottom: 0;
      transform: translateX(-50%);
      width: 60rpx;
      height: 4rpx;
      background: var(--zy-accent);
      border-radius: 2rpx;
    }
  }
}

.epg-tab-text {
  font-size: 28rpx;
  color: var(--zy-text-secondary);
}

/* EPG Panel */
.epg-panel {
  flex: 1;
  height: 100%;
  padding: 16rpx 24rpx;
}

.epg-panel-placeholder {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
}

.epg-empty {
  padding: 80rpx 0;
  text-align: center;
}

.epg-empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

/* 节目单加载骨架（尺寸对齐 epg-item：时间列 + 标题行） */
.epg-skel {
  padding: 8rpx 0;
}

.epg-skel-row {
  display: flex;
  align-items: flex-start;
  gap: 16rpx;
  padding: 20rpx 16rpx;
  border-bottom: 1rpx solid var(--zy-border);
}

.epg-skel-time {
  width: 200rpx;
  height: 28rpx;
  flex-shrink: 0;
}

.epg-skel-title {
  flex: 1;
  height: 32rpx;
}

.epg-item {
  display: flex;
  align-items: flex-start;
  padding: 20rpx 16rpx;
  border-bottom: 1rpx solid var(--zy-border);
  gap: 16rpx;

  &.current {
    background: rgba(var(--zy-accent-rgb), 0.06);
    border-radius: 12rpx;
  }

  &.past {
    opacity: 0.55;

    .epg-title {
      color: var(--zy-text-dim);
    }
  }

  /* 源声明了 catchup：过去节目更亮一点 + 徽标提示可回看 */
  &.past.replayable {
    opacity: 0.8;
  }

  &.replaying {
    background: rgba(var(--zy-accent-rgb), 0.06);
    border-radius: 12rpx;
  }
}

.epg-item-clickable {
  cursor: pointer;
  transition: background 0.15s ease;

  &:active {
    background: rgba(var(--zy-accent-rgb), 0.12);
  }
}

.epg-time {
  width: 200rpx;
  flex-shrink: 0;
}

.epg-time-text {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  font-family: monospace;
}

.epg-title-wrap {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 8rpx;
  min-width: 0;
}

.epg-title {
  font-size: 28rpx;
  color: var(--zy-text);
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.epg-progress {
  width: 100%;
  height: 4rpx;
  background: var(--zy-border);
  border-radius: 2rpx;
  overflow: hidden;
}

.epg-progress-bar {
  height: 100%;
  background: var(--zy-accent);
  transition: width 0.6s linear;
}

.epg-now-badge {
  flex-shrink: 0;
}

.epg-now-text {
  font-size: 22rpx;
  color: #ef4444;
  font-weight: 600;
}

.epg-replay-badge {
  flex-shrink: 0;
}

.epg-replay-text {
  font-size: 22rpx;
  color: var(--zy-accent);
  font-weight: 600;

  &.replaying {
    color: #f59e0b;
  }
}

.epg-vod-badge {
  flex-shrink: 0;
  padding: 4rpx 14rpx;
  border: 1rpx solid var(--zy-border);
  border-radius: 999rpx;
}

.epg-vod-text {
  font-size: 22rpx;
  color: var(--zy-text-secondary);
}
</style>
