<script setup lang="ts">
import type {MvDetail} from '@zplayer/shared/music';
import { getBilibiliMvFallback, getMusicAdapter  } from '@zplayer/shared/music'
import { computed, ref } from 'vue'
import { useMusic } from '@/composables/useMusic'
import { proxyUrl } from '@/api/http'

definePage({
  layout: 'default',
  style: {
    navigationStyle: 'custom',
    navigationBarTitleText: '',
  },
})

const { pauseForOverlay, resumeForOverlay } = useMusic()

const mvId = ref('')
const source = ref('netease')
const title = ref('MV')
const artist = ref('')
const cover = ref('')
const loading = ref(true)
const detail = ref<MvDetail | null>(null)
const quality = ref('')
/** 非 netease 源标记（当前仅 'B站' 兜底源） */
const sourceTag = ref('')
/** loading 文案：进入 B 站兜底后提示换源 */
const loadingText = ref('正在获取 MV…')
let retriedOnError = false

const qualityKeys = computed(() =>
  Object.keys(detail.value?.urls || {}).sort((a, b) => Number(b) - Number(a)),
)
const currentUrl = computed(() => detail.value?.urls?.[quality.value] || '')
const qualityLabel = computed(() => (quality.value ? `${quality.value}P` : ''))

async function loadDetail() {
  if (!mvId.value) return
  loading.value = true
  sourceTag.value = ''
  loadingText.value = '正在获取 MV…'
  try {
    const adapter = getMusicAdapter(source.value)
    const d = await adapter?.getMvDetail?.(mvId.value)
    if (!d || !Object.keys(d.urls).length) throw new Error('MV 无可播放地址')
    detail.value = d
    quality.value = Object.keys(d.urls).sort((a, b) => Number(b) - Number(a))[0] || ''
  }
  catch {
    // 源站拿不到直链（风控/VIP/版权）→ B 站兜底
    await fallbackToBilibili('源站不可用，正在从 B 站查找替代 MV…')
  }
  finally {
    loading.value = false
  }
}

/** B 站兜底共用入口：B 站 CDN 强校验 Referer，H5 dev 包 /__proxy/ 由中间件注入，
 *  APP 原样直连（已知限制）。成功换源返回 true；失败提示「两源均无果」并返回。 */
async function fallbackToBilibili(loadingHint: string): Promise<boolean> {
  loading.value = true
  loadingText.value = loadingHint
  const bili = await getBilibiliMvFallback({ title: title.value, artist: artist.value })
  if (bili) {
    detail.value = {
      ...bili,
      urls: Object.fromEntries(Object.entries(bili.urls).map(([k, u]) => [k, proxyUrl(u)])),
    }
    sourceTag.value = 'B站'
    quality.value = Object.keys(bili.urls).sort((a, b) => Number(b) - Number(a))[0] || ''
    loading.value = false
    return true
  }
  // 文案刻意区别于源站单点失败：出现这句 = 兜底已真实跑过（两源都无果）
  loading.value = false
  uni.showToast({ title: '网易云与 B 站均未找到可播放的 MV', icon: 'none' })
  setTimeout(() => uni.navigateBack(), 800)
  return false
}

function onQualityTap() {
  const keys = qualityKeys.value
  if (keys.length < 2) return
  uni.showActionSheet({
    itemList: keys.map(k => `${k}P`),
    success: (res) => {
      quality.value = keys[res.tapIndex]
    },
  })
}

function onVideoError() {
  // 直链带 wsSecret/wsTime 签名有时效，过期自动重取一次
  if (!retriedOnError) {
    retriedOnError = true
    void loadDetail()
    return
  }
  // 重取仍失败：源站返回过 brs 但直链打不开（IP 绑定 / 风控）——loadDetail
  // 兜底覆盖不到的路径（netease 侧算"成功"），这里补 B 站兜底。
  if (sourceTag.value !== 'B站') {
    void fallbackToBilibili('源站直链失效，正在从 B 站查找替代 MV…')
    return
  }
  uni.showToast({ title: 'MV 加载失败，请稍后重试', icon: 'none' })
}

