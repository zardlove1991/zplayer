<script setup lang="ts">
import { ref, computed, onMounted, watch, nextTick, onBeforeUnmount } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NEmpty, NBreadcrumb, NBreadcrumbItem, NIcon, NSkeleton } from 'naive-ui'
import { Home, ArrowBackOutline, FilmOutline, PersonOutline, ThumbsUpOutline } from '@vicons/ionicons5'
import { useFilm, splitCreditNames, useSettingStore, useTmdbEnrich, matchLocalVideoByTitle, doubanGetComments, pickPreferredFlagIndex, formatRemarks } from '@zplayer/shared/video'
import { useSiteStore } from '@zplayer/shared/video'
import { useFavoriteStore } from '@zplayer/shared/video'
import { useHistoryStore } from '@zplayer/shared/video'
import type { CmsVideoDetail } from '@zplayer/shared/video'
import type { TmdbCastMember, TmdbCreditItem, DoubanComment } from '@zplayer/shared/video'
import { getAppPlatform } from '@zplayer/app-core/platform/context'
import { setPageNav, clearPageNav } from '@zplayer/app-core/composables/usePageNavTitle'

// 详情页（desktop 与 tv 共用，期 2 下沉）。端差异经 AppPlatformConfig 注入：
// - imageUrl：海报/头像 URL 端内解析（desktop proxyResourceUrl / tv resolveImageSrc）。
// - syncAfterMutation：收藏后的 WebDAV 同步（desktop；tv 缺省跳过）。
// - goPlayer：跳播放器。两端 Player 的 query 契约不同（desktop 吃 urls+flag，
//   TV 吃全线路 routes），desktop 注入转换函数；缺省按 TV 契约 push routes。
// - videoCache：视频缓存 UI 组件对（desktop 专属能力，TV 无本地下载）。
// 焦点用 data-tv-focus 属性标记（desktop 无副作用），.tv-focused 与 :hover 并列。

defineOptions({ name: 'Detail' })

const route = useRoute()
const router = useRouter()
const { getVideoDetail, search } = useFilm()
const siteStore = useSiteStore()
const favoriteStore = useFavoriteStore()
const historyStore = useHistoryStore()

const loading = ref(true)
const detail = ref<CmsVideoDetail | null>(null)
const error = ref('')
const activeFlagIndex = ref(0)
const descExpanded = ref(false)

// 加载会话号：详情切换/卸载后丢弃过期响应，避免旧数据覆盖新详情
let detailSession = 0

const videoCache = getAppPlatform().videoCache

const videoId = computed(() => route.params.id as string)

// 头部备注归一（批次 A3）：跨源「全34集 / 34集全 / 第34集已完结」统一口径。
// 非集数备注（HD国语 / 年份 / 评分）原样显示。
const detailRemarks = computed(() => formatRemarks(detail.value?.last))

// 当前线路的集数
const episodes = computed(() => {
  if (!detail.value) return []
  const urls = detail.value.playUrls[activeFlagIndex.value] || []
  return urls.map((raw, i) => {
    const parts = raw.split('$')
    return { index: i, name: parts.length > 1 ? parts[0] : `第${i + 1}集`, url: parts.length > 1 ? parts[1] : raw }
  })
})

// 显式 ?ep= query(收藏页跳转时附带),优先 history 中的 episodeIndex；?flag= 优先定位线路
const pendingEpParam = ref<number | null>(null)
const pendingFlag = ref('')
function readQueryEp(): number | null {
  const raw = route.query.ep
  if (raw === undefined || raw === null || raw === '') return null
  const arr = Array.isArray(raw) ? raw[0] : raw
  const n = Number(arr)
  return Number.isInteger(n) && n >= 0 ? n : null
}
function readQueryFlag(): string {
  const raw = route.query.flag
  if (raw === undefined || raw === null || raw === '') return ''
  const value = Array.isArray(raw) ? raw[0] : raw
  return typeof value === 'string' ? value : ''
}
function autoScrollTarget(): number | null {
  const len = episodes.value.length
  if (!len) return null
  if (pendingEpParam.value !== null && pendingEpParam.value < len) return pendingEpParam.value
  if (historyEpIndex.value >= 0 && historyEpIndex.value < len) return historyEpIndex.value
  return null
}
// 只滚选集网格内部(.eps-grid 自带 max-height+overflow-y:auto);
// 不能用 scrollIntoView——它会把所有可滚祖先(含外层 .content-area)一起滚,
// 整页被顶上去,头部海报/标题被推出视口。元素可能异步渲染,最多重试 8 次 × 80ms 兜底
function scrollToEp(targetIndex: number, attempt = 0) {
  // 区间过滤（设计稿 Episode Ranges）：目标不在当前区间时先切过去，重试循环等重渲染
  if (episodeRanges.value.length) {
    const idx = episodeRanges.value.findIndex(r => targetIndex >= r.start && targetIndex <= r.end)
    if (idx >= 0 && idx !== activeRangeIndex.value) activeRangeIndex.value = idx
  }
  const el = document.getElementById(`ep-${targetIndex}`)
  const grid = el?.closest('.eps-grid')
  if (el && grid instanceof HTMLElement) {
    const gridRect = grid.getBoundingClientRect()
    const elRect = el.getBoundingClientRect()
    const top = grid.scrollTop + elRect.top - gridRect.top - (grid.clientHeight - elRect.height) / 2
    grid.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
    return
  }
  if (attempt < 8) setTimeout(() => scrollToEp(targetIndex, attempt + 1), 80)
}

// 历史进度集数
const historyEpIndex = computed(() => {
  if (!detail.value) return -1
  const flag = detail.value.playFlags[activeFlagIndex.value]
  const hist = historyStore.history.find(h => h.id === detail.value!.id && h.siteId === siteStore.currentSiteId && h.playFlag === flag)
  return hist?.episodeIndex ?? -1
})

// 「已看」角标（desktop 注入；TV 缺省不显示）。看过 = 该集有 ≥30s 或 ≥80% 完成度的进度记录
const showWatchedBadge = Boolean(getAppPlatform().watchedEpisodeBadge)

