<script setup lang="ts">
import type { CachedEpisode } from '@/stores/video-cache'
import { proxyResourceUrl } from '@/api/http'
import { CANCELLED_REASON, useVideoCache } from '@/composables/useVideoCache'
import { formatBytes } from '@/utils/cache'
import { checkShowCoverExists } from '@/utils/cache-video/cover'
import { toFileUrl } from '@/utils/cache-video/fs'
import { showCoverPath } from '@zplayer/shared/video-cache'

// #ifdef APP-PLUS
declare const plus: any
// #endif

const props = defineProps<{
  entry: CachedEpisode
}>()
const emit = defineEmits<{
  (e: 'removed'): void
  (e: 'play', payload: {
    siteId: string
    videoId: string
    videoName: string
    epIndex: number
    epName: string
    playFlag: string
    playUrl: string
  }): void
}>()
const { removeOne, download, cancel } = useVideoCache()

/** 本地封面是否存在。null=探测中/非APP，true=有本地 _cover.jpg，false=仅有 entry.pic(需在线拉) */
const localCoverExists = ref<boolean | null>(null)

/** 探一次本地 _cover.jpg。checkShowCoverExists 已修 5+ runtime quirk 误判
 *  (entry.isFile && nameMatches 二次验证),直接复用。 */
async function probeLocalCover() {
  // #ifdef APP-PLUS
  const coverPath = showCoverPath(props.entry.videoName, props.entry.videoId)
  localCoverExists.value = await checkShowCoverExists(coverPath)
  // #endif
}

onMounted(() => {
  void probeLocalCover()
})

/** 从缓存主页/详情页回退时重新探一次 —— 后台 downloadM3U8 可能在 onMounted 之后
 *  才补齐封面,onShow 触发刷新让"本地优先"在用户回到列表时立刻生效。 */
onShow(() => {
  void probeLocalCover()
})

const statusMeta = computed(() => {
  switch (props.entry.status) {
    case 'completed':
      return { label: '已缓存', tone: 'ok' }
    case 'downloading':
      return { label: '下载中', tone: 'busy' }
    case 'queued':
      return { label: '排队中', tone: 'busy' }
    case 'partial':
      return { label: '不完整', tone: 'warn' }
    case 'corrupted':
      return { label: '已损坏', tone: 'err' }
    case 'failed':
      return { label: '失败', tone: 'err' }
    default:
      return { label: '未知', tone: 'idle' }
  }
})

const isPlayable = computed(() =>
  props.entry.status === 'completed' || props.entry.status === 'partial',
)

const progressPct = computed(() => {
  const segs = props.entry.segmentCount
  const done = props.entry.downloadedSegments
  if (!segs || !done) return null
  return Math.min(100, Math.floor((done / segs) * 100))
})

/** 实时下载速率字符串(由 entry.recentSpeedBps EMA 平滑)。状态非 downloading 或
 *  速率太低(< 100 B/s,基本等于卡住)时不显示,避免视觉噪音。 */
const speedLabel = computed(() => {
  if (props.entry.status !== 'downloading') return ''
  const bps = props.entry.recentSpeedBps
  if (!bps || bps < 100) return ''
  if (bps >= 1024 * 1024) return `${(bps / 1024 / 1024).toFixed(2)} MB/s`
  if (bps >= 1024) return `${(bps / 1024).toFixed(1)} KB/s`
  return `${Math.round(bps)} B/s`
})

const epLabel = computed(() =>
  `EP${String(props.entry.epIndex + 1).padStart(2, '0')}`,
)

/** 缩略图渲染:用 <image> 标签而不是 CSS background-image。
 *
 * 原因:webview 加载 file:///storage/emulated/0/... 在 Android 6+ scope storage 被系统
 * 静默拦截,表现为背景空白。改用 <image> 标签,APP 端走原生 image view,file:// 加载稳定,
 * 且 onerror 事件可降级到下一档(背景图方案 CSS 失败无法 onerror)。
 *
 * 三层降级:
 *  - ① <image> 本地 file:// _cover.jpg (localCoverExists === true)
 *  - ② <image> 在线 proxyResourceUrl(pic) (本地无/失败,onerror 触发 onlineCoverFailed)
 *  - ③ <view> hsl 渐变 (online 也失败/无 pic) */