/** 手动切换：netease ↔ B 站互切。切 B 站失败保留现场提示后重载源站 */
async function switchSource() {
  if (sourceTag.value === 'B站') {
    retriedOnError = false
    await loadDetail()
    return
  }
  loading.value = true
  loadingText.value = '正在从 B 站查找该 MV…'
  detail.value = null
  quality.value = ''
  const bili = await getBilibiliMvFallback({ title: title.value, artist: artist.value })
  if (bili) {
    detail.value = {
      ...bili,
      urls: Object.fromEntries(Object.entries(bili.urls).map(([k, u]) => [k, proxyUrl(u)])),
    }
    sourceTag.value = 'B站'
    quality.value = Object.keys(bili.urls).sort((a, b) => Number(b) - Number(a))[0] || ''
    loading.value = false
    return
  }
  loading.value = false
  uni.showToast({ title: 'B 站未找到可替代的该 MV', icon: 'none' })
  await loadDetail()
}

onLoad((query) => {
  const q = (query || {}) as Record<string, string>
  mvId.value = q.mvId ? decodeURIComponent(q.mvId) : ''
  source.value = q.source ? decodeURIComponent(q.source) : 'netease'
  title.value = q.title ? decodeURIComponent(q.title) : 'MV'
  artist.value = q.artist ? decodeURIComponent(q.artist) : ''
  cover.value = q.cover ? decodeURIComponent(q.cover) : ''
  // 打开 MV 即暂停音乐，页面卸载（返回）时恢复
  pauseForOverlay()
  void loadDetail()
})

onUnload(() => {
  resumeForOverlay()
})
</script>

<template>
  <view class="mv-page">
    <view class="mv-video-wrap">
      <!-- #ifdef H5 -->
      <yb-video
        v-if="currentUrl"
        :src="currentUrl"
        :title="title"
        type="video"
        height="inherit"
        render-type="web"
        autoplay
        header
        controls
        :poster="cover"
        @error="onVideoError"
      />
      <!-- #endif -->
      <!-- #ifdef APP-VUE -->
      <yb-video
        v-if="currentUrl"
        :src="currentUrl"
        :title="title"
        type="video"
        height="inherit"
        render-type="renderjs"
        autoplay
        header
        controls
        :poster="cover"
        @error="onVideoError"
      />
      <!-- #endif -->
      <view v-if="loading || !currentUrl" class="mv-loading">
        <text class="mv-loading-text">
          {{ loading ? loadingText : '暂无可播放的 MV' }}
        </text>
      </view>
    </view>

    <view class="mv-meta">
      <view class="mv-meta-text">
        <view class="mv-title-row">
          <text v-if="sourceTag" class="mv-source-tag">{{ sourceTag }}</text>
          <text class="mv-title">
            {{ title }}
          </text>
        </view>
        <text class="mv-artist">
          {{ artist }}
        </text>
      </view>
      <view class="mv-source-btn" @tap="switchSource">
        <text class="quality-text">
          {{ sourceTag === 'B站' ? '切回源站' : 'B站源' }}
        </text>
      </view>
      <view v-if="qualityKeys.length > 1" class="quality-btn" @tap="onQualityTap">
        <text class="quality-text">
          {{ qualityLabel }}
        </text>
      </view>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.mv-page {
  min-height: 100vh;
  background: var(--zy-bg);
}

.mv-video-wrap {
  width: 100%;
  height: 56.25vw;
  background: #000;
  position: relative;
}

.mv-loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.mv-loading-text {
  font-size: 26rpx;
  color: rgba(255, 255, 255, 0.7);
}

.mv-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20rpx;
  padding: 24rpx 32rpx;
}

.mv-meta-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6rpx;
}

.mv-title-row {
  display: flex;
  align-items: center;
  gap: 10rpx;
  min-width: 0;
}

.mv-source-tag {
  flex-shrink: 0;
  padding: 2rpx 14rpx;
  border-radius: 999rpx;
  font-size: 20rpx;
  color: #fb7299;
  border: 1rpx solid rgba(251, 114, 153, 0.45);
}

.mv-title {
  font-size: 30rpx;
  font-weight: 600;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mv-artist {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.quality-btn {
  flex-shrink: 0;
  padding: 8rpx 20rpx;
  border: 1rpx solid var(--zy-border);
  border-radius: 999rpx;

  &:active { opacity: 0.6; }
}

.mv-source-btn {
  flex-shrink: 0;
  padding: 8rpx 20rpx;
  border: 1rpx solid rgba(251, 114, 153, 0.45);
  border-radius: 999rpx;

  .quality-text { color: #fb7299; }

  &:active { opacity: 0.6; }
}

.quality-text {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  font-variant-numeric: tabular-nums;
}
</style>
