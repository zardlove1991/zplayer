<script setup lang="ts">
/**
 * 页面级「加入歌单」弹层（半屏选择器 + 新建歌单居中模态）。
 *
 * 为什么独立于 SongItem：音乐首页用 swiper 承载 tab，swiper 的 transform 会让
 * 行内 position:fixed 退化为相对 slide 定位（APP 端 root-portal 也不生效），
 * 弹层整体偏出屏幕。本组件由页面在 swiper 之外渲染一份，fixed 恒相对视口。
 *
 * 用法：<PlaylistPickSheet :song="pickerSong" @close="pickerSong = null" />
 * song 为 null 时关闭。
 */
import type { MusicSong } from '@zplayer/shared/music'
import { MAX_PLAYLISTS, useMusicPlaylistStore } from '@zplayer/shared/music'
import { scheduleDataSync } from '@/utils/webdav'

const props = defineProps<{
  /** 待加入的歌；null = 弹层关闭 */
  song: MusicSong | null
}>()

const emit = defineEmits<{
  close: []
}>()

const playlistStore = useMusicPlaylistStore()

const showCreate = ref(false)
const newName = ref('')

// 真机诊断：APP 端弹层偏出屏幕时，这里的视口/矩形数据可区分
// 「webview 视口异常」vs「组件布局异常」vs「跑的不是最新代码」（无日志）
const sheetRef = ref<Element | null>(null)
watch(() => props.song, (song) => {
  if (!song) return
  nextTick(() => {
    try {
      const sys = uni.getSystemInfoSync()
      uni.createSelectorQuery()
        .in((getCurrentInstance() as any).proxy)
        .select('.picker-sheet')
        .boundingClientRect((rect: any) => {
          console.log('[playlist-sheet] open', JSON.stringify({
            window: { w: sys.windowWidth, h: sys.windowHeight, dpr: sys.pixelRatio },
            sheet: rect ? { l: Math.round(rect.left), t: Math.round(rect.top), w: Math.round(rect.width) } : null,
            song: song.title,
          }))
        })
        .exec()
    }
    catch (e) {
      console.warn('[playlist-sheet] 诊断失败', e)
    }
  })
})

function isInPlaylist(id: string): boolean {
  return !!props.song && playlistStore.hasSong(id, props.song.id, props.song.source)
}

function addToPlaylist(id: string) {
  const song = props.song
  const pl = playlistStore.getPlaylist(id)
  if (!song || !pl) return
  const result = playlistStore.addSong(id, song)
  if (result === 'exists') uni.showToast({ title: `已在歌单「${pl.name}」中`, icon: 'none' })
  else if (result === 'full') uni.showToast({ title: `歌单「${pl.name}」已满`, icon: 'none' })
  else {
    uni.showToast({ title: `已加入歌单「${pl.name}」`, icon: 'success' })
    scheduleDataSync()
    emit('close')
  }
}

function openCreate() {
  newName.value = ''
  showCreate.value = true
}

function createAndAdd() {
  const song = props.song
  const name = newName.value.trim()
  if (!song) return
  if (!name) {
    uni.showToast({ title: '请输入歌单名称', icon: 'none' })
    return
  }
  const id = playlistStore.create(name)
  if (!id) {
    uni.showToast({ title: `歌单数量已达上限（${MAX_PLAYLISTS}）`, icon: 'none' })
    showCreate.value = false
    return
  }
  const pl = playlistStore.getPlaylist(id)!
  playlistStore.addSong(id, song)
  showCreate.value = false
  emit('close')
  uni.showToast({ title: `已加入歌单「${pl.name}」`, icon: 'success' })
  scheduleDataSync()
}

/** 关闭弹层（新建态先退回选择层） */
function onClose() {
  if (showCreate.value) {
    showCreate.value = false
    return
  }
  emit('close')
}
</script>

