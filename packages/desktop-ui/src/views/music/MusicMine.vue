<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NDropdown, NIcon, NInput, NModal, NPopconfirm } from 'naive-ui'
import {
  AddOutline, ChevronDownOutline, CreateOutline, DownloadOutline, LinkOutline,
  ListOutline, MusicalNotesOutline, PlayOutline, SearchOutline, TrashOutline,
} from '@vicons/ionicons5'
import {
  useMusicFavoriteStore, useMusicHistoryStore, useMusicPlaylistStore,
  MAX_PLAYLISTS, MAX_SONGS_PER_PLAYLIST,
  getMusicAdapter, parsePlaylistLink, isSameSong,
  type MusicSong, type MusicPlaylistItem,
} from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { useMusicDownloadStore } from '@/stores/music-download'
import { removeDownloadedSong } from '@/utils/music-download'
import { scheduleDataSync } from '@/utils/webdav'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import EmptyState from '@zplayer/app-core/components/EmptyState.vue'
import ArtistSongTable from '@/components/music/ArtistSongTable.vue'
import { resolveImageSrc } from '@/composables/useFetchImage'

const router = useRouter()
const favoriteStore = useMusicFavoriteStore()
const historyStore = useMusicHistoryStore()
const playlistStore = useMusicPlaylistStore()
const downloadStore = useMusicDownloadStore()
const player = useMusicPlayer()
const musicStore = player.musicStore

const activeTab = ref('favorites')
// 筛选/排序：收藏与历史各自关键词；历史排序「最近播放/较早播放」
const favFilter = ref('')
const histFilter = ref('')
const histSort = ref<'recent' | 'oldest'>('recent')

const favoriteSongs = computed<MusicSong[]>(() => favoriteStore.favorites.map(f => ({ ...f })))
const historySongs = computed<MusicSong[]>(() => historyStore.history.map(h => ({ ...h })))
const downloadedSongs = computed<MusicSong[]>(() => downloadStore.downloadedSongs.map(d => ({ ...d.song })))

const mineTabs = computed(() => [
  { key: 'favorites', label: '收藏', count: favoriteSongs.value.length },
  { key: 'history', label: '历史', count: historySongs.value.length },
  { key: 'playlists', label: '歌单', count: playlistStore.playlists.length },
  { key: 'downloads', label: '下载', count: downloadedSongs.value.length },
])

// 筛选：歌名/歌手/专辑 任一命中
function matchFilter(song: MusicSong, kw: string): boolean {
  const k = kw.trim().toLowerCase()
  if (!k) return true
  return [song.title, song.artist, song.album].some(f => (f || '').toLowerCase().includes(k))
}

const favFiltered = computed(() => favoriteSongs.value.filter(s => matchFilter(s, favFilter.value)))
const histList = computed(() => (histSort.value === 'oldest'
  ? [...historySongs.value].reverse()
  : historySongs.value))
const histFiltered = computed(() => histList.value.filter(s => matchFilter(s, histFilter.value)))

const favCountLabel = computed(() => favFilter.value.trim()
  ? `${favFiltered.value.length} / ${favoriteSongs.value.length} 首`
  : `${favoriteSongs.value.length} 首`)
const histCountLabel = computed(() => histFilter.value.trim()
  ? `${histFiltered.value.length} / ${historySongs.value.length} 首`
  : `${historySongs.value.length} 首`)

// 历史排序下拉（最近播放 / 较早播放）
const histSortOptions = [
  { label: '最近播放', key: 'recent' },
  { label: '较早播放', key: 'oldest' },
]
const histSortLabel = computed(() => histSort.value === 'oldest' ? '较早播放' : '最近播放')
function onHistSortSelect(key: string) {
  histSort.value = key === 'oldest' ? 'oldest' : 'recent'
}

// ── 继续聆听 hero：最近一条收听历史 ──
const resume = computed<MusicSong | null>(() => historySongs.value[0] ?? null)
const resumeIsCurrent = computed(() => !!resume.value && !!musicStore.currentSong
  && isSameSong(musicStore.currentSong, resume.value))
