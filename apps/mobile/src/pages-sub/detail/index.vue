<script setup lang="ts">

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})
import { useSiteStore } from '@zplayer/shared/video'
import { useFavoriteStore } from '@zplayer/shared/video'
import { createAdapter, splitCreditNames } from '@zplayer/shared/video'
import type { CmsVideoDetail } from '@zplayer/shared/video'
import { useHistoryStore } from '@zplayer/shared/video'
import { scheduleDataSync } from '@/utils/webdav'
import { CANCELLED_REASON, useVideoCache } from '@/composables/useVideoCache'
import { useVideoCacheStore } from '@/stores/video-cache'
import { deriveEpisodeKey } from '@/utils/cache-video'
import { preloadDoubanAvatars } from '@/utils/douban-avatar'
import { useSettingStore, useTmdbEnrich, matchLocalVideoByTitle, doubanGetComments } from '@zplayer/shared/video'
import type { TmdbCastMember, TmdbCreditItem, DoubanComment } from '@zplayer/shared/video'

const siteStore = useSiteStore()
const favoriteStore = useFavoriteStore()
const historyStore = useHistoryStore()
const cache = useVideoCache()
const cacheStore = useVideoCacheStore()

const detail = ref<CmsVideoDetail | null>(null)
const loading = ref(true)
const activeFlagIndex = ref(0)
const descExpanded = ref(false)
const scrollIntoEp = ref('')
const { statusBarHeight } = useStatusBar()

// 批量下载多选状态
const batchMode = ref(false)
const selectedEps = ref<Set<number>>(new Set())   // ep.index 集合

function enterBatch() {
  batchMode.value = true
  selectedEps.value = new Set()   // 默认空选(用户点底部「全选」再勾上)
}
function toggleEp(index: number) {
  // 重新赋值新 Set 触发 ref 更新(避免 ref<Set> mutation 响应式边界争议)
  const next = new Set(selectedEps.value)
  if (next.has(index)) next.delete(index)
  else next.add(index)
  selectedEps.value = next
}
function toggleSelectAll() {
  // toggle 行为:已全选就取消全选,未全选就全选
  if (selectedEps.value.size === episodes.value.length) {
    selectedEps.value = new Set()
  } else {
    selectedEps.value = new Set(episodes.value.map(e => e.index))
  }
}
function exitBatch() {
  batchMode.value = false
  selectedEps.value = new Set()
}

const selectedCount = computed(() => selectedEps.value.size)

const isFav = computed(() =>
  detail.value ? favoriteStore.isFavorite(detail.value.id, siteStore.currentSiteId) : false,
)

function parseName(raw: string): string {
  const parts = raw.split('$')
  return parts.length > 1 ? parts[0] : raw
}

function parseUrl(raw: string): string {
  const parts = raw.split('$')
  return parts.length > 1 ? parts[1] : parts[0]
}

const episodes = computed(() => {
  if (!detail.value) return []
  const urls = detail.value.playUrls[activeFlagIndex.value] || []
  return urls.map((url, i) => ({
    index: i,
    name: parseName(url),
    url: parseUrl(url),
  }))
})

const shortDesc = computed(() => {
  const d = detail.value?.desc || ''
  if (!d || descExpanded.value) return d
  return d.length > 80 ? d.slice(0, 80) + '...' : d
})

const scoreText = computed(() => {
  const d = detail.value
  if (!d) return ''
  if (d.doubanScore) return `豆瓣 ${d.doubanScore}`
  if (d.score) return `评分 ${d.score}`
  return ''
})

const actorList = computed(() => splitCreditNames(detail.value?.actor || ''))

// ---- TMDB 详情增强（Key 留空时全部静默降级） ----
const settingStore = useSettingStore()
const {
  cast: tmdbCast,
  vote: tmdbVote,
  state: tmdbState,
  errorMsg: tmdbError,
  refresh: refreshTmdb,
  loadWorks,
} = useTmdbEnrich(() => detail.value)
const selectedTmdbActor = ref<TmdbCastMember | null>(null)
const tmdbScoreText = computed(() => (tmdbVote.value ? `TMDB ${tmdbVote.value.toFixed(1)}` : ''))

function openTmdbActor(actor: TmdbCastMember) {
  if (selectedTmdbActor.value?.id === actor.id) {
    selectedTmdbActor.value = null
    return
  }
  selectedTmdbActor.value = actor
  loadWorks(actor)
}


async function openWork(w: TmdbCreditItem) {
  const adapter = createAdapter(siteStore.currentSite)
  if (!adapter) {
    searchActor(w.title)
    return
  }
  let hit: { id: string; name: string } | null = null
  try {
    const res = await adapter.search(w.title, 1)
    hit = matchLocalVideoByTitle(w.title, w.year, res?.list || [])
  }
  catch {
    hit = null
  }
  if (hit) {
    uni.navigateTo({ url: `/pages-sub/detail/index?id=${encodeURIComponent(hit.id)}` })
  }
  else {
    searchActor(w.title)
  }
}

function searchActor(name: string) {
  uni.navigateTo({ url: `/pages-sub/search/index?keyword=${encodeURIComponent(name)}` })
}

const historyEpIndex = computed(() => {
  if (!detail.value) return -1
  const flag = detail.value.playFlags[activeFlagIndex.value]
  const hist = historyStore.history.find(
    h => h.id === detail.value!.id && h.siteId === siteStore.currentSiteId && h.playFlag === flag,
  )
  return hist?.episodeIndex ?? -1
})

const ctaLabel = computed(() => {
  if (historyEpIndex.value < 0 || historyEpIndex.value >= episodes.value.length) return '立即播放'
  const ep = episodes.value[historyEpIndex.value]
  return `继续播放 ${ep.name || `第${ep.index + 1}集`}`
})

function playCta() {
  if (historyEpIndex.value >= 0 && historyEpIndex.value < episodes.value.length) {
    goPlay(historyEpIndex.value)
  } else {
    playFirst()
  }
}

watch(activeFlagIndex, () => {
  if (batchMode.value) {
    // 批量模式切线路:清空选择(新线路集数/语义不同,旧 index 集合无意义)
    selectedEps.value = new Set()
    return
  }
  scrollIntoEp.value = ''
  if (historyEpIndex.value >= 0) {
    nextTick(() => { scrollIntoEp.value = `ep-${historyEpIndex.value}` })
  }
})

