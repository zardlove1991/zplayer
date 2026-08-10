<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { NEmpty, NSkeleton, NIcon } from 'naive-ui'
import { PlayOutline, MusicalNotesOutline } from '@vicons/ionicons5'
import { RouterLink } from 'vue-router'
import {
  getHotPlaylists, getHotSongs, getHotArtists, getMusicAdapter, getTopLists,
  useMusicFavoriteStore,
  type MusicSong, type MusicPlaylist, type MusicArtist,
} from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { scheduleDataSync } from '@/utils/webdav'
import MusicTabs from '@/components/music/MusicTabs.vue'
import MusicSongList from '@/components/music/MusicSongList.vue'

const player = useMusicPlayer()
const favoriteStore = useMusicFavoriteStore()
const activeTab = ref('playlists')

// 推荐歌单
const playlists = ref<MusicPlaylist[]>([])
const loadingPlaylists = ref(false)
// 榜单列表
const topCharts = ref<MusicPlaylist[]>([])
const loadingCharts = ref(false)
// 歌手
const artists = ref<MusicArtist[]>([])
const loadingArtists = ref(false)

async function loadPlaylists() {
  if (playlists.value.length) return
  loadingPlaylists.value = true
  try { playlists.value = await getHotPlaylists(undefined, 20) }
  catch { playlists.value = [] }
  finally { loadingPlaylists.value = false }
}

async function loadTopCharts() {
  if (topCharts.value.length) return
  loadingCharts.value = true
  try { topCharts.value = await getTopLists('netease') }
  catch { topCharts.value = [] }
  finally { loadingCharts.value = false }
}

async function loadArtists() {
  if (artists.value.length) return
  loadingArtists.value = true
  try { artists.value = await getHotArtists(undefined, 30) }
  catch { artists.value = [] }
  finally { loadingArtists.value = false }
}

const libraryTabs = computed(() => [
  { key: 'playlists', label: '推荐歌单', count: playlists.value.length },
  { key: 'charts', label: '热门榜单', count: topCharts.value.length },
  { key: 'artists', label: '热门歌手', count: artists.value.length },
])

function handleTabChange(tab: string) {
  if (tab === 'playlists') loadPlaylists()
  else if (tab === 'charts') loadTopCharts()
  else if (tab === 'artists') loadArtists()
}

function playSong(song: MusicSong) {
  player.playSong(song)
}

function toggleFavorite(song: MusicSong) {
  favoriteStore.toggle(song)
  scheduleDataSync()
}

function sourceName(source: string): string {
  return getMusicAdapter(source)?.getDisplayName() || source
}

onMounted(() => { loadPlaylists(); loadTopCharts() })
</script>

<template>
  <div class="music-page">
    <header class="music-header">
      <div class="music-header-copy">
        <span class="music-kicker">音乐中心</span>
        <span class="music-sep">/</span>
        <h1 class="page-title">音乐库</h1>
        <span class="music-sep music-sep-dot">·</span>
        <p class="music-desc">聚合多平台热门歌单、榜单金曲与宝藏歌手</p>
      </div>
      <div class="music-header-badges">
        <span class="live-badge"><span class="live-dot"></span>多平台实时聚合</span>
      </div>
    </header>

    <div class="music-toolbar">
      <MusicTabs :tabs="libraryTabs" v-model="activeTab" @update:model-value="handleTabChange" />
    </div>

    <!-- 推荐歌单 -->
    <section v-show="activeTab === 'playlists'" class="tab-pane">
      <template v-if="loadingPlaylists && !playlists.length">
        <div class="card-grid">
          <div v-for="i in 10" :key="i" class="skeleton-card">
            <n-skeleton animated height="0" :sharp="false" class="sk-cover" />
            <n-skeleton animated text class="sk-line" />
            <n-skeleton animated text class="sk-line sk-line--short" />
          </div>
        </div>
      </template>
      <div v-else-if="playlists.length" class="card-grid">
        <RouterLink
          v-for="item in playlists"
          :key="item.id"
          class="music-card"
          :to="{ name: 'MusicPlaylistDetail', query: { source: item.source || 'netease', id: item.id } }"
        >
          <div class="card-cover">
            <img v-if="item.cover" :src="item.cover" loading="lazy" :alt="item.name" />
            <div v-else class="card-cover-empty"><n-icon><MusicalNotesOutline /></n-icon></div>
            <span class="card-play"><n-icon size="18"><PlayOutline /></n-icon></span>
          </div>
          <div class="card-body">
            <div class="card-title">{{ item.name }}</div>
            <div class="card-meta">{{ item.trackCount || 0 }} 首 · {{ sourceName(item.source) }}</div>
          </div>
        </RouterLink>
      </div>
      <n-empty v-else description="暂无推荐歌单" class="tab-empty" />
    </section>

    <!-- 热门榜单 -->
    <section v-show="activeTab === 'charts'" class="tab-pane">
      <template v-if="loadingCharts && !topCharts.length">
        <div class="card-grid">
          <div v-for="i in 10" :key="i" class="skeleton-card">
            <n-skeleton animated height="0" :sharp="false" class="sk-cover" />
            <n-skeleton animated text class="sk-line" />
            <n-skeleton animated text class="sk-line sk-line--short" />
          </div>
        </div>
      </template>
      <div v-else-if="topCharts.length" class="card-grid">
        <RouterLink
          v-for="item in topCharts"
          :key="item.id"
          class="music-card"
          :to="{ name: 'MusicChartDetail', query: { source: item.source || 'netease', id: item.id, name: item.name } }"
        >
          <div class="card-cover">
            <img v-if="item.cover" :src="item.cover" loading="lazy" :alt="item.name" />
            <div v-else class="card-cover-empty"><n-icon><MusicalNotesOutline /></n-icon></div>
            <span class="card-play"><n-icon size="18"><PlayOutline /></n-icon></span>
          </div>
          <div class="card-body">
            <div class="card-title">{{ item.name }}</div>
            <div class="card-meta">{{ item.trackCount || 0 }} 首 · {{ sourceName(item.source) }}</div>
          </div>
        </RouterLink>
      </div>
      <n-empty v-else description="暂无榜单" class="tab-empty" />
    </section>

    <!-- 热门歌手 -->
    <section v-show="activeTab === 'artists'" class="tab-pane">
      <template v-if="loadingArtists && !artists.length">
        <div class="card-grid">
          <div v-for="i in 10" :key="i" class="skeleton-card skeleton-card--artist">
            <n-skeleton animated height="0" :sharp="false" circle class="sk-avatar" />
            <n-skeleton animated text class="sk-line sk-line--center" />
          </div>
        </div>
      </template>
      <div v-else-if="artists.length" class="card-grid">
        <RouterLink
          v-for="item in artists"
          :key="item.id"
          class="music-card music-card--artist"
          :to="{ name: 'MusicArtistDetail', query: { source: item.source, id: item.id, name: item.name, avatar: item.avatar } }"
        >
          <div class="card-cover card-cover--round">
            <img v-if="item.avatar" :src="item.avatar" loading="lazy" :alt="item.name" />
            <div v-else class="card-cover-empty card-cover-empty--round"><n-icon><MusicalNotesOutline /></n-icon></div>
            <span class="card-play"><n-icon size="18"><PlayOutline /></n-icon></span>
          </div>
          <div class="card-body card-body--artist">
            <div class="card-title">{{ item.name }}</div>
            <div class="card-meta">{{ item.songCount || 0 }} 首</div>
          </div>
        </RouterLink>
      </div>
      <n-empty v-else description="暂无热门歌手" class="tab-empty" />
    </section>
  </div>
