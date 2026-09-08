<script setup lang="ts">
import type { MusicPlaylistItem, MusicSong } from '@zplayer/shared/music'
import { getAllMusicPlatforms, getMusicAdapter, MAX_PLAYLISTS, MAX_SONGS_PER_PLAYLIST, parsePlaylistLink, useMusicFavoriteStore, useMusicHistoryStore, useMusicPlaylistStore  } from '@zplayer/shared/music'


import { scheduleDataSync } from '@/utils/webdav'
import MineSongItem from './components/MineSongItem.vue'
import MineTabBar from './components/MineTabBar.vue'
import MineTopBar from './components/MineTopBar.vue'

const favStore = useMusicFavoriteStore()
const historyStore = useMusicHistoryStore()
const playlistStore = useMusicPlaylistStore()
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
const activeTab = shallowRef<'fav' | 'recent' | 'playlists'>('fav')

const tabs = [
  { key: 'fav', label: '我喜欢' },
  { key: 'recent', label: '最近' },
  { key: 'playlists', label: '歌单' },
]

const favSongs = computed(() => favStore.favorites)
const recentSongs = computed(() => historyStore.history)
const playlists = computed(() => playlistStore.playlists)

const isRecent = computed(() => activeTab.value === 'recent')
const isPlaylists = computed(() => activeTab.value === 'playlists')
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

/* === 歌单 tab === */

function coverOf(pl: MusicPlaylistItem): string {
  return pl.songs[0]?.cover || pl.cover || ''
}