// 跨源聚合搜索进来会带 ?site=<sourceId>：先切到结果所属源再拉详情，
// 否则会用当前选中源去查别家源的 id，拉错视频（对齐 desktop Detail.resolveSourceFromQuery）
function resolveSiteFromQuery(currentPage: any) {
  const raw = currentPage?.options?.site || currentPage?.$page?.options?.site
  if (!raw) return
  // APP 端 onLoad options 不自动解码，H5 已解码；仅在仍是编码形态时解一次
  let id = raw
  if (typeof id === 'string' && id.includes('%')) {
    try { id = decodeURIComponent(id) } catch { /* 保留原值 */ }
  }
  if (typeof id !== 'string' || !id || id === siteStore.currentSiteId) return
  // 仅在源确实存在时切换，避免外部构造的 siteId 把全局 currentSite 写脏
  if (siteStore.sites.some(s => s.id === id)) siteStore.setCurrentSite(id)
}

async function loadDetail() {
  const pages = getCurrentPages()
  const currentPage = pages[pages.length - 1] as any
  resolveSiteFromQuery(currentPage)
  const id = currentPage?.options?.id || currentPage?.$page?.options?.id
  if (!id || !siteStore.currentSite) return

  loading.value = true
  try {
    const adapter = createAdapter(siteStore.currentSite)
    detail.value = await adapter.getVideoDetail(id)
    if (detail.value) {
      const hist = historyStore.history.find(
        h => h.id === detail.value!.id && h.siteId === siteStore.currentSiteId,
      )
      if (hist) {
        const flagIdx = detail.value.playFlags.indexOf(hist.playFlag)
        if (flagIdx !== -1) activeFlagIndex.value = flagIdx
      }
    }
    refreshTmdb()
  } catch (e) {
    console.error('Failed to load detail:', e)
    uni.showToast({ title: '加载失败', icon: 'none' })
  } finally {
    loading.value = false
    if (historyEpIndex.value >= 0) {
      setTimeout(() => { scrollIntoEp.value = `ep-${historyEpIndex.value}` }, 100)
    }
  }
}

function goPlay(episodeIndex: number) {
  if (!detail.value) return
  const flag = detail.value.playFlags[activeFlagIndex.value] || ''
  const urls = JSON.stringify(detail.value.playUrls[activeFlagIndex.value] || [])
  const pic = detail.value.pic || ''
  const params = [
    'id=' + detail.value.id,
    'name=' + encodeURIComponent(detail.value.name),
    'pic=' + encodeURIComponent(pic),
    'flag=' + encodeURIComponent(flag),
    'index=' + episodeIndex,
    'urls=' + encodeURIComponent(urls),
  ].join('&')
  uni.navigateTo({ url: '/pages-sub/player/index?' + params })
}

function playFirst() {
  if (episodes.value.length) goPlay(0)
}

function toggleFavorite() {
  if (!detail.value) return
  favoriteStore.toggleFavorite({
    id: detail.value.id,
    name: detail.value.name,
    pic: detail.value.pic,
    type: detail.value.type,
    siteId: siteStore.currentSiteId,
    addedAt: Date.now(),
  })
  scheduleDataSync()
}

function goBack() {
  uni.navigateBack()
}

// ---- 豆瓣短评（CMS 未带 doubanId 或请求失败时静默隐藏，不影响主流程） ----
const doubanCommentsId = computed(() => detail.value?.doubanId || '')
// ---- 演员 / 短评 tab ----
const detailTab = ref<'cast' | 'douban'>('cast')
const hasDoubanId = computed(() => Boolean(doubanCommentsId.value))
const hasCast = computed(() => tmdbCast.value.length > 0)
const detailTabItems = [
  { key: 'cast', label: '演员' },
  { key: 'douban', label: '短评' },
] as const
// 用户手动切过 tab 后不再自动纠正，避免 TMDB 异步加载完成时抢回选中项
let userSwitchedTab = false
watch([hasCast, hasDoubanId], ([hasC, hasD]) => {
  if (userSwitchedTab) return
  // 有演员时默认停在演员 tab；没有演员但有豆瓣短评时切到短评
  if (hasC) detailTab.value = 'cast'
  else if (hasD) detailTab.value = 'douban'
}, { immediate: true })

function switchDetailTab(key: 'cast' | 'douban') {
  userSwitchedTab = true
  detailTab.value = key
}
const doubanComments = ref<DoubanComment[]>([])
const doubanCommentsTotal = ref(0)
const doubanCommentsLoading = ref(false)
const doubanCommentsError = ref('')
const doubanCommentsDone = ref(false)
/** 下一页 start：用 raw start+count 而非已加载条数，避免空评论被过滤后翻页错位/重复 */
const doubanCommentsNextStart = ref(0)
/** 请求序号：详情切换后丢弃过期响应，避免旧评论覆盖新详情 */
let doubanCommentsSeq = 0

async function loadDoubanComments() {
  const id = doubanCommentsId.value
  if (!id || doubanCommentsLoading.value) return
  const seq = ++doubanCommentsSeq
  doubanCommentsLoading.value = true
  doubanCommentsError.value = ''
  try {
    const res = await doubanGetComments(id, doubanCommentsNextStart.value, 20)
    if (seq !== doubanCommentsSeq) return // 已切换详情，丢弃过期响应
    if (!res) throw new Error('豆瓣短评接口返回异常')
    doubanComments.value = [...doubanComments.value, ...res.comments]
    // APP 端原生 <image> 加载 doubanio 头像不带 Referer 必 418：内部经 uni.request(带 Referer)
    // 转 data URL 回写。必须传响应式数组（写接口原始对象不触发重渲染），可重复调用（幂等）
    preloadDoubanAvatars(doubanComments.value)
    doubanCommentsTotal.value = res.total
    doubanCommentsNextStart.value = res.start + res.count
    if (!res.hasMore || !res.comments.length) doubanCommentsDone.value = true
  }
  catch (e: any) {
    if (seq !== doubanCommentsSeq) return
    doubanCommentsError.value = e?.message || '豆瓣短评加载失败'
  }
  finally {
    if (seq === doubanCommentsSeq) doubanCommentsLoading.value = false
  }
}

