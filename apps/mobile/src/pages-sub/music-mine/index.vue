<script setup lang="ts">
import MineTabBar from './components/MineTabBar.vue'
import MineTopBar from './components/MineTopBar.vue'
import MineSongItem from './components/MineSongItem.vue'

import { useMusicFavoriteStore } from '@zplayer/shared/music'
import { useMusicHistoryStore } from '@zplayer/shared/music'
import { scheduleDataSync } from '@/utils/webdav'
import { getAllMusicPlatforms } from '@zplayer/shared/music'
import type { MusicSong } from '@zplayer/shared/music'

const favStore = useMusicFavoriteStore()
const historyStore = useMusicHistoryStore()
const { playSong } = useMusic()

const platformNameMap = new Map(
  getAllMusicPlatforms().map(p => [p.source, p.name]),
)
function getPlatformName(source: string): string {
  return platformNameMap.get(source) || source
}

definePage({
  layout: 'default',
  style: {
    navigationStyle: 'custom',
    navigationBarTitleText: '',
  },
})

const { statusBarHeight } = useStatusBar()

// 应用 reactivity.md 原则：基本类型用 shallowRef
const activeTab = shallowRef<'fav' | 'recent'>('fav')

const tabs = [
  { key: 'fav', label: '我喜欢' },
  { key: 'recent', label: '最近' },
]

const favSongs = computed(() => favStore.favorites)
const recentSongs = computed(() => historyStore.history)

const isRecent = computed(() => activeTab.value === 'recent')
const currentList = computed<MusicSong[]>(() =>
  isRecent.value ? recentSongs.value : favSongs.value,
)

const isEmpty = computed(() => currentList.value.length === 0)

// 左滑删除互斥：记录当前展开的 item key；切换 tab 自动收起
const openKey = ref<string | null>(null)
watch(activeTab, () => {
  openKey.value = null
})
function onItemOpen(key: string | null) {
  openKey.value = key
}

const emptyText = computed(() =>
  isRecent.value ? '暂无播放记录' : '暂无我喜欢',
)

function goBack() {
  uni.navigateBack({ delta: 1 })
}

async function onTap(song: MusicSong) {
  if (!currentList.value.length) return
  // 把当前 Tab 完整列表作为 playlist 传入，支持上一首/下一首；
  // 仅在成功取得播放地址时才跳转播放器，避免进入一个「无法播放」的空播放页
  const ok = await playSong(song, currentList.value)
  if (ok)
    uni.navigateTo({ url: '/pages-sub/music-player/index' })
}
function onDelete(song: MusicSong) {
  const label = isRecent.value ? '从「最近播放」删除' : '从「我喜欢」移除'
  uni.showModal({
    title: '确认',
    content: `${label}「${song.title}」？`,
    success: (res) => {
      if (!res.confirm) return
      if (isRecent.value) {
        historyStore.remove(song.id, song.source)
      }
      else {
        favStore.remove(song.id, song.source)
      }
      scheduleDataSync()
    },
  })
}
function onClear() {
  if (!historyStore.history.length) return
  uni.showModal({
    title: '确认清除',
    content: `确定要清除全部 ${historyStore.history.length} 条播放记录吗？`,
    success: (res) => {
      if (res.confirm) {
        historyStore.clear()
        scheduleDataSync()
      }
    },
  })
}
</script>

<template>
  <view class="mine-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="mine-header">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="mine-title">我的音乐</text>
      <view style="width: 72rpx" />
    </view>

    <MineTabBar v-model="activeTab" :tabs="tabs" />

    <MineTopBar
      v-if="isRecent && !isEmpty"
      :count="recentSongs.length"
      :show-clear="true"
      @clear="onClear"
    />

    <view v-if="isEmpty" class="empty-state">
      <wd-icon name="note" size="48px" color="var(--zy-text-dim)" />
      <text class="empty-text">{{ emptyText }}</text>
    </view>

    <view v-else class="song-list">
      <MineSongItem
        v-for="song in currentList"
        :key="`${song.source}-${song.id}`"
        :item-key="`${song.source}-${song.id}`"
        :open-key="openKey"
        :song="song"
        :show-time="isRecent"
        :platform-name="getPlatformName(song.source)"
        @play="onTap"
        @delete="onDelete"
        @open="onItemOpen"
      />
    </view>
  </view>
</template>

<style lang="scss" scoped>
.mine-page {
  min-height: 100vh;
  background: var(--zy-bg);
}

.mine-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12rpx 32rpx 16rpx;
}

.back-btn {
  width: 72rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.mine-title {
  flex: 1;
  text-align: center;
  font-size: 36rpx;
  font-weight: 700;
  color: var(--zy-text);
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 200rpx 0;
  gap: 20rpx;
}

.empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

.song-list {
  padding: 0 0 32rpx;
}
</style>