const localCoverFailed = ref(false)
const onlineCoverFailed = ref(false)

const localCoverUrl = computed(() => {
  if (localCoverExists.value !== true) return ''
  return toFileUrl(showCoverPath(props.entry.videoName, props.entry.videoId))
})
const onlineCoverUrl = computed(() => {
  return props.entry.pic ? proxyResourceUrl(props.entry.pic) : ''
})
const fallbackStyle = computed(() => {
  let h = 0
  for (const ch of props.entry.videoName) {
    h = (h * 31 + ch.charCodeAt(0)) % 360
  }
  return { background: `linear-gradient(135deg, hsl(${h} 58% 55%), hsl(${(h + 40) % 360} 62% 45%))` }
})

function onLocalCoverError() {
  console.warn(`[thumb] CacheItem 本地封面加载失败,降级到 online: ${localCoverUrl.value}`)
  localCoverFailed.value = true
}
function onOnlineCoverError() {
  console.warn(`[thumb] CacheItem 在线封面加载失败,降级到渐变: ${onlineCoverUrl.value}`)
  onlineCoverFailed.value = true
}

async function onRemove() {
  const { confirm } = await uni.showModal({
    title: '删除缓存',
    content: `移除「${props.entry.videoName} ${epLabel.value}」的本地缓存？`,
    confirmText: '删除',
    confirmColor: '#ef4444',
  })
  if (!confirm) return
  removeOne(props.entry.siteId, props.entry.videoId, props.entry.key)
  emit('removed')
}

/** 续下入口 —— partial / downloading 都直接显示"继续"按钮,点击后:
 *  - partial:直接 download() 走续下逻辑(m3u8 跳过已下段)
 *  - downloading:先 cancel() 清理可能残留的 in-flight job(强杀场景 queue 已空,等价 no-op),
 *    再 download() 启动新一轮 —— 用户不必先手动"暂停"再"开始"(2026-07-27 反馈:强杀后
 *    卡片状态卡在 downloading,只能先暂停再继续,体验差) */
async function onResume() {
  if (props.entry.status === 'downloading') {
    cancel(props.entry.siteId, props.entry.videoId, props.entry.key)
  }
  const r = await download({
    siteId: props.entry.siteId,
    videoId: props.entry.videoId,
    videoName: props.entry.videoName,
    epIndex: props.entry.epIndex,
    epName: props.entry.epName,
    playFlag: props.entry.playFlag,
    playUrl: props.entry.playUrl,
    epKey: props.entry.key,
    pic: props.entry.pic,
  })
  if (r.ok) {
    uni.showToast({ title: '继续下载中...', icon: 'none' })
  }
  else if (r.reason !== CANCELLED_REASON) {
    // scope A 取消（reason=CANCELLED_REASON）不 toast——用户主动操作，提示多余
    uni.showToast({ title: r.reason, icon: 'none' })
  }
}

/** downloading 状态:点暂停,写 partial + interruptReason=user(不启动任何下载) */
function onPause() {
  cancel(props.entry.siteId, props.entry.videoId, props.entry.key)
  uni.showToast({ title: '已暂停,可继续下载', icon: 'none' })
}

function onTapRow() {
  // queued entry 的 playUrl 非空(batchDownload 预创建时传入真实 ep.url),
  // 但集尚未下载 —— 放行会 emit('play') 跳播放页播未下载的集(消耗流量/失败)。
  if (props.entry.status === 'queued') return
  if (!props.entry.playUrl) {
    uni.navigateTo({
      url: `/pages-sub/detail/index?id=${encodeURIComponent(props.entry.videoId)}`,
    })
    return
  }
  emit('play', {
    siteId: props.entry.siteId,
    videoId: props.entry.videoId,
    videoName: props.entry.videoName,
    epIndex: props.entry.epIndex,
    epName: props.entry.epName,
    playFlag: props.entry.playFlag,
    playUrl: props.entry.playUrl,
  })
}
</script>