// hero 进度条只在该曲真在播时显示（live 进度 = 真实数据；否则展示「上次播放时间」）
const resumeLive = computed(() => resumeIsCurrent.value && musicStore.playing)
const resumePct = computed(() => {
  if (!resumeLive.value) return 0
  const d = musicStore.duration || 0
  if (d <= 0) return 0
  return Math.min(100, Math.round((musicStore.currentTime / d) * 100))
})
// 「上次播放 · N 前」相对时间（playedAt 旧数据缺省 → 只写「上次播放」）
const resumeWhen = computed(() => {
  const h = historyStore.history[0]
  if (!h?.playedAt) return '上次播放'
  const diff = Date.now() - h.playedAt
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return '刚刚'
  if (mins < 60) return `${mins} 分钟前`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days === 1) return '昨天'
  if (days < 7) return `${days} 天前`
  const d = new Date(h.playedAt)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
})

function fmtTime(s?: number): string {
  if (!s || s <= 0) return '0:00'
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
}

// 播放：队列 = 当前 tab 可见列表（筛选生效时为筛选结果；无筛选时等于全量）
function playSong(song: MusicSong) {
  if (activeTab.value === 'favorites') return player.playSong(song, favFiltered.value)
  if (activeTab.value === 'history') return player.playSong(song, histFiltered.value)
  if (activeTab.value === 'downloads') return player.playSong(song, downloadedSongs.value)
  player.playSong(song)
}

// hero：以最近一条历史为队列起点播放；「播放队列」同链（页面无独立队列面板）
function playResume() {
  if (!resume.value) return
  player.playSong(resume.value, historySongs.value)
}

async function deleteDownload(song: MusicSong) {
  await removeDownloadedSong(song)
  showToast({ title: '已删除本地文件', icon: 'info' })
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function playDownloaded(song: MusicSong) {
  player.playSong(song, downloadedSongs.value)
}

function toggleFavorite(song: MusicSong) {
  favoriteStore.toggle(song)
  scheduleDataSync()
}

function removeFavorite(song: MusicSong) {
  favoriteStore.remove(song.id, song.source)
  scheduleDataSync()
  showToast({ title: '已取消收藏', icon: 'info' })
}

function clearFavorites() {
  favoriteStore.favorites = []
  scheduleDataSync()
}

function clearHistory() {
  historyStore.clear()
  scheduleDataSync()
}

function removeHistory(song: MusicSong) {
  historyStore.remove(song.id, song.source)
  scheduleDataSync()
  showToast({ title: '已删除该条历史', icon: 'info' })
}

function openPlaylist(pl: MusicPlaylistItem) {
  router.push({ path: '/music/my-playlist', query: { id: pl.id } })
}

function playAll(pl: MusicPlaylistItem) {
  if (pl.songs.length) player.playSong(pl.songs[0], pl.songs)
}

function submitCreate() {
  if (!createName.value.trim()) {
    showToast({ title: '请输入歌单名称', icon: 'warning' })
    return
  }
  const id = playlistStore.create(createName.value)
  if (!id) {
    showToast({ title: `歌单数量已达上限（${MAX_PLAYLISTS}）`, icon: 'warning' })
    showCreate.value = false
    return
  }
  createName.value = ''
  showCreate.value = false
  scheduleDataSync()
}

function importPlaylist() {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.json'
  input.onchange = () => {
    const file = input.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result as string)
        if (data.type !== 'zplayer-music-playlist' || !Array.isArray(data.songs)) {
          showToast({ title: '不是有效的歌单文件', icon: 'error' })
          return
        }
        const id = playlistStore.create(data.name || file.name.replace(/\.zplayer-playlist\.json$/, ''), data.songs)
        if (!id) {
          showToast({ title: '歌单数量已达上限', icon: 'warning' })
          return
        }
        showToast({ title: `已导入歌单「${data.name || '导入歌单'}」`, icon: 'success' })
        scheduleDataSync()
      }
      catch {
        showToast({ title: '解析失败，文件格式不正确', icon: 'error' })
      }
    }
    reader.readAsText(file)
  }
  input.click()
}

const showLinkImport = ref(false)
const linkInput = ref('')
const importing = ref(false)

