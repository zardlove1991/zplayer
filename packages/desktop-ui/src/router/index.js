import { nextTick } from 'vue'
import { createRouter, createWebHashHistory } from 'vue-router'
// 仅 Home 静态 import（默认路由首屏直达）；其余视图全部懒加载——
// 静态 import 会把 45 个视图连同播放器链（hls.js/DPlayer）全部打进
// 首屏 chunk（曾达 5.38MB 单文件），主窗解析完成前无任何 UI。
import HomeView from '@zplayer/app-core/views/Home.vue'

const routes = [
  { path: '/', name: 'Home', component: HomeView, meta: { keepAlive: true, title: '首页' } },
  { path: '/detail/:id', name: 'Detail', component: () => import('@zplayer/app-core/views/Detail.vue'), meta: { title: '详情' } },
  { path: '/player', name: 'Player', component: () => import('../views/Player.vue'), meta: { title: '播放' } },
  { path: '/search', name: 'Search', component: () => import('../views/Search.vue'), meta: { keepAlive: true, title: '搜索' } },
  { path: '/sources', redirect: '/settings?section=content-sources' },
  // 片库页（收藏+历史双 tab，2026-11-21 按设计稿家族语言还原；TV 仍走 app-core 旧视图带自愈链）
  { path: '/favorites', name: 'Favorites', component: () => import('../views/library/Library.vue'), meta: { keepAlive: true, title: '收藏' } },
  { path: '/settings', name: 'Settings', component: () => import('../views/Settings.vue'), meta: { keepAlive: true, title: '设置' } },
  { path: '/cache', name: 'Cache', component: () => import('../views/Cache.vue'), meta: { keepAlive: true, title: '缓存' } },
  // 音乐模块
  { path: '/music', name: 'Music', component: () => import('../views/music/Music.vue'), meta: { keepAlive: true, title: '音乐库' } },
  { path: '/music/search', name: 'MusicSearch', component: () => import('../views/music/MusicSearch.vue'), meta: { keepAlive: true, title: '音乐搜索' } },
  { path: '/music/mine', name: 'MusicMine', component: () => import('../views/music/MusicMine.vue'), meta: { keepAlive: true, title: '我的音乐' } },
  { path: '/music/my-playlist', name: 'MusicMyPlaylist', component: () => import('../views/music/MusicMyPlaylist.vue'), meta: { title: '我的歌单' } },
  { path: '/music/collection', name: 'MusicCollection', component: () => import('../views/music/MusicCollection.vue'), meta: { title: 'B 站合集' } },
  { path: '/music/playlist', name: 'MusicPlaylistDetail', component: () => import('../views/music/PlaylistDetail.vue'), meta: { title: '歌单详情' } },
  { path: '/music/artist', name: 'MusicArtistDetail', component: () => import('../views/music/ArtistDetail.vue'), meta: { title: '歌手详情' } },
  { path: '/music/album', name: 'MusicAlbumDetail', component: () => import('../views/music/AlbumDetail.vue'), meta: { title: '专辑详情' } },
  { path: '/music/chart', name: 'MusicChartDetail', component: () => import('../views/music/ChartDetail.vue'), meta: { title: '榜单详情' } },
  // 小说模块
  { path: '/novel', name: 'Novel', component: () => import('../views/novel/Novel.vue'), meta: { keepAlive: true, title: '小说' } },
  { path: '/novel/search', name: 'NovelSearch', component: () => import('../views/novel/NovelSearch.vue'), meta: { keepAlive: true, title: '小说搜索' } },
  { path: '/novel/shelf', name: 'NovelShelf', component: () => import('../views/novel/NovelShelf.vue'), meta: { keepAlive: true, title: '书架' } },
  // 书架/阅读历史合并页：旧历史路由深链兼容 → /novel/shelf?tab=history（comic category/ranking 同款）
  { path: '/novel/history', name: 'NovelHistory', redirect: () => ({ path: '/novel/shelf', query: { tab: 'history' } }) },
  { path: '/novel/detail', name: 'NovelDetail', component: () => import('../views/novel/NovelDetail.vue'), meta: { title: '小说详情' } },
  { path: '/novel/author', name: 'NovelAuthor', component: () => import('../views/novel/NovelAuthor.vue'), meta: { title: '作者主页' } },
  { path: '/novel/catalog', name: 'NovelCatalog', component: () => import('../views/novel/NovelCatalog.vue'), meta: { title: '小说目录' } },
  { path: '/novel/reader', name: 'NovelReader', component: () => import('../views/novel/NovelReader.vue'), meta: { title: '阅读' } },
  // 漫画模块
  { path: '/comic', name: 'Comic', component: () => import('../views/comic/Comic.vue'), meta: { keepAlive: true, title: '漫画' } },
  // 浏览聚合：分类/排行收编为漫画库页内 tab（旧路由深链兼容 → /comic?tab=…）
  { path: '/comic/category', name: 'ComicCategory', redirect: () => ({ path: '/comic', query: { tab: 'category' } }) },
  { path: '/comic/search', name: 'ComicSearch', component: () => import('../views/comic/ComicSearch.vue'), meta: { keepAlive: true, title: '漫画搜索' } },
  { path: '/comic/ranking', name: 'ComicRanking', redirect: () => ({ path: '/comic', query: { tab: 'ranking' } }) },
  { path: '/comic/shelf', name: 'ComicShelf', component: () => import('../views/comic/ComicShelf.vue'), meta: { keepAlive: true, title: '书架' } },
  // 书架/阅读历史合并页：旧历史路由深链兼容 → /comic/shelf?tab=history（comic category/ranking 同款）
  { path: '/comic/history', name: 'ComicHistory', redirect: () => ({ path: '/comic/shelf', query: { tab: 'history' } }) },
  { path: '/comic/detail', name: 'ComicDetail', component: () => import('../views/comic/ComicDetail.vue'), meta: { title: '漫画详情' } },
  { path: '/comic/reader', name: 'ComicReader', component: () => import('../views/comic/ComicReader.vue'), meta: { title: '漫画阅读' } },
  // 直播模块
  { path: '/live', name: 'Live', component: () => import('@zplayer/app-core/views/Live.vue'), meta: { keepAlive: true, title: '直播' } },
  { path: '/watch-room', name: 'WatchRoom', component: () => import('../views/watch-room/WatchRoom.vue'), meta: { keepAlive: true, title: '观影室' } },
  { path: '/weather', name: 'Weather', component: () => import('../views/weather/Weather.vue'), meta: { keepAlive: true, title: '天气预报' } },
  { path: '/live/player', name: 'LivePlayer', component: () => import('../views/live/LivePlayer.vue'), meta: { title: '直播播放' } },
  // 网盘聚合搜索（pansou）
  { path: '/pan', name: 'PanSearch', component: () => import('../views/pan/PanSearch.vue'), meta: { keepAlive: true, title: '网盘搜索' } },
  // 本地播放（用户选片 → 主进程 Range 流服务）
  { path: '/local', name: 'LocalPlay', component: () => import('../views/LocalPlay.vue'), meta: { title: '本地播放' } },
  // 磁力搜索（Torznab / torrents-csv，结果接入磁力下载链路）
  { path: '/magnet', name: 'MagnetSearch', component: () => import('../views/magnet/MagnetSearch.vue'), meta: { keepAlive: true, title: '磁力搜索' } },
  // 新闻（60s 热榜聚合 + RSS 订阅，条目外链系统浏览器）
  { path: '/news', name: 'News', component: () => import('../views/news/NewsView.vue'), meta: { keepAlive: true, title: '新闻' } },
  // 听音频模块
  { path: '/audio', name: 'Audio', component: () => import('../views/audio/AudioHome.vue'), meta: { keepAlive: true, title: '听' } },
  { path: '/audio/search', name: 'AudioSearch', component: () => import('../views/audio/AudioSearch.vue'), meta: { title: '音频搜索' } },
  { path: '/audio/subscribed', name: 'AudioSubscribed', component: () => import('../views/audio/AudioSubscribed.vue'), meta: { title: '已订阅' } },
  { path: '/audio/show', name: 'AudioShow', component: () => import('../views/audio/AudioShow.vue'), meta: { title: '节目' } },
  { path: '/audio/player', name: 'AudioPlayer', component: () => import('../views/audio/AudioPlayer.vue'), meta: { title: '播放' } },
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

// 懒加载新增失败面：动态 chunk 加载失败（包损坏/磁盘错误等，极低概率）时
// 路由切换会静默卡死。兜底：重载一次重取全部 chunk，sessionStorage 防失败循环。
let reloadAttempted = false
router.onError((error, to) => {
  console.error('[router] navigation failed:', to?.fullPath, error)
  if (!reloadAttempted && !sessionStorage.getItem('__router_reload__')) {
    reloadAttempted = true
    try { sessionStorage.setItem('__router_reload__', '1') } catch {}
    window.location.reload()
  }
})