<template>
  <view class="card" hover-class="card-hover" :hover-stay-time="100" @tap="onTapRow">
    <!-- 上半：缩略图 + 信息（不再与按钮抢横向空间） -->
    <view class="body">
      <view class="thumb">
        <!-- ① 本地 file:// 封面 —— APP 端走原生 image view -->
        <image
          v-if="localCoverExists === true && !localCoverFailed"
          :src="localCoverUrl"
          class="thumb-img"
          mode="aspectFill"
          @error="onLocalCoverError"
        />
        <!-- ② 在线 pic -->
        <image
          v-else-if="!onlineCoverFailed && onlineCoverUrl"
          :src="onlineCoverUrl"
          class="thumb-img"
          mode="aspectFill"
          @error="onOnlineCoverError"
        />
        <!-- ③ hsl 渐变兜底 -->
        <view v-else class="thumb-img" :style="fallbackStyle" />
        <view class="thumb-shade" />
        <!-- 右下：EP badge（替代时长） -->
        <view class="ep-badge">
          <text class="ep-badge-text">
            {{ epLabel }}
          </text>
        </view>
        <!-- 左上：下载中脉动圆点 -->
        <view v-if="entry.status === 'downloading' || entry.status === 'queued'" class="status-pulse" />
      </view>

      <view class="info">
        <text class="title">
          {{ entry.videoName }}
        </text>
        <text v-if="entry.epName" class="ep-name">
          {{ entry.epName }}
        </text>

        <view class="meta">
          <text class="meta-text">
            {{ formatBytes(entry.cachedBytes) }}
          </text>
          <text v-if="speedLabel" class="meta-text meta-speed">
            · {{ speedLabel }}
          </text>
          <view class="meta-dot" />
          <text class="meta-text">
            {{ entry.type === 'm3u8' ? 'HLS' : 'HTML' }}
          </text>
          <wd-tag v-if="entry.status === 'completed'" type="success" plain custom-class="meta-tag">
            已缓存
          </wd-tag>
          <wd-tag v-else-if="entry.status === 'partial'" type="warning" plain custom-class="meta-tag">
            不完整
          </wd-tag>
          <wd-tag v-else-if="entry.status === 'queued'" type="primary" plain custom-class="meta-tag">
            排队中
          </wd-tag>
          <wd-tag
            v-else-if="entry.status === 'corrupted' || entry.status === 'failed'"
            type="danger"
            plain
            custom-class="meta-tag"
          >
            {{ statusMeta.label }}
          </wd-tag>
        </view>

        <!-- 下载中进度条：条 + 百分比同一行,不再纵向堆叠 -->
        <view v-if="entry.status === 'downloading' && progressPct !== null" class="progress">
          <view class="progress-bar">
            <wd-progress :percentage="progressPct" hide-text :stroke-width="6" />
          </view>
          <text class="progress-text">
            {{ progressPct }}%
          </text>
        </view>
      </view>
    </view>

    <!-- 下半：独立操作行。删除靠左（破坏性操作与主操作拉开距离）,
         继续 / 暂停 / 播放 靠右成组 —— 横向空间充裕,不再挤压标题 -->
    <view v-if="entry.status !== 'queued'" class="foot">
      <view
        class="btn-del"
        hover-class="btn-del-hover"
        :hover-stay-time="80"
        @tap.stop="onRemove"
      >
        <view class="icon-del" />
      </view>

      <view class="foot-main">
        <!-- partial + downloading:继续下载(强杀后 status 卡在 downloading 也直接显示"继续",
            点击先 cancel 再 download,等价于 reconcile + 续下,免去手动暂停+开始的两次点击) -->
        <view
          v-if="entry.status === 'partial' || entry.status === 'downloading'"
          class="btn btn-ghost"
          hover-class="btn-ghost-hover"
          :hover-stay-time="80"
          @tap.stop="onResume"
        >
          <view class="icon-resume" />
          <text class="btn-text btn-text-accent">
            继续
          </text>
        </view>
        <!-- downloading:暂停(不启动下载,仅把 status 改 partial) -->
        <view
          v-if="entry.status === 'downloading'"
          class="btn btn-neutral"
          hover-class="btn-neutral-hover"
          :hover-stay-time="80"
          @tap.stop="onPause"
        >
          <view class="icon-pause" />
          <text class="btn-text btn-text-dim">
            暂停
          </text>
        </view>
        <!-- completed/partial:播放（主操作） -->
        <view
          v-if="isPlayable"
          class="btn btn-play"
          hover-class="btn-play-hover"
          :hover-stay-time="80"
          @tap.stop="onTapRow"
        >
          <view class="icon-play" />
          <text class="btn-text btn-text-on-accent">
            播放
          </text>
        </view>
      </view>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.card {
  display: flex;
  flex-direction: column;
  gap: 20rpx;
  padding: 24rpx;
  background: var(--zy-bg-card);
  border-radius: 28rpx;
  border: 1rpx solid var(--zy-border);
  box-shadow: 0 2rpx 4rpx rgba(0, 0, 0, 0.02);
  transition: transform 200ms cubic-bezier(0.4, 0, 0.2, 1),
              box-shadow 200ms cubic-bezier(0.4, 0, 0.2, 1),
              border-color 200ms ease;
  animation: cardIn 480ms cubic-bezier(0.22, 1, 0.36, 1) both;
  animation-delay: var(--row-delay, 0ms);
}
.card-hover {
  transform: translateY(-4rpx);
  box-shadow: 0 8rpx 24rpx rgba(0, 0, 0, 0.08);
  border-color: color-mix(in srgb, var(--zy-accent) 30%, var(--zy-border));
}
@keyframes cardIn {
  from { opacity: 0; transform: translateY(20rpx); }
  to { opacity: 1; transform: translateY(0); }
}