/** 返回 false/resolve(false) 阻止 naive dialog 自动关闭 */
function submitLinkImport(): boolean | Promise<boolean> {
  const parsed = parsePlaylistLink(linkInput.value)
  if (!parsed) {
    showToast({ title: '支持网易云 / QQ音乐 / 酷我歌单链接', icon: 'warning' })
    return false
  }
  const adapter = getMusicAdapter(parsed.source)
  if (!adapter) {
    showToast({ title: '该音乐源未启用', icon: 'warning' })
    return false
  }
  importing.value = true
  return (async () => {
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
        showToast({ title: '该源暂不支持歌单导入', icon: 'warning' })
        return false
      }
      if (!songs.length) {
        showToast({ title: '歌单为空或拉取失败', icon: 'warning' })
        return false
      }
      const displayName = adapter.getDisplayName()
      const id = playlistStore.create(name || `${displayName}歌单 ${parsed.id}`, songs)
      if (!id) {
        showToast({ title: `歌单数量已达上限（${MAX_PLAYLISTS}）`, icon: 'warning' })
        return false
      }
      if (cover) playlistStore.setCover(id, cover)
      showToast({ title: `已导入「${name || displayName + '歌单'}」${songs.length} 首`, icon: 'success' })
      linkInput.value = ''
      showLinkImport.value = false
      scheduleDataSync()
      return true
    }
    catch (e: any) {
      showToast({ title: e?.message || '歌单拉取失败', icon: 'error' })
      return false
    }
    finally {
      importing.value = false
    }
  })()
}

function openRename(pl: MusicPlaylistItem) {
  renameId.value = pl.id
  renameName.value = pl.name
  showRename.value = true
}

function submitRename() {
  if (!renameName.value.trim()) {
    showToast({ title: '歌单名称不能为空', icon: 'warning' })
    return
  }
  if (renameId.value) {
    playlistStore.rename(renameId.value, renameName.value)
    scheduleDataSync()
  }
  renameId.value = ''
  renameName.value = ''
  showRename.value = false
}

function removePlaylist(id: string) {
  playlistStore.remove(id)
  scheduleDataSync()
}

function coverOf(pl: MusicPlaylistItem): string {
  return pl.songs[0]?.cover || pl.cover || ''
}