function startDoubanComments() {
  doubanCommentsDone.value = false
  doubanCommentsError.value = ''
  loadDoubanComments()
}

function markDoubanAvatarBroken(c: DoubanComment) {
  c.user.avatar = ''
}

watch(doubanCommentsId, () => {
  doubanCommentsSeq++
  doubanCommentsDone.value = false
  doubanCommentsLoading.value = false
  doubanComments.value = []
  doubanCommentsTotal.value = 0
  doubanCommentsError.value = ''
  doubanCommentsNextStart.value = 0
  // 详情加载后自动拉取短评（与 TMDB 演员一致，无需手动点击）
  if (doubanCommentsId.value) startDoubanComments()
})
onLoad(() => {
  loadDetail()
})

// 视频缓存(仅 APP 端)
function epCacheKey(ep: { index: number }): string {
  if (!detail.value) return ''
  const flag = detail.value.playFlags[activeFlagIndex.value] || ''
  return deriveEpisodeKey({ epIndex: ep.index, playFlag: flag })
}

function cacheEntryOf(ep: { index: number }) {
  if (!detail.value) return undefined
  return cacheStore.lookup(siteStore.currentSiteId || '', detail.value.id, epCacheKey(ep))
}

function cacheIconFor(ep: { index: number }): string {
  const e = cacheEntryOf(ep)
  if (!e) return 'download'
  if (e.status === 'downloading' || e.status === 'queued') return 'refresh'
  if (e.status === 'completed') return 'check'
  return 'download'
}

function cacheColorFor(ep: { index: number }): string {
  const e = cacheEntryOf(ep)
  if (e?.status === 'completed') return 'var(--zy-accent)'
  if (e?.status === 'downloading' || e?.status === 'queued') return 'var(--zy-accent)'
  return 'var(--zy-text-dim)'
}

/**
 * 解析 ep.url 为真实可缓存播放流。
 *
 * 详情页 playUrls[flag][i] 是 CMS 详情页/章节页 html 链接,不是 m3u8 流。
 * 走 detectCacheType 会命中 text/html → downloadHtml 路径。
 * 必须先调 adapter.getPlayUrl(playFlag, urlPart) 拿真实 m3u8 流地址,
 * 跟播放页 onCacheCurrent (src/pages-sub/player/index.vue:498) 逻辑对齐。
 *
 * 直链 m3u8/mp4/flv/mkv/webm 跳过解析,直接返回。
 * 解析失败兜底原 URL,detectCacheType 探测不通过会在 download() 内返回 unsupported。
 */
async function resolvePlayUrl(playFlag: string, urlPart: string): Promise<string> {
  if (/\.(?:m3u8|mp4|flv|mkv|webm)/i.test(urlPart)) return urlPart
  if (!siteStore.currentSite) return urlPart
  try {
    const adapter = createAdapter(siteStore.currentSite)
    const results = await adapter.getPlayUrl(playFlag, urlPart)
    if (results.length) return results[0].url
  }
  catch (e) {
    console.warn(`[detail-cache] resolvePlayUrl 失败(flag=${playFlag} url=${urlPart.slice(0, 80)}): ${(e as Error).message}`)
  }
  return urlPart
}

async function onCacheEpisode(ep: { index: number; name: string; url: string }) {
  if (!detail.value) return
  if (!cache.isSupported()) {
    uni.showToast({ title: '仅 APP 端支持', icon: 'none' })
    return
  }
  const flag = detail.value.playFlags[activeFlagIndex.value] || ''
  const finalPlayUrl = await resolvePlayUrl(flag, ep.url)
  const result = await cache.download({
    siteId: siteStore.currentSiteId || '',
    videoId: detail.value.id,
    videoName: detail.value.name || '',
    epIndex: ep.index,
    epName: ep.name || `第${ep.index + 1}集`,
    epKey: deriveEpisodeKey({ epIndex: ep.index, playFlag: flag }),
    playFlag: flag,
    playUrl: finalPlayUrl,
    pic: detail.value.pic,
  })
  if (result.ok) {
    uni.showToast({ title: '已加入下载', icon: 'none' })
  }
  else if (result.reason !== CANCELLED_REASON) {
    // 用户主动取消/流量保护暂停不 toast——那边已给过反馈
    uni.showToast({ title: result.reason, icon: 'none' })
  }
}

async function onDownloadSelected() {
  if (!detail.value) return
  const selected = episodes.value.filter(e => selectedEps.value.has(e.index))
  if (!selected.length) return

  // 重复发起检查
  if (cache.isBatchRunning(siteStore.currentSiteId || '', detail.value.id)) {
    uni.showToast({ title: '该剧正在批量下载', icon: 'none' })
    return
  }
  // scope A 一次确认
  if (!await cache.ensureWifiConfirmed()) return
  // 数量软阈值提示
  if (selected.length > 20) {
    const { confirm } = await uni.showModal({
      title: '批量下载',
      content: `已选 ${selected.length} 集,预计占用较多存储空间,确认下载?`,
      confirmText: '继续',
      cancelText: '取消',
    })
    if (!confirm) return
  }

  const flag = detail.value.playFlags[activeFlagIndex.value] || ''

  // 并发解析所有选中集的真实 m3u8 流 URL。
  // ep.url 是详情页 html 链接,必须先调 adapter.getPlayUrl 解析为 m3u8 流,
  // 否则 detectCacheType 命中 text/html → 走 downloadHtml 路径(下载下来的是 html 页面,不能播)。
  uni.showLoading({ title: '解析链接...' })
  const resolved = await Promise.all(selected.map(async (ep) => {
    const finalPlayUrl = await resolvePlayUrl(flag, ep.url)
    return { ep, finalPlayUrl }
  }))
  uni.hideLoading()

  const inputs = resolved.map(({ ep, finalPlayUrl }) => ({
    siteId: siteStore.currentSiteId || '',
    videoId: detail.value!.id,
    videoName: detail.value!.name || '',
    epIndex: ep.index,
    epName: ep.name || `第${ep.index + 1}集`,
    epKey: deriveEpisodeKey({ epIndex: ep.index, playFlag: flag }),
    playFlag: flag,
    playUrl: finalPlayUrl,
    pic: detail.value!.pic,
  }))

  exitBatch()   // 退出多选模式,下载后台跑(useVideoCache 单例不随页面销毁)

  const results = await cache.batchDownload(inputs, {
    concurrency: 3,
    skipWifiCheck: true,
    showKey: `${siteStore.currentSiteId || ''}::${detail.value.id}`,
  })
  const ok = results.filter(r => r.ok).length
  const fail = results.length - ok

  // 用户中途取消(ShowCard「取消下载」)/ 流量保护暂停:那边已经给过反馈,这里静默,
  // 否则会弹出 queue 内部的英文 'cancelled' 或误导性的"失败 N 集"。
  if (results.some(r => r.reason === CANCELLED_REASON)) return

  // 全部失败时(典型场景: 无网络、源全部不可达),用首个 reason 当主提示,
  // 避免"已下载 0 集,失败 N 集"这种数字式提示让用户摸不着头脑。
  if (ok === 0 && results[0]?.reason) {
    uni.showToast({ title: results[0].reason, icon: 'none' })
  }
  else {
    uni.showToast({
      title: fail ? `已下载 ${ok} 集,失败 ${fail} 集` : `已加入下载 ${ok} 集`,
      icon: 'none',
    })
  }
}
</script>

