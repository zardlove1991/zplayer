<script setup lang="ts">
import type { MusicArtist, MusicMvItem, MusicPlaylist, MusicSong } from '@zplayer/shared/music'
import type { TabData } from '@/composables/useMusicBrowse'
import { getMvList, resolveMusicSource } from '@zplayer/shared/music'
import ArtistCard from '@/components/music/ArtistCard.vue'
import ChartCard from '@/components/music/ChartCard.vue'
import MvCard from '@/components/music/MvCard.vue'
import MvGridSkeleton from '@/components/music/MvGridSkeleton.vue'
import PlaylistCard from '@/components/music/PlaylistCard.vue'
import SongItem from '@/components/music/SongItem.vue'
import PlaylistPickSheet from '@/components/music/PlaylistPickSheet.vue'
import SongRowSkeleton from '@/components/music/SongRowSkeleton.vue'

definePage({
  layout: 'default',
  style: {
    navigationStyle: 'custom',
    navigationBarTitleText: '',
  },
})

const browse = useMusicBrowse()
const { statusBarHeight } = useStatusBar()

type TabKey = 'recommend' | 'charts' | 'artists' | 'mvs'
const tabs: { key: TabKey, label: string }[] = [
  { key: 'recommend', label: '推荐' },
  { key: 'charts', label: '榜单' },
  { key: 'artists', label: '歌手' },
  { key: 'mvs', label: 'MV' },
]
// shallowRef：仅作 tab key 标记，无深层响应需求，避免无谓的代理开销
const activeTab = shallowRef<TabKey>('recommend')
const swiperCurrent = ref(0)

// 「加入歌单」页面级弹层：SongItem 在 swiper 内（transform 上下文），行内弹层会偏出屏幕，
// 统一由页面根渲染的 PlaylistPickSheet 承接（song 非 null 即打开）
const pickerSong = ref<MusicSong | null>(null)

const tabData = ref<Record<Exclude<TabKey, 'mvs'>, TabData | null>>({
  recommend: null,
  charts: null,
  artists: null,
})
const tabLoading = ref<Record<Exclude<TabKey, 'mvs'>, boolean>>({
  recommend: false,
  charts: false,
  artists: false,
})
const tabError = ref<Record<Exclude<TabKey, 'mvs'>, boolean>>({
  recommend: false,
  charts: false,
  artists: false,
})

async function loadTab(tab: Exclude<TabKey, 'mvs'>) {
  if (tabLoading.value[tab] || tabData.value[tab]) return
  tabLoading.value[tab] = true
  tabError.value[tab] = false
  try {
    tabData.value[tab] = await browse.loadTabContent(tab)
  }
  catch {
    tabError.value[tab] = true
  }
  finally {
    tabLoading.value = { ...tabLoading.value, [tab]: false }
  }
}

// ── MV tab（netease weapi/mv/all，区域参数实测不生效故只有「全部」；手动加载更多） ──
const MV_PAGE_SIZE = 30
const mvs = ref<MusicMvItem[]>([])
const mvsLoading = ref(false)
const mvsLoadingMore = ref(false)
const mvsHasMore = ref(false)
let mvsLoadedOnce = false

async function loadMvs() {
  if (mvsLoadedOnce || mvsLoading.value) return
  mvsLoadedOnce = true
  mvsLoading.value = true
  try {
    const page = await getMvList(resolveMusicSource('getMvList'), 0, MV_PAGE_SIZE)
    mvs.value = page.mvs
    mvsHasMore.value = page.hasMore
  }
  catch { mvs.value = [] }
  finally { mvsLoading.value = false }
}

async function loadMoreMvs() {
  if (!mvsLoadedOnce || !mvsHasMore.value || mvsLoadingMore.value || mvsLoading.value) return
  mvsLoadingMore.value = true
  try {
    const page = await getMvList(resolveMusicSource('getMvList'), mvs.value.length, MV_PAGE_SIZE)
    if (!page.mvs.length) mvsHasMore.value = false
    else {
      mvs.value.push(...page.mvs)
      mvsHasMore.value = page.hasMore
    }
  }
  catch { /* 滚动加载失败静默，可继续点击重试 */ }
  finally { mvsLoadingMore.value = false }
}

