<script setup lang="ts">
import type { ShowAgg } from '@/composables/useVideoCache'
import { proxyResourceUrl } from '@/api/http'
import { CANCELLED_REASON, useVideoCache } from '@/composables/useVideoCache'
import { formatStorageBytes } from '@/utils/cache'
import { checkShowCoverExists } from '@/utils/cache-video/cover'
import { toFileUrl } from '@/utils/cache-video/fs'
import { showCoverPath } from '@zplayer/shared/video-cache'

// #ifdef APP-PLUS
declare const plus: any
// #endif

const props = defineProps<{
  show: ShowAgg
}>()
const emit = defineEmits<{
  (e: 'removed'): void
}>()
const { removeShow, cancelBatch, resumeShow, isBatchRunning, ensureWifiConfirmed } = useVideoCache()

/** 本地封面是否存在(优先用本地 _cover.jpg,缺失走在线 pic,都没有用渐变兜底)。 */
const localCoverExists = ref<boolean | null>(null)

/** 探一次本地 _cover.jpg 是否存在。用 checkShowCoverExists 的 isFile + nameMatches 二次验证,
 *  防止 5+ runtime quirk 把"剧目录存在但 _cover.jpg 不存在"误判为有(返回祖父 entry)。 */
async function probeLocalCover() {
  // #ifdef APP-PLUS
  const coverPath = showCoverPath(props.show.videoName, props.show.videoId)
  localCoverExists.value = await checkShowCoverExists(coverPath)
  // #endif
}

onMounted(() => {
  void probeLocalCover()
})

/** 从详情页回退到缓存主页时(用户离线看缓存列表场景)重新探一次 —— 后台
 *  downloadM3U8 可能在 onMounted 之后才补齐封面,onShow 触发刷新。 */
onShow(() => {
  void probeLocalCover()
})

/** 缩略图渲染:用 <image> 标签而不是 CSS background-image。
 *
 * 原本用 background-image 是 CLAUDE.md 提到"FilmCard 强制走 webview 渲染,APP-VUE/H5 行为一致"
 * —— 但 webview 加载 file:///storage/emulated/0/... 在 Android 6+ scope storage 被系统静默拦截,
 * 表现为背景空白(无错误日志)。改用 <image> 标签后:
 *  - APP 端走原生 image view,不受 webview 限制,file:// 加载稳定
 *  - H5 端走 webview img 元素,本身没 file:// 受限(走 http)
 *  - onerror 事件可降级到下一档,行为可控(背景图方案 CSS 失败无法 onerror)
 *
 * 三层降级:
 *  - ① <image> 本地 file:// _cover.jpg (localCoverExists === true)
 *  - ② <image> 在线 proxyResourceUrl(pic) (本地无/失败,onerror 触发 onlineCoverFailed)
 *  - ③ <view> hsl 渐变 (online 也失败/无 pic) */
const localCoverFailed = ref(false)
const onlineCoverFailed = ref(false)

const localCoverUrl = computed(() => {
  if (localCoverExists.value !== true) return ''
  return toFileUrl(showCoverPath(props.show.videoName, props.show.videoId))
})
const onlineCoverUrl = computed(() => {
  return props.show.pic ? proxyResourceUrl(props.show.pic) : ''
})
const fallbackStyle = computed(() => {
  let h = 0
  for (const ch of props.show.videoName) {
    h = (h * 31 + ch.charCodeAt(0)) % 360
  }
  return { background: `linear-gradient(135deg, hsl(${h} 58% 55%), hsl(${(h + 40) % 360} 62% 45%))` }
})

function onLocalCoverError() {
  console.warn(`[thumb] ShowCard 本地封面加载失败,降级到 online: ${localCoverUrl.value}`)
  localCoverFailed.value = true
}
function onOnlineCoverError() {
  console.warn(`[thumb] ShowCard 在线封面加载失败,降级到渐变: ${onlineCoverUrl.value}`)
  onlineCoverFailed.value = true
}