// 设计稿 Episode Ranges：集数超过 50 时按 50 一段出区间 chips，网格只渲染当前区间
const EP_RANGE_SIZE = 50
const episodeRanges = computed(() => {
  const len = episodes.value.length
  if (len <= EP_RANGE_SIZE) return [] as Array<{ start: number, end: number }>
  const ranges: Array<{ start: number, end: number }> = []
  for (let i = 0; i < len; i += EP_RANGE_SIZE) {
    ranges.push({ start: i, end: Math.min(i + EP_RANGE_SIZE, len) - 1 })
  }
  return ranges
})
const activeRangeIndex = ref(0)
// 换片/换线路后旧区间可能越界，钳回第一段
watch(() => episodeRanges.value.length, (n) => {
  if (activeRangeIndex.value >= n) activeRangeIndex.value = 0
})
// 超长剧（如千集动漫）区间太多：>8 段时 chips 平铺会挤爆头部，降级为紧凑步进器
const RANGE_CHIPS_MAX = 8
const useRangeStepper = computed(() => episodeRanges.value.length > RANGE_CHIPS_MAX)
const currentRangeLabel = computed(() => {
  const r = episodeRanges.value[activeRangeIndex.value]
  return r ? `${r.start + 1}–${r.end + 1}` : ''
})
const displayedEpisodes = computed(() => {
  const r = episodeRanges.value[activeRangeIndex.value]
  return r ? episodes.value.slice(r.start, r.end + 1) : episodes.value
})

// 设计稿集卡片底部进度条：进行中的集显示 3px accent 进度（已看完/无记录不显示）
function epProgressPct(index: number): number | null {
  if (!detail.value) return null
  const flag = detail.value.playFlags[activeFlagIndex.value]
  const item = historyStore.history.find(
    h => h.id === detail.value!.id && h.siteId === siteStore.currentSiteId && h.playFlag === flag,
  )
  const rec = item?.episodeProgressMap?.[index]
  if (!rec?.duration || rec.duration <= 0) return null
  const pct = Math.round((rec.progress / rec.duration) * 100)
  return pct > 0 && pct < 100 ? pct : null
}
const watchedEpIndexes = computed(() => {
  if (!detail.value) return new Set<number>()
  const flag = detail.value.playFlags[activeFlagIndex.value]
  return historyStore.watchedEpisodeIndexes(detail.value.id, siteStore.currentSiteId, flag)
})

watch(() => episodes.value.length, (len) => {
  if (!len) return
  const target = autoScrollTarget()
  if (target !== null) scrollToEp(target)
}, { flush: 'post' })

// 路由参数变化（如演员作品跳转到另一部详情）时组件被复用，必须重新加载
watch(videoId, () => loadDetail())

const ctaLabel = computed(() => {
  if (historyEpIndex.value < 0 || historyEpIndex.value >= episodes.value.length) return '立即播放'
  const ep = episodes.value[historyEpIndex.value]
  return `继续播放 ${ep.name || `第${ep.index + 1}集`}`
})

// 收藏状态
const isFav = computed(() => detail.value ? favoriteStore.isFavorite(detail.value.id, siteStore.currentSiteId) : false)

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
/** 评分徽标（设计稿 Rating Badge）：大数值 + 小标签，从 scoreText 拆出纯数值与标签。 */
const scoreBadge = computed(() => {
  const m = scoreText.value.match(/^(豆瓣|评分)\s*(.+)$/)
  return m ? { value: m[2], label: m[1] === '豆瓣' ? '豆瓣评分' : '评分' } : null
})

/** Hero 背景：CMS 给的 s_ratio 小图升 l_ratio 大图档（首页 Hero 同款），完整呈现时保持清晰。 */
const heroBackdropUrl = computed(() => {
  const pic = detail.value?.pic
  if (!pic) return ''
  return pic.replace('/view/photo/s_ratio_poster/', '/view/photo/l_ratio_poster/')
})

const actorList = computed(() => splitCreditNames(detail.value?.actor || ''))

// ---- TMDB 详情增强（Key 留空时静默降级，不影响主流程） ----
const settingStore = useSettingStore()
const {
  cast: tmdbCast,
  vote: tmdbVote,
  state: tmdbState,
  errorMsg: tmdbError,
  refresh: tmdbRefresh,
  loadWorks,
} = useTmdbEnrich(() => detail.value)
const selectedTmdbActor = ref<TmdbCastMember | null>(null)
const selectedTmdbWorks = computed(() => selectedTmdbActor.value?.works)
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
  let hit: { id: string; name: string } | null = null
  try {
    const res = await search(w.title, 1)
    hit = matchLocalVideoByTitle(w.title, w.year, res?.list || [])
  }
  catch {
    hit = null
  }
  if (hit) {
    router.push({ path: `/detail/${encodeURIComponent(hit.id)}` })
  }
  else {
    searchActor(w.title)
  }
}

function searchActor(name: string) {
  router.push({ path: '/search', query: { q: name } })
}

function goBack() {
  if (window.history.length > 1) router.back()
  else router.push('/')
}

// 顶栏面包屑标题（desktop topBarNavigation 缝消费；TV 无顶栏，页面内导航条照旧）
watch(detail, (d) => { setPageNav({ title: d?.name || '' }) })
onBeforeUnmount(() => clearPageNav())

// 鼠标滚轮横向滚动 TMDB 演员列表（参考首页分类栏）
const tmdbCastScrollRef = ref<HTMLElement | null>(null)
let castWheelBound = false

function onCastWheel(e: WheelEvent) {
  if (e.ctrlKey || e.metaKey) return
  const el = tmdbCastScrollRef.value
  if (!el) return
  const maxLeft = el.scrollWidth - el.clientWidth
  if (maxLeft <= 0) return
  e.preventDefault()
  const delta = e.deltaY || e.deltaX
  if (!delta) return
  const nextLeft = Math.min(Math.max(el.scrollLeft + delta, 0), maxLeft)
  if (nextLeft !== el.scrollLeft) el.scrollLeft = nextLeft
}

function bindCastWheel() {
  const el = tmdbCastScrollRef.value
  if (!el || castWheelBound) return
  el.addEventListener('wheel', onCastWheel, { passive: false })
  castWheelBound = true
}

function unbindCastWheel() {
  const el = tmdbCastScrollRef.value
  if (el && castWheelBound) {
    el.removeEventListener('wheel', onCastWheel)
    castWheelBound = false
  }
}

