import { nextTick } from 'vue'
import { createRouter, createWebHashHistory } from 'vue-router'
import HomeView from '@zplayer/app-core/views/Home.vue'
import DetailView from '@zplayer/app-core/views/Detail.vue'
import PlayerView from '../views/Player.vue'
import SearchView from '../views/Search.vue'
import FavoritesView from '@zplayer/app-core/views/Favorites.vue'
import SettingsView from '../views/Settings.vue'
import CacheView from '../views/Cache.vue'
import MusicView from '../views/music/Music.vue'
import MusicSearchView from '../views/music/MusicSearch.vue'
import MusicMineView from '../views/music/MusicMine.vue'
import MusicMyPlaylistView from '../views/music/MusicMyPlaylist.vue'
import MusicCollectionView from '../views/music/MusicCollection.vue'
import PlaylistDetailView from '../views/music/PlaylistDetail.vue'
import ArtistDetailView from '../views/music/ArtistDetail.vue'
import AlbumDetailView from '../views/music/AlbumDetail.vue'
import ChartDetailView from '../views/music/ChartDetail.vue'
import NovelView from '../views/novel/Novel.vue'
import NovelSearchView from '../views/novel/NovelSearch.vue'
import NovelShelfView from '../views/novel/NovelShelf.vue'
import NovelHistoryView from '../views/novel/NovelHistory.vue'
import NovelDetailView from '../views/novel/NovelDetail.vue'
import NovelAuthorView from '../views/novel/NovelAuthor.vue'
import NovelCatalogView from '../views/novel/NovelCatalog.vue'
import NovelReaderView from '../views/novel/NovelReader.vue'
import ComicView from '../views/comic/Comic.vue'
import ComicCategoryView from '../views/comic/ComicCategory.vue'
import ComicSearchView from '../views/comic/ComicSearch.vue'
import ComicRankingView from '../views/comic/ComicRanking.vue'
import ComicShelfView from '../views/comic/ComicShelf.vue'
import ComicHistoryView from '../views/comic/ComicHistory.vue'
import ComicDetailView from '../views/comic/ComicDetail.vue'
import ComicReaderView from '../views/comic/ComicReader.vue'
import LiveView from '@zplayer/app-core/views/Live.vue'
import AudioHomeView from '../views/audio/AudioHome.vue'
import AudioShowView from '../views/audio/AudioShow.vue'
import AudioPlayerView from '../views/audio/AudioPlayer.vue'
import AudioSearchView from '../views/audio/AudioSearch.vue'
import AudioSubscribedView from '../views/audio/AudioSubscribed.vue'
import LivePlayerView from '../views/live/LivePlayer.vue'
import WatchRoomView from '../views/watch-room/WatchRoom.vue'
import WeatherView from '../views/weather/Weather.vue'
import PanSearchView from '../views/pan/PanSearch.vue'
import LocalPlayView from '../views/LocalPlay.vue'
import MagnetSearchView from '../views/magnet/MagnetSearch.vue'
import NewsView from '../views/news/NewsView.vue'