/** 整剧状态汇总:全部完成 → ok;有下载中/排队 → busy;有未完成 → warn;全失败 → err。 */
const statusMeta = computed(() => {
  const s = props.show
  if (s.downloadingEpisodes > 0) return { label: `${s.downloadingEpisodes} 集下载中`, tone: 'busy' }
  if (s.queuedEpisodes > 0) return { label: `${s.queuedEpisodes} 集排队中`, tone: 'busy' }
  if (s.completedEpisodes === s.totalEpisodes) return { label: '全部已缓存', tone: 'ok' }
  if (s.partialEpisodes > 0) return { label: `${s.partialEpisodes} 集未完成`, tone: 'warn' }
  return { label: '部分已缓存', tone: 'idle' }
})

const progressPct = computed(() => {
  const total = props.show.totalEpisodes
  if (!total) return 0
  return Math.min(100, Math.round((props.show.completedEpisodes / total) * 100))
})

const progressColor = computed(() => {
  if (statusMeta.value.tone === 'warn') return '#f59e0b'
  if (statusMeta.value.tone === 'err') return '#ef4444'
  return ''
})

function onTap() {
  uni.navigateTo({
    url: `/pages-sub/my-video-cache/show/index?siteId=${encodeURIComponent(props.show.siteId)}`
      + `&videoId=${encodeURIComponent(props.show.videoId)}`
      + `&videoName=${encodeURIComponent(props.show.videoName)}`,
  })
}

async function onRemove() {
  const { confirm } = await uni.showModal({
    title: '删除整剧缓存',
    content: `移除「${props.show.videoName}」的所有本地缓存(共 ${props.show.totalEpisodes} 集)?此操作不可撤销。`,
    confirmText: '删除',
    confirmColor: '#ef4444',
  })
  if (!confirm) return
  removeShow(props.show.siteId, props.show.videoId)
  emit('removed')
}

/**
 * 该剧有正在跑的批量任务 → 显示「取消下载」。
 *
 * 数据源必须是 `isBatchRunning`(查 `batchStates`),不能是 `downloadEpisodes + queuedEpisodes`:
 * batchDownload 完成时 `batchStates.delete(showKey)` 同步执行,UI 立刻收口;
 * 但 store.entries 的 'downloading' 状态可能残留(跨页并发单集缓存在跑 / 崩溃后 persist 残留),
 * 用 entries 状态会让已完成批次误显示「取消下载」按钮,点了 cancelBatch 找不到 ctrl →
 * found=false。2026-07-28 用户报「取消批量下载失败」的真因。
 */
const hasActiveBatch = computed(() =>
  isBatchRunning(props.show.siteId, props.show.videoId),
)

/** 该剧仅剩 partial(无活跃批量) → 显示「继续下载」。与 hasActiveBatch 互斥。 */
const hasPartialOnly = computed(() =>
  !hasActiveBatch.value && props.show.partialEpisodes > 0,
)

/** 取消整剧批量:downloading → partial,queued 移除,completed 保留。 */
async function onCancelBatch() {
  cancelBatch(props.show.siteId, props.show.videoId, 'user')
  uni.showToast({ title: '已取消下载', icon: 'none' })
}

/** 继续下载整剧所有 partial 集(改用 batchDownload 集级 3 并发)。 */
async function onResumeShow() {
  if (isBatchRunning(props.show.siteId, props.show.videoId)) {
    uni.showToast({ title: '该剧正在批量下载', icon: 'none' })
    return
  }
  if (!await ensureWifiConfirmed()) return
  const results = await resumeShow(props.show.siteId, props.show.videoId)
  const ok = results.filter(r => r.ok).length

  // 用户中途点「取消下载」/ 流量保护暂停:那边已 toast 过,这里静默(否则会弹内部英文 'cancelled')
  if (results.some(r => r.reason === CANCELLED_REASON)) return

  // 全部失败时(典型: 无网络、源全部不可达)用首个 reason,避免"没有需要续下的集"误导
  if (ok > 0) {
    uni.showToast({ title: `已续下 ${ok} 集`, icon: 'none' })
  }
  else if (results[0]?.reason) {
    uni.showToast({ title: results[0].reason, icon: 'none' })
  }
  else {
    uni.showToast({ title: '没有需要续下的集', icon: 'none' })
  }
}
</script>

