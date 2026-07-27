<script setup lang="ts">
import type { CachedEpisode } from '@/stores/video-cache'
import { useVideoCache } from '@/composables/useVideoCache'
import { formatBytes } from '@/utils/cache'
import { proxyResourceUrl } from '@/api/http'
import { episodeCoverPath } from '@/utils/cache-video/paths'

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

onMounted(async () => {
  // #ifdef APP-PLUS
  const coverPath = episodeCoverPath(props.entry.videoName, props.entry.videoId, props.entry.epIndex, props.entry.epName)
  localCoverExists.value = await new Promise<boolean>((resolve) => {
    plus.io.resolveLocalFileSystemURL(
      coverPath,
      () => resolve(true),
      () => resolve(false),
    )
  })
  // #endif
})

const statusMeta = computed(() => {
  switch (props.entry.status) {
    case 'completed':
      return { label: '已缓存', tone: 'ok' }
    case 'downloading':
      return { label: '下载中', tone: 'busy' }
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

const epLabel = computed(() =>
  `EP${String(props.entry.epIndex + 1).padStart(2, '0')}`,
)

/** 缩略图渲染：优先本地 _cover.jpg（download 时一并缓存,离线不裂图）→ entry.pic 在线拉 → hsl 渐变兜底。
 *  参考 FilmCard.vue 写法:CSS background-image 强制走 webview 渲染,
 *  APP-VUE / H5 行为一致;proxyResourceUrl 自动处理外网图 CORS。 */
const thumbStyle = computed(() => {
  if (localCoverExists.value === true) {
    const localPath = episodeCoverPath(props.entry.videoName, props.entry.videoId, props.entry.epIndex, props.entry.epName)
    // file:// 协议让 webview 直接读本地文件(Android 公共路径);
    // iOS 沙盒路径 _doc/ 同样以 file:// 访问。APP-VUE 默认开启 webview-allow-file-access。
    return { background: `url(file://${localPath}) center/cover no-repeat` }
  }
  if (props.entry.pic) {
    return { background: `url(${proxyResourceUrl(props.entry.pic)}) center/cover no-repeat` }
  }
  // 兜底:基于 videoName 生成稳定色相,同一部剧色相一致
  let h = 0
  for (const ch of props.entry.videoName) {
    h = (h * 31 + ch.charCodeAt(0)) % 360
  }
  return {
    background: `linear-gradient(135deg, hsl(${h} 58% 55%), hsl(${(h + 40) % 360} 62% 45%))`,
  }
})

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

/** partial 状态:点继续下载,走 download() resume 逻辑(m3u8 跳过已下段) */
async function onResume() {
  // 立刻反馈(download 内部会把 store entry 标 'downloading',UI 切进度条 + 取消按钮)
  const reasonText = props.entry.interruptReason === 'network'
    ? '网络中断,继续下载中...'
    : '继续下载中...'
  uni.showToast({ title: reasonText, icon: 'none' })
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
  if (!r.ok) {
    // 失败覆盖前面的"继续下载中..." toast,显示真实错误
    uni.showToast({ title: r.reason, icon: 'none' })
  }
}

/** downloading 状态:点取消,写 partial + interruptReason=user */
function onCancel() {
  cancel(props.entry.siteId, props.entry.videoId, props.entry.key)
  uni.showToast({ title: '已暂停,可继续下载', icon: 'none' })
}

function onTapRow() {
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
    <!-- 缩略图 -->
    <view class="thumb" :style="thumbStyle">
      <view class="thumb-shade" />
      <!-- 右下：EP badge（替代时长） -->
      <view class="ep-badge">
        <text class="ep-badge-text">{{ epLabel }}</text>
      </view>
      <!-- 左上：下载中脉动圆点 -->
      <view v-if="entry.status === 'downloading'" class="status-pulse" />
    </view>

    <!-- 信息 -->
    <view class="info">
      <text class="title">{{ entry.videoName }}</text>
      <text v-if="entry.epName" class="ep-name">{{ entry.epName }}</text>

      <view class="meta">
        <text class="meta-text">{{ formatBytes(entry.cachedBytes) }}</text>
        <view class="meta-dot" />
        <text class="meta-text">{{ entry.type === 'm3u8' ? 'HLS' : 'HTML' }}</text>
        <wd-tag v-if="entry.status === 'completed'" type="success" plain custom-class="meta-tag">已缓存</wd-tag>
        <wd-tag v-else-if="entry.status === 'partial'" type="warning" plain custom-class="meta-tag">不完整</wd-tag>
        <wd-tag
          v-else-if="entry.status === 'corrupted' || entry.status === 'failed'"
          type="danger"
          plain
          custom-class="meta-tag"
        >
          {{ statusMeta.label }}
        </wd-tag>
      </view>

      <!-- 下载中进度条 -->
      <view v-if="entry.status === 'downloading' && progressPct !== null" class="progress">
        <wd-progress :percentage="progressPct" hide-text :stroke-width="8" />
        <text class="progress-text">{{ progressPct }}%</text>
      </view>
    </view>

    <!-- 操作按钮:继续(partial)/ 播放(completed+partial)/ 取消(downloading)/ 删除(始终) -->
    <view class="actions">
      <!-- partial:继续下载 -->
      <view
        v-if="entry.status === 'partial'"
        class="btn-resume"
        hover-class="btn-resume-hover"
        :hover-stay-time="80"
        @tap.stop="onResume"
      >
        <view class="icon-resume" />
        <text class="btn-resume-text">继续</text>
      </view>
      <!-- completed/partial:播放 -->
      <view
        v-if="isPlayable"
        class="btn-play"
        hover-class="btn-play-hover"
        :hover-stay-time="80"
        @tap.stop="onTapRow"
      >
        <view class="icon-play" />
        <text class="btn-play-text">播放</text>
      </view>
      <!-- downloading:取消 -->
      <view
        v-if="entry.status === 'downloading'"
        class="btn-cancel"
        hover-class="btn-cancel-hover"
        :hover-stay-time="80"
        @tap.stop="onCancel"
      >
        <view class="icon-cancel" />
      </view>
      <!-- 删除(始终) -->
      <view
        class="btn-del"
        hover-class="btn-del-hover"
        :hover-stay-time="80"
        @tap.stop="onRemove"
      >
        <view class="icon-del" />
      </view>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.card {
  display: flex;
  gap: 24rpx;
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
  margin-top: 4rpx;
}
.progress-text {
  display: block;
  margin-top: 10rpx;
  font-size: 22rpx;
  font-weight: 600;
  color: var(--zy-accent);
  font-variant-numeric: tabular-nums;
}

/* ---------- 操作 ---------- */
.actions {
  display: flex;
  align-items: center;
  align-self: center;
  gap: 14rpx;
  flex-shrink: 0;
}

/* 播放：accent 胶囊 + CSS 三角 + 文字 */
.btn-play {
  display: flex;
  align-items: center;
  gap: 8rpx;
  padding: 14rpx 26rpx;
  border-radius: 999rpx;
  background: var(--zy-accent);
  box-shadow: 0 6rpx 18rpx color-mix(in srgb, var(--zy-accent) 38%, transparent);
  transition: transform 120ms ease, opacity 160ms ease, box-shadow 200ms ease;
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
.btn-play-text {
  font-size: 25rpx;
  font-weight: 600;
  color: #fff;
  line-height: 1;
}

/* 删除：圆形浅底 + CSS ×（hover 变红） */
.btn-del {
  width: 64rpx;
  height: 64rpx;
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

/* ---------- 继续下载按钮(partial 状态,胶囊形,类 btn-play)---------- */
.btn-resume {
  display: flex;
  align-items: center;
  gap: 8rpx;
  padding: 0 22rpx;
  height: 56rpx;
  border-radius: 28rpx;
  background: color-mix(in srgb, var(--zy-accent) 12%, transparent);
  border: 1rpx solid color-mix(in srgb, var(--zy-accent) 35%, transparent);
}
.btn-resume-hover {
  background: color-mix(in srgb, var(--zy-accent) 20%, transparent);
}
.icon-resume {
  width: 22rpx;
  height: 22rpx;
  border: 3rpx solid var(--zy-accent);
  border-radius: 50%;
  border-top-color: transparent;
}
.btn-resume-text {
  font-size: 22rpx;
  font-weight: 600;
  color: var(--zy-accent);
  letter-spacing: 0.02em;
}

/* ---------- 取消按钮(downloading 状态,圆形,类 btn-del 但更柔和)---------- */
.btn-cancel {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 56rpx;
  height: 56rpx;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.06);
}
.btn-cancel-hover {
  background: rgba(0, 0, 0, 0.1);
}
.icon-cancel {
  position: relative;
  width: 20rpx;
  height: 20rpx;
}
.icon-cancel::before,
.icon-cancel::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 0;
  width: 100%;
  height: 3rpx;
  background: var(--zy-text-secondary);
  transform-origin: center;
}
.icon-cancel::before {
  transform: translateY(-50%) rotate(45deg);
}
.icon-cancel::after {
  transform: translateY(-50%) rotate(-45deg);
}
</style>
