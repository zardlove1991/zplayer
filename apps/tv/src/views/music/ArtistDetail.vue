<script setup lang="ts">
import { computed, ref, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { NEmpty, NSkeleton } from 'naive-ui'
import { getArtistHotSongs, getArtistMvs, getMusicAdapter, type MusicMvItem, type MusicSong } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import TvTabs from '@zplayer/app-core/components/TabBar.vue'
import SongList from '@/components/music/SongList.vue'
import MvCard from '@/components/music/MvCard.vue'
import MvPlayerModal from '@/components/music/MvPlayerModal.vue'

// TV 简化版歌手详情：热门歌曲 + MV。desktop 的关键词过滤/专辑视图保留在桌面端。
defineOptions({ name: 'MusicArtistDetail' })

const route = useRoute()
const player = useMusicPlayer()

const source = String(route.query.source || 'netease')
const id = String(route.query.id || '')
const name = decodeURIComponent(String(route.query.name || '歌手'))
const avatar = String(route.query.avatar || '')

const songs = ref<MusicSong[]>([])
const loading = ref(true)
const activeView = ref<'songs' | 'mvs'>('songs')
const MV_PAGE_SIZE = 30
const mvs = ref<MusicMvItem[]>([])
const mvLoading = ref(false)
const mvLoadingMore = ref(false)
const mvHasMore = ref(false)
let mvsLoaded = false
const mvSupported = !!getMusicAdapter(source)?.getArtistMvs
const tabs = computed(() => [
  { key: 'songs', label: '歌曲', count: songs.value.length },
  { key: 'mvs', label: 'MV', count: mvs.value.length },
])

onMounted(async () => {
  try {
    songs.value = await getArtistHotSongs(id, source, 50, name)
  }
  catch { songs.value = [] }
  finally { loading.value = false }
})

function playAll() {
  if (songs.value.length) player.playSong(songs.value[0], songs.value)
}

async function loadMvs() {
  if (mvsLoaded || mvLoading.value) return
  mvsLoaded = true
  if (!mvSupported) return
  mvLoading.value = true
  try {
    const page = await getArtistMvs(source, id, 0, MV_PAGE_SIZE)
    mvs.value = page.mvs
    mvHasMore.value = page.hasMore
  }
  catch {
    mvs.value = []
    mvHasMore.value = false
    mvsLoaded = false
  }
  finally {
    mvLoading.value = false
  }
}

async function loadMoreMvs() {
  if (!mvsLoaded || !mvHasMore.value || mvLoading.value || mvLoadingMore.value) return
  mvLoadingMore.value = true
  try {
    const page = await getArtistMvs(source, id, mvs.value.length, MV_PAGE_SIZE)
    if (page.mvs.length) {
      mvs.value.push(...page.mvs)
      mvHasMore.value = page.hasMore
    }
    else mvHasMore.value = false
  }
  catch { /* 保留已有结果，用户可重试 */ }
  finally { mvLoadingMore.value = false }
}

function onViewChange(view: string) {
  activeView.value = view === 'mvs' ? 'mvs' : 'songs'
  if (activeView.value === 'mvs') void loadMvs()
}

const showMv = ref(false)
const currentMvSong = ref<MusicSong | null>(null)

function playMv(mv: MusicMvItem) {
  currentMvSong.value = {
    id: mv.id,
    title: mv.name,
    artist: mv.artist,
    album: '',
    cover: mv.cover,
    duration: mv.duration,
    source,
    mvId: mv.id,
  }
  showMv.value = true
}
</script>

<template>
  <div class="detail-page">
    <PageHeader kicker="音乐" :title="name" :description="`热门歌曲 · ${getMusicAdapter(source)?.getDisplayName() || source}`">
      <template #side>
        <button v-if="songs.length" class="btn-primary" v-tv-focus @click="playAll">播放全部</button>
      </template>
    </PageHeader>
    <div class="view-tabs">
      <TvTabs :tabs="tabs" :model-value="activeView" @update:model-value="onViewChange" />
    </div>

    <div v-if="activeView === 'songs'" class="scroll-area">
      <SongList :songs="songs" :loading="loading" @play="(s) => player.playSong(s, songs)" />
    </div>

    <div v-else class="scroll-area">
      <template v-if="mvLoading && !mvs.length">
        <div class="card-grid">
          <div v-for="i in 8" :key="i" class="skeleton-card">
            <n-skeleton animated height="0" :sharp="false" class="sk-cover" />
            <n-skeleton animated text class="sk-line" />
          </div>
        </div>
      </template>
      <div v-else-if="mvs.length" class="card-grid">
        <MvCard v-for="mv in mvs" :key="mv.id" :mv="mv" @play="playMv" />
      </div>
      <n-empty v-else :description="mvSupported ? '该歌手暂无 MV' : '当前音乐源暂不支持歌手 MV'" class="empty-area" />
      <div v-if="mvs.length && mvHasMore" class="load-more-wrap">
        <button class="load-more" v-tv-focus :disabled="mvLoadingMore" @click="loadMoreMvs">
          {{ mvLoadingMore ? '加载中…' : '加载更多' }}
        </button>
      </div>
      <div v-else-if="mvs.length" class="no-more">没有更多了</div>
    </div>

    <MvPlayerModal v-if="currentMvSong" v-model:show="showMv" :song="currentMvSong" follow-song />
  </div>
</template>

<style scoped>
.detail-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 18px 24px 26px;
  box-sizing: border-box;
}
.scroll-area { flex: 1; min-height: 0; overflow-y: auto; }
.view-tabs { flex-shrink: 0; margin-bottom: 12px; }
.card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 14px;
}
.skeleton-card {
  border-radius: var(--radius-lg);
  overflow: hidden;
  background: var(--bg-surface);
  border: 1px solid var(--border);
}
.sk-cover {
  display: block;
  width: 100%;
  padding-bottom: 56.25%;
  background: var(--skeleton-bg);
}
.sk-line { margin: 10px 12px; }
.empty-area {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 64px 0;
}
.load-more-wrap { display: flex; justify-content: center; padding: 14px 0; }
.load-more {
  padding: 10px 32px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--accent);
  font-size: 13px;
  cursor: pointer;
}
.load-more:hover, .load-more.tv-focused { border-color: var(--accent); }
.no-more {
  display: flex;
  justify-content: center;
  padding: 14px 0 20px;
  color: var(--text-disabled);
  font-size: 12px;
}
.btn-primary {
  padding: 8px 18px;
  border: none;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.btn-primary:hover, .btn-primary.tv-focused { box-shadow: 0 4px 14px var(--accent-glow); }
</style>
