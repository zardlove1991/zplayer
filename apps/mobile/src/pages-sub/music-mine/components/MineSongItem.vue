<script setup lang="ts">
import type { MusicSong } from '@zplayer/shared/music'
import { formatDateTime } from '@/utils/format-time'

interface Props {
  song: MusicSong
  showTime: boolean
  platformName: string
  itemKey: string
  /** 当前展开左滑菜单的 item key（由父组件统一管理，实现多 item 互斥） */
  openKey: string | null
}
interface Emits {
  // 不用 'tap'：它是 uni-app <view> 的原生事件名，父级 @tap 会收到原生事件对象而非 song
  play: [song: MusicSong]
  delete: [song: MusicSong]
  /** 展开/收起时通知父组件更新 openKey（null = 收起） */
  open: [key: string | null]
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

// delete-btn 宽度为 140rpx，translateX 单位是 px，需换算保持一致，
// 否则左滑距离大于按钮宽度，内容会被多推出去露出中间空白
const DELETE_WIDTH = uni.upx2px(140)

const translateX = ref(0)
/** 仅在松手吸附时启用过渡；拖动跟手阶段关闭，避免位移延迟 */
const smooth = ref(true)

let startX = 0
let startY = 0
let startTranslate = 0
let horizontal = false
let decided = false

function onTouchStart(e: any) {
  const t = e.touches[0]
  startX = t.clientX
  startY = t.clientY
  startTranslate = translateX.value
  horizontal = false
  decided = false
  smooth.value = false
}

function onTouchMove(e: any) {
  const t = e.touches[0]
  const dx = t.clientX - startX
  const dy = t.clientY - startY
  if (!decided) {
    // 首次显著位移决定横/竖方向，避免抢占列表竖向滚动
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
    decided = true
    horizontal = Math.abs(dx) > Math.abs(dy)
    if (horizontal)
      emit('open', props.itemKey)
  }
  if (!horizontal) return

  let next = startTranslate + dx
  if (next > 0)
    next = next * 0.3 // 关闭态向右滑的阻尼
  else if (next < -DELETE_WIDTH)
    next = -DELETE_WIDTH + (next + DELETE_WIDTH) * 0.3 // 超出按钮宽度的阻尼
  translateX.value = next
}

function onTouchEnd() {
  if (!horizontal) return
  smooth.value = true
  if (translateX.value < -DELETE_WIDTH / 2) {
    translateX.value = -DELETE_WIDTH
    emit('open', props.itemKey)
  }
  else {
    translateX.value = 0
    emit('open', null)
  }
}

// 父级 openKey 变化（滑开其他 item）时，若自己处于展开则收起
watch(() => props.openKey, (key) => {
  if (key !== props.itemKey && translateX.value !== 0) {
    smooth.value = true
    translateX.value = 0
  }
})

function onTap() {
  if (translateX.value < 0) {
    // 展开态点击内容：先收起，不触发跳转，避免误触
    smooth.value = true
    translateX.value = 0
    emit('open', null)
    return
  }
  emit('play', props.song)
}

function onDelete() {
  emit('delete', props.song)
}
</script>

<template>
  <view class="song-row">
    <!-- 封面：固定在左侧，不参与滑动 -->
    <view class="song-cover" :style="song.cover ? { backgroundImage: `url(${song.cover})` } : {}">
      <view v-if="song.vip" class="vip-badge">
        VIP
      </view>
    </view>
    <!-- 滑动区：左滑文字信息让出右侧，露出删除按钮 -->
    <view
      class="slide-area"
      @touchstart="onTouchStart"
      @touchmove="onTouchMove"
      @touchend="onTouchEnd"
      @tap="onTap"
    >
      <!-- 删除按钮：贴 slide-area 右侧，被文字层遮盖，左滑后露出 -->
      <view class="delete-btn" @tap.stop="onDelete">
        <wd-icon name="delete" size="20px" color="#fff" />
        <text class="delete-text">
          删除
        </text>
      </view>
      <view
        class="song-info"
        :style="{ transform: `translateX(${translateX}px)`, transition: smooth ? 'transform 0.25s ease' : 'none' }"
      >
        <text class="song-title">
          {{ song.title }}
        </text>
        <text class="song-sub">
          {{ song.artist }}{{ song.album ? ` · ${song.album}` : '' }}
        </text>
        <view class="song-meta">
          <text class="source-tag">
            {{ platformName }}
          </text>
          <text v-if="showTime && song.playedAt" class="time-tag">
            {{ formatDateTime(song.playedAt) }}
          </text>
        </view>
      </view>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.song-row {
  display: flex;
  align-items: stretch;
  border-bottom: 1rpx solid var(--zy-border);

  &:last-child {
    border-bottom: none;
  }
}

.song-cover {
  width: 100rpx;
  height: 100rpx;
  margin: 20rpx 24rpx 20rpx 32rpx;
  border-radius: 12rpx;
  background-color: var(--zy-bg-card);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
  position: relative;
}

.vip-badge {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 5;
  padding: 2rpx 8rpx;
  font-size: 18rpx;
  font-weight: 700;
  font-style: italic;
  line-height: 1.4;
  color: #4a3000;
  background: linear-gradient(135deg, #ffe066, #f5c518);
  border-bottom-right-radius: 10rpx;
}

/* 滑动区：封面右侧的整块，overflow 裁掉左侧滑出的文字 */
.slide-area {
  flex: 1;
  min-width: 0;
  position: relative;
  overflow: hidden;
}

/* 删除按钮贴 slide-area 右侧，默认被 song-info 遮盖 */
.delete-btn {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 140rpx;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6rpx;
  background: #e54545;

  &:active {
    background: #c73838;
  }
}

.delete-text {
  font-size: 22rpx;
  color: #fff;
}

/* 文字层：占满 slide-area 盖住删除按钮，左滑 translateX 露出按钮 */
.song-info {
  position: relative;
  z-index: 2;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 6rpx;
  padding: 20rpx 32rpx;
  min-height: 140rpx;
  overflow: hidden;
  background: var(--zy-bg);

  &:active {
    background: var(--zy-bg-card-hover);
  }
}

.song-title {
  font-size: 30rpx;
  font-weight: 500;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.song-sub {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.song-meta {
  display: flex;
  gap: 12rpx;
  align-items: center;
  margin-top: 4rpx;
}

.source-tag {
  display: inline-block;
  padding: 4rpx 14rpx;
  font-size: 20rpx;
  color: var(--zy-accent);
  background: rgba(var(--zy-accent-rgb), 0.1);
  border-radius: 6rpx;
  border: 1rpx solid rgba(var(--zy-accent-rgb), 0.15);
}

.time-tag {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}
</style>