function formatUpdated(ts: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const showCreate = ref(false)
const createName = ref('')
const showRename = ref(false)
const renameId = ref('')
const renameName = ref('')
</script>

<template>
  <div class="mine-page">
    <header class="page-head">
      <div class="ph-left">
        <p class="crumbs"><span class="crumb-accent">个人中心</span><span class="crumb-sep">/</span>我的音乐</p>
        <h1 class="ph-title">我的音乐</h1>
        <p class="ph-sub">收藏、收听历史与自建歌单，都在这里</p>
      </div>
      <div class="chips">
        <div class="chip"><b>{{ favoriteSongs.length }}</b><span>收藏</span></div>
        <div class="chip"><b>{{ historySongs.length }}</b><span>历史</span></div>
        <div class="chip"><b>{{ playlistStore.playlists.length }}</b><span>歌单</span></div>
      </div>
    </header>

    <nav class="tabs" role="tablist" aria-label="我的音乐分区">
      <button
        v-for="t in mineTabs" :key="t.key" class="tab" :class="{ 'is-on': activeTab === t.key }"
        role="tab" :aria-selected="activeTab === t.key" @click="activeTab = t.key"
      >
        {{ t.label }} <span class="tab-n">{{ t.count }}</span>
      </button>
      <span class="tabs-note"><span class="dot" aria-hidden="true" />收藏/历史/歌单云同步 · 下载仅存本机</span>
    </nav>

    <section
      v-if="resume" class="rh" :class="{ 'is-live': resumeLive }" role="button" tabindex="0"
      aria-label="继续聆听最近一首" @click="playResume" @keyup.enter="playResume"
    >
      <div class="rh-cover">
        <img v-if="resume.cover" :src="resolveImageSrc(resume.cover)" :alt="resume.title" />
        <div v-else class="rh-cover-fallback"><n-icon><MusicalNotesOutline /></n-icon></div>
      </div>
      <div class="rh-body">
        <p class="rh-eyebrow"><span class="rh-bars" aria-hidden="true"><i /><i /><i /><i /></span>继续聆听</p>
        <h2 class="rh-title">{{ resume.title }}</h2>
        <p class="rh-sub">{{ resume.artist }}<template v-if="resume.album"> · {{ resume.album }}</template></p>
        <div class="rh-meta">
          <template v-if="resumeLive">
            <span class="rh-t num">{{ fmtTime(musicStore.currentTime) }}</span>
            <span class="rh-bar"><span :style="{ width: resumePct + '%' }" /></span>
            <span class="rh-t num">{{ fmtTime(musicStore.duration) }}</span>
          </template>
          <template v-else>
            <span class="rh-when">上次播放 · {{ resumeWhen }}</span>
            <span v-if="resume.duration" class="rh-dur num">时长 {{ fmtTime(resume.duration) }}</span>
          </template>
        </div>
      </div>
      <div class="rh-right">
        <button class="rh-pill" @click.stop="playResume">
          <n-icon size="14"><ListOutline /></n-icon>
          播放队列
        </button>
      </div>
    </section>

    <!-- 收藏 -->
    <section v-show="activeTab === 'favorites'" class="pane">
      <div class="shead">
        <h2>收藏歌曲</h2><span class="shead-n num">{{ favCountLabel }}</span>
        <div class="shead-actions">
          <n-input v-if="favoriteSongs.length" v-model:value="favFilter" size="small" clearable placeholder="筛选收藏…" class="filter-input">
            <template #prefix><n-icon :component="SearchOutline" size="14" /></template>
          </n-input>
          <n-popconfirm v-if="favoriteSongs.length" @positive-click="clearFavorites">
            <template #trigger>
              <button class="ghost-btn ghost-danger">
                <n-icon :component="TrashOutline" size="14" />
                清空收藏
              </button>
            </template>
            确定清空所有收藏？
          </n-popconfirm>
        </div>
      </div>
      <ArtistSongTable
        v-if="favFiltered.length" :songs="favFiltered" :playing-song="musicStore.currentSong"
        :playing="musicStore.playing" @play="playSong" @favorite="toggleFavorite"
      />
      <EmptyState
        v-else-if="!favoriteSongs.length" :icon="MusicalNotesOutline" title="暂无收藏"
        hint="去音乐库听到喜欢的歌，点 ♥ 收藏到这里"
      />
      <EmptyState
        v-else :icon="SearchOutline" title="没有匹配的收藏"
        :hint="`没有歌名/歌手/专辑包含「${favFilter.trim()}」的收藏歌曲`"
      />
    </section>

    <!-- 历史 -->
    <section v-show="activeTab === 'history'" class="pane">
      <div class="shead">
        <h2>收听历史</h2><span class="shead-n num">{{ histCountLabel }}</span>
        <div class="shead-actions">
          <n-input v-if="historySongs.length" v-model:value="histFilter" size="small" clearable placeholder="筛选历史…" class="filter-input">
            <template #prefix><n-icon :component="SearchOutline" size="14" /></template>
          </n-input>
          <n-dropdown trigger="click" :options="histSortOptions" @select="onHistSortSelect">
            <button class="ghost-btn">{{ histSortLabel }}
              <n-icon :component="ChevronDownOutline" size="13" />
            </button>
          </n-dropdown>
          <n-popconfirm v-if="historySongs.length" @positive-click="clearHistory">
            <template #trigger>
              <button class="ghost-btn ghost-danger">
                <n-icon :component="TrashOutline" size="14" />
                清空历史
              </button>
            </template>
            确定清空所有历史？
          </n-popconfirm>
        </div>
      </div>
      <ArtistSongTable
        v-if="histFiltered.length" :songs="histFiltered" :playing-song="musicStore.currentSong"
        :playing="musicStore.playing" removeable remove-label="删除该条历史"
        @play="playSong" @favorite="toggleFavorite" @remove="removeHistory"
      />
      <EmptyState
        v-else-if="!historySongs.length" :icon="MusicalNotesOutline" title="暂无收听历史"
        hint="播放过的歌会自动记录在这里（随云同步跨设备）"
      />
      <EmptyState
        v-else :icon="SearchOutline" title="没有匹配的历史"
        :hint="`没有歌名/歌手/专辑包含「${histFilter.trim()}」的收听记录`"
      />
    </section>

    <!-- 歌单 -->
    <section v-show="activeTab === 'playlists'" class="pane">
      <div class="shead">
        <h2>我的歌单</h2><span class="shead-n num">{{ playlistStore.playlists.length }} 个</span>
        <div class="shead-actions">
          <button class="ghost-btn ghost-primary" @click="showCreate = true">
            <n-icon :component="AddOutline" size="14" />
            新建歌单
          </button>
          <button class="ghost-btn" @click="importPlaylist">
            <n-icon :component="DownloadOutline" size="14" />
            导入歌单
          </button>
          <button class="ghost-btn" @click="showLinkImport = true">
            <n-icon :component="LinkOutline" size="14" />
            从链接导入
          </button>
        </div>
      </div>
      <div v-if="playlistStore.playlists.length" class="card-grid">
        <div
          v-for="pl in playlistStore.playlists"
          :key="pl.id"
          class="music-card"
          tabindex="0"
          @click="openPlaylist(pl)"
          @keyup.enter="openPlaylist(pl)"
        >
          <div class="card-cover">
            <img v-if="coverOf(pl)" :src="resolveImageSrc(coverOf(pl))" loading="lazy" :alt="pl.name" />
            <div v-else class="card-cover-empty"><n-icon><MusicalNotesOutline /></n-icon></div>
            <span class="card-play" role="button" title="播放全部" @click.stop="playAll(pl)"><n-icon size="18"><PlayOutline /></n-icon></span>
            <div class="card-actions" @click.stop>
              <n-button quaternary circle size="small" title="重命名" aria-label="重命名" @click="openRename(pl)">
                <template #icon><n-icon><CreateOutline /></n-icon></template>
              </n-button>
              <n-popconfirm @positive-click="removePlaylist(pl.id)">
                <template #trigger>
                  <n-button quaternary circle size="small" type="error" title="删除歌单" aria-label="删除歌单">
                    <template #icon><n-icon><TrashOutline /></n-icon></template>
                  </n-button>
                </template>
                确定删除歌单「{{ pl.name }}」？歌曲不会被删除
              </n-popconfirm>
            </div>
          </div>
          <div class="card-body">
            <div class="card-title">{{ pl.name }}</div>
            <div class="card-meta">{{ pl.songs.length }} 首 · 更新于 {{ formatUpdated(pl.updatedAt) }}</div>
          </div>
        </div>
      </div>
      <EmptyState
        v-else :icon="AddOutline" title="还没有歌单"
        hint="点击「新建歌单」把喜欢的歌收纳起来，方便后面一键播放"
        action-label="新建歌单" :action-handler="() => (showCreate = true)"
      />
    </section>

    <!-- 已下载 -->
    <section v-show="activeTab === 'downloads'" class="pane">
      <div class="shead">
        <h2>本地下载</h2>
        <span v-if="downloadStore.totalDownloadedBytes" class="shead-n num">{{ formatBytes(downloadStore.totalDownloadedBytes) }}</span>
      </div>
      <div v-if="downloadedSongs.length" class="download-list">
        <div
          v-for="song in downloadedSongs"
          :key="`${song.source}:${song.id}`"
          class="download-item"
          @dblclick="playDownloaded(song)"
        >
          <div class="dl-cover">
            <img v-if="song.cover" :src="resolveImageSrc(song.cover)" loading="lazy" :alt="song.title" />
            <div v-else class="dl-cover-empty"><n-icon><MusicalNotesOutline /></n-icon></div>
            <span class="dl-play" @click.stop="playDownloaded(song)"><n-icon size="16"><PlayOutline /></n-icon></span>
          </div>
          <div class="dl-meta">
            <div class="dl-title">{{ song.title || '未知歌曲' }}</div>
            <div class="dl-sub">{{ song.artist || '未知歌手' }} · {{ song.source }}</div>
          </div>
          <span class="dl-size num">{{ formatBytes(downloadStore.getDownloaded(song)?.fileSize || 0) }}</span>
          <n-button quaternary circle size="small" type="error" title="删除本地文件" aria-label="删除本地文件" @click.stop="deleteDownload(song)">
            <template #icon><n-icon><TrashOutline /></n-icon></template>
          </n-button>
        </div>
      </div>
      <EmptyState
        v-else :icon="DownloadOutline" title="暂无下载"
        hint="在歌曲列表行尾的下载按钮可以把歌缓存到本地离线收听"
      />
    </section>

    <n-modal v-model:show="showCreate" preset="dialog" title="新建歌单" positive-text="创建" negative-text="取消" @positive-click="submitCreate" @negative-click="showCreate = false">
      <n-input v-model:value="createName" placeholder="输入歌单名称" maxlength="30" clearable autofocus @keyup.enter="submitCreate" />
    </n-modal>

    <n-modal v-model:show="showRename" preset="dialog" title="重命名歌单" positive-text="保存" negative-text="取消" @positive-click="submitRename" @negative-click="showRename = false">
      <n-input v-model:value="renameName" placeholder="输入新名称" maxlength="30" clearable autofocus @keyup.enter="submitRename" />
    </n-modal>

    <n-modal
      v-model:show="showLinkImport"
      preset="dialog"
      title="从链接导入歌单"
      positive-text="导入"
      negative-text="取消"
      :positive-button-props="{ loading: importing }"
      @positive-click="submitLinkImport"
      @negative-click="showLinkImport = false"
    >
      <n-input
        v-model:value="linkInput"
        placeholder="粘贴网易云 / QQ音乐 / 酷我歌单链接"
        clearable
        autofocus
        @keyup.enter="submitLinkImport"
      />
      <p class="link-import-hint">支持网易云、QQ音乐（y.qq.com）、酷我（kuwo.cn）歌单链接；纯数字 id 默认按网易云处理，最多导入 {{ MAX_SONGS_PER_PLAYLIST }} 首</p>
    </n-modal>
  </div>
</template>

<style scoped>
.mine-page { padding: 24px 28px 40px; }

/* ── 页头：面包屑 + 大标题 + 统计 chips ── */
.page-head { display: flex; align-items: flex-end; gap: 16px; margin-bottom: 16px; }
.ph-left { min-width: 0; }
.crumbs { display: flex; align-items: center; gap: 7px; margin: 0 0 6px; font-size: 11.5px; color: var(--text-muted); }
.crumb-accent { color: var(--accent); font-weight: 600; }
.crumb-sep { opacity: .6; }
.ph-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 25px;
  font-weight: 700;
  letter-spacing: -.02em;
  color: var(--text-primary);
}
.ph-sub { margin: 4px 0 0; font-size: 12.5px; color: var(--text-muted); }
.chips { margin-left: auto; display: flex; gap: 8px; flex: none; }
.chip {
  display: flex; align-items: center; gap: 7px; height: 38px; padding: 0 12px;
  border: 1px solid var(--border); border-radius: 9px; background: var(--bg-surface);
  color: var(--text-muted); font-size: 11.5px; white-space: nowrap;
}
.chip b { font-size: 13.5px; font-weight: 700; color: var(--text-primary); font-variant-numeric: tabular-nums; }

