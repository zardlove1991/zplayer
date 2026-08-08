<script setup lang="ts">
import type { MusicSong } from '@zplayer/shared/music'
import { useMusicFavoriteStore } from '@zplayer/shared/music'
import { scheduleDataSync } from '@/utils/webdav'

const props = defineProps<{
  song: MusicSong
  /** 0=不显示序号（默认），1-50=显示排名 */
  index?: number
  /** 列表上下文：点击后跳转播放器时传入 playlist 切歌 */
  playlist?: MusicSong[]
}>()

const emit = defineEmits<{
  /** 单击：父级可拦截做自定义行为（如榜单页可能拦截） */
  tap: [song: MusicSong]
}>()

const musicFavStore = useMusicFavoriteStore()
const { playSong } = useMusic()

const showIndex = computed(() => props.index && props.index > 0)
const isFav = computed(() => musicFavStore.isFavorite(props.song.id, props.song.source))
const isPodium = computed(() => props.index && props.index <= 3)

async function onTap() {
  if (props.song.isCollection) {
    // 合集项跳转合集详情（与现有 music/index 行为一致）
    uni.navigateTo({
      url: `/pages-sub/music-collection/index?bvid=${encodeURIComponent(props.song.id)}&title=${encodeURIComponent(props.song.title)}&artist=${encodeURIComponent(props.song.artist)}&cover=${encodeURIComponent(props.song.cover)}`,
    })
    return
  }
  const ok = await playSong(props.song, props.playlist)
  if (ok) uni.navigateTo({ url: '/pages-sub/music-player/index' })
  emit('tap', props.song)
}

function onToggleFav() {
  musicFavStore.toggle(props.song)
  scheduleDataSync()
}
</script>

<template>
  <view class="song-item" :class="{ active: isFav }" @tap="onTap">
    <view v-if="showIndex" class="song-index" :class="{ podium: isPodium }">
      <text class="song-index-text">{{ index }}</text>
    </view>
    <view class="song-cover" :style="song.cover ? { backgroundImage: `url(${song.cover})` } : {}">
      <view v-if="song.vip" class="vip-badge">VIP</view>
    </view>
    <view class="song-info">
      <text class="song-title">{{ song.title }}</text>
      <text class="song-artist">{{ song.artist || '未知歌手' }}</text>
    </view>
    <view class="song-actions" @tap.stop>
      <view class="song-action-btn" @tap.stop="onToggleFav">
        <wd-icon
          :name="isFav ? 'star-fill' : 'star'"
          size="18px"
          :color="isFav ? 'var(--zy-accent)' : 'var(--zy-text-dim)'"
        />
      </view>
    </view>
    <text class="song-duration">{{ formatDuration(song.duration) }}</text>
  </view>
</template>

<style lang="scss" scoped>
.song-item {
  display: flex;
  align-items: center;
  gap: 20rpx;
  padding: 16rpx 32rpx;

  &:active {
    background: var(--zy-bg-card-hover);
  }

  &.active {
    background: color-mix(in srgb, var(--zy-accent) 8%, transparent);

    .song-title { color: var(--zy-accent); }
  }
}

.song-index {
  width: 40rpx;
  flex-shrink: 0;
  text-align: center;
  font-variant-numeric: tabular-nums;

  &.podium .song-index-text {
    color: var(--zy-accent);
    font-weight: 700;
  }
}

.song-index-text {
  font-size: 26rpx;
  font-weight: 600;
  color: var(--zy-text-dim);
}

.song-cover {
  width: 80rpx;
  height: 80rpx;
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

.song-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4rpx;
}

.song-title {
  font-size: 28rpx;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.song-artist {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.song-actions { flex-shrink: 0; }

.song-action-btn {
  width: 56rpx;
  height: 56rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;

  &:active { opacity: 0.6; }
}

.song-duration {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  flex-shrink: 0;
  min-width: 64rpx;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
</style>