const routes = [
  { path: '/', name: 'Home', component: HomeView, meta: { keepAlive: true, title: '首页' } },
  { path: '/detail/:id', name: 'Detail', component: DetailView, meta: { title: '详情' } },
  { path: '/player', name: 'Player', component: PlayerView, meta: { title: '播放' } },
  { path: '/search', name: 'Search', component: SearchView, meta: { keepAlive: true, title: '搜索' } },
  { path: '/sources', redirect: '/settings?section=sources' },
  { path: '/favorites', name: 'Favorites', component: FavoritesView, meta: { keepAlive: true, title: '收藏' } },
  { path: '/settings', name: 'Settings', component: SettingsView, meta: { keepAlive: true, title: '设置' } },
  { path: '/cache', name: 'Cache', component: CacheView, meta: { keepAlive: true, title: '缓存' } },
  // 音乐模块
  { path: '/music', name: 'Music', component: MusicView, meta: { keepAlive: true, title: '音乐库' } },
  { path: '/music/search', name: 'MusicSearch', component: MusicSearchView, meta: { keepAlive: true, title: '音乐搜索' } },
  { path: '/music/mine', name: 'MusicMine', component: MusicMineView, meta: { keepAlive: true, title: '我的音乐' } },
  { path: '/music/my-playlist', name: 'MusicMyPlaylist', component: MusicMyPlaylistView, meta: { title: '我的歌单' } },
  { path: '/music/collection', name: 'MusicCollection', component: MusicCollectionView, meta: { title: 'B 站合集' } },
  { path: '/music/playlist', name: 'MusicPlaylistDetail', component: PlaylistDetailView, meta: { title: '歌单详情' } },
  { path: '/music/artist', name: 'MusicArtistDetail', component: ArtistDetailView, meta: { title: '歌手详情' } },
  { path: '/music/album', name: 'MusicAlbumDetail', component: AlbumDetailView, meta: { title: '专辑详情' } },
  { path: '/music/chart', name: 'MusicChartDetail', component: ChartDetailView, meta: { title: '榜单详情' } },
  // 小说模块
  { path: '/novel', name: 'Novel', component: NovelView, meta: { keepAlive: true, title: '小说' } },
  { path: '/novel/search', name: 'NovelSearch', component: NovelSearchView, meta: { keepAlive: true, title: '小说搜索' } },
  { path: '/novel/shelf', name: 'NovelShelf', component: NovelShelfView, meta: { keepAlive: true, title: '书架' } },
  { path: '/novel/history', name: 'NovelHistory', component: NovelHistoryView, meta: { keepAlive: true, title: '阅读历史' } },
  { path: '/novel/detail', name: 'NovelDetail', component: NovelDetailView, meta: { title: '小说详情' } },
  { path: '/novel/author', name: 'NovelAuthor', component: NovelAuthorView, meta: { title: '作者主页' } },
  { path: '/novel/catalog', name: 'NovelCatalog', component: NovelCatalogView, meta: { title: '小说目录' } },
  { path: '/novel/reader', name: 'NovelReader', component: NovelReaderView, meta: { title: '阅读' } },
  // 漫画模块
  { path: '/comic', name: 'Comic', component: ComicView, meta: { keepAlive: true, title: '漫画' } },
  { path: '/comic/category', name: 'ComicCategory', component: ComicCategoryView, meta: { keepAlive: true, title: '漫画分类' } },
  { path: '/comic/search', name: 'ComicSearch', component: ComicSearchView, meta: { keepAlive: true, title: '漫画搜索' } },
  { path: '/comic/ranking', name: 'ComicRanking', component: ComicRankingView, meta: { keepAlive: true, title: '漫画排行' } },
  { path: '/comic/shelf', name: 'ComicShelf', component: ComicShelfView, meta: { keepAlive: true, title: '漫画书架' } },
  { path: '/comic/history', name: 'ComicHistory', component: ComicHistoryView, meta: { keepAlive: true, title: '漫画历史' } },
  { path: '/comic/detail', name: 'ComicDetail', component: ComicDetailView, meta: { title: '漫画详情' } },
  { path: '/comic/reader', name: 'ComicReader', component: ComicReaderView, meta: { title: '漫画阅读' } },
  // 直播模块
  { path: '/live', name: 'Live', component: LiveView, meta: { keepAlive: true, title: '直播' } },
  { path: '/watch-room', name: 'WatchRoom', component: WatchRoomView, meta: { keepAlive: true, title: '观影室' } },
  { path: '/weather', name: 'Weather', component: WeatherView, meta: { keepAlive: true, title: '天气预报' } },
  { path: '/live/player', name: 'LivePlayer', component: LivePlayerView, meta: { title: '直播播放' } },
  // 网盘聚合搜索（pansou）
  { path: '/pan', name: 'PanSearch', component: PanSearchView, meta: { keepAlive: true, title: '网盘搜索' } },
  // 本地播放（用户选片 → 主进程 Range 流服务）
  { path: '/local', name: 'LocalPlay', component: LocalPlayView, meta: { title: '本地播放' } },
  // 磁力搜索（Torznab / torrents-csv，结果接入磁力下载链路）
  { path: '/magnet', name: 'MagnetSearch', component: MagnetSearchView, meta: { keepAlive: true, title: '磁力搜索' } },
  // 新闻（60s 热榜聚合 + RSS 订阅，条目外链系统浏览器）
  { path: '/news', name: 'News', component: NewsView, meta: { keepAlive: true, title: '新闻' } },
  // 听音频模块
  { path: '/audio', name: 'Audio', component: AudioHomeView, meta: { keepAlive: true, title: '听' } },
  { path: '/audio/search', name: 'AudioSearch', component: AudioSearchView, meta: { title: '音频搜索' } },
  { path: '/audio/subscribed', name: 'AudioSubscribed', component: AudioSubscribedView, meta: { title: '已订阅' } },
  { path: '/audio/show', name: 'AudioShow', component: AudioShowView, meta: { title: '节目' } },
  { path: '/audio/player', name: 'AudioPlayer', component: AudioPlayerView, meta: { title: '播放' } },
  { path: '/:pathMatch(.*)*', redirect: '/' },
]

const scrollPositions = new Map()

const router = createRouter({
  // Electron production loads dist/index.html through file://. Web history would
  // treat the full file path as the initial route; hash history always boots at "/".
  history: createWebHashHistory(import.meta.env.BASE_URL),
  routes,
  scrollBehavior(to, from, savedPosition) {
    const container = document.querySelector('.main-content')
    if (container) scrollPositions.set(from.fullPath, container.scrollTop)

    return new Promise((resolve) => {
      nextTick(() => {
        const el = document.querySelector('.main-content')
        if (!el) { resolve({ top: 0 }); return }
        if (to.meta?.keepAlive) {
          const saved = scrollPositions.get(to.fullPath)
          if (saved !== undefined) { el.scrollTop = saved; resolve({ left: 0, top: saved }); return }
        }
        el.scrollTop = 0
        resolve({ top: 0 })
      })
    })
  },
})

export default router