function onMvPlay(mv: MusicMvItem) {
  uni.navigateTo({
    url: `/pages-sub/music-mv/index?mvId=${encodeURIComponent(mv.id)}&title=${encodeURIComponent(mv.name)}&artist=${encodeURIComponent(mv.artist)}&cover=${encodeURIComponent(mv.cover)}&source=${encodeURIComponent(resolveMusicSource('getMvList'))}`,
  })
}

function onSwiperChange(e: { detail: { current: number } }) {
  const idx = e.detail.current
  swiperCurrent.value = idx
  activeTab.value = tabs[idx].key
  if (tabs[idx].key === 'mvs') loadMvs()
  else loadTab(tabs[idx].key as Exclude<TabKey, 'mvs'>)
}

function onTabTap(tab: TabKey, idx: number) {
  if (activeTab.value === tab && swiperCurrent.value === idx) return
  activeTab.value = tab
  swiperCurrent.value = idx
  if (tab === 'mvs') loadMvs()
  else loadTab(tab as Exclude<TabKey, 'mvs'>)
}

function goBack() { uni.navigateBack({ delta: 1 }) }
function onGoSearch() { uni.navigateTo({ url: '/pages-sub/music/search/index' }) }
function onGoMine() { uni.navigateTo({ url: '/pages-sub/music-mine/index' }) }

function onPlaylistTap(p: MusicPlaylist) {
  uni.navigateTo({
    url: `/pages-sub/music/playlist/index?id=${encodeURIComponent(p.id)}&name=${encodeURIComponent(p.name)}&cover=${encodeURIComponent(p.cover)}`,
  })
}
function onChartTap(bangId: number, name: string) {
  uni.navigateTo({
    url: `/pages-sub/music/chart/index?bangId=${bangId}&name=${encodeURIComponent(name)}`,
  })
}
function onArtistTap(a: MusicArtist) {
  uni.navigateTo({
    url: `/pages-sub/music/artist/index?id=${encodeURIComponent(a.id)}&source=${encodeURIComponent(a.source)}&name=${encodeURIComponent(a.name)}&avatar=${encodeURIComponent(a.avatar)}`,
  })
}

/* === 歌手 tab 二级分类 + 滚动加载 === */

type ArtistCategory = 'all' | 1001 | 1002 | 1003 | 1004
interface ArtistState {
  artists: MusicArtist[]
  hasMore: boolean
  page: number // 已加载到的页码（0-based）
  loaded: boolean // 首屏是否已加载
}

const ARTIST_CATEGORIES: { key: ArtistCategory, label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 1001, label: '华语' },
  { key: 1002, label: '欧美' },
  { key: 1003, label: '日本' },
  { key: 1004, label: '韩国' },
]
const ARTIST_PAGE_SIZE = 30

const activeArtistCategory = ref<ArtistCategory>('all')
const artistState = ref<Record<ArtistCategory, ArtistState>>({
  all: { artists: [], hasMore: false, page: 0, loaded: false },
  1001: { artists: [], hasMore: true, page: 0, loaded: false },
  1002: { artists: [], hasMore: true, page: 0, loaded: false },
  1003: { artists: [], hasMore: true, page: 0, loaded: false },
  1004: { artists: [], hasMore: true, page: 0, loaded: false },
})
const artistLoadingMore = ref(false)
const currentArtistState = computed(() => artistState.value[activeArtistCategory.value])

async function loadArtistCategory(cat: ArtistCategory) {
  const state = artistState.value[cat]
  if (state.loaded) return
  tabLoading.value.artists = true
  tabError.value.artists = false
  try {
    const categoryCode = cat === 'all' ? undefined : Number(cat)
    const result = await browse.loadArtists(categoryCode, 0)
    state.artists = result
    state.page = 0
    state.loaded = true
    // 全部 tab 无翻页；具体分类当返回 < PAGE_SIZE 时也视为无更多
    state.hasMore = categoryCode !== undefined && result.length >= ARTIST_PAGE_SIZE
  }
  catch {
    tabError.value.artists = true
  }
  finally {
    tabLoading.value.artists = false
  }
}

async function loadMoreArtists() {
  const cat = activeArtistCategory.value
  const state = artistState.value[cat]
  // 全部 tab 不翻页；或当前没数据 / 已在加载 / 已无更多 都跳过
  if (cat === 'all' || !state.hasMore || artistLoadingMore.value || !state.loaded) return
  artistLoadingMore.value = true
  try {
    const nextOffset = (state.page + 1) * ARTIST_PAGE_SIZE
    const newArtists = await browse.loadArtists(Number(cat), nextOffset)
    state.artists.push(...newArtists)
    state.page++
    if (newArtists.length < ARTIST_PAGE_SIZE) state.hasMore = false
  }
  catch {
    // 滚动加载失败静默，用户可继续下拉触发
  }
  finally {
    artistLoadingMore.value = false
  }
}