/* 上半：缩略图 + 信息横向排布 */
.body {
  display: flex;
  gap: 24rpx;
  min-width: 0;
}

/* ---------- 缩略图 ---------- */
.thumb {
  position: relative;
  flex-shrink: 0;
  width: 180rpx;
  height: 120rpx;
  border-radius: 20rpx;
  overflow: hidden;
  align-self: center;
}
.thumb-shade {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(ellipse at center, transparent 40%, rgba(0, 0, 0, 0.25) 100%),
    linear-gradient(180deg, rgba(255, 255, 255, 0.08) 0%, transparent 30%);
  pointer-events: none;
}
.thumb-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.ep-badge {
  position: absolute;
  bottom: 10rpx;
  right: 10rpx;
  padding: 4rpx 12rpx;
  background: rgba(0, 0, 0, 0.65);
  border-radius: 10rpx;
}
.ep-badge-text {
  font-size: 20rpx;
  font-weight: 600;
  color: #fff;
  letter-spacing: 0.02em;
  font-variant-numeric: tabular-nums;
}
.status-pulse {
  position: absolute;
  top: 10rpx;
  left: 10rpx;
  width: 20rpx;
  height: 20rpx;
  border-radius: 50%;
  background: var(--zy-accent);
  box-shadow: 0 0 0 4rpx color-mix(in srgb, var(--zy-accent) 30%, transparent);
  animation: pulse 1.4s ease-in-out infinite;
}
@keyframes pulse {
  0%, 100% { transform: scale(1); opacity: 1; }
  50% { transform: scale(0.7); opacity: 0.6; }
}