/* ── tabs：下划线 + mono 计数徽章 + 同步提示 ── */
.tabs {
  display: flex; align-items: center; gap: 2px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 20px;
}
.tab {
  position: relative; display: inline-flex; align-items: center; gap: 9px; height: 46px; padding: 0 16px;
  color: var(--text-muted); font-size: 14px; font-weight: 550; transition: color .15s;
}
.tab:hover { color: var(--text-primary); }
.tab.is-on { color: var(--text-primary); font-weight: 650; }
.tab::after {
  content: ''; position: absolute; left: 14px; right: 14px; bottom: -1px; height: 2px;
  border-radius: 2px; background: transparent; transition: background .15s;
}
.tab.is-on::after { background: var(--accent); }
.tab-n {
  font: 500 11px/1 var(--font-mono, ui-monospace, Menlo, monospace);
  color: var(--text-muted); background: var(--bg-elevated); border: 1px solid var(--border);
  padding: 3px 8px; border-radius: 999px;
}
.tab.is-on .tab-n {
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 35%, transparent);
  background: color-mix(in srgb, var(--accent) 14%, transparent);
}
.tabs-note { margin-left: auto; display: flex; align-items: center; gap: 7px; font-size: 11.5px; color: var(--text-muted); }
.tabs-note .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--accent); opacity: .65; flex: none; }

