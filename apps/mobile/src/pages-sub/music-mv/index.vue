<script setup lang="ts">
import type {MvDetail} from '@zplayer/shared/music';
import { getMusicAdapter  } from '@zplayer/shared/music'
import { computed, ref } from 'vue'
import { useMusic } from '@/composables/useMusic'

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
let retriedOnError = false

const qualityKeys = computed(() =>
  Object.keys(detail.value?.urls || {}).sort((a, b) => Number(b) - Number(a)),
)
const currentUrl = computed(() => detail.value?.urls?.[quality.value] || '')
const qualityLabel = computed(() => (quality.value ? `${quality.value}P` : ''))

async function loadDetail() {
  if (!mvId.value) return
  loading.value = true
  try {
    const adapter = getMusicAdapter(source.value)
    const d = await adapter?.getMvDetail?.(mvId.value)
    if (!d || !Object.keys(d.urls).length) throw new Error('MV 无可播放地址')
    detail.value = d
    quality.value = Object.keys(d.urls).sort((a, b) => Number(b) - Number(a))[0] || ''
  }
  catch (e: any) {
    uni.showToast({ title: e?.message || 'MV 获取失败', icon: 'none' })
    setTimeout(() => uni.navigateBack(), 800)
  }
  finally {
    loading.value = false
  }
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
  uni.showToast({ title: 'MV 加载失败，请稍后重试', icon: 'none' })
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
          {{ loading ? '正在获取 MV…' : '暂无可播放的 MV' }}
        </text>
      </view>
    </view>

    <view class="mv-meta">
      <view class="mv-meta-text">
        <text class="mv-title">
          {{ title }}
        </text>
        <text class="mv-artist">
          {{ artist }}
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

.quality-text {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  font-variant-numeric: tabular-nums;
}
</style>