/* ---------- 信息 ---------- */
.info {
  flex: 1;
  min-width: 0;
  align-self: center;
  display: flex;
  flex-direction: column;
  gap: 8rpx;
}
.title {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-text);
  letter-spacing: -0.01em;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ep-name {
  font-size: 22rpx;
  color: var(--zy-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.meta {
  display: flex;
  align-items: center;
  gap: 10rpx;
  flex-wrap: wrap;
}
.meta-text {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  font-variant-numeric: tabular-nums;
}
/* 速率文本:跟字节数同行,accent 色让"在动"的状态更显眼 */
.meta-speed {
  color: var(--zy-accent);
  font-weight: 600;
}
.meta-dot {
  width: 4rpx;
  height: 4rpx;
  background: var(--zy-border);
  border-radius: 50%;
  flex-shrink: 0;
}
/* wd-tag 透传样式：让标签在 meta 行里垂直居中 + 不额外撑高 */
:deep(.meta-tag) {
  vertical-align: middle;
  margin-left: 4rpx;
}

/* ---------- 进度 ---------- */
.progress {
  display: flex;
  align-items: center;
  gap: 14rpx;
  margin-top: 4rpx;
}
.progress-bar {
  flex: 1;
  min-width: 0;
}
.progress-text {
  flex-shrink: 0;
  min-width: 62rpx;
  text-align: right;
  font-size: 22rpx;
  font-weight: 600;
  color: var(--zy-accent);
  font-variant-numeric: tabular-nums;
}

/* ---------- 操作行 ---------- */
/* 与上半信息区用细分割线隔开,视觉上按钮不再"贴"着标题 */
.foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
  padding-top: 18rpx;
  border-top: 1rpx solid color-mix(in srgb, var(--zy-border) 60%, transparent);
}
.foot-main {
  display: flex;
  align-items: center;
  gap: 14rpx;
}

/* 按钮基座：统一高度 / 圆角 / 内距,三种变体只换配色 */
.btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8rpx;
  height: 60rpx;
  padding: 0 28rpx;
  border-radius: 999rpx;
  transition: transform 120ms ease, background 200ms ease,
              opacity 160ms ease, box-shadow 200ms ease;
}
.btn-text {
  font-size: 24rpx;
  font-weight: 600;
  line-height: 1;
  letter-spacing: 0.02em;
}
.btn-text-accent { color: var(--zy-accent); }
.btn-text-dim { color: var(--zy-text-secondary); }
.btn-text-on-accent { color: #fff; }

/* 播放（主操作）：accent 实心胶囊 */
.btn-play {
  background: var(--zy-accent);
  box-shadow: 0 6rpx 18rpx color-mix(in srgb, var(--zy-accent) 38%, transparent);
}
.btn-play-hover {
  transform: scale(0.95);
  opacity: 0.9;
  box-shadow: 0 3rpx 10rpx color-mix(in srgb, var(--zy-accent) 30%, transparent);
}
.icon-play {
  width: 0;
  height: 0;
  border-style: solid;
  border-width: 9rpx 0 9rpx 14rpx;
  border-color: transparent transparent transparent #fff;
  margin-left: 4rpx;
}

/* 继续（次操作）：accent 描边幽灵按钮 */
.btn-ghost {
  background: color-mix(in srgb, var(--zy-accent) 10%, transparent);
  border: 1rpx solid color-mix(in srgb, var(--zy-accent) 32%, transparent);
}
.btn-ghost-hover {
  transform: scale(0.95);
  background: color-mix(in srgb, var(--zy-accent) 20%, transparent);
}
.icon-resume {
  width: 22rpx;
  height: 22rpx;
  border: 3rpx solid var(--zy-accent);
  border-radius: 50%;
  border-top-color: transparent;
}

/* 暂停（中性）：灰底无描边,权重最低 */
.btn-neutral {
  background: var(--zy-bg-card-hover);
}
.btn-neutral-hover {
  transform: scale(0.95);
  background: color-mix(in srgb, var(--zy-text-secondary) 14%, transparent);
}
.icon-pause {
  display: flex;
  align-items: center;
  gap: 4rpx;
  width: 18rpx;
  height: 18rpx;
}
.icon-pause::before,
.icon-pause::after {
  content: '';
  width: 4rpx;
  height: 100%;
  background: var(--zy-text-secondary);
  border-radius: 2rpx;
}

/* 删除：圆形浅底 + CSS ×（hover 变红）,靠左与主操作分离 */
.btn-del {
  flex-shrink: 0;
  width: 60rpx;
  height: 60rpx;
  border-radius: 50%;
  background: var(--zy-bg-card-hover);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform 120ms ease, background 200ms ease;
}
.btn-del-hover {
  transform: scale(0.92);
  background: color-mix(in srgb, #ef4444 16%, transparent);
}
.icon-del {
  position: relative;
  width: 26rpx;
  height: 26rpx;
}
.icon-del::before,
.icon-del::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 0;
  width: 100%;
  height: 3rpx;
  border-radius: 2rpx;
  background: var(--zy-text-secondary);
  transition: background 200ms ease;
}
.icon-del::before { transform: translateY(-50%) rotate(45deg); }
.icon-del::after { transform: translateY(-50%) rotate(-45deg); }
.btn-del-hover .icon-del::before,
.btn-del-hover .icon-del::after {
  background: #ef4444;
}
</style>