<template>
  <view class="detail-page">
    <!-- Nav -->
    <view class="nav" :style="{ paddingTop: statusBarHeight + 'px' }">
      <view class="nav-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="20px" color="var(--zy-text)" />
      </view>
      <view class="nav-actions">
        <view class="nav-btn" :class="{ 'is-fav': isFav }" @tap="toggleFavorite">
          <wd-icon
            :name="isFav ? 'star-filled' : 'star'"
            size="20px"
            :color="isFav ? '#ffffff' : 'var(--zy-text)'"
          />
        </view>
      </view>
    </view>

    <template v-if="loading">
      <!-- Skeleton Hero -->
      <view class="hero">
        <view class="hero-body">
          <view class="skel skel-poster" />
          <view class="hero-meta">
            <view class="skel skel-title" />
            <view class="skel-pills">
              <view class="skel skel-pill" />
              <view class="skel skel-pill" />
              <view class="skel skel-pill" />
            </view>
          </view>
        </view>
      </view>
      <!-- Skeleton CTA -->
      <view class="cta-bar">
        <view class="skel skel-cta" />
      </view>
      <!-- Skeleton Content -->
      <view class="content">
        <view class="skel-lines">
          <view class="skel skel-line" />
          <view class="skel skel-line w80" />
          <view class="skel skel-line w60" />
        </view>
        <view class="skel-lines" style="margin-top: 28rpx;">
          <view class="skel skel-line w30" />
          <view class="skel skel-line w25" />
        </view>
        <view class="eps" style="margin-top: 28rpx;">
          <view class="eps-header">
            <view class="skel skel-line w20" />
          </view>
          <view class="eps-grid">
            <view class="skel skel-ep" v-for="i in 12" :key="i" />
          </view>
        </view>
      </view>
    </template>

    <template v-else-if="detail">
      <!-- Hero -->
      <view class="hero">
        <view class="hero-body">
          <image class="poster" :src="proxyResourceUrl(detail.pic || '')" mode="aspectFill" />
          <view class="hero-meta">
            <text class="title">{{ detail.name }}</text>
            <view class="score-row" v-if="scoreText || tmdbScoreText">
              <template v-if="scoreText">
              <text class="score-star">★</text>
              <text class="score-text">{{ scoreText }}</text>
              </template>
              <text v-if="tmdbScoreText" class="tmdb-score">{{ tmdbScoreText }}</text>
            </view>
            <view class="meta-pills">
              <text class="pill" v-if="detail.type">{{ detail.type }}</text>
              <text class="pill" v-if="detail.year">{{ detail.year }}</text>
              <text class="pill" v-if="detail.area">{{ detail.area }}</text>
              <text class="pill dim" v-if="detail.last">{{ detail.last }}</text>
            </view>
          </view>
        </view>
      </view>

      <!-- Play CTA -->
      <view class="cta-bar" v-if="episodes.length">
        <view class="play-cta" @tap="playCta">
          <wd-icon name="play-circle-stroke" size="22px" />
          <text class="cta-text">{{ ctaLabel }}</text>
          <text class="cta-sub">共 {{ episodes.length }} 集</text>
        </view>
      </view>

      <!-- Content -->
      <view class="content">
        <!-- Description -->
        <view class="section" v-if="detail.desc">
          <text class="desc">{{ shortDesc }}</text>
          <text class="desc-toggle" v-if="detail.desc.length > 80" @tap="descExpanded = !descExpanded">
            {{ descExpanded ? '收起' : '展开' }}
          </text>
        </view>

        <!-- Credits -->
        <view class="credits" v-if="detail.director || detail.actor">
          <view class="credit-row" v-if="detail.director">
            <text class="credit-label">导演</text>
            <text class="credit-value">{{ detail.director }}</text>
          </view>
          <view class="credit-row" v-if="detail.actor">
            <text class="credit-label">演员</text>
            <view class="actor-chips">
              <text
                v-for="actor in actorList"
                :key="actor"
                class="actor-chip"
                @tap="searchActor(actor)"
              >{{ actor }}</text>
            </view>
          </view>
        </view>


        <!-- Flags -->
        <view class="flag-row" v-if="detail.playFlags.length > 1">
          <scroll-view scroll-x class="flag-scroll" :show-scrollbar="false">
            <view
              v-for="(flag, i) in detail.playFlags"
              :key="i"
              class="flag"
              :class="{ active: i === activeFlagIndex }"
              @tap="activeFlagIndex = i"
            >
              {{ flag }}
            </view>
          </scroll-view>
        </view>

        <!-- Episodes -->
        <view class="eps">
          <view class="eps-header">
            <text class="eps-title">选集</text>
            <view class="eps-header-right">
              <!-- #ifdef APP-PLUS -->
              <text v-if="!batchMode" class="eps-batch-btn" @tap="enterBatch">批量下载</text>
              <text v-else class="eps-count">已选 {{ selectedCount }} 集</text>
              <!-- #endif -->
            </view>
            <text v-if="!batchMode" class="eps-count">{{ episodes.length }} 集</text>
          </view>
          <scroll-view scroll-y class="eps-scroll" :scroll-into-view="scrollIntoEp" scroll-with-animation>
            <view class="eps-grid">
              <view
                v-for="ep in episodes"
                :key="ep.index"
                :id="`ep-${ep.index}`"
                class="ep"
                :class="{
                  history: !batchMode && ep.index === historyEpIndex,
                  selected: batchMode && selectedEps.has(ep.index),
                }"
                @tap="batchMode ? toggleEp(ep.index) : goPlay(ep.index)"
              >
                <text class="ep-name">{{ ep.name || `第${ep.index + 1}集` }}</text>
                <!-- 选中勾(仅批量模式) -->
                <view v-if="batchMode" class="ep-check" :class="{ checked: selectedEps.has(ep.index) }">
                  <wd-icon v-if="selectedEps.has(ep.index)" name="check" size="14px" color="#fff" />
                </view>
                <!-- 单集缓存图标(仅非批量模式) -->
                <!-- #ifdef APP-PLUS -->
                <view v-if="!batchMode" class="ep-cache" @tap.stop="onCacheEpisode(ep)">
                  <wd-icon :name="cacheIconFor(ep)" size="16px" :color="cacheColorFor(ep)" />
                </view>
                <!-- #endif -->
              </view>
            </view>
          </scroll-view>
        </view>

        <!-- 演员 / 短评 tab -->
        <view class="detail-tabs">
          <text
            v-for="t in detailTabItems"
            :key="t.key"
            class="detail-tab"
            :class="{ active: detailTab === t.key }"
            @tap="switchDetailTab(t.key)"
          >{{ t.label }}</text>
        </view>
        <!-- TMDB 演员照片（Key 未配置或未命中时不显示） -->
        <view v-show="detailTab === 'cast'" class="tmdb-cast">
          <text class="tmdb-cast-title">演员照片 · TMDB</text>
          <view v-if="tmdbState === 'loading'" class="tmdb-cast-empty">加载中…</view>
          <view v-else-if="tmdbState === 'error' && tmdbError" class="tmdb-cast-empty">{{ tmdbError }}</view>
          <view v-else-if="!tmdbCast.length" class="tmdb-cast-empty">暂无演员信息</view>
          <scroll-view v-else scroll-x class="tmdb-cast-scroll" :show-scrollbar="false">
            <view
              class="tmdb-cast-item"
              :class="{ active: selectedTmdbActor?.id === a.id }"
              v-for="a in tmdbCast"
              :key="a.id"
              @tap="openTmdbActor(a)"
            >
              <image v-if="a.photoUrl" class="tmdb-cast-photo" :src="a.photoUrl" mode="aspectFill" />
              <view v-else class="tmdb-cast-photo tmdb-cast-photo-empty">🎭</view>
              <text class="tmdb-cast-name">{{ a.name }}</text>
              <text v-if="a.character" class="tmdb-cast-char">{{ a.character }}</text>
            </view>
          </scroll-view>
        </view>

        <!-- TMDB 演员作品（点击演员卡片内联展开，不弹窗） -->
        <view v-if="selectedTmdbActor" v-show="detailTab === 'cast'" class="tmdb-works-panel">
          <view class="tmdb-works-panel-head">
            <text class="tmdb-works-panel-name">{{ selectedTmdbActor.name }} 的作品</text>
            <text class="tmdb-works-panel-close" @tap="selectedTmdbActor = null">收起</text>
          </view>
          <view v-if="!selectedTmdbActor.works" class="tmdb-works-empty">加载中…</view>
          <view v-else-if="!selectedTmdbActor.works.length" class="tmdb-works-empty">暂无作品</view>
          <scroll-view scroll-x class="tmdb-works-scroll" :show-scrollbar="false">
            <view
              v-for="w in selectedTmdbActor.works"
              :key="w.mediaType + '-' + w.id"
              class="tmdb-work-card"
              @tap="openWork(w)"
            >
              <view
                class="tmdb-work-poster"
                :class="{ 'tmdb-work-poster-empty': !w.posterUrl }"
                :style="w.posterUrl ? { backgroundImage: `url(${w.posterUrl})` } : {}"
              >
                <text v-if="!w.posterUrl" class="tmdb-work-poster-placeholder">🎬</text>
              </view>
              <text class="tmdb-work-title">{{ w.title }}</text>
              <view class="tmdb-work-meta">
                <text v-if="w.year" class="tmdb-work-year">{{ w.year }}</text>
                <text v-if="w.character" class="tmdb-work-char">{{ w.character }}</text>
              </view>
            </view>
          </scroll-view>
        </view>

        <!-- 豆瓣短评（CMS 未带 doubanId 时整块隐藏） -->
        <view v-show="detailTab === 'douban'" class="douban-comments">
          <text class="tmdb-cast-title">豆瓣短评</text>
          <view v-if="!doubanCommentsId" class="douban-comments-empty">暂无短评</view>
          <block v-else>

          <view v-if="doubanCommentsLoading && !doubanComments.length" class="douban-comments-loading">加载中…</view>

          <view v-else-if="doubanCommentsError && !doubanComments.length" class="douban-comments-error">
            <text class="douban-comments-error-text">{{ doubanCommentsError }}</text>
            <view class="douban-load-btn" @tap="startDoubanComments">重试</view>
          </view>

          <block v-else>
            <view v-if="doubanCommentsTotal" class="douban-comments-total">
              {{ doubanCommentsTotal > doubanComments.length ? `共 ${doubanCommentsTotal} 条短评` : `已加载 ${doubanComments.length} 条短评` }}
            </view>
            <view class="douban-comments-list">
              <view v-for="c in doubanComments" :key="c.id || c.content" class="douban-comment">
                <image v-if="c.user.avatar" class="douban-comment-avatar" :src="proxyResourceUrl(c.user.avatar)" mode="aspectFill" @error="markDoubanAvatarBroken(c)" />
                <view v-else class="douban-comment-avatar douban-comment-avatar-empty">豆</view>
                <view class="douban-comment-main">
                  <view class="douban-comment-head">
                    <text class="douban-comment-name">{{ c.user.name || '豆瓣用户' }}</text>
                    <text v-if="c.rating" class="douban-comment-stars">
                      <text class="douban-comment-stars-on">{{ '★'.repeat(c.rating) }}</text><text class="douban-comment-stars-off">{{ '★'.repeat(5 - c.rating) }}</text>
                    </text>
                    <text v-if="c.ipLocation" class="douban-comment-ip">{{ c.ipLocation }}</text>
                  </view>
                  <text class="douban-comment-content">{{ c.content }}</text>
                  <view class="douban-comment-foot">
                    <text v-if="c.createTime" class="douban-comment-time">{{ c.createTime }}</text>
                    <text v-if="c.votes" class="douban-comment-votes">👍 {{ c.votes }}</text>
                  </view>
                </view>
              </view>
            </view>
            <view v-if="doubanCommentsDone && !doubanComments.length" class="douban-comments-empty">暂无短评</view>

            <view v-if="doubanCommentsError" class="douban-comments-error">
              <text class="douban-comments-error-text">{{ doubanCommentsError }}</text>
            </view>
            <view v-if="!doubanCommentsDone" class="douban-comments-more">
              <view class="douban-load-btn" :class="{ disabled: doubanCommentsLoading }" @tap="loadDoubanComments">
                {{ doubanCommentsLoading ? '加载中…' : '加载更多' }}
              </view>
            </view>
          </block>
          </block>
        </view>

      </view>
    </template>

    <!-- 批量下载操作栏 -->
    <!-- #ifdef APP-PLUS -->
    <view v-if="batchMode" class="batch-bar">
      <view class="batch-bar-btn" @tap="toggleSelectAll">全选</view>
      <view class="batch-bar-spacer" />
      <view
        class="batch-bar-primary"
        :class="{ disabled: !selectedCount }"
        @tap="onDownloadSelected"
      >
        下载已选 {{ selectedCount }} 集
      </view>
      <view class="batch-bar-btn" @tap="exitBatch">取消</view>
    </view>
    <!-- #endif -->
  </view>