// 跨源聚合搜索时 VideoCard 会带 ?site=<sourceId>,详情页据此切到正确的 source
// 否则会用 siteStore.currentSite(侧栏选中的那个源)去查 source B 的 id,拉错视频
function resolveSourceFromQuery() {
  const raw = route.query.site
  if (raw === undefined || raw === null || raw === '') return
  const id = Array.isArray(raw) ? raw[0] : raw
  if (typeof id !== 'string' || !id) return
  if (id === siteStore.currentSiteId) return
  // 仅在源确实存在(导入/添加过的)时切换,避免外部构造的 siteId 把全局 currentSite 写脏
  if (siteStore.sites.some(s => s.id === id)) siteStore.setCurrentSite(id)
}
async function loadDetail() {
  const session = ++detailSession
  // 优先 URL 上的 ?ep= / ?flag= 显式目标(收藏页跳转时会附带),否则回退 history
  pendingEpParam.value = readQueryEp()
  pendingFlag.value = readQueryFlag()
  resolveSourceFromQuery()
  loading.value = true
  error.value = ''
  // 重置上一次详情的残留状态，避免详情间切换闪现旧海报/旧线路选中态
  detail.value = null
  activeFlagIndex.value = 0
  descExpanded.value = false
  selectedTmdbActor.value = null
  try {
    const id = videoId.value
    if (!id || !siteStore.currentSite) { error.value = '缺少参数或源'; return }
    detail.value = await getVideoDetail(id)
    if (session !== detailSession) return
    if (detail.value) {
      // 默认线路：优先含 .m3u8 直链的线路（采集源第一条常是 share/<hex> 中转页，
      // 少一跳解析 = 少一类失败面）；历史记录的显式线路仍优先。
      activeFlagIndex.value = pickPreferredFlagIndex(detail.value.playUrls)
      // 自动定位到 ?flag= 显式线路，否则回退历史线路
      const hist = historyStore.history.find(h => h.id === detail.value!.id && h.siteId === siteStore.currentSiteId)
      const flag = pendingFlag.value || hist?.playFlag || ''
      const flagIdx = detail.value.playFlags.indexOf(flag)
      if (flagIdx !== -1) activeFlagIndex.value = flagIdx
      // 海报被动回写（自愈链被动臂）：详情页拿到的 pic 是源头实时值——已收藏条目的
      // 旧 pic 就地刷新 + desktop 顺手字节快照（poster 桥内含去重，重复调用无害）。
      if (detail.value.pic) {
        favoriteStore.updateFavoritePic(detail.value.id, siteStore.currentSiteId, detail.value.pic)
        historyStore.updateHistoryPic(detail.value.id, siteStore.currentSiteId, detail.value.pic)
        getAppPlatform().poster?.save(siteStore.currentSiteId, detail.value.id, detail.value.pic)
      }
    }
    tmdbRefresh()
  } catch (e: any) {
    if (session !== detailSession) return
    error.value = e.message || '加载失败'
  } finally {
    if (session === detailSession) {
      loading.value = false
      const target = autoScrollTarget()
      if (target !== null) scrollToEp(target)
    }
  }
}

// TMDB cast 渲染后绑定滚轮横向滚动（异步加载）
watch(tmdbCast, () => nextTick(bindCastWheel), { flush: 'post' })

watch(activeFlagIndex, () => {
  // 切线路后按新 flag 的 history 集重新定位;无历史的线路不滚动(留在原位)
  nextTick(() => {
    const target = autoScrollTarget()
    if (target !== null) scrollToEp(target)
  })
})

function goPlay(episodeIndex: number) {
  if (!detail.value) return
  const base = {
    id: detail.value.id,
    name: encodeURIComponent(detail.value.name),
    pic: encodeURIComponent(detail.value.pic || ''),
    index: String(episodeIndex),
    // 年份：供播放页换源面板的同名翻拍区分（scoreVideoMatch 年份一致 +15；
    // 此前 year 从未传到 Player，打分分支是死代码——批次 C 审查 R2）
    year: encodeURIComponent(detail.value.year || ''),
  }
  // 端注入跳播放器（desktop Player 只吃当前线路 urls+flag，由注入方做转换）
  const goPlayer = getAppPlatform().goPlayer
  if (goPlayer) {
    goPlayer({
      base,
      playFlags: detail.value.playFlags,
      playUrls: detail.value.playUrls,
      activeFlagIndex: activeFlagIndex.value,
    })
    return
  }
  // 缺省（TV Player 契约）：传全线路 routes，播放器内可切线路免返回
  const flag = detail.value.playFlags[activeFlagIndex.value] || ''
  const routes = detail.value.playFlags.map((routeFlag, index) => ({
    flag: routeFlag,
    urls: detail.value?.playUrls[index] || [],
  }))
  router.push({
    path: '/player',
    query: {
      ...base,
      flag: encodeURIComponent(flag),
      routes: encodeURIComponent(JSON.stringify(routes)),
    },
  })
}