function formatUpdated(ts: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function onOpenPlaylist(pl: MusicPlaylistItem) {
  uni.navigateTo({
    url: `/pages-sub/music-my-playlist/index?id=${encodeURIComponent(pl.id)}`,
  })
}

// 新建 / 重命名歌单共用一个底部弹层
const showSheet = ref(false)
const sheetMode = ref<'create' | 'rename'>('create')
const sheetName = ref('')
const renameId = ref('')

function openCreate() {
  sheetMode.value = 'create'
  sheetName.value = ''
  showSheet.value = true
}

function openRename(pl: MusicPlaylistItem) {
  sheetMode.value = 'rename'
  renameId.value = pl.id
  sheetName.value = pl.name
  showSheet.value = true
}

function closeSheet() {
  showSheet.value = false
}

function submitSheet() {
  const name = sheetName.value.trim()
  if (!name) {
    uni.showToast({ title: '请输入歌单名称', icon: 'none' })
    return
  }
  if (sheetMode.value === 'rename') {
    if (renameId.value) {
      playlistStore.rename(renameId.value, name)
      scheduleDataSync()
    }
  }
  else {
    const id = playlistStore.create(name)
    if (!id) {
      uni.showToast({ title: `歌单数量已达上限（${MAX_PLAYLISTS}）`, icon: 'none' })
      showSheet.value = false
      return
    }
    scheduleDataSync()
  }
  showSheet.value = false
}

// ── 从链接导入歌单（网易云 / QQ音乐 / 酷我，解析逻辑在 shared） ──
const showLinkSheet = ref(false)
const linkInput = ref('')
const importing = ref(false)

function openLinkImport() {
  linkInput.value = ''
  showLinkSheet.value = true
}

async function submitLinkImport() {
  const parsed = parsePlaylistLink(linkInput.value)
  if (!parsed) {
    uni.showToast({ title: '支持网易云 / QQ音乐 / 酷我歌单链接', icon: 'none' })
    return
  }
  const adapter = getMusicAdapter(parsed.source)
  if (!adapter) {
    uni.showToast({ title: '该音乐源未启用', icon: 'none' })
    return
  }
  importing.value = true
  try {
    let name = ''
    let cover = ''
    let songs: MusicSong[] = []
    if (adapter.getPlaylistDetail) {
      const detail = await adapter.getPlaylistDetail(parsed.id, MAX_SONGS_PER_PLAYLIST)
      name = detail.name
      cover = detail.cover || ''
      songs = detail.songs
    }
    else if (adapter.getPlaylistSongs) {
      songs = await adapter.getPlaylistSongs(parsed.id, MAX_SONGS_PER_PLAYLIST)
    }
    else {
      uni.showToast({ title: '该源暂不支持歌单导入', icon: 'none' })
      return
    }
    if (!songs.length) {
      uni.showToast({ title: '歌单为空或拉取失败', icon: 'none' })
      return
    }
    const displayName = adapter.getDisplayName()
    const id = playlistStore.create(name || `${displayName}歌单 ${parsed.id}`, songs)
    if (!id) {
      uni.showToast({ title: `歌单数量已达上限（${MAX_PLAYLISTS}）`, icon: 'none' })
      return
    }
    if (cover) playlistStore.setCover(id, cover)
    uni.showToast({ title: `已导入「${name || `${displayName  }歌单`}」${songs.length} 首`, icon: 'none' })
    linkInput.value = ''
    showLinkSheet.value = false
    scheduleDataSync()
  }
  catch (e: any) {
    uni.showToast({ title: e?.message || '歌单拉取失败', icon: 'none' })
  }
  finally {
    importing.value = false
  }
}

function onDeletePlaylist(pl: MusicPlaylistItem) {
  uni.showModal({
    title: '删除歌单',
    content: `确定删除歌单「${pl.name}」？此操作不可恢复`,
    success: (res) => {
      if (!res.confirm) return
      playlistStore.remove(pl.id)
      scheduleDataSync()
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
      <text class="mine-title">
        我的音乐
      </text>
      <view style="width: 72rpx" />
    </view>

    <MineTabBar v-model="activeTab" :tabs="tabs" />

    <!-- 歌单 tab -->
    <template v-if="isPlaylists">
      <view class="pl-toolbar">
        <text class="pl-count">
          共 {{ playlists.length }} 个歌单
        </text>
        <view class="pl-toolbar-btns">
          <view class="pl-create-btn" @tap="openLinkImport">
            <wd-icon name="link" size="16px" color="var(--zy-accent)" />
            <text class="pl-create-text">
              链接导入
            </text>
          </view>
          <view class="pl-create-btn" @tap="openCreate">
            <wd-icon name="add" size="18px" color="var(--zy-accent)" />
            <text class="pl-create-text">
              新建歌单
            </text>
          </view>
        </view>
      </view>

      <view v-if="playlists.length" class="pl-list">
        <view
          v-for="pl in playlists"
          :key="pl.id"
          class="pl-card"
          @tap="onOpenPlaylist(pl)"
        >
          <view
            class="pl-cover"
            :style="coverOf(pl) ? { backgroundImage: `url(${coverOf(pl)})` } : {}"
          >
            <view v-if="!coverOf(pl)" class="pl-cover-empty">
              <wd-icon name="note" size="26px" color="var(--zy-text-dim)" />
            </view>
          </view>
          <view class="pl-info">
            <text class="pl-name">
              {{ pl.name }}
            </text>
            <text class="pl-meta">
              {{ pl.songs.length }} 首 · {{ formatUpdated(pl.updatedAt) }}
            </text>
          </view>
          <view class="pl-actions" @tap.stop>
            <view class="pl-action-btn" @tap.stop="openRename(pl)">
              <wd-icon name="edit" size="18px" color="var(--zy-text-dim)" />
            </view>
            <view class="pl-action-btn" @tap.stop="onDeletePlaylist(pl)">
              <wd-icon name="delete" size="18px" color="var(--zy-text-dim)" />
            </view>
          </view>
        </view>
      </view>

      <view v-else class="empty-state">
        <wd-icon name="note" size="48px" color="var(--zy-text-dim)" />
        <text class="empty-text">
          暂无歌单，点右上角新建一个吧
        </text>
      </view>
    </template>

    <!-- 我喜欢 / 最近 -->
    <template v-else>
      <MineTopBar
        v-if="isRecent && !isEmpty"
        :count="recentSongs.length"
        :show-clear="true"
        @clear="onClear"
      />

      <view v-if="isEmpty" class="empty-state">
        <wd-icon name="note" size="48px" color="var(--zy-text-dim)" />
        <text class="empty-text">
          {{ emptyText }}
        </text>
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
    </template>

    <!-- 新建 / 重命名歌单弹层 -->
    <view v-if="showSheet" class="sheet-mask" @tap="closeSheet">
      <view class="sheet app-shell-dock" @tap.stop>
        <text class="sheet-title">
          {{ sheetMode === 'rename' ? '重命名歌单' : '新建歌单' }}
        </text>
        <input
          v-model="sheetName"
          class="sheet-input"
          placeholder="输入歌单名称"
          :maxlength="30"
          confirm-type="done"
          @confirm="submitSheet"
        >
        <view class="sheet-actions">
          <view class="sheet-btn cancel" @tap="closeSheet">
            取消
          </view>
          <view class="sheet-btn ok" @tap="submitSheet">
            {{ sheetMode === 'rename' ? '保存' : '创建' }}
          </view>
        </view>
      </view>
    </view>

    <!-- 从链接导入歌单弹层 -->
    <view v-if="showLinkSheet" class="sheet-mask" @tap="showLinkSheet = false">
      <view class="sheet app-shell-dock" @tap.stop>
        <text class="sheet-title">
          从链接导入歌单
        </text>
        <input
          v-model="linkInput"
          class="sheet-input"
          placeholder="粘贴网易云 / QQ音乐 / 酷我歌单链接"
          confirm-type="done"
          :disabled="importing"
          @confirm="submitLinkImport"
        >
        <text class="link-hint">
          纯数字 id 默认按网易云处理，最多导入 {{ MAX_SONGS_PER_PLAYLIST }} 首
        </text>
        <view class="sheet-actions">
          <view class="sheet-btn cancel" @tap="showLinkSheet = false">
            取消
          </view>
          <view class="sheet-btn ok" @tap="submitLinkImport">
            {{ importing ? '导入中…' : '导入' }}
          </view>
        </view>
      </view>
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

/* 歌单 tab */
.pl-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8rpx 32rpx 20rpx;
}

.pl-count {
  font-size: 24rpx;
  color: var(--zy-text-dim);
}

.pl-create-btn {
  display: flex;
  align-items: center;
  gap: 6rpx;
  padding: 10rpx 24rpx;
  border-radius: 32rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);

  &:active { opacity: 0.6; }
}

.pl-toolbar-btns {
  display: flex;
  align-items: center;
  gap: 12rpx;
}

.link-hint {
  display: block;
  margin-top: 16rpx;
  font-size: 22rpx;
  color: var(--zy-text-dim);
  line-height: 1.5;
}

.pl-create-text {
  font-size: 26rpx;
  font-weight: 600;
  color: var(--zy-accent);
}

.pl-list {
  padding: 0 32rpx 40rpx;
}

.pl-card {
  display: flex;
  align-items: center;
  gap: 20rpx;
  padding: 20rpx;
  margin-bottom: 20rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 20rpx;

  &:active { background: var(--zy-bg-card-hover); }
}

.pl-cover {
  width: 108rpx;
  height: 108rpx;
  border-radius: 14rpx;
  background-color: var(--zy-bg);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
  overflow: hidden;
}

.pl-cover-empty {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.pl-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 10rpx;
}

.pl-name {
  font-size: 30rpx;
  font-weight: 600;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pl-meta {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  font-variant-numeric: tabular-nums;
}

.pl-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.pl-action-btn {
  width: 60rpx;
  height: 60rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;

  &:active { opacity: 0.5; }
}

/* 新建 / 重命名弹层 */
.sheet-mask {
  position: fixed;
  inset: 0;
  z-index: 999;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  background: rgba(0, 0, 0, 0.45);
}

.sheet {
  background: var(--zy-bg-card);
  border-radius: 24rpx 24rpx 0 0;
  padding: 32rpx 32rpx calc(32rpx + env(safe-area-inset-bottom));
}

.sheet-title {
  display: block;
  text-align: center;
  font-size: 32rpx;
  font-weight: 600;
  color: var(--zy-text);
  margin-bottom: 24rpx;
}

.sheet-input {
  height: 80rpx;
  padding: 0 24rpx;
  border-radius: 12rpx;
  background: var(--zy-bg);
  border: 1rpx solid var(--zy-border);
  font-size: 28rpx;
  color: var(--zy-text);
}

.sheet-actions {
  display: flex;
  gap: 20rpx;
  margin-top: 28rpx;
}

.sheet-btn {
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