/* ── 继续聆听 hero（accent 派生渐变 + 装饰环，纯展示层） ── */
.rh {
  position: relative; display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 20px;
  border: 1px solid color-mix(in srgb, var(--accent) 28%, transparent);
  border-radius: 14px; padding: 16px 22px; min-height: 124px; overflow: hidden; cursor: pointer;
  background:
    radial-gradient(420px 200px at 88% 118%, color-mix(in srgb, var(--accent) 18%, transparent), transparent),
    linear-gradient(112deg, color-mix(in srgb, var(--accent) 18%, #0d1120), color-mix(in srgb, var(--accent) 52%, #0d1120));
  transition: filter .15s;
}
.rh:hover { filter: brightness(1.08); }
.rh::before { content: ''; position: absolute; right: 56px; bottom: -118px; width: 210px; height: 210px; border: 1px solid rgba(255, 255, 255, .05); border-radius: 50%; pointer-events: none; }
.rh::after { content: ''; position: absolute; right: -64px; top: -104px; width: 300px; height: 300px; border: 1px solid rgba(255, 255, 255, .07); border-radius: 50%; pointer-events: none; }
.rh-cover {
  position: relative; width: 68px; aspect-ratio: 1; border-radius: 9px; overflow: hidden; flex: none;
  box-shadow: 0 10px 26px rgba(0, 0, 0, .5), inset 0 0 0 1px rgba(255, 255, 255, .08);
  background: var(--bg-elevated);
}
.rh-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
.rh-cover-fallback { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; color: rgba(255, 255, 255, .4); }
.rh-body { min-width: 0; z-index: 1; }
.rh-eyebrow { display: inline-flex; align-items: center; gap: 7px; margin: 0 0 6px; font-size: 11.5px; color: color-mix(in srgb, var(--accent) 40%, #fff); }
.rh-bars { display: inline-flex; align-items: flex-end; gap: 2px; height: 11px; }
.rh-bars i { width: 2px; border-radius: 2px; background: color-mix(in srgb, var(--accent) 55%, #fff); height: 6px; }
.rh.is-live .rh-bars i { animation: rhEq 1.1s ease-in-out infinite alternate; }
.rh.is-live .rh-bars i:nth-child(2) { animation-delay: .15s; }
.rh.is-live .rh-bars i:nth-child(3) { animation-delay: .3s; }
.rh.is-live .rh-bars i:nth-child(4) { animation-delay: .45s; }
@keyframes rhEq { to { height: 3px; } }
.rh-title { margin: 0; font-size: 20px; font-weight: 650; letter-spacing: -.01em; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.rh-sub { margin: 2px 0 0; font-size: 12.5px; color: rgba(255, 255, 255, .68); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.rh-meta { display: flex; align-items: center; gap: 10px; margin-top: 10px; }
.rh-when { font-size: 11.5px; color: rgba(255, 255, 255, .6); }
.rh-dur { font-size: 11.5px; color: rgba(255, 255, 255, .5); }
.rh-t { font-size: 11px; color: rgba(255, 255, 255, .75); font-variant-numeric: tabular-nums; flex: none; }
.rh-bar { flex: 1; max-width: 460px; height: 3px; border-radius: 3px; background: rgba(255, 255, 255, .22); overflow: hidden; }
.rh-bar > span { display: block; height: 100%; background: rgba(255, 255, 255, .92); border-radius: inherit; transition: width .3s; }
.rh-pill {
  display: inline-flex; align-items: center; gap: 7px; height: 32px; padding: 0 12px;
  border: 1px solid rgba(255, 255, 255, .18); border-radius: 999px; color: #eef1ff; font-size: 12px;
  background: transparent; cursor: pointer; transition: background .15s; white-space: nowrap;
}
.rh-pill:hover { background: rgba(255, 255, 255, .1); }
.rh-pill :deep(.n-icon) { color: color-mix(in srgb, var(--accent) 50%, #fff); }

/* ── 面板头 + 操作按钮 ── */
.pane { margin-bottom: 10px; }
.shead { display: flex; align-items: center; gap: 12px; margin: 24px 0 12px; }
.shead h2 { margin: 0; font-size: 16px; font-weight: 650; letter-spacing: -.01em; color: var(--text-primary); }
.shead-n { font-size: 12px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.shead-actions { margin-left: auto; display: flex; align-items: center; gap: 8px; }
.filter-input { width: 220px; }
.ghost-btn {
  display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 10px;
  border: 1px solid var(--border); border-radius: 8px; color: var(--text-secondary);
  font-size: 12px; background: transparent; cursor: pointer; white-space: nowrap;
  transition: background .15s, color .15s;
}
.ghost-btn:hover { background: rgba(255, 255, 255, .05); color: var(--text-primary); }
.ghost-btn.ghost-danger { color: var(--text-muted); }
.ghost-btn.ghost-danger:hover { color: var(--danger); }
.ghost-btn.ghost-primary {
  color: var(--on-accent); background: var(--accent); border-color: var(--accent);
}
.ghost-btn.ghost-primary:hover { background: color-mix(in srgb, var(--accent) 88%, #fff); color: var(--on-accent); }
.link-import-hint { margin: 10px 0 0; font-size: 12px; color: var(--text-muted); }

/* ── 歌单卡网格（沿用家族卡片语言） ── */
.card-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(168px, 1fr)); gap: 20px; }
.music-card { display: block; color: inherit; text-decoration: none; border-radius: var(--radius-md); cursor: pointer; outline: none; transition: transform 0.18s; }
.music-card:hover { transform: translateY(-2px); }
.music-card:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
.card-cover { position: relative; aspect-ratio: 1 / 1; overflow: hidden; border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--bg-elevated); }
.card-cover img { display: block; width: 100%; height: 100%; object-fit: cover; transition: transform 0.3s; }
.music-card:hover .card-cover img { transform: scale(1.05); }
.card-cover-empty {
  display: flex; align-items: center; justify-content: center; width: 100%; height: 100%;
  color: var(--text-muted); background: linear-gradient(145deg, var(--bg-elevated), var(--bg-active));
}
.card-cover::after {
  content: ''; position: absolute; inset: 0;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0) 55%, rgba(0, 0, 0, 0.55) 100%);
  opacity: 0; transition: opacity 0.18s;
}
.music-card:hover .card-cover::after,
.music-card:focus-visible .card-cover::after { opacity: 1; }
.card-play {
  position: absolute; right: 10px; bottom: 10px; display: flex; align-items: center; justify-content: center;
  width: 36px; height: 36px; border-radius: 50%; background: var(--accent); color: #fff;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35); opacity: 0; transform: translateY(6px);
  transition: opacity 0.18s, transform 0.18s;
}
.music-card:hover .card-play,
.music-card:focus-visible .card-play { opacity: 1; transform: translateY(0); }
.card-actions {
  position: absolute; top: 8px; right: 8px; display: flex; gap: 4px;
  opacity: 0; transform: translateY(-4px); transition: opacity 0.18s, transform 0.18s;
}
.music-card:hover .card-actions,
.music-card:focus-visible .card-actions { opacity: 1; transform: translateY(0); }
.card-actions :deep(.n-button) { background: rgba(0, 0, 0, 0.55); color: #fff; }
.card-actions :deep(.n-button:hover) { background: rgba(0, 0, 0, 0.75); }
.card-body { padding: 10px 2px 0; }
.card-title {
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  min-height: 2.9em; font-size: 13px; font-weight: 600; line-height: 1.45; color: var(--text-primary);
}
.card-meta { margin-top: 4px; font-size: 12px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* ── 下载列表 ── */
.download-list { display: flex; flex-direction: column; gap: 4px; }
.download-item {
  display: grid; grid-template-columns: 46px minmax(0, 1fr) auto 32px; align-items: center; gap: 14px;
  padding: 7px 12px; border-radius: 8px; cursor: pointer; transition: background 0.14s;
}
.download-item:hover { background: var(--bg-hover); }
.dl-cover {
  position: relative; width: 46px; height: 46px; border-radius: 8px; overflow: hidden; background: var(--bg-elevated);
}
.dl-cover img { width: 100%; height: 100%; object-fit: cover; }
.dl-cover-empty {
  width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;
  color: var(--text-muted); background: linear-gradient(145deg, var(--bg-elevated), var(--bg-active));
}
.dl-play {
  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
  background: rgba(0, 0, 0, 0.45); color: #fff; opacity: 0; transition: opacity 0.14s;
}
.download-item:hover .dl-play { opacity: 1; }
.dl-meta { min-width: 0; }
.dl-title { font-size: 14px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dl-sub { font-size: 12px; color: var(--text-muted); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dl-size { font-size: 12px; color: var(--text-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }

/* ── 窄窗：920px 断点（家族先例） ── */
@media (max-width: 920px) {
  .mine-page { padding: 18px 18px 32px; }
  .page-head { flex-direction: column; align-items: flex-start; gap: 10px; }
  .chips { margin-left: 0; flex-wrap: wrap; }
  .rh { padding: 14px 16px; min-height: 108px; }
  .rh-cover { width: 56px; }
  .rh-right { display: none; }
}
</style>