<template>
  <!-- 加入歌单：半屏选择器（页面根渲染，fixed 恒相对视口） -->
  <view v-if="song" class="picker-mask" @tap="onClose">
    <view class="picker-sheet app-shell-dock" @tap.stop>
      <view class="picker-header">
        <text class="picker-title">
          加入歌单
        </text>
        <view class="picker-close" @tap="onClose">
          <wd-icon name="close" size="18px" color="var(--zy-text-dim)" />
        </view>
      </view>
      <scroll-view scroll-y class="picker-list">
        <view
          v-for="pl in playlistStore.playlists"
          :key="pl.id"
          class="picker-item"
          :class="{ checked: isInPlaylist(pl.id) }"
          @tap="!isInPlaylist(pl.id) && addToPlaylist(pl.id)"
        >
          <view class="picker-item-cover" :style="pl.songs[0]?.cover ? { backgroundImage: `url(${pl.songs[0].cover})` } : {}" />
          <text class="picker-item-name">
            {{ pl.name }}
          </text>
          <text class="picker-item-count">
            {{ pl.songs.length }} 首
          </text>
          <text v-if="isInPlaylist(pl.id)" class="picker-item-check">
            已添加
          </text>
        </view>
        <view v-if="!playlistStore.playlists.length" class="picker-empty">
          <text class="picker-empty-text">
            还没有歌单，先新建一个吧
          </text>
        </view>
      </scroll-view>
      <view class="picker-footer" @tap="openCreate">
        <wd-icon name="add" size="18px" color="var(--zy-accent)" />
        <text class="picker-footer-text">
          新建歌单并加入
        </text>
      </view>
    </view>
  </view>

  <!-- 新建歌单：居中模态（不用 app-shell-dock，宽度由 mask padding 约束） -->
  <view v-if="showCreate" class="picker-mask picker-mask--center" @tap="showCreate = false">
    <view class="create-sheet" @tap.stop>
      <text class="create-title">
        新建歌单
      </text>
      <input
        v-model="newName"
        class="create-input"
        placeholder="输入歌单名称"
        :maxlength="30"
        confirm-type="done"
        @confirm="createAndAdd"
      >
      <view class="create-actions">
        <view class="create-btn cancel" @tap="showCreate = false">
          取消
        </view>
        <view class="create-btn ok" @tap="createAndAdd">
          创建并加入
        </view>
      </view>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.picker-mask {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 999;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  background: rgba(0, 0, 0, 0.45);
}

.picker-mask--center {
  justify-content: center;
  padding: 0 48rpx;
}

.picker-sheet {
  /* 关键：uni 默认 content-box，width:100% + 水平 padding 会右溢 33px（关闭按钮被顶出屏幕） */
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  max-height: 72vh;
  background: var(--zy-bg-card);
  border-radius: 24rpx 24rpx 0 0;
  padding: 24rpx 32rpx calc(24rpx + env(safe-area-inset-bottom));
}

.picker-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16rpx;
}

.picker-title {
  font-size: 32rpx;
  font-weight: 600;
  color: var(--zy-text);
}

.picker-close {
  width: 56rpx;
  height: 56rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.picker-list {
  max-height: 52vh;
}

.picker-item {
  display: flex;
  align-items: center;
  gap: 20rpx;
  padding: 16rpx 8rpx;
  border-bottom: 1rpx solid var(--zy-border);

  &:active { background: var(--zy-bg-card-hover); }

  &.checked { opacity: 0.55; }
}

.picker-item-cover {
  width: 64rpx;
  height: 64rpx;
  border-radius: 10rpx;
  background-color: var(--zy-bg);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
}

.picker-item-name {
  flex: 1;
  min-width: 0;
  font-size: 28rpx;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.picker-item-count {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  flex-shrink: 0;
}

.picker-item-check {
  font-size: 22rpx;
  color: var(--zy-accent);
  flex-shrink: 0;
}

.picker-empty {
  padding: 48rpx 0;
  text-align: center;
}

.picker-empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

.picker-footer {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10rpx;
  margin-top: 16rpx;
  padding: 20rpx 0 4rpx;
  border-top: 1rpx solid var(--zy-border);

  &:active { opacity: 0.6; }
}

.picker-footer-text {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-accent);
}

.create-sheet {
  box-sizing: border-box;
  background: var(--zy-bg-card);
  border-radius: 24rpx;
  padding: 32rpx;
}

.create-title {
  display: block;
  text-align: center;
  font-size: 32rpx;
  font-weight: 600;
  color: var(--zy-text);
  margin-bottom: 24rpx;
}

.create-input {
  height: 80rpx;
  padding: 0 24rpx;
  border-radius: 12rpx;
  background: var(--zy-bg);
  border: 1rpx solid var(--zy-border);
  font-size: 28rpx;
  color: var(--zy-text);
}

.create-actions {
  display: flex;
  gap: 20rpx;
  margin-top: 28rpx;
}

.create-btn {
  flex: 1;
  height: 80rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 12rpx;
  font-size: 28rpx;

  &.cancel {
    color: var(--zy-text-secondary);
    background: var(--zy-bg);
  }

  &.ok {
    color: #fff;
    background: var(--zy-accent);
    font-weight: 600;
  }

  &:active { opacity: 0.7; }
}
</style>
