import { nextTick } from 'vue'
import { createRouter, createWebHashHistory } from 'vue-router'
import HomeView from '@zplayer/app-core/views/Home.vue'
import DetailView from '@zplayer/app-core/views/Detail.vue'
import PlayerView from '../views/Player.vue'
import SearchView from '../views/Search.vue'
import FavoritesView from '@zplayer/app-core/views/Favorites.vue'
import SettingsView from '../views/Settings.vue'
import LiveView from '@zplayer/app-core/views/Live.vue'
import LivePlayerView from '../views/live/LivePlayer.vue'
import MusicView from '../views/music/Music.vue'
import MusicSearchView from '../views/music/MusicSearch.vue'
import MusicMineView from '../views/music/MusicMine.vue'
import MusicCollectionView from '../views/music/MusicCollection.vue'
import MusicPlaylistDetail from '../views/music/PlaylistDetail.vue'
import MusicChartDetail from '../views/music/ChartDetail.vue'
import MusicArtistDetail from '../views/music/ArtistDetail.vue'
import MusicAlbumDetail from '../views/music/AlbumDetail.vue'
import MusicNowPlaying from '../views/music/NowPlaying.vue'

// TV MVP 路由集：视频链路 + 设置（源管理内嵌于 Settings 的 sources section）。
// hash 模式与 desktop 同因：Capacitor WebView 从 https://localhost（内置 server）加载，
// hash 保证任何路径下都从 "/" 启动。
const routes = [
  { path: '/', name: 'Home', component: HomeView, meta: { keepAlive: true, title: '首页' } },
  { path: '/detail/:id', name: 'Detail', component: DetailView, meta: { title: '详情' } },
  { path: '/player', name: 'Player', component: PlayerView, meta: { title: '播放' } },
  { path: '/search', name: 'Search', component: SearchView, meta: { keepAlive: true, title: '搜索' } },
  { path: '/favorites', name: 'Favorites', component: FavoritesView, meta: { keepAlive: true, title: '收藏' } },
  { path: '/settings', name: 'Settings', component: SettingsView, meta: { keepAlive: true, title: '设置' } },
  // 直播模块（shared/live 零改动复用）
  { path: '/live', name: 'Live', component: LiveView, meta: { keepAlive: true, title: '直播' } },
  { path: '/live/player', name: 'LivePlayer', component: LivePlayerView, meta: { title: '直播播放' } },
  // 音乐模块（shared/music 零改动复用）
  { path: '/music', name: 'Music', component: MusicView, meta: { keepAlive: true, title: '音乐库' } },
  { path: '/music/search', name: 'MusicSearch', component: MusicSearchView, meta: { keepAlive: true, title: '音乐搜索' } },
  { path: '/music/mine', name: 'MusicMine', component: MusicMineView, meta: { keepAlive: true, title: '我的音乐' } },
  { path: '/music/collection', name: 'MusicCollection', component: MusicCollectionView, meta: { title: 'B 站合集' } },
  { path: '/music/playlist', name: 'MusicPlaylistDetail', component: MusicPlaylistDetail, meta: { title: '歌单详情' } },
  { path: '/music/chart', name: 'MusicChartDetail', component: MusicChartDetail, meta: { title: '榜单详情' } },
  { path: '/music/artist', name: 'MusicArtistDetail', component: MusicArtistDetail, meta: { title: '歌手详情' } },
  { path: '/music/album', name: 'MusicAlbumDetail', component: MusicAlbumDetail, meta: { title: '专辑详情' } },
  { path: '/music/now-playing', name: 'MusicNowPlaying', component: MusicNowPlaying, meta: { title: '播放' } },
  // 兼容入口：Home 空态（shared 视图）仍派发 '/sources'，TV 下引导到配对页
  { path: '/sources', redirect: '/settings' },
  { path: '/:pathMatch(.*)*', redirect: '/' },
]

const router = createRouter({
  history: createWebHashHistory(import.meta.env.BASE_URL),
  routes,
})

// 滚动容器是 App.vue 的常驻 .content-area（在 RouterView 外面），不重置的话
// 切路由后新页面会从上次的滚动位置中间打开（desktop 用 scrollBehavior 显式管理，同因）。
// KeepAlive 页（Home/Search/Favorites/Settings）内部滚动条随 DOM 保留，不受影响。
router.afterEach(() => {
  nextTick(() => {
    const el = document.querySelector('.content-area')
    if (el) el.scrollTop = 0
  })
})

export default router
