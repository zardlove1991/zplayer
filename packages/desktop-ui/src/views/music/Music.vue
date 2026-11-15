<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue'
import { NSkeleton } from 'naive-ui'
import { useRouter } from 'vue-router'
import type { MusicMvItem, MusicSong } from '@zplayer/shared/music'
import { isSameSong } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { useMusicHome } from '@/composables/useMusicHome'
import { clearPageNav, setPageNav } from '@zplayer/app-core/composables/usePageNavTitle'
import { useMusicSearchTrigger } from '@/composables/useMusicSearchTrigger'
import MusicSearchField from '@/components/music/MusicSearchField.vue'
import MvPlayerModal from '@/components/music/MvPlayerModal.vue'
import MusicHomeHero from '@/components/music/home/MusicHomeHero.vue'
import MusicRecentRail from '@/components/music/home/MusicRecentRail.vue'
import MusicPlaylistWall from '@/components/music/home/MusicPlaylistWall.vue'
import MusicChartBoard from '@/components/music/home/MusicChartBoard.vue'
import MusicArtistRail from '@/components/music/home/MusicArtistRail.vue'
import MusicMvRail from '@/components/music/home/MusicMvRail.vue'

defineOptions({ name: 'Music' })

const router = useRouter()
const player = useMusicPlayer()
const home = useMusicHome()
const { keyword, registerSearcher } = useMusicSearchTrigger()

/** 库页搜索编排 = 带词跳搜索页（MusicSearch 路由 watcher 接力 doSearch） */
function goSearch(kw?: string) {
  const q = (kw ?? keyword.value).trim()
  if (!q) return
  keyword.value = q
  router.push({ path: '/music/search', query: { q } })
}

// ── 顶栏面包屑 + 搜索：KeepAlive 页 mounted/activated 双写（last-activated searcher wins）──
function syncPageNav() {
  setPageNav({ title: '音乐', search: MusicSearchField })
}
onMounted(syncPageNav)
onActivated(() => {
  syncPageNav()
  // KeepAlive 回切后 setup 期注册已过期，重挂本页编排
  registerSearcher(goSearch)
})
onDeactivated(() => clearPageNav())
onBeforeUnmount(() => {
  registerSearcher(null)
  clearPageNav()
})
registerSearcher(goSearch)

onMounted(() => home.loadAll())

// ── 播放动作 ──
function playRecent(song: MusicSong) {
  player.playSong(song, home.historySongs.value)
}

function playChartTrack(song: MusicSong, list: MusicSong[]) {
  player.playSong(song, list)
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
    source: 'netease',
    mvId: mv.id,
  }
  showMv.value = true
}

/** hero CTA 文案：当前曲即 hero 曲 → 随播放态切换（暂停/继续播放）；否则「继续播放」/「播放歌单」 */
const heroCtaLabel = computed(() => {
  const h = home.hero.value
  if (h.variant !== 'continue' || !h.song) return '播放歌单'
  const cur = player.musicStore.currentSong
  if (cur && isSameSong(cur, h.song)) return player.musicStore.playing ? '暂停' : '继续播放'
  return '继续播放'
})

// 模板消费：从编排对象解构 refs（模板自动解包一次）
const { greeting, todayLabel, hero, recent, favoritesCount, playlists, playlistsLoading, charts, chartsLoading, mvs, mvsLoading, artists: artistState, artistCategory, artistChipsVisible, heroCtaLoading, activateHero, shareMusicCard, selectArtistCategory, canShare, sharingCardKey } = home
</script>