<template>
  <view class="card" hover-class="card-hover" :hover-stay-time="100" @tap="onTap">
    <!-- 缩略图 -->
    <view class="thumb">
      <!-- ① 本地 file:// 封面 —— APP 端走原生 image view,webview 拦截 file:// 的限制不适用 -->
      <image
        v-if="localCoverExists === true && !localCoverFailed"
        :src="localCoverUrl"
        class="thumb-img"
        mode="aspectFill"
        @error="onLocalCoverError"
      />
      <!-- ② 在线 pic —— 本地无/失败,onerror 降级 -->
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
      <!-- 右下:集数 badge -->
      <view class="ep-badge">
        <text class="ep-badge-text">
          {{ show.totalEpisodes }} 集
        </text>
      </view>
      <!-- 左上:下载中/排队中脉动圆点(busky tone 与 statusMeta 一致) -->
      <view v-if="show.downloadingEpisodes > 0 || show.queuedEpisodes > 0" class="status-pulse" />
    </view>

    <!-- 信息 -->
    <view class="info">
      <text class="title">
        {{ show.videoName }}
      </text>

      <view class="meta">
        <text class="meta-text">
          {{ formatStorageBytes(show.totalBytes) }}
        </text>
        <view class="meta-dot" />
        <text class="meta-text">
          {{ show.completedEpisodes }}/{{ show.totalEpisodes }} 集
        </text>
      </view>

      <!-- 进度条 -->
      <wd-progress
        :percentage="progressPct"
        :color="progressColor"
        hide-text
        :stroke-width="8"
        custom-class="show-progress"
      />

      <!-- 状态标签 -->
      <view class="status-row">
        <wd-tag
          :type="statusMeta.tone === 'ok' ? 'success' : statusMeta.tone === 'warn' ? 'warning' : statusMeta.tone === 'busy' ? 'primary' : 'default'"
          plain
          size="small"
        >
          {{ statusMeta.label }}
        </wd-tag>
      </view>
    </view>

    <!-- 右侧操作 -->
    <view class="actions">
      <view v-if="hasActiveBatch" class="btn-action btn-cancel" @tap.stop="onCancelBatch">
        <wd-icon name="close-circle" size="20px" color="#ef4444" />
      </view>
      <view v-else-if="hasPartialOnly" class="btn-action btn-resume" @tap.stop="onResumeShow">
        <wd-icon name="download" size="20px" color="var(--zy-accent)" />
      </view>
      <view class="btn-del" hover-class="btn-del-hover" :hover-stay-time="80" @tap.stop="onRemove">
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
  width: 160rpx;
  height: 220rpx;
  border-radius: 20rpx;
  overflow: hidden;
  align-self: center;
  background-color: var(--zy-bg-card-hover);
  background-size: cover;
  background-position: center;
}
.thumb-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.thumb-shade {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(ellipse at center, transparent 40%, rgba(0, 0, 0, 0.2) 100%);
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
  gap: 12rpx;
}
.title {
  font-size: 30rpx;
  font-weight: 600;
  color: var(--zy-text);
  line-height: 1.3;
  /* 最多 2 行 */
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.meta {
  display: flex;
  align-items: center;
  gap: 12rpx;
}
.meta-text {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  font-variant-numeric: tabular-nums;
}
.meta-dot {
  width: 6rpx;
  height: 6rpx;
  border-radius: 50%;
  background: var(--zy-text-dim);
  opacity: 0.5;
}
.status-row {
  margin-top: 4rpx;
}

/* ---------- 操作 ---------- */
.actions {
  align-self: center;
  display: flex;
  flex-direction: column;
  gap: 12rpx;
}
.btn-action {
  width: 64rpx;
  height: 64rpx;
  border-radius: 50%;
  background: var(--zy-bg-card-hover);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background 200ms ease;
}
.btn-del {
  width: 64rpx;
  height: 64rpx;
  border-radius: 50%;
  background: var(--zy-bg-card-hover);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background 200ms ease;
}
.btn-del-hover {
  background: color-mix(in srgb, #ef4444 16%, transparent);
}
.icon-del {
  width: 24rpx;
  height: 24rpx;
  background: var(--zy-text-secondary);
  -webkit-mask: radial-gradient(circle 4rpx at 50% 30%, #000 100%, transparent) ,
                linear-gradient(#000, #000) center 8rpx / 4rpx 12rpx no-repeat;
  clip-path: polygon(
    30% 20%, 70% 20%, 80% 35%, 100% 35%, 100% 45%, 90% 45%, 90% 90%, 10% 90%, 10% 45%, 0 45%, 0 35%, 20% 35%
  );
}
.btn-del-hover .icon-del {
  background: #ef4444;
}
</style>