function onArtistCategoryTap(cat: ArtistCategory) {
  if (activeArtistCategory.value === cat) return
  activeArtistCategory.value = cat
  loadArtistCategory(cat)
}

function onTabScrollToLower() {
  // 歌手 tab 滚动到底 → 翻页；MV tab 滚动到底 → 续拉
  if (activeTab.value === 'artists') loadMoreArtists()
  else if (activeTab.value === 'mvs') loadMoreMvs()
}

onMounted(() => { loadTab('recommend') })
</script>

<template>
  <view class="music-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="music-header">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <view class="tabs">
        <view
          v-for="(t, idx) in tabs"
          :key="t.key"
          class="tab"
          :class="{ active: activeTab === t.key }"
          @tap="onTabTap(t.key, idx)"
        >
          <text class="tab-text">
            {{ t.label }}
          </text>
          <view class="tab-indicator" />
        </view>
      </view>
      <view class="mine-btn" @tap="onGoMine">
        <wd-icon name="user" size="20px" color="var(--zy-text)" />
      </view>
      <view class="search-btn" @tap="onGoSearch">
        <wd-icon name="search" size="20px" color="var(--zy-text)" />
      </view>
    </view>

    <swiper
      class="swiper"
      :current="swiperCurrent"
      :duration="300"
      @change="onSwiperChange"
    >
      <swiper-item v-for="t in tabs" :key="t.key">
        <scroll-view scroll-y class="tab-scroll" :lower-threshold="80" @scrolltolower="onTabScrollToLower">
          <!-- 推荐 tab：横向歌单 + 纵向新歌 -->
          <view v-if="t.key === 'recommend'" class="tab-content">
            <template v-if="tabLoading.recommend && !tabData.recommend">
              <view class="section">
                <view class="zy-skel skel-section-title" />
                <scroll-view scroll-x class="h-scroll" :show-scrollbar="false">
                  <view class="h-list">
                    <view v-for="i in 3" :key="i" class="skel-playlist-card">
                      <view class="zy-skel skel-playlist-cover" />
                      <view class="zy-skel skel-playlist-name" />
                    </view>
                  </view>
                </scroll-view>
              </view>
              <view class="section">
                <view class="zy-skel skel-section-title" />
                <SongRowSkeleton v-for="i in 6" :key="i" />
              </view>
            </template>
            <view v-else-if="tabError.recommend" class="state-text state-retry" @tap="loadTab('recommend')">
              加载失败，点击重试
            </view>
            <template v-else-if="tabData.recommend">
              <view v-if="tabData.recommend.playlists?.length" class="section">
                <text class="section-title">
                  热门歌单
                </text>
                <scroll-view scroll-x class="h-scroll" :show-scrollbar="false">
                  <view class="h-list">
                    <PlaylistCard
                      v-for="p in tabData.recommend.playlists"
                      :key="p.id"
                      :playlist="p"
                      @select="onPlaylistTap"
                    />
                  </view>
                </scroll-view>
              </view>
              <view v-if="tabData.recommend.songs?.length" class="section">
                <text class="section-title">
                  新歌速递
                </text>
                <view class="v-list">
                  <SongItem
                    v-for="song in tabData.recommend.songs"
                    :key="`${song.source}-${song.id}`"
                    :song="song"
                    :playlist="tabData.recommend.songs"
                    @add="pickerSong = $event"
                  />
                </view>
              </view>
              <view v-if="!tabData.recommend.playlists?.length && !tabData.recommend.songs?.length" class="state-text">
                暂无推荐内容
              </view>
            </template>
          </view>

          <!-- 榜单 tab：4 个官方榜 -->
          <view v-else-if="t.key === 'charts'" class="tab-content">
            <view v-if="tabLoading.charts && !tabData.charts" class="chart-grid">
              <view v-for="i in 4" :key="i" class="skel-chart-card">
                <view class="zy-skel skel-chart-cover" />
                <view class="skel-chart-body">
                  <view class="zy-skel skel-chart-name" />
                  <view class="zy-skel skel-chart-song" />
                  <view class="zy-skel skel-chart-song skel-w60" />
                </view>
              </view>
            </view>
            <view v-else-if="tabError.charts" class="state-text state-retry" @tap="loadTab('charts')">
              加载失败，点击重试
            </view>
            <view v-else-if="tabData.charts?.charts?.length" class="chart-grid">
              <ChartCard
                v-for="c in tabData.charts.charts"
                :key="c.bangId"
                :name="c.name"
                :bang-id="c.bangId"
                :songs="c.songs"
                @select="onChartTap"
              />
            </view>
            <view v-else class="state-text">
              暂无榜单数据
            </view>
          </view>

          <!-- 歌手 tab：二级分类 + 4 列网格 + 滚动加载 -->
          <view v-else-if="t.key === 'artists'" class="tab-content">
            <!-- 二级分类 tab -->
            <scroll-view scroll-x class="cat-tabs-scroll" :show-scrollbar="false">
              <view class="cat-tabs">
                <view
                  v-for="cat in ARTIST_CATEGORIES"
                  :key="cat.key"
                  class="cat-tab"
                  :class="{ active: activeArtistCategory === cat.key }"
                  @tap="onArtistCategoryTap(cat.key)"
                >
                  <text class="cat-tab-text">
                    {{ cat.label }}
                  </text>
                </view>
              </view>
            </scroll-view>

            <!-- 内容 -->
            <view v-if="tabLoading.artists && !currentArtistState.loaded" class="artist-grid">
              <view v-for="i in 9" :key="i" class="skel-artist-card">
                <view class="zy-skel skel-artist-avatar" />
                <view class="zy-skel skel-artist-name" />
              </view>
            </view>
            <view v-else-if="tabError.artists" class="state-text state-retry" @tap="onArtistCategoryTap(activeArtistCategory)">
              加载失败，点击重试
            </view>
            <view v-else-if="!currentArtistState.artists.length" class="state-text">
              暂无歌手数据
            </view>
            <template v-else>
              <view class="artist-grid">
                <ArtistCard
                  v-for="a in currentArtistState.artists"
                  :key="a.id"
                  :artist="a"
                  @select="onArtistTap"
                />
              </view>
              <view v-if="artistLoadingMore" class="state-text state-inline">
                加载中…
              </view>
              <view v-else-if="!currentArtistState.hasMore" class="state-end">
                - 没有更多了 -
              </view>
            </template>
          </view>

          <!-- MV tab：2 列宽卡片网格 + 滚动到底续拉 -->
          <view v-else-if="t.key === 'mvs'" class="tab-content">
            <MvGridSkeleton v-if="mvsLoading && !mvs.length" />
            <view v-else-if="!mvs.length" class="state-text">
              暂无 MV 数据
            </view>
            <template v-else>
              <view class="mv-grid">
                <MvCard v-for="mv in mvs" :key="mv.id" :mv="mv" @play="onMvPlay" />
              </view>
              <view v-if="mvsLoadingMore" class="state-text state-inline">
                加载中…
              </view>
              <view v-else-if="!mvsHasMore" class="state-end">
                - 没有更多了 -
              </view>
              <view v-else class="state-text state-retry" @tap="loadMoreMvs">
                加载更多
              </view>
            </template>
          </view>
        </scroll-view>
      </swiper-item>
    </swiper>

    <!-- 加入歌单：页面级弹层（swiper 外，fixed 恒相对视口，不受 transform 影响） -->
    <PlaylistPickSheet :song="pickerSong" @close="pickerSong = null" />
  </view>