</template>

<style lang="scss" scoped>
.detail-page {
  min-height: 100vh;
  background: var(--zy-bg);
  padding-bottom: env(safe-area-inset-bottom);
}

/* Nav */
.nav {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 24rpx 16rpx;
}

.nav-actions {
  display: flex;
  gap: 12rpx;
}

.nav-btn {
  width: 68rpx;
  height: 68rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 50%;
  box-shadow: 0 2rpx 12rpx rgba(0, 0, 0, 0.08);
  transition: all 0.2s;

  &:active {
    transform: scale(0.92);
    background: var(--zy-bg);
  }

  &.is-fav {
    background: linear-gradient(135deg, var(--zy-accent) 0%, var(--zy-accent-dark) 100%);
    border-color: transparent;
    box-shadow: 0 2rpx 12rpx rgba(var(--zy-accent-rgb), 0.4);

    /* 收藏点亮瞬间星星弹跳（收藏图标全局统一） */
    :deep(.wd-icon) {
      animation: fav-pop 0.35s cubic-bezier(0.34, 1.56, 0.64, 1);
    }
  }
}

@keyframes fav-pop {
  0% { transform: scale(0.4); }
  60% { transform: scale(1.25); }
  100% { transform: scale(1); }
}

/* Hero */
.hero {
  position: relative;
  overflow: hidden;
  background: var(--zy-bg);
}