</template>

<style scoped>
.music-page { padding: 18px 24px 26px; }

/* === 页面头部 === */
.music-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 12px;
}
.music-header-copy {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}
.music-kicker {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 700;
  color: var(--accent);
  text-transform: uppercase;
}
.music-sep {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--text-muted);
}
.page-title {
  flex-shrink: 0;
  margin: 0;
  font-size: 18px;
  font-weight: 800;
  letter-spacing: 0;
}
.music-desc {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  color: var(--text-secondary);
}
.music-header-badges { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.live-badge {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
}
.live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-bg);
}

/* === 标签栏（sticky） === */
.music-toolbar {
  position: sticky;
  top: 0;
  z-index: 10;
  padding: 2px 0 10px;
  background: var(--bg-base);
}
.tab-pane { margin-top: 12px; }
.tab-empty { padding: 56px 0; }

/* === 卡片网格 === */
.card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 14px;
}
.music-card {
  display: block;
  color: inherit;
  text-decoration: none;
  border-radius: var(--radius-md);
  transition: transform 0.18s;
  outline: none;
}
.music-card:hover { transform: translateY(-2px); }
.music-card:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }

.card-cover {
  position: relative;
  aspect-ratio: 1 / 1;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
}
.card-cover img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 0.3s;
}
.music-card:hover .card-cover img { transform: scale(1.05); }
.card-cover-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  color: var(--text-muted);
  background: linear-gradient(145deg, var(--bg-elevated), var(--bg-active));
}
.card-cover::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0) 55%, rgba(0, 0, 0, 0.55) 100%);
  opacity: 0;
  transition: opacity 0.18s;
}
.music-card:hover .card-cover::after,
.music-card:focus-visible .card-cover::after { opacity: 1; }
.card-play {
  position: absolute;
  right: 10px;
  bottom: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: var(--accent);
  color: #fff;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
  opacity: 0;
  transform: translateY(6px);
  transition: opacity 0.18s, transform 0.18s;
}
.music-card:hover .card-play,
.music-card:focus-visible .card-play {
  opacity: 1;
  transform: translateY(0);
}

.card-body { padding: 10px 2px 0; }
.card-title {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  min-height: 2.9em;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.45;
  color: var(--text-primary);
}
.card-meta {
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 歌手卡片 */
.card-cover--round { border-radius: 50%; border-color: var(--border-hover); }
.card-cover--round img,
.card-cover-empty--round { border-radius: 50%; }
.music-card--artist { text-align: center; }
.card-body--artist .card-title {
  -webkit-line-clamp: 1;
  min-height: 1.45em;
  text-align: center;
}
.card-body--artist .card-meta { text-align: center; }

/* === 骨架屏 === */
.skeleton-card {
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
}
.skeleton-card :deep(.n-skeleton) { background: rgba(255, 255, 255, 0.05); }
.sk-cover {
  display: block;
  width: 100%;
  padding-bottom: 100%;
}
.sk-avatar {
  display: block;
  width: 100%;
  padding-bottom: 100%;
  border-radius: 50%;
}
.sk-line { margin: 12px 12px 0; width: calc(100% - 24px); }
.sk-line--short { margin: 8px 12px 16px; width: 55%; }
.sk-line--center { margin: 12px auto 16px; }
</style>