</template>

<style lang="scss" scoped>
.music-page {
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--zy-bg);
  overflow: hidden;
}

.music-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8rpx;
  padding: 12rpx 24rpx 0;
  background: var(--zy-bg);
}

.back-btn,
.mine-btn,
.search-btn {
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  border-radius: 50%;

  &:active { opacity: 0.6; }
}

.tabs {
  flex: 1;
  display: flex;
  align-items: stretch;
  height: 80rpx;
  position: relative;
}

.tab {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  position: relative;
  transition: color 0.2s ease;

  &:active { opacity: 0.7; }
}

.tab-text {
  font-size: 30rpx;
  font-weight: 500;
  color: var(--zy-text-secondary);
  transition: all 0.2s ease;
  line-height: 1;
}

.tab.active .tab-text {
  font-size: 38rpx;
  font-weight: 700;
  color: var(--zy-text);
  letter-spacing: 1rpx;
}

.tab-indicator {
  position: absolute;
  bottom: 4rpx;
  left: 50%;
  width: 44rpx;
  height: 6rpx;
  border-radius: 3rpx;
  background: var(--zy-accent);
  transform: translateX(-50%) scaleX(0);
  transform-origin: center;
  transition: transform 0.28s cubic-bezier(0.4, 0, 0.2, 1);
}