.hero-body {
  display: flex;
  gap: 32rpx;
  padding: 32rpx 36rpx 36rpx;
  align-items: flex-end;
}

.poster {
  width: 200rpx;
  height: 280rpx;
  border-radius: 16rpx;
  flex-shrink: 0;
  position: relative;
  z-index: 2;
  box-shadow: 0 4rpx 16rpx rgba(0, 0, 0, 0.12);
}

.poster-glow {
  position: absolute;
  bottom: 30rpx;
  left: 56rpx;
  width: 160rpx;
  height: 200rpx;
  background: rgba(var(--zy-accent-rgb), 0.08);
  filter: blur(40rpx);
  border-radius: 50%;
  z-index: 1;
}

.hero-meta {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  gap: 16rpx;
  padding-bottom: 8rpx;
}

.title {
  font-size: 40rpx;
  font-weight: 800;
  color: var(--zy-text);
  line-height: 1.25;
  letter-spacing: -0.5rpx;
}

.score-row {
  display: flex;
  align-items: center;
  gap: 8rpx;
}

.score-star {
  font-size: 28rpx;
  line-height: 1;
  color: #f7a93b;
}

.score-text {
  font-size: 30rpx;
  font-weight: 700;
  line-height: 1;
  color: #f7a93b;
}

.meta-pills {
  display: flex;
  gap: 10rpx;
  flex-wrap: wrap;
}

.pill {
  padding: 6rpx 18rpx;
  font-size: 20rpx;
  font-weight: 500;
  color: var(--zy-accent);
  background: rgba(var(--zy-accent-rgb), 0.08);
  border-radius: 8rpx;
  border: 1rpx solid rgba(var(--zy-accent-rgb), 0.12);
  letter-spacing: 0.5rpx;

  &.dim {
    color: var(--zy-text-secondary);
    background: rgba(0, 0, 0, 0.03);
    border-color: var(--zy-border);
  }
}

/* CTA */
.cta-bar {
  padding: 0 36rpx;
  position: relative;
  z-index: 5;
}

.play-cta {
  display: flex;
  align-items: center;
  gap: 12rpx;
  padding: 24rpx 36rpx;
  background: linear-gradient(135deg, var(--zy-accent) 0%, var(--zy-accent-dark) 100%);
  border-radius: 16rpx;
  box-shadow: 0 8rpx 32rpx rgba(var(--zy-accent-rgb), 0.2);
  transition: transform 0.15s, box-shadow 0.15s;

  &:active {
    transform: scale(0.98);
    box-shadow: 0 4rpx 16rpx rgba(var(--zy-accent-rgb), 0.15);
  }
}