<template>
  <div class="music-page">
    <div class="greeting">
      <div class="g-hi">{{ greeting }}</div>
      <div class="g-date">{{ todayLabel }}</div>
    </div>

    <MusicHomeHero
      v-if="hero.variant !== 'none'"
      :variant="hero.variant"
      :song="hero.song"
      :playlist="hero.playlist"
      :cta-label="heroCtaLabel"
      :cta-loading="heroCtaLoading"
      @cta="activateHero"
    />

    <section v-if="recent.length || favoritesCount > 0" class="section">
      <div class="sec-head">
        <h2 class="sec-title">最近在听</h2>
        <RouterLink class="sec-more" to="/music/mine">我的音乐</RouterLink>
      </div>
      <MusicRecentRail
        :items="recent"
        :favorites-count="favoritesCount"
        :playing-song="player.musicStore.currentSong"
        :playing="player.musicStore.playing"
        @play="playRecent"
        @open-mine="router.push('/music/mine')"
      />
    </section>

    <section v-if="playlists.length" class="section">
      <h2 class="sec-title">为你推荐</h2>
      <MusicPlaylistWall
        class="wall-gap"
        :playlists="playlists"
        :can-share="canShare"
        :sharing-key="sharingCardKey"
        @share="shareMusicCard"
      />
    </section>
    <div v-else-if="playlistsLoading && !playlists.length" class="skel-grid">
      <div v-for="i in 6" :key="i" class="skel-card">
        <n-skeleton animated height="0" :sharp="false" class="sk-cover" />
        <n-skeleton animated text class="sk-line" />
        <n-skeleton animated text class="sk-line sk-line--short" />
      </div>
    </div>

    <section v-if="charts.length" class="section">
      <h2 class="sec-title">排行榜</h2>
      <MusicChartBoard
        :charts="charts"
        :playing-song="player.musicStore.currentSong"
        :playing="player.musicStore.playing"
        @play="playChartTrack"
      />
    </section>
    <div v-else-if="chartsLoading && !charts.length" class="charts-skel">
      <div v-for="i in 3" :key="i" class="chart">
        <n-skeleton animated text class="sk-line" style="margin: 4px 8px 12px; width: 30%" />
        <n-skeleton v-for="j in 5" :key="j" animated text class="sk-line" style="height: 32px; margin: 0 8px 6px" />
      </div>
    </div>

    <section v-if="artistState.artists.length" class="section">
      <h2 class="sec-title">歌手</h2>
      <MusicArtistRail
        :artists="artistState.artists"
        :show-chips="artistChipsVisible"
        :active-category="artistCategory"
        @select="selectArtistCategory"
      />
    </section>
    <div v-else-if="artistState.loading && !artistState.artists.length" class="chips-skel">
      <n-skeleton v-for="i in 12" :key="i" animated height="0" :sharp="false" circle class="sk-avatar" />
    </div>

    <section v-if="mvs.length" class="section section--last">
      <h2 class="sec-title">MV</h2>
      <MusicMvRail :mvs="mvs" @play="playMv" />
    </section>
    <div v-else-if="mvsLoading && !mvs.length" class="mvs-skel">
      <div v-for="i in 5" :key="i" class="skel-card">
        <n-skeleton animated height="0" :sharp="false" class="sk-cover sk-cover--wide" />
        <n-skeleton animated text class="sk-line" />
      </div>
    </div>

    <MvPlayerModal v-if="currentMvSong" v-model:show="showMv" :song="currentMvSong" follow-song />
  </div>
</template>

<style scoped>
.music-page { padding: 20px 28px 40px; }

/* ── 问候行 ── */
.greeting { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 18px; }
.g-hi { font-size: 20px; font-weight: 700; color: var(--text-primary); }
.g-date { font-size: 12.5px; color: var(--text-muted); font-variant-numeric: tabular-nums; }

/* ── 区块通用 ── */
.section { margin-bottom: 32px; }
.section--last { margin-bottom: 0; }
.sec-head { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 13px; }
.sec-title { margin: 0 0 13px; font-size: 16px; font-weight: 700; color: var(--text-primary); }
.sec-head .sec-title { margin-bottom: 0; }
.sec-more { font-size: 12px; color: var(--text-muted); text-decoration: none; transition: color 0.18s; }
.sec-more:hover { color: var(--text-primary); }

/* ── 骨架屏 ── */
.skel-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 14px; }
.charts-skel { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
.chart { padding: 13px 10px 6px; border: 1px solid var(--border); border-radius: 12px; background: var(--bg-surface); }
.chips-skel { display: flex; gap: 10px; }
.sk-avatar { width: 76px; height: 76px; }
.mvs-skel { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 14px; }
.skel-card { border: 1px solid var(--border); border-radius: 12px; background: var(--bg-surface); overflow: hidden; padding-bottom: 12px; }
.sk-cover { display: block; width: 100%; padding-bottom: 100%; }
.sk-cover--wide { padding-bottom: 56.25%; }
.sk-line { margin: 10px 12px 0; }
.sk-line--short { width: 55%; }

/* 播放语义色跟随主题 accent（用户拍板：绿与全局播放栏主按钮打架）——scoped 绿 token 已删 */
</style>