.tab.active .tab-indicator {
  transform: translateX(-50%) scaleX(1);
}

/* swiper 占满 header 以下 */
.swiper {
  flex: 1;
  min-height: 0;
}

.tab-scroll {
  height: 100%;
  width: 100%;
}

.tab-content {
  padding: 8rpx 0 64rpx;
}

/* 通用 section */
.section {
  padding: 24rpx 0;
}

.section-title {
  display: block;
  font-size: 32rpx;
  font-weight: 700;
  color: var(--zy-text);
  padding: 0 32rpx;
  margin-bottom: 20rpx;
  letter-spacing: 0.5rpx;
}

/* 横向滚动歌单 */
.h-scroll {
  white-space: nowrap;
}

.h-list {
  display: inline-flex;
  gap: 20rpx;
  padding: 0 32rpx;
}

.v-list {
  // SongItem 内部自带 padding
}

/* 榜单：纵向堆叠 */
.chart-grid {
  display: flex;
  flex-direction: column;
  gap: 20rpx;
  padding: 0 32rpx;
}

/* 歌手网格：auto-fill 列数随屏宽自适应（手机 3 列不变） */
.artist-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200rpx, 1fr));
  gap: 24rpx 16rpx;
  padding: 0 32rpx;
}

/* MV 网格：auto-fill 列数随屏宽自适应（手机 2 列不变） */
.mv-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300rpx, 1fr));
  gap: 24rpx 16rpx;
  padding: 0 32rpx;
}

/* 歌手二级分类 tab */
.cat-tabs-scroll {
  white-space: nowrap;
  padding: 0 24rpx 8rpx;
}

.cat-tabs {
  display: inline-flex;
  gap: 16rpx;
  padding: 8rpx 0;
}

.cat-tab {
  padding: 12rpx 28rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 32rpx;
  transition: all 0.2s;

  &:active { opacity: 0.7; }

  &.active {
    background: var(--zy-accent);
    border-color: var(--zy-accent);

    .cat-tab-text {
      color: #fff;
      font-weight: 600;
    }
  }
}

.cat-tab-text {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  white-space: nowrap;
}

/* ─── 骨架屏（加载中占位，尺寸对齐各真实卡片）─── */
.skel-section-title {
  width: 180rpx;
  height: 34rpx;
  margin: 0 32rpx 20rpx;
}

.skel-playlist-card {
  width: 200rpx;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 12rpx;
}

.skel-playlist-cover {
  width: 200rpx;
  height: 200rpx;
  border-radius: 12rpx;
}

.skel-playlist-name {
  width: 80%;
  height: 22rpx;
}

.skel-chart-card {
  display: flex;
  gap: 20rpx;
  padding: 20rpx;
  border-radius: 16rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
}

.skel-chart-cover {
  width: 140rpx;
  height: 140rpx;
  border-radius: 12rpx;
  flex-shrink: 0;
}

.skel-chart-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 14rpx;
}

.skel-chart-name {
  width: 45%;
  height: 28rpx;
}

.skel-chart-song {
  width: 75%;
  height: 20rpx;
}

.skel-artist-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12rpx;
  padding: 16rpx 8rpx;
}

.skel-artist-avatar {
  width: 140rpx;
  height: 140rpx;
  border-radius: 50%;
}

.skel-artist-name {
  width: 96rpx;
  height: 24rpx;
}

.skel-w60 {
  width: 60%;
}

/* 滚动加载 / 没有更多了 */
.state-inline {
  padding: 32rpx 0;
}

.state-end {
  text-align: center;
  font-size: 24rpx;
  color: var(--zy-text-dim);
  padding: 32rpx 0 64rpx;
  letter-spacing: 1rpx;
}

/* 状态文本 */
.state-text {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 200rpx 0;
  font-size: 26rpx;
  color: var(--zy-text-dim);
  letter-spacing: 0.5rpx;
}

.state-retry {
  cursor: pointer;
  transition: opacity 0.2s;

  &:active { opacity: 0.6; }
}
</style>