.cta-text {
  font-size: 30rpx;
  font-weight: 700;
  color: var(--zy-bg);
}

.cta-sub {
  font-size: 22rpx;
  color: var(--zy-bg);
  opacity: 0.7;
  margin-left: auto;
}

/* Content */
.content {
  padding: 32rpx 36rpx 48rpx;
}

/* Description */
.section {
  margin-bottom: 28rpx;
}

.desc {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  line-height: 1.8;
  word-break: break-all;
}

.desc-toggle {
  display: inline;
  font-size: 24rpx;
  color: var(--zy-accent);
  margin-left: 8rpx;
}

/* Credits */
.credits {
  display: flex;
  flex-direction: column;
  gap: 14rpx;
  margin-bottom: 28rpx;
  padding: 24rpx;
  background: var(--zy-bg-card);
  border-radius: 14rpx;
  border: 1rpx solid var(--zy-border);
}

.credit-row {
  display: flex;
  gap: 20rpx;
}

.credit-label {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  flex-shrink: 0;
  width: 72rpx;
}

.credit-value {
  font-size: 24rpx;
  color: var(--zy-text);
  flex: 1;
  line-height: 1.5;
}

.actor-chips {
  flex: 1;
  display: flex;
  flex-wrap: wrap;
  gap: 12rpx;
}

.actor-chip {
  font-size: 24rpx;
  color: var(--zy-accent);
  background: color-mix(in srgb, var(--zy-accent) 10%, transparent);
  border: 1rpx solid color-mix(in srgb, var(--zy-accent) 25%, transparent);
  border-radius: 999rpx;
  padding: 8rpx 22rpx;
  line-height: 1.4;
}

/* Flags */
.flag-row {
  margin-bottom: 28rpx;
}

.flag-scroll {
  white-space: nowrap;
}

.flag {
  display: inline-block;
  padding: 12rpx 32rpx;
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  background: var(--zy-bg-card);
  border-radius: 32rpx;
  margin-right: 14rpx;
  border: 1rpx solid var(--zy-border);
  transition: all 0.2s;

  &.active {
    color: var(--zy-bg);
    background: linear-gradient(135deg, var(--zy-accent), var(--zy-accent-dark));
    border-color: transparent;
    font-weight: 600;
    box-shadow: 0 4rpx 16rpx rgba(var(--zy-accent-rgb), 0.2);
  }
}

/* Episodes */
.eps {
  margin-top: 8rpx;
}

.eps-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 20rpx;
}

.eps-title {
  font-size: 30rpx;
  font-weight: 700;
  color: var(--zy-text);
}

.eps-count {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}

.eps-scroll {
  max-height: 500rpx;
}

.eps-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160rpx, 1fr));
  gap: 14rpx;
}

.ep {
  position: relative;
  padding: 20rpx 0;
  text-align: center;
  background: var(--zy-bg-card);
  border-radius: 12rpx;
  border: 1rpx solid var(--zy-border);
  transition: all 0.15s;

  &:active {
    background: rgba(var(--zy-accent-rgb), 0.12);
    border-color: rgba(var(--zy-accent-rgb), 0.2);
    transform: scale(0.96);
  }

  &.history {
    border-left: 4rpx solid var(--zy-accent);
    background: rgba(var(--zy-accent-rgb), 0.06);

    .ep-name {
      color: var(--zy-accent);
    }
  }
}

.ep-name {
  font-size: 24rpx;
  color: var(--zy-text);
  line-height: 1.3;
}

/* Cache badge (absolute, top-right) */
.ep-cache {
  position: absolute;
  top: 4rpx;
  right: 4rpx;
  width: 36rpx;
  height: 36rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 8rpx;

  &:active {
    background: rgba(var(--zy-accent-rgb), 0.12);
  }
}

.eps-header-right {
  margin-left: auto;
  display: flex;
  align-items: center;
}
.eps-batch-btn {
  font-size: 24rpx;
  color: var(--zy-accent);
  padding: 6rpx 16rpx;
  border: 1rpx solid color-mix(in srgb, var(--zy-accent) 40%, transparent);
  border-radius: 24rpx;
}

/* ep 选中态 */
.ep.selected {
  border-color: var(--zy-accent);
  background: color-mix(in srgb, var(--zy-accent) 12%, transparent);
}
.ep-check {
  position: absolute;
  top: 4rpx;
  right: 4rpx;
  width: 32rpx;
  height: 32rpx;
  border-radius: 50%;
  border: 2rpx solid var(--zy-border);
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-bg);
}
.ep-check.checked {
  background: var(--zy-accent);
  border-color: var(--zy-accent);
}

/* 批量操作栏 */
.batch-bar {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 16rpx 32rpx calc(env(safe-area-inset-bottom) + 16rpx);
  background: var(--zy-bg-card);
  border-top: 1rpx solid var(--zy-border);
  display: flex;
  align-items: center;
  gap: 16rpx;
  z-index: 50;
}
.batch-bar-btn {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  padding: 12rpx 8rpx;
}
.batch-bar-spacer {
  flex: 1;
}
.batch-bar-primary {
  flex-shrink: 0;
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-bg);
  background: linear-gradient(135deg, var(--zy-accent) 0%, var(--zy-accent-dark) 100%);
  padding: 18rpx 36rpx;
  border-radius: 999rpx;
}
.batch-bar-primary.disabled {
  opacity: 0.4;
}

/* Skeleton */
.skel {
  background: var(--zy-border);
  border-radius: 8rpx;
  animation: skel-pulse 1.5s ease-in-out infinite;
}

@keyframes skel-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}

.skel-poster {
  width: 200rpx;
  height: 280rpx;
  border-radius: 16rpx;
  flex-shrink: 0;
}

.skel-title {
  height: 44rpx;
  width: 60%;
}

.skel-pills {
  display: flex;
  gap: 10rpx;
}

.skel-pill {
  width: 80rpx;
  height: 32rpx;
  border-radius: 8rpx;
}

.skel-cta {
  height: 84rpx;
  border-radius: 16rpx;
}

.skel-lines {
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}

.skel-line {
  height: 28rpx;
  width: 100%;

  &.w80 { width: 80%; }
  &.w60 { width: 60%; }
  &.w40 { width: 40%; }
  &.w30 { width: 30%; }
  &.w25 { width: 25%; }
  &.w20 { width: 20%; }
}

