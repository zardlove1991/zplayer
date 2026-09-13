<script setup lang="ts">
import type { MusicSong } from '@zplayer/shared/music'
import { useMusicFavoriteStore, useMusicStore } from '@zplayer/shared/music'
import { useMusicDownloadStore } from '@/stores/music-download'
import { downloadSong } from '@/utils/music-download'
import { scheduleDataSync } from '@/utils/webdav'

const props = withDefaults(defineProps<{
  song: MusicSong
  /** 0=不显示序号（默认），1-50=显示排名 */
  index?: number
  /** 列表上下文：点击后跳转播放器时传入 playlist 切歌 */
  playlist?: MusicSong[]
  /** 是否显示「加入歌单」入口（合集项自动隐藏） */
  showPlaylistActions?: boolean
  /** 歌单详情模式：显示「移出歌单」按钮并隐藏「加入歌单」 */
  removable?: boolean
}>(), {
  showPlaylistActions: true,
  removable: false,
})

const emit = defineEmits<{
  /** 单击：父级可拦截做自定义行为（如榜单页可能拦截） */
  tap: [song: MusicSong]
  /** 歌单详情页「移出歌单」 */
  remove: [song: MusicSong]
  /** 「加入歌单」：由页面级 PlaylistPickSheet 承接（行内 fixed 弹层在 swiper 页会偏出屏幕，APP root-portal 亦不生效） */
  add: [song: MusicSong]
}>()

const musicFavStore = useMusicFavoriteStore()
const musicDownloadStore = useMusicDownloadStore()
const musicStore = useMusicStore()
const { playSong } = useMusic()

const showIndex = computed(() => props.index && props.index > 0)
const isFav = computed(() => musicFavStore.isFavorite(props.song.id, props.song.source))
const isPodium = computed(() => props.index && props.index <= 3)
const isDownloaded = computed(() => !props.song.isCollection && musicDownloadStore.isDownloaded(props.song))

const showAddBtn = computed(() => props.showPlaylistActions && !props.song.isCollection && !props.removable)

function formatDuration(s: number): string {
  if (!s || s <= 0) return '--:--'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${String(sec).padStart(2, '0')}`
}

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

async function onDownload() {
  if (props.song.isCollection) return
  if (isDownloaded.value) {
    uni.showToast({ title: '已下载', icon: 'none' })
    return
  }
  const active = musicDownloadStore.getActive(props.song)
  if (active && active.status === 'downloading') {
    uni.showToast({ title: '正在下载中', icon: 'none' })
    return
  }
  await downloadSong(props.song)
}

/** 看 MV：跳 MV 播放页（MV 页自管音乐暂停/恢复） */
function onPlayMv() {
  if (props.song.isCollection || !props.song.mvId) return
  uni.navigateTo({
    url: `/pages-sub/music-mv/index?mvId=${encodeURIComponent(props.song.mvId)}&title=${encodeURIComponent(props.song.title)}&artist=${encodeURIComponent(props.song.artist)}&cover=${encodeURIComponent(props.song.cover)}&source=${encodeURIComponent(props.song.source)}`,
  })
}

/** 歌手名跳歌手详情页（music/artist 页面已存在；无 artistId 的源不可跳） */
function onArtistTap() {
  const s = props.song
  if (!s.artistId || s.isCollection) return
  uni.navigateTo({
    url: `/pages-sub/music/artist/index?id=${encodeURIComponent(s.artistId)}&source=${encodeURIComponent(s.source)}&name=${encodeURIComponent(s.artist)}&avatar=${encodeURIComponent(s.cover)}`,
  })
}

/** 下一首播放：插到当前歌之后（无正在播则直接开播） */
function playNext() {
  if (props.song.isCollection) return
  if (!musicStore.currentSong) {
    void playSong(props.song, props.playlist)
    return
  }
  musicStore.insertAfterCurrent(props.song)
  uni.showToast({ title: '已在下一首播放', icon: 'none' })
}

/**
 * 行内只保留「收藏 + 更多」两个热区，其余操作收进更多菜单 ——
 * 5 个 56rpx 小图标并排误触率高（真机反馈），收起后行内只剩 2 个 64rpx 热区。
 */
function onMore() {
  if (props.song.isCollection) return
  const items: string[] = []
  const handlers: Array<() => void> = []
  items.push('下一首播放')
  handlers.push(playNext)
  if (showAddBtn.value) {
    items.push('加入歌单')
    handlers.push(() => emit('add', props.song))
  }
  // #ifdef APP-PLUS
  items.push(isDownloaded.value ? '重新下载' : '下载歌曲')
  handlers.push(onDownload)
  // #endif
  if (props.song.mvId) {
    items.push('看 MV')
    handlers.push(onPlayMv)
  }
  if (props.removable) {
    items.push('移出歌单')
    handlers.push(() => emit('remove', props.song))
  }
  if (props.song.artistId) {
    items.push('歌手主页')
    handlers.push(onArtistTap)
  }
  uni.showActionSheet({
    itemList: items,
    success: res => handlers[res.tapIndex]?.(),
  })
}
</script>

<template>
  <view class="song-item" :class="{ active: isFav }" @tap="onTap">
    <view v-if="showIndex" class="song-index" :class="{ podium: isPodium }">
      <text class="song-index-text">
        {{ index }}
      </text>
    </view>
    <view class="song-cover" :style="song.cover ? { backgroundImage: `url(${song.cover})` } : {}">
      <view v-if="song.vip" class="vip-badge">
        VIP
      </view>
    </view>
    <view class="song-info">
      <text class="song-title">
        {{ song.title }}
      </text>
      <text
        class="song-artist"
        :class="{ link: song.artistId && !song.isCollection }"
        @tap.stop="onArtistTap"
      >
        {{ song.artist || '未知歌手' }}
      </text>
    </view>
    <view class="song-actions" @tap.stop>
      <view class="song-action-btn" @tap.stop="onToggleFav">
        <wd-icon
          :name="isFav ? 'star-fill' : 'star'"
          size="18px"
          :color="isFav ? 'var(--zy-accent)' : 'var(--zy-text-dim)'"
        />
      </view>
      <view v-if="!song.isCollection" class="song-action-btn song-more-btn" @tap.stop="onMore">
        <text class="song-more-text">
          ···
        </text>
      </view>
    </view>
    <text class="song-duration">
      {{ formatDuration(song.duration) }}
    </text>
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

  &.link {
    color: var(--zy-text-secondary);

    &:active { color: var(--zy-accent); }
  }
}

.song-actions {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8rpx;
}

/* 行内只留收藏 + 更多两个热区；64rpx（32px）降低误触率 */
.song-action-btn {
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;

  &:active { opacity: 0.6; }
}

.song-more-text {
  font-size: 28rpx;
  font-weight: 700;
  letter-spacing: 2rpx;
  color: var(--zy-text-dim);
  line-height: 1;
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