function playCta() {
  if (historyEpIndex.value >= 0 && historyEpIndex.value < episodes.value.length) {
    goPlay(historyEpIndex.value)
  } else {
    goPlay(0)
  }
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
  getAppPlatform().syncAfterMutation?.()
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
  if (!id || doubanCommentsLoading.value || doubanCommentsDone.value) return
  const seq = ++doubanCommentsSeq
  doubanCommentsLoading.value = true
  doubanCommentsError.value = ''
  try {
    const res = await doubanGetComments(id, doubanCommentsNextStart.value, 20)
    if (seq !== doubanCommentsSeq) return // 已切换详情，丢弃过期响应
    if (!res) throw new Error('豆瓣短评接口返回异常')
    doubanComments.value = [...doubanComments.value, ...res.comments]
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

// ---- 短评滚动自动加载（desktop 注入 detailCommentsInfiniteScroll；TV 缺省保留「加载更多」按钮走焦点导航）----
const doubanInfiniteScroll = Boolean(getAppPlatform().detailCommentsInfiniteScroll)
const doubanSentinelRef = ref<HTMLElement | null>(null)
let doubanSentinelObserver: IntersectionObserver | null = null

/** 哨兵是否在视口附近（rootMargin 同款 240px，供加载完成后手动复查） */
function doubanSentinelInView(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect()
  return r.top < window.innerHeight + 240 && r.bottom > -240
}

/** 自动加载一页；若加载后哨兵仍在视口内（列表还没撑出滚动条）继续补页，直到撑出或没有更多 */
async function autoLoadDoubanComments() {
  await loadDoubanComments()
  const el = doubanSentinelRef.value
  if (!el || doubanCommentsDone.value || doubanCommentsError.value || doubanCommentsLoading.value) return
  if (doubanSentinelInView(el)) autoLoadDoubanComments()
}

watch(doubanSentinelRef, (el) => {
  doubanSentinelObserver?.disconnect()
  doubanSentinelObserver = null
  if (!el || !doubanInfiniteScroll) return
  doubanSentinelObserver = new IntersectionObserver((entries) => {
    if (entries.some(e => e.isIntersecting)) autoLoadDoubanComments()
  }, { rootMargin: '240px 0px' })
  doubanSentinelObserver.observe(el)
})
onBeforeUnmount(() => doubanSentinelObserver?.disconnect())
onMounted(() => {
  loadDetail()
  nextTick(bindCastWheel)
})
onBeforeUnmount(() => {
  // 会话号失效：在途的 loadDetail 响应到达后直接丢弃
  detailSession++
  unbindCastWheel()
})
</script>

<template>
  <div class="detail -no-drag">
    <!-- 详情骨架屏：与真实布局同构，避免加载转圈 -->
    <div v-if="loading" class="detail-skeleton" role="status" aria-label="正在加载详情">
      <div class="sk-breadcrumb">
        <n-skeleton animated :sharp="false" class="sk-crumb" />
        <n-skeleton animated :sharp="false" class="sk-crumb sk-crumb--long" />
      </div>

      <div class="sk-hero">
        <n-skeleton animated :sharp="false" class="sk-poster" />
        <div class="sk-hero-meta">
          <div class="sk-title-row">
            <n-skeleton animated :sharp="false" class="sk-title" />
            <n-skeleton animated :sharp="false" circle class="sk-fav" />
          </div>
          <div class="sk-pills">
            <n-skeleton v-for="i in 3" :key="i" animated :sharp="false" class="sk-pill" />
          </div>
        </div>
      </div>

      <n-skeleton animated :sharp="false" class="sk-cta" />

      <div class="sk-desc">
        <n-skeleton animated text :repeat="3" />
      </div>

      <div class="sk-credits">
        <n-skeleton animated text :repeat="2" />
      </div>

      <div class="sk-flags">
        <n-skeleton v-for="i in 3" :key="i" animated :sharp="false" class="sk-flag" />
      </div>

      <div class="sk-eps-head">
        <n-skeleton animated :sharp="false" class="sk-eps-title" />
        <n-skeleton animated :sharp="false" class="sk-eps-count" />
      </div>
      <div class="sk-eps">
        <n-skeleton v-for="i in 12" :key="i" animated :sharp="false" class="sk-ep" />
      </div>
    </div>

    <n-empty v-else-if="error || !detail" :description="error || '无数据'" class="mt-24" />

    <div v-else class="detail-content">
      <!-- 返回上一级 + 面包屑（desktop topBarNavigation 时上收顶栏，页面内不重复渲染） -->
      <div v-if="!getAppPlatform().topBarNavigation" class="detail-topbar">
        <button class="nav-back" data-tv-focus @click="goBack" title="返回上一级">
          <n-icon :component="ArrowBackOutline" size="20" />
        </button>
        <n-breadcrumb class="breadcrumb">
        <n-breadcrumb-item @click="router.push('/')">
          <n-icon :component="Home" /> 首页
        </n-breadcrumb-item>
        <n-breadcrumb-item>{{ detail.name }}</n-breadcrumb-item>
        </n-breadcrumb>
      </div>

      <!-- Hero（设计稿 Cinematic Hero 双层：暗化氛围底 + 左侧清晰海报卡 + 信息 + 操作行） -->
      <div class="hero">
        <div class="hero-backdrop" :style="heroBackdropUrl ? { backgroundImage: `url(${getAppPlatform().imageUrl(heroBackdropUrl)})` } : {}" aria-hidden="true"></div>
        <div class="hero-shade" aria-hidden="true"></div>
        <div v-if="scoreBadge" class="rating-badge">
          <span class="rating-value">{{ scoreBadge.value }}</span>
          <span class="rating-label">{{ scoreBadge.label }}</span>
        </div>
        <div class="hero-body">
          <div class="poster" :style="heroBackdropUrl ? { backgroundImage: `url(${getAppPlatform().imageUrl(heroBackdropUrl)})` } : {}" aria-hidden="true"></div>
          <div class="hero-meta">
            <div class="title-row">
              <h1 class="detail-title font-display">{{ detail.name }}</h1>
            </div>
            <div class="meta-row">
              <template v-if="scoreText"><span class="score-star">★</span><span class="meta-strong">{{ scoreText }}</span></template>
              <template v-if="tmdbScoreText"><span class="meta-dot"></span><span class="tmdb-score">{{ tmdbScoreText }}</span></template>
              <template v-if="detail.type"><span class="meta-dot"></span><span>{{ detail.type }}</span></template>
              <template v-if="detail.year"><span class="meta-dot"></span><span>{{ detail.year }}</span></template>
              <template v-if="detail.area"><span class="meta-dot"></span><span>{{ detail.area }}</span></template>
              <span v-if="detailRemarks" class="pill dim">{{ detailRemarks }}</span>
            </div>
            <div v-if="episodes.length" class="hero-actions">
              <button class="play-cta" data-tv-focus @click="playCta">
                <svg width="18" height="18" viewBox="0 0 20 20"><path d="M6 4l10 6-10 6V4z" fill="currentColor"/></svg>
                <span class="cta-text">{{ ctaLabel }}</span>
                <span class="cta-sub">共 {{ episodes.length }} 集</span>
              </button>
              <button class="fav-btn" :class="{ 'is-fav': isFav }" data-tv-focus @click="toggleFavorite" :title="isFav ? '取消收藏' : '收藏'">
                <span v-if="isFav">★</span>
                <span v-else>☆</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Content -->
      <div class="content">
        <!-- 简介 + 演职员（设计稿 Synopsis and Credits 单卡） -->
        <div v-if="detail.desc || detail.director || detail.actor" class="info-card">
          <div v-if="detail.desc" class="section">
            <p class="desc">{{ shortDesc }}</p>
            <button v-if="detail.desc.length > 80" class="desc-toggle" data-tv-focus @click="descExpanded = !descExpanded">
              {{ descExpanded ? '收起' : '展开' }}
            </button>
          </div>

          <div v-if="detail.director || detail.actor" class="credits">
          <div v-if="detail.director" class="credit-row">
            <span class="credit-label">导演</span>
            <span class="credit-value">{{ detail.director }}</span>
          </div>
          <div v-if="detail.actor" class="credit-row">
            <span class="credit-label">演员</span>
            <div class="actor-chips">
              <button
                v-for="actor in actorList"
                :key="actor"
                class="actor-chip"
                data-tv-focus
                @click="searchActor(actor)"
              >{{ actor }}</button>
            </div>
          </div>
        </div>
        </div>


        <!-- Flags (线路切换) -->
        <div v-if="detail.playFlags.length > 1" class="flag-row">
          <div class="flag-scroll">
            <button
              v-for="(flag, i) in detail.playFlags"
              :key="i"
              class="flag"
              :class="{ active: i === activeFlagIndex }"
              data-tv-focus
              @click="activeFlagIndex = i"
            >
              {{ flag }}
            </button>
          </div>
        </div>

        <!-- Episodes -->
        <div class="eps">
          <div class="eps-header">
            <span class="eps-title font-display">选集</span>
            <div class="eps-actions">
              <div v-if="episodeRanges.length && !useRangeStepper" class="eps-ranges">
                <button
                  v-for="(r, i) in episodeRanges"
                  :key="i"
                  class="eps-range"
                  :class="{ active: i === activeRangeIndex }"
                  data-tv-focus
                  @click="activeRangeIndex = i"
                >{{ r.start + 1 }}–{{ r.end + 1 }}</button>
              </div>
              <div v-else-if="useRangeStepper" class="eps-stepper">
                <button class="stepper-btn" :disabled="activeRangeIndex === 0" data-tv-focus aria-label="上一段" @click="activeRangeIndex--">
                  <svg width="12" height="12" viewBox="0 0 16 16"><path d="M10 3L5 8l5 5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/></svg>
                </button>
                <span class="stepper-label">{{ currentRangeLabel }}</span>
                <button class="stepper-btn" :disabled="activeRangeIndex === episodeRanges.length - 1" data-tv-focus aria-label="下一段" @click="activeRangeIndex++">
                  <svg width="12" height="12" viewBox="0 0 16 16"><path d="M6 3l5 5-5 5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/></svg>
                </button>
              </div>
              <span class="eps-count">{{ episodes.length }} 集</span>
              <component
                :is="videoCache.CacheAllButton"
                v-if="videoCache"
                :detail="detail"
                :active-flag-index="activeFlagIndex"
                :episodes="episodes"
              />
            </div>
          </div>
          <div class="eps-grid">
            <div
              v-for="ep in displayedEpisodes"
              :key="ep.index"
              :id="`ep-${ep.index}`"
              class="ep"
              :class="{ history: ep.index === historyEpIndex }"
              data-tv-focus
              @click="goPlay(ep.index)"
            >
              <span class="ep-num" :class="{ watched: showWatchedBadge && watchedEpIndexes.has(ep.index) }">{{ ep.index + 1 }}</span>
              <span class="ep-name">{{ ep.name }}</span>
              <svg
                v-if="showWatchedBadge && watchedEpIndexes.has(ep.index)"
                class="ep-check"
                width="12"
                height="12"
                viewBox="0 0 12 12"
                aria-label="已看"
              ><path d="M2 6.5L4.8 9 10 3.5" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <span v-if="epProgressPct(ep.index) != null" class="ep-progress" aria-hidden="true">
                <span class="ep-progress-value" :style="{ width: (epProgressPct(ep.index) ?? 0) + '%' }"></span>
              </span>
              <component
                :is="videoCache.EpisodeCacheButton"
                v-if="videoCache"
                :detail="detail"
                :active-flag-index="activeFlagIndex"
                :ep="ep"
              />
            </div>
          </div>
        </div>

        <!-- 演员 / 短评 tab -->
        <nav class="detail-tabs">
          <button
            v-for="t in detailTabItems"
            :key="t.key"
            class="detail-tab"
            :class="{ active: detailTab === t.key }"
            data-tv-focus
            @click="switchDetailTab(t.key)"
          >{{ t.label }}</button>
        </nav>
        <!-- TMDB 演员照片（Key 未配置或未命中时不显示） -->
        <div v-show="detailTab === 'cast'" class="tmdb-cast">
          <h3 class="tmdb-cast-title font-display">演员照片 · TMDB</h3>
          <div v-if="tmdbState === 'loading'" class="tmdb-cast-empty">加载中…</div>
          <div v-else-if="tmdbState === 'error' && tmdbError" class="tmdb-cast-empty">{{ tmdbError }}</div>
          <div v-else-if="!tmdbCast.length" class="tmdb-cast-empty">暂无演员信息</div>
          <div v-else ref="tmdbCastScrollRef" class="tmdb-cast-scroll">
            <button
              v-for="a in tmdbCast"
              :key="a.id"
              class="tmdb-cast-item"
              :class="{ active: selectedTmdbActor?.id === a.id }"
              data-tv-focus
              @click="openTmdbActor(a)"
            >
              <img v-if="a.photoUrl" class="tmdb-cast-photo" :src="a.photoUrl" alt="" />
              <span v-else class="tmdb-cast-photo tmdb-cast-photo-empty"><n-icon :component="PersonOutline" size="22" /></span>
              <span class="tmdb-cast-name">{{ a.name }}</span>
              <span v-if="a.character" class="tmdb-cast-char">{{ a.character }}</span>
            </button>
          </div>
        </div>

        <!-- TMDB 演员作品（点击演员卡片内联展开，不弹窗） -->
        <div v-if="selectedTmdbActor" v-show="detailTab === 'cast'" class="tmdb-works-panel">
          <div class="tmdb-works-panel-head">
            <span class="tmdb-works-panel-name">{{ selectedTmdbActor.name }} 的作品</span>
            <button class="tmdb-works-panel-close" data-tv-focus @click="selectedTmdbActor = null">收起</button>
          </div>
          <div v-if="!selectedTmdbWorks" class="tmdb-works-empty">加载中…</div>
          <div v-else-if="!selectedTmdbWorks.length" class="tmdb-works-empty">暂无作品</div>
          <div v-else class="tmdb-works-grid">
            <button
              v-for="w in selectedTmdbWorks"
              :key="w.mediaType + '-' + w.id"
              class="tmdb-work-card"
              data-tv-focus
              @click="openWork(w)"
            >
              <span class="tmdb-work-poster">
                <img v-if="w.posterUrl" class="tmdb-work-poster-img" :src="w.posterUrl" alt="" loading="lazy" />
                <span v-else class="tmdb-work-poster-empty"><n-icon :component="FilmOutline" size="20" /></span>
              </span>
              <span class="tmdb-work-title">{{ w.title }}</span>
              <span class="tmdb-work-meta">
                <span v-if="w.year" class="tmdb-work-year">{{ w.year }}</span>
                <span v-if="w.character" class="tmdb-work-char">{{ w.character }}</span>
              </span>
            </button>
          </div>
        </div>

        <!-- 豆瓣短评（CMS 未带 doubanId 时整块隐藏） -->
        <div v-show="detailTab === 'douban'" class="douban-comments">
          <h3 class="douban-comments-title font-display">豆瓣短评</h3>
          <div v-if="!doubanCommentsId" class="douban-comments-empty">暂无短评</div>
          <template v-else>

          <div v-if="doubanCommentsLoading && !doubanComments.length" class="douban-comments-loading">加载中…</div>

          <div v-else-if="doubanCommentsError && !doubanComments.length" class="douban-comments-error">
            <span class="douban-comments-error-text">{{ doubanCommentsError }}</span>
            <button class="douban-load-btn" data-tv-focus @click="startDoubanComments">重试</button>
          </div>

          <template v-else>
            <div v-if="doubanCommentsTotal" class="douban-comments-total">
              {{ doubanCommentsTotal > doubanComments.length ? `共 ${doubanCommentsTotal} 条短评` : `已加载 ${doubanComments.length} 条短评` }}
            </div>
            <div class="douban-comments-list">
              <div v-for="c in doubanComments" :key="c.id || c.content" class="douban-comment">
                <img v-if="c.user.avatar" class="douban-comment-avatar" :src="getAppPlatform().imageUrl(c.user.avatar)" alt="" loading="lazy" @error="markDoubanAvatarBroken(c)" />
                <span v-else class="douban-comment-avatar douban-comment-avatar-empty">豆</span>
                <div class="douban-comment-main">
                  <div class="douban-comment-head">
                    <span class="douban-comment-name">{{ c.user.name || '豆瓣用户' }}</span>
                    <span v-if="c.rating" class="douban-comment-stars">
                      <span class="douban-comment-stars-on">{{ '★'.repeat(c.rating) }}</span><span class="douban-comment-stars-off">{{ '★'.repeat(5 - c.rating) }}</span>
                    </span>
                    <span v-if="c.ipLocation" class="douban-comment-ip">{{ c.ipLocation }}</span>
                  </div>
                  <p class="douban-comment-content">{{ c.content }}</p>
                  <div class="douban-comment-foot">
                    <span v-if="c.createTime" class="douban-comment-time">{{ c.createTime }}</span>
                    <span v-if="c.votes" class="douban-comment-votes"><n-icon :component="ThumbsUpOutline" size="12" /> {{ c.votes }}</span>
                  </div>
                </div>
              </div>
            </div>
            <div v-if="doubanCommentsDone && !doubanComments.length" class="douban-comments-empty">暂无短评</div>
            <div v-if="doubanCommentsError" class="douban-comments-error">
              <span class="douban-comments-error-text">{{ doubanCommentsError }}</span>
            </div>
            <div v-if="!doubanCommentsDone" ref="doubanSentinelRef" class="douban-comments-more">
              <template v-if="doubanInfiniteScroll">
                <button v-if="doubanCommentsError" class="douban-load-btn" @click="loadDoubanComments">重试</button>
                <span v-else-if="doubanCommentsLoading" class="douban-comments-loading">加载中…</span>
              </template>
              <button v-else class="douban-load-btn" data-tv-focus :disabled="doubanCommentsLoading" @click="loadDoubanComments">
                {{ doubanCommentsLoading ? '加载中…' : '加载更多' }}
              </button>
            </div>
          </template>
          </template>
        </div>

      </div>
    </div>
  </div>
</template>

<style scoped>
.detail { padding: 24px; }
.mt-24 { margin-top: 96px; }
.detail-content { max-width: 1200px; margin: 0 auto; }

/* 详情骨架屏 */
.detail-skeleton {
  max-width: 1200px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.detail-skeleton :deep(.n-skeleton) {
  background: var(--skeleton-bg, rgba(255, 255, 255, 0.06));
}
.sk-breadcrumb { display: flex; align-items: center; gap: 10px; }
.sk-crumb { width: 64px; height: 18px; border-radius: var(--radius-sm); }
.sk-crumb--long { width: 150px; }
.sk-hero { display: flex; gap: 20px; align-items: flex-end; }
.sk-poster {
  width: 160px;
  height: 224px;
  border-radius: var(--radius-lg);
  flex-shrink: 0;
}
.sk-hero-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-bottom: 4px;
}
.sk-title-row { display: flex; align-items: center; gap: 12px; }
.sk-title { width: min(55%, 320px); height: 28px; border-radius: 8px; }
.sk-fav { width: 36px; height: 36px; flex-shrink: 0; }
.sk-pills { display: flex; gap: 8px; }
.sk-pill { width: 56px; height: 22px; border-radius: 999px; }
.sk-cta { width: 100%; height: 54px; border-radius: var(--radius-md); }
.sk-desc { display: flex; flex-direction: column; gap: 8px; }
.sk-credits {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.sk-flags { display: flex; gap: 8px; }
.sk-flag { width: 80px; height: 32px; border-radius: 999px; }
.sk-eps-head { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
.sk-eps-title { width: 80px; height: 20px; border-radius: var(--radius-sm); }
.sk-eps-count { width: 48px; height: 14px; border-radius: 5px; }
.sk-eps {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 8px;
}
.sk-ep { height: 38px; border-radius: var(--radius-sm); }

/* 面包屑 */
.detail-topbar { display: flex; align-items: center; gap: 12px; margin-bottom: 16px; }
.detail-topbar .breadcrumb { margin-bottom: 0; }
.nav-back {
  width: 36px; height: 36px; border-radius: var(--radius-md);
  display: flex; align-items: center; justify-content: center;
  background: var(--bg-elevated); border: 1px solid var(--border);
  color: var(--text-secondary); cursor: pointer; transition: all 0.15s;
}
.nav-back:hover, .nav-back.tv-focused { color: var(--text-primary); border-color: var(--border-hover); }
.breadcrumb { margin-bottom: 16px; }
.breadcrumb :deep(.n-breadcrumb-item__link) { cursor: pointer; }

/* Hero（设计稿 Cinematic Hero：剧照全幅底 + 可读性渐变 + 海报 + 信息 + 操作行） */
.hero {
  position: relative;
  overflow: hidden;
  border-radius: 20px;
  background: #121826;
  border: 1px solid rgba(255, 255, 255, 0.06);
  margin-bottom: 20px;
  min-height: 320px;
}
/* 背景层：同一张大图压暗做氛围纹理（只当色块不当主体，清晰度由左侧海报卡承担） */
.hero-backdrop {
  position: absolute;
  inset: 0;
  background-size: cover;
  background-position: center 20%;
  filter: brightness(.32) saturate(1.1);
}
.hero-shade {
  position: absolute;
  inset: 0;
  background:
    linear-gradient(0deg, rgba(7, 11, 18, .55) 0%, rgba(7, 11, 18, 0) 32%),
    linear-gradient(90deg, rgba(7, 11, 18, .96) 0%, rgba(7, 11, 18, .8) 45%, rgba(7, 11, 18, .3) 100%);
}
/* 海报卡（设计稿 Poster Artwork 176×264 r12）：2:3 卡装 2:3 海报=整张完整呈现，l_ratio 保清晰 */
.poster {
  width: 176px;
  height: 264px;
  border-radius: 12px;
  background-color: var(--bg-elevated);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
  box-shadow: 0 12px 32px rgba(0, 0, 0, .45);
}
.rating-badge {
  position: absolute;
  top: 20px;
  right: 24px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 10px 18px;
  border-radius: 12px;
  background: rgba(10, 15, 24, .7);
}
.rating-value {
  font-size: 26px;
  font-weight: 800;
  color: var(--rating);
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.rating-label {
  font-size: 11px;
  color: #B1BDCE;
}
.hero-body {
  position: relative;
  z-index: 1;
  display: flex;
  gap: 24px;
  align-items: center;
  padding: 32px;
}
.hero-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-bottom: 4px;
}
.title-row { display: flex; align-items: center; gap: 12px; }
.detail-title {
  font-size: 32px;
  font-weight: 800;
  color: #F5F7FA;
  margin: 0;
  letter-spacing: -0.02em;
  line-height: 1.2;
}
/* 元数据行（设计稿 Metadata：点分隔文本 + 备注 chip） */
.meta-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 13px;
  color: #B1BDCE;
}
.meta-dot {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: rgba(255, 255, 255, .35);
}
.meta-dot:first-child { display: none; }
.meta-strong {
  color: #F5F7FA;
  font-weight: 700;
}
.score-star { color: var(--rating); font-size: 14px; line-height: 1; }
.tmdb-score { color: #B1BDCE; font-size: 13px; font-weight: 600; }
.pill {
  font-size: 11px;
  font-weight: 500;
  color: #B1BDCE;
  background: rgba(255, 255, 255, .06);
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid transparent;
}
.hero-actions { display: flex; align-items: center; gap: 12px; }
.fav-btn {
  width: 46px;
  height: 46px;
  border-radius: 11px;
  border: 1px solid rgba(255, 255, 255, .08);
  background: rgba(17, 23, 37, .8);
  color: #D4DAE8;
  font-size: 19px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.15s;
  flex-shrink: 0;
}
.fav-btn:hover, .fav-btn.tv-focused { border-color: var(--accent); color: var(--accent); }
.fav-btn.is-fav {
  background: var(--accent);
  border-color: transparent;
  color: var(--on-primary, #fff);
}

/* 主 CTA（hero 操作行内 46px 渐变胶囊，设计稿 Continue Playing） */
.play-cta {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 46px;
  padding: 0 24px;
  border-radius: 11px;
  border: none;
  background: var(--accent-gradient, var(--accent));
  color: var(--on-primary, #fff);
  font-weight: 700;
  cursor: pointer;
  transition: transform 0.15s, box-shadow 0.15s;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .15), 0 6px 18px color-mix(in oklab, var(--accent) 30%, transparent);
}
.play-cta:hover, .play-cta.tv-focused {
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .2), 0 8px 22px color-mix(in oklab, var(--accent) 38%, transparent);
}
.play-cta:active { transform: scale(0.98); }
.cta-text { font-size: 15px; font-weight: 700; }
.cta-sub { font-size: 12px; opacity: 0.75; }

/* Content */
.content { display: flex; flex-direction: column; gap: 20px; }
.section { margin-bottom: 0; }
.desc { font-size: 13px; color: var(--text-secondary); line-height: 1.8; margin: 0; }
.desc-toggle {
  font-size: 12px;
  color: var(--accent);
  background: none;
  border: none;
  cursor: pointer;
  padding: 4px 0;
  margin-top: 4px;
}

.info-card {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 18px 20px;
}
.credits {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.credits + .credits, .info-card .section + .credits {
  margin-top: 14px;
}
.credit-row { display: flex; gap: 12px; }
.credit-label { font-size: 12px; color: var(--text-muted); flex-shrink: 0; width: 36px; padding-top: 4px; }
.credit-value { font-size: 12px; color: var(--text-primary); flex: 1; line-height: 1.5; }
.actor-chips { flex: 1; display: flex; flex-wrap: wrap; gap: 6px; }
.actor-chip {
  padding: 3px 12px;
  font-size: 12px;
  color: var(--accent);
  background: var(--accent-bg);
  border: 1px solid var(--border);
  border-radius: 999px;
  cursor: pointer;
  transition: all 0.15s;
}
.actor-chip:hover,
.actor-chip.tv-focused {
  color: #fff;
  background: var(--accent);
  border-color: transparent;
}

/* Flags */
.flag-row { overflow-x: auto; }
.flag-scroll { display: flex; gap: 8px; padding-bottom: 4px; }
.flag {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  height: 30px;
  padding: 0 16px;
  font-size: 12px;
  color: var(--text-secondary);
  background: var(--bg-surface);
  border-radius: 8px;
  border: 1px solid var(--border);
  cursor: pointer;
  transition: all 0.2s;
}
.flag.active {
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  border-color: color-mix(in srgb, var(--accent) 30%, transparent);
  font-weight: 600;
}
/* Episodes */
.eps-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
.eps-title { font-size: 16px; font-weight: 700; color: var(--text-primary); white-space: nowrap; flex-shrink: 0; }
.eps-count { font-size: 12px; color: var(--text-muted); }
.eps-actions { display: flex; align-items: center; gap: 12px; }
/* 区间 chips（设计稿 Episode Ranges：$surface 容器 + $surface2 active 中性态） */
.eps-ranges {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 9px;
  background: var(--bg-elevated);
}
.eps-range {
  height: 24px;
  padding: 0 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.eps-range:hover {
  color: var(--text-primary);
}
.eps-range.active {
  background: var(--bg-active);
  color: var(--text-primary);
  font-weight: 600;
}
/* 超长剧步进器（>8 段时替代 chips，永远一行放得下） */
.eps-stepper {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 9px;
  background: var(--bg-elevated);
}
.stepper-btn {
  width: 26px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.stepper-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.stepper-btn:disabled {
  opacity: 0.35;
  cursor: default;
}
.stepper-label {
  min-width: 64px;
  text-align: center;
  font-size: 11px;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  white-space: nowrap;
}
.cache-all-btn {
  font-size: 12px;
  color: var(--accent);
  background: var(--accent-bg);
  border: 1px solid color-mix(in srgb, var(--accent) 25%, transparent);
  padding: 5px 12px;
  border-radius: 999px;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.15s;
}
.cache-all-btn:hover:not(:disabled), .cache-all-btn.tv-focused:not(:disabled) { border-color: var(--accent); background: var(--accent-bg); }
.cache-all-btn:disabled { opacity: 0.5; cursor: default; }
.eps-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 8px;
  max-height: 360px;
  overflow-y: auto;
  padding-right: 4px;
}
.ep {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px 12px;
  border-radius: 11px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  cursor: pointer;
  transition: all 0.15s;
}
/* 集号（设计稿 Episode Number 加粗 tabular） */
.ep-num {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
  min-width: 22px;
  text-align: center;
}
/* 进行中集的底部进度条（设计稿 Watch Progress 3px accent） */
.ep-progress {
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: 5px;
  height: 3px;
  border-radius: 2px;
  background: color-mix(in srgb, var(--text-muted) 25%, transparent);
  overflow: hidden;
}
.ep-progress-value {
  display: block;
  height: 100%;
  border-radius: 2px;
  background: var(--accent);
}
.ep:hover, .ep.tv-focused { border-color: var(--accent); background: var(--accent-bg); }
.ep.history {
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  border-color: color-mix(in srgb, var(--accent) 30%, transparent);
}
.ep.history .ep-num,
.ep.history .ep-name { color: var(--accent); }
.ep-name {
  flex: 1;
  min-width: 0;
  text-align: left;
  font-size: 12.5px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 「已看」状态：集号变 success 绿 + 对勾（千集剧下绿胶囊是纯噪音，色+图标双编码足够） */
.ep-num.watched {
  color: var(--success);
}
.ep-check {
  color: var(--success);
  flex-shrink: 0;
}
.ep-cache {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  line-height: 1;
  color: var(--text-muted);
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  cursor: pointer;
  transition: all 0.15s;
  opacity: 0;
}
.ep:hover .ep-cache, .ep-cache:focus-visible { opacity: 1; }
.ep-cache:hover { border-color: var(--accent); color: var(--accent); }
.ep-cache.done { color: var(--accent); background: var(--accent-bg); border-color: transparent; }
.ep-cache.busy { color: #38bdf8; background: rgba(56, 189, 248, 0.12); border-color: transparent; }
.ep-cache.partial { color: var(--warning); background: color-mix(in oklab, var(--warning) 12%, transparent); border-color: transparent; }
/* ---- TMDB 详情增强 ---- */
.tmdb-score { color: var(--accent); font-size: 13px; font-weight: 600; }
.detail-tabs {
  display: flex;
  gap: 8px;
  margin-top: 20px;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--border);
  padding-bottom: 8px;
}
.detail-tab {
  border: none;
  background: none;
  padding: 6px 14px;
  font-size: 14px;
  color: var(--text-primary);
  border-radius: 8px;
  cursor: pointer;
  opacity: 0.75;
}
.detail-tab.active {
  opacity: 1;
  color: var(--accent);
  background: var(--bg-hover);
}
.tmdb-cast { margin-top: 0; }
.tmdb-cast-empty {
  padding: 24px 0;
  text-align: center;
  font-size: 13px;
  color: var(--text-secondary);
}
.tmdb-cast-title { margin: 0 0 12px; font-size: 16px; }
.tmdb-error { margin-top: 12px; }
.tmdb-error-text { font-size: 12px; color: #999; }
.tmdb-cast-scroll { display: flex; gap: 12px; overflow-x: auto; padding-bottom: 4px; }
.tmdb-cast-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  width: 96px;
  flex-shrink: 0;
  border: none;
  background: none;
  padding: 0;
  cursor: pointer;
}
.tmdb-cast-photo {
  width: 96px;
  height: 128px;
  object-fit: cover;
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 32px;
}
.tmdb-cast-name {
  font-size: 12px;
  color: var(--text-primary, #333);
  max-width: 96px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tmdb-cast-char {
  font-size: 11px;
  color: var(--text-muted, #888);
  max-width: 96px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* TMDB 演员作品（内联展开） */
.tmdb-cast-item.active .tmdb-cast-photo {
  box-shadow: 0 0 0 2px var(--accent);
}
.tmdb-works-panel {
  margin-top: 12px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
}
.tmdb-works-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.tmdb-works-panel-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}
.tmdb-works-panel-close {
  font-size: 12px;
  color: var(--text-secondary);
  background: none;
  border: none;
  cursor: pointer;
  padding: 2px 6px;
}
.tmdb-works-panel-close:hover, .tmdb-works-panel-close.tv-focused { color: var(--accent); }
.tmdb-works-empty {
  font-size: 12px;
  color: var(--text-secondary);
  text-align: center;
  padding: 8px 0;
}
.tmdb-works-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  gap: 10px;
}
.tmdb-work-card {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  padding: 0;
  border: none;
  background: none;
  cursor: pointer;
  text-align: left;
}
.tmdb-work-poster {
  position: relative;
  aspect-ratio: 2 / 3;
  border-radius: 8px;
  overflow: hidden;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
}
.tmdb-work-poster-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.tmdb-work-poster-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  font-size: 28px;
}
.tmdb-work-title {
  margin-top: 6px;
  font-size: 12px;
  color: var(--text-primary);
  line-height: 1.35;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}
.tmdb-work-meta {
  margin-top: 2px;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.tmdb-work-year {
  font-size: 11px;
  color: var(--text-secondary);
  flex-shrink: 0;
}
.tmdb-work-char {
  font-size: 11px;
  color: var(--text-secondary);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  min-width: 0;
}
/* 豆瓣短评 */
.douban-comments { margin-top: 0; }
.douban-comments-title { margin: 0 0 12px; font-size: 16px; }
.douban-comments-loading,
.douban-comments-more {
  display: flex;
  justify-content: center;
  padding: 8px 0;
}
.douban-load-btn {
  border: 1px solid var(--border);
  background: var(--bg-hover);
  color: var(--text-primary);
  border-radius: 8px;
  padding: 6px 18px;
  font-size: 13px;
  cursor: pointer;
  transition: opacity 0.2s;
}
.douban-load-btn:hover, .douban-load-btn.tv-focused { opacity: 0.85; }
.douban-load-btn:disabled { opacity: 0.5; cursor: default; }
.douban-comments-total { font-size: 12px; color: var(--text-muted, #888); margin-bottom: 10px; }
.douban-comments-list { display: flex; flex-direction: column; gap: 12px; }
.douban-comment {
  display: flex;
  gap: 10px;
  background: var(--bg-elevated);
  border-radius: var(--radius-md);
  padding: 12px;
}
.douban-comment-avatar {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  object-fit: cover;
  flex-shrink: 0;
  background: #eee;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  color: #888;
}
.douban-comment-main { flex: 1; min-width: 0; }
.douban-comment-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.douban-comment-name { font-size: 13px; font-weight: 600; color: var(--text-primary, #333); }
.douban-comment-stars { font-size: 12px; letter-spacing: 1px; }
.douban-comment-stars-on { color: #f99b01; }
.douban-comment-stars-off { color: #e0e0e0; }
.douban-comment-ip { font-size: 11px; color: var(--text-muted, #888); }
.douban-comment-content { margin: 6px 0 8px; font-size: 13px; line-height: 1.6; color: var(--text-primary, #333); word-break: break-word; white-space: pre-wrap; }
.douban-comment-foot { display: flex; align-items: center; gap: 12px; font-size: 11px; color: var(--text-muted, #888); }
.douban-comments-error { display: flex; align-items: center; justify-content: center; gap: 10px; padding: 6px 0; }
.douban-comments-error-text { font-size: 12px; color: #c66; }
.douban-comments-empty { padding: 12px 0; text-align: center; font-size: 12px; color: var(--text-muted, #888); }

</style>