.skel-ep {
  height: 64rpx;
  border-radius: 12rpx;
}
/* ---- TMDB 详情增强 ---- */
.tmdb-score {
  font-size: 26rpx;
  font-weight: 700;
  color: var(--zy-accent);
  margin-left: 12rpx;
}
.detail-tabs {
  display: flex;
  gap: 16rpx;
  margin-top: 28rpx;
  margin-bottom: 16rpx;
  border-bottom: 1px solid var(--zy-border);
  padding-bottom: 8rpx;
}
.detail-tab {
  font-size: 28rpx;
  color: var(--zy-text-dim);
  padding: 4rpx 16rpx;
}
.detail-tab.active {
  color: var(--zy-accent);
  font-weight: 600;
}
.tmdb-cast {
  margin-top: 0;
}
.tmdb-cast-empty {
  padding: 32rpx 0;
  text-align: center;
  font-size: 26rpx;
  color: var(--zy-text-dim);
}
.tmdb-cast-title {
  display: block;
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-text);
  margin-bottom: 16rpx;
}
.tmdb-error {
  margin-top: 16rpx;
}
.tmdb-error-text {
  font-size: 24rpx;
  color: #999;
}
.tmdb-cast-scroll {
  white-space: nowrap;
}
.tmdb-cast-item {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  width: 136rpx;
  margin-right: 20rpx;
  vertical-align: top;
}
.tmdb-cast-photo {
  width: 136rpx;
  height: 184rpx;
  border-radius: 12rpx;
  background: var(--zy-bg-card);
}
.tmdb-cast-photo-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 56rpx;
}
.tmdb-cast-name {
  margin-top: 10rpx;
  font-size: 24rpx;
  color: var(--zy-text);
  max-width: 136rpx;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tmdb-cast-char {
  margin-top: 2rpx;
  font-size: 20rpx;
  color: var(--zy-text-dim);
  max-width: 136rpx;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* TMDB 演员作品（内联展开） */
.tmdb-cast-item.active .tmdb-cast-photo {
  box-shadow: 0 0 0 3rpx var(--zy-accent);
}
.tmdb-works-panel {
  margin-top: 20rpx;
  padding: 20rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 16rpx;
}
.tmdb-works-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12rpx;
}
.tmdb-works-panel-name {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-text);
}
.tmdb-works-panel-close {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  padding: 4rpx 12rpx;
}
.tmdb-works-empty {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  padding: 16rpx 0;
  text-align: center;
}
.tmdb-works-scroll {
  white-space: nowrap;
}
.tmdb-work-card {
  display: inline-flex;
  flex-direction: column;
  width: 190rpx;
  margin-right: 16rpx;
  vertical-align: top;
}
.tmdb-work-card:last-child {
  margin-right: 0;
}
.tmdb-work-poster {
  width: 190rpx;
  height: 285rpx;
  border-radius: 12rpx;
  background: var(--zy-bg) center/cover no-repeat;
  border: 1rpx solid var(--zy-border);
  overflow: hidden;
}
.tmdb-work-poster-empty {
  display: flex;
  align-items: center;
  justify-content: center;
}
.tmdb-work-poster-placeholder {
  font-size: 56rpx;
}
.tmdb-work-title {
  margin-top: 10rpx;
  font-size: 25rpx;
  line-height: 1.35;
  color: var(--zy-text);
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}
.tmdb-work-meta {
  margin-top: 4rpx;
  display: flex;
  align-items: center;
  gap: 8rpx;
  min-width: 0;
}
.tmdb-work-year {
  font-size: 21rpx;
  color: var(--zy-text-dim);
  flex-shrink: 0;
}
.tmdb-work-char {
  font-size: 21rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  min-width: 0;
}
/* 豆瓣短评 */
.douban-comments {
  margin-top: 0;
}
.douban-comments-loading,
.douban-comments-more {
  display: flex;
  justify-content: center;
  padding: 12rpx 0;
}
.douban-load-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 10rpx 36rpx;
  border-radius: 999rpx;
  font-size: 26rpx;
  color: var(--zy-accent, #3a7afe);
  background: color-mix(in srgb, var(--zy-accent, #3a7afe) 12%, transparent);
}
.douban-load-btn.disabled {
  opacity: 0.5;
}
.douban-comments-total {
  font-size: 24rpx;
  color: #999;
  margin-bottom: 16rpx;
}
.douban-comments-list {
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}
.douban-comment {
  display: flex;
  gap: 14rpx;
  background: var(--zy-bg-card);
  border-radius: 16rpx;
  padding: 20rpx;
}
.douban-comment-avatar {
  width: 64rpx;
  height: 64rpx;
  border-radius: 50%;
  flex-shrink: 0;
  background: #eee;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 24rpx;
  color: #888;
  overflow: hidden;
}
.douban-comment-main {
  flex: 1;
  min-width: 0;
}
.douban-comment-head {
  display: flex;
  align-items: center;
  gap: 12rpx;
  flex-wrap: wrap;
}
.douban-comment-name {
  font-size: 26rpx;
  font-weight: 600;
  color: var(--zy-text);
}
.douban-comment-stars {
  font-size: 24rpx;
  line-height: 1;
}
.douban-comment-stars-on {
  color: #f99b01;
}
.douban-comment-stars-off {
  color: #e0e0e0;
}
.douban-comment-ip {
  font-size: 22rpx;
  color: #999;
}
.douban-comment-content {
  display: block;
  margin: 10rpx 0 12rpx;
  font-size: 26rpx;
  line-height: 1.6;
  color: var(--zy-text);
  word-break: break-word;
  white-space: pre-wrap;
}
.douban-comment-foot {
  display: flex;
  align-items: center;
  gap: 20rpx;
  font-size: 22rpx;
  color: #999;
}
.douban-comments-error {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 16rpx;
  padding: 10rpx 0;
}
.douban-comments-error-text {
  font-size: 24rpx;
  color: #c66;
}
.douban-comments-empty {
  padding: 20rpx 0;
  text-align: center;
  font-size: 24rpx;
  color: #999;
}

</style>
