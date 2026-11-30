<script setup lang="ts">
// 影视搜索页 v2（2026-11-22 按 OpenDesign search.html 设计稿重写）：
// 发现态 hero（豆瓣热播 TOP3 轮播背景双图层 crossfade + 衬线 h1 + 模式分段 + 源状态胶囊
// popover + 最近搜索行）+ 热播榜墙（豆瓣分类真海报 grid：rank 徽标 + 评分条 + hover 搜索钮，
// 点击直接搜）+ 结果态（res-top：关键词 em + 诚实 meta + 模式分段 + 返回发现；hit 行列表：
// 海报 + 关键词高亮 + meta + 源徽标 + 详情跳转；空态 + 你可能也喜欢 tiles）。
// 设计稿演示性元素不进真实页（诚实数据红线）：热度/趋势（豆瓣无此字段→评分条）、
// 音乐/小说/漫画分组（本页只搜视频）、索引 N 条/用时 0.42s/已去重 N 条等虚构 meta。
// 既有接线全保留：pageNav 顶栏搜索字段、?q= watcher、单源无限滚动、聚合会话
// （siteFilter/recordHealth/listSites）+ 自动停用阶梯 + 失败源重试。
import { ref, computed, watch, onMounted, onActivated, onDeactivated, onBeforeUnmount, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NInfiniteScroll, NSkeleton, NIcon, useMessage } from 'naive-ui'
import {
  AlertCircleOutline, ArrowBackOutline, ChevronBackOutline, ChevronDownOutline, ChevronForwardOutline,
  FilmOutline, FlameOutline, SearchOutline, TimeOutline,
} from '@vicons/ionicons5'
import {
  useFilm, useCrossSearchSession, CROSS_SEARCH_MAX_TOTAL,
  useSource, useSiteStore,
  isSourceSearchDisabled, describeSourceDisable, fetchDoubanSubjects, upgradeDoubanPosterUrl, compactRemarks,
  type DiscoverItem, type CmsVideo, type SourceSearchOutcome, type Site,
} from '@zplayer/shared/video'
import { getAppPlatform, getAppPlatformFeatures } from '@zplayer/app-core/platform/context'
import { useInfiniteScrollGrid } from '../composables/useInfiniteScrollGrid'
import { useSiteHealthStore } from '@/stores/site-health'
import { useSiteHealth } from '@/composables/useSiteHealth'
import { useVideoSearchTrigger } from '@/composables/useVideoSearchTrigger'
import { setPageNav, clearPageNav } from '@zplayer/app-core/composables/usePageNavTitle'
import VideoSearchField from '@/components/search/VideoSearchField.vue'

defineOptions({ name: 'Search' })

const router = useRouter()
const route = useRoute()
const { search } = useFilm()
const { currentAdapter } = useSource()
const siteStore = useSiteStore()
const message = useMessage()
// 能力开关（全量构建全部 true；极简构建注入 false 关闭发现态）
const features = getAppPlatformFeatures()

// ─── 批次 E：搜索自动停用阶梯（desktop 专属接线；mobile/TV 共用函数默认零记录）───
const healthStore = useSiteHealthStore()
const { recordSearchOutcomes, restoreSource } = useSiteHealth()
/** 参与聚合搜索的站点：用户启用 − 自动停用（不改 site.enabled 勾选意图） */
const activeSites = computed(() =>
  siteStore.enabledSites.filter(s => !isSourceSearchDisabled(healthStore.results[s.id])),
)
/** 因连续搜索失败被自动暂停的站点数（状态条/源胶囊透出） */
const disabledSourceCount = computed(() =>
  siteStore.enabledSites.filter(s => isSourceSearchDisabled(healthStore.results[s.id])).length,
)

/** 搜索轮次收尾落健康并分级提示。 */
function handleSearchHealth(outcomes: SourceSearchOutcome[]) {
  const newly = recordSearchOutcomes(outcomes)
  if (!newly.length) return
  const names = newly.map(s => s.siteName).join('、')
  if (newly.some(s => s.permanent)) {
    message.error(`${names} 连续搜索失败，已长期暂停（可在源管理一键恢复）`)
  }
  else {
    message.warning(`${names} 连续搜索失败，已自动暂停（可在源管理恢复）`)
  }
}

// ── 搜索触发上收顶栏（pageNav.search 缝）：keyword 经 useVideoSearchTrigger 总线与
// VideoSearchField（顶栏，含联想浮层）共享；handleSearch/doSearch/模式分发留在页面。──
const { keyword, registerSearcher } = useVideoSearchTrigger()
const searched = ref(false)
const searchMode = ref<'single' | 'cross'>('cross')
const hasMultipleSources = computed(() => siteStore.enabledSites.length > 1)
/** 本轮实际搜索词（与顶栏输入框共享的 keyword 解耦，防中途编辑漂移展示） */
const lastQuery = ref('')

// ── 顶栏面包屑 + 搜索：KeepAlive 页 mounted/activated 双写 ──
function syncPageNav() {
  setPageNav({ title: '影视搜索', search: VideoSearchField })
}
// ── Esc 退出结果态回发现态 / 点击外部关闭源状态 popover（KeepAlive 激活窗口内监听）──
function onWindowKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  if (srcpopOpen.value || respopOpen.value) {
    srcpopOpen.value = false
    respopOpen.value = false
    return
  }
  if (searched.value) backToDiscover()
}
function onWindowClick(e: MouseEvent) {
  if (!srcpopOpen.value && !respopOpen.value) return
  if (!(e.target instanceof Element) || !e.target.closest('.srcwrap')) {
    srcpopOpen.value = false
    respopOpen.value = false
  }
}
function addWindowListeners() {
  window.addEventListener('keydown', onWindowKeydown)
  window.addEventListener('click', onWindowClick)
}
function removeWindowListeners() {
  window.removeEventListener('keydown', onWindowKeydown)
  window.removeEventListener('click', onWindowClick)
}
onMounted(() => { syncPageNav(); addWindowListeners() })
onActivated(() => { syncPageNav(); addWindowListeners(); retryWallIfNeeded() })
onDeactivated(() => { clearPageNav(); removeWindowListeners() })
onBeforeUnmount(() => {
  registerSearcher(null)
  removeWindowListeners()
  clearPageNav()
})

// ─── 聚合搜索（N1 收编）：编排全在 shared 会话（代际守卫/渐进 merge/失败源重试/截断），
// 本页只留渲染 + 视图关注点（searched 标记、B2 单源列表遮蔽清理、单/聚 loading 合流） ───
const {
  results: crossResults,
  chips: sourceChips,
  truncated: resultsTruncated,
  loading: crossLoading,
  retryingSiteId,
  readyCount: crossReadyCount,
  failedChips: crossFailedChips,
  run: runCrossSearch,
  retrySource,
  abort: abortCrossSearch,
} = useCrossSearchSession({
  // 批次 E：搜索前滤掉自动停用源（不改用户勾选），轮次收尾落健康阶梯；
  // chips 快照用过滤后列表（不参与搜索的源不出现在状态面）。mobile/TV 不传 deps，行为零变化。
  siteFilter: site => !isSourceSearchDisabled(healthStore.results[site.id]),
  recordHealth: handleSearchHealth,
  listSites: () => activeSites.value,
})
/** 实际交付结果的源数（failed 计入 readyCount 但没交付，meta/srcSummary 用 ok 口径） */
const crossOkCount = computed(() => sourceChips.value.filter(c => c.status === 'ok').length)

// 热播榜墙（豆瓣分类真海报；client 内置 10min TTL 缓存；失败静默隐藏整墙）
const WALL_CHIPS = [
  { key: 'movie', label: '电影', type: 'movie' as const, tag: '热门' },
  { key: 'tv', label: '剧集', type: 'tv' as const, tag: '热门' },
  { key: 'variety', label: '综艺', type: 'tv' as const, tag: '综艺' },
] as const
const wallChip = ref<string>(WALL_CHIPS[0].key)
const wallItems = ref<DiscoverItem[]>([])
const wallLoading = ref(false)
const wallFailed = ref(false)
let wallSeq = 0
async function loadWall() {
  if (!features.discover) return
  const seq = ++wallSeq
  wallLoading.value = true
  wallFailed.value = false
  wallItems.value = []
  try {
    const combo = WALL_CHIPS.find(c => c.key === wallChip.value) ?? WALL_CHIPS[0]
    const list = await fetchDoubanSubjects(combo.type, combo.tag, { pageLimit: 20 })
    if (seq !== wallSeq) return
    wallItems.value = list
  }
  catch {
    if (seq === wallSeq) {
      wallItems.value = []
      wallFailed.value = true
    }
  }
  finally {
    if (seq === wallSeq) wallLoading.value = false
  }
}
watch(wallChip, () => loadWall(), { immediate: true })
/** KeepAlive 回活：墙处于失败/空态时重试一次（transient 失败不该永久隐藏墙与热度卡） */
function retryWallIfNeeded() {
  if (!features.discover) return
  if (!wallLoading.value && (wallFailed.value || !wallItems.value.length)) void loadWall()
}

// ── 封面解析与失败标记（海报直链/代理统一走 platform.imageUrl；@error 记入 failedCovers
// 后该封面降级为 rank 占位块，hero 背景层同步清除） ──
const failedCovers = ref(new Set<string>())
function markCoverFailed(key: string) {
  const next = new Set(failedCovers.value)
  next.add(key)
  failedCovers.value = next
}
function coverOk(cover?: string) {
  return Boolean(cover) && !failedCovers.value.has(cover as string)
}
function coverUrl(cover?: string) {
  if (!cover || !coverOk(cover)) return ''
  return getAppPlatform().imageUrl(upgradeDoubanPosterUrl(cover))
}
/** CMS 结果海报（同 VideoCard 口径：platform.imageUrl 解析） */
function posterUrl(pic?: string) {
  return pic ? getAppPlatform().imageUrl(pic) : ''
}

// ── hero 背景 crossfade：把新 URL 写进隐藏图层，下一帧翻转可见性 ──
const artUrls = ref<[string, string]>(['', ''])
const artFront = ref(0)
function crossfadeTo(url: string) {
  if (artUrls.value[artFront.value] === url) return
  if (!url) {
    artUrls.value = ['', '']
    artFront.value = 0
    return
  }
  const back = 1 - artFront.value
  if (artUrls.value[back] === url) {
    artFront.value = back
    return
  }
  const next: [string, string] = [artUrls.value[0], artUrls.value[1]]
  next[back] = url
  artUrls.value = next
  requestAnimationFrame(() => { artFront.value = back })
}
const heroArtUrl = computed(() => artUrls.value[artFront.value])

// ── 本周热播 TOP3 轮播（设计稿 hotspot）：驱动 hero 背景双图层 crossfade +
// 7s 自动轮转（hover/focus 暂停，prefers-reduced-motion 不开计时器） ──
const hotItems = computed(() => wallItems.value.slice(0, 3))
const hotIndex = ref(0)
/** 轮播当前条目（模板与快捷搜索按 null 守卫使用） */
const hotItem = computed(() => hotItems.value[hotIndex.value] ?? null)
let hotTimer: ReturnType<typeof setInterval> | null = null
const reducedMotion = typeof matchMedia !== 'undefined'
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches
function stopHotTimer() {
  if (hotTimer) { clearInterval(hotTimer); hotTimer = null }
}
function startHotTimer() {
  stopHotTimer()
  if (reducedMotion || searched.value || hotItems.value.length < 2) return
  hotTimer = setInterval(() => {
    const len = hotItems.value.length
    if (len < 2) return stopHotTimer()
    hotIndex.value = ((hotIndex.value + 1) % len + len) % len
  }, 7000)
}
function setHotIndex(i: number) {
  const len = hotItems.value.length
  if (!len) return
  hotIndex.value = ((i % len) + len) % len
  startHotTimer()
}
watch([hotItems, hotIndex], () => {
  const item = hotItems.value[hotIndex.value]
  const url = item?.cover && coverOk(item.cover) ? coverUrl(item.cover) : ''
  crossfadeTo(url)
}, { immediate: true })
watch(searched, (on) => {
  if (on) stopHotTimer()
  else startHotTimer()
})


// ── 源状态胶囊 + popover：enabledSites 全量列表（health 停用态 + 轮次 chips 实况） ──
const srcpopOpen = ref(false)
/** 结果态源问题胶囊（N 源失败 · N 已停用）的 popover 开关 */
const respopOpen = ref(false)
/** 因自动停用被排除出聚合搜索的站点（结果态 popover 的「已停用」分组） */
const disabledSites = computed(() => siteStore.enabledSites.filter(isSiteDisabled))
const srcBtnBad = computed(() => disabledSourceCount.value > 0 || crossFailedChips.value.length > 0)
const srcSummary = computed(() => {
  const n = siteStore.enabledSites.length
  if (crossLoading.value && sourceChips.value.length) return `检索中 ${crossReadyCount.value}/${sourceChips.value.length} 源`
  if (searched.value && sourceChips.value.length) {
    const failed = crossFailedChips.value.length
    const ok = crossOkCount.value
    return failed
      ? `${sourceChips.value.length} 个源 · ${failed} 个失败`
      : `${sourceChips.value.length} 个源 · ${ok}/${sourceChips.value.length} 就绪`
  }
  return `${n} 个源 · ${disabledSourceCount.value > 0 ? `${disabledSourceCount.value} 个已停用` : '全部可用'}`
})
function chipOf(siteId: string) {
  return sourceChips.value.find(c => c.siteId === siteId)
}
function isSiteDisabled(s: Site) {
  return isSourceSearchDisabled(healthStore.results[s.id])
}
function srcRowStatus(s: Site) {
  const chip = chipOf(s.id)
  if (chip) {
    if (chip.status === 'pending') return { text: '检索中', action: 'none' as const }
    if (chip.status === 'failed') return { text: '', action: 'retry' as const }
    return { text: `${chip.count} 条`, action: 'none' as const }
  }
  if (isSiteDisabled(s)) return { text: '已自动停用', action: 'restore' as const }
  return { text: '', action: 'none' as const }
}
function onSrcRowAction(s: Site) {
  const st = srcRowStatus(s)
  if (st.action === 'retry') void retrySource(s.id)
  else if (st.action === 'restore') restoreSource(s.id)
}
function srcRetryLabel(s: Site) {
  const chip = chipOf(s.id)
  return retryingSiteId.value === s.id
    ? '重试中…'
    : `${chip?.timedOut ? '超时' : '失败'} · 重试`
}
/** 结果态 popover 失败行的按钮文案（chip 在手，不必回查 site） */
function failedRetryLabel(chip: { siteId: string, timedOut?: boolean }) {
  return retryingSiteId.value === chip.siteId
    ? '重试中…'
    : `${chip.timedOut ? '超时' : '失败'} · 重试`
}

// 搜索历史（localStorage 持久化；设计稿行内链接形态）
const HISTORY_KEY = 'zplayer:search-history'
const HISTORY_MAX = 12
const history = ref<string[]>(loadHistory())

function loadHistory(): string[] {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]')
  } catch { return [] }
}

function saveHistory(q: string) {
  const filtered = history.value.filter(h => h !== q)
  history.value = [q, ...filtered].slice(0, HISTORY_MAX)
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history.value))
}

function clearHistory() {
  history.value = []
  localStorage.removeItem(HISTORY_KEY)
}

// ─── 单源无限滚动（关键词变化 / 模式切到 single 时 reload；hit 行列表形态） ───
const {
  items: results,
  loading,
  hasMore,
  scrollAreaRef,
  gridRef: rowsRef,
  skeletonCount: SKELETON_GRID_COUNT,
  reload,
  handleLoad,
} = useInfiniteScrollGrid<CmsVideo>({
  fetchPage: async (page: number) => {
    const q = keyword.value.trim()
    if (!q || !currentAdapter.value) return { list: [], hasMore: false }
    const res = await search(q, page)
    if (!res) return { list: [], hasMore: false }
    const list = res.list || []
    const more = list.length > 0 && (!res.pageCount || (res.page || page) < res.pageCount)
    return { list, hasMore: more }
  },
})

const hasResults = computed(() => {
  if (searchMode.value === 'cross') return crossResults.value.length > 0
  return results.value.length > 0
})
// 单源模式用无限滚动网格自己的 loading；聚合模式用会话 loading（终值/代际归会话管）
const isLoading = computed(() => (searchMode.value === 'cross' ? crossLoading.value : loading.value))
/** 首屏骨架条件：检索中且尚无任何行（渐进渲染期间已有批次时不闪骨架） */
const resultsInitialLoading = computed(() =>
  searched.value && isLoading.value && !hasResults.value,
)

async function doCrossSearch() {
  const q = keyword.value.trim()
  if (!q) return
  searched.value = true
  lastQuery.value = q
  respopOpen.value = false
  saveHistory(q)
  // B2：切聚合模式时清掉旧单源结果，防 v-else-if 分支链被旧列表遮蔽（TV 同款）
  results.value = []
  hasMore.value = false
  // 换词代际/渐进上屏/失败源重试/截断提示全由 shared 会话编排（N1 收编）；
  // 批次 E 的 siteFilter/recordHealth/chips 快照经 session deps 注入（desktop 专属）
  await runCrossSearch(q)
}

async function doSearch() {
  const q = keyword.value.trim()
  if (!q) return
  if (searchMode.value === 'cross') {
    await doCrossSearch()
    return
  }
  if (!currentAdapter.value) return
  searched.value = true
  lastQuery.value = q
  saveHistory(q)
  await reload()
}
// 当前源缺失 / 变化时清掉旧单源结果（避免显示与已切源无关的内容）
watch(currentAdapter, async () => {
  if (searchMode.value === 'single' && searched.value) {
    await reload()
  }
})

function handleSearch() {
  const q = keyword.value.trim()
  if (!q) return
  // 关键词与当前 URL 相同时 router.replace 不会触发路由 watcher，需直接重搜
  if (String(route.query.q || '') === q) {
    void doSearch()
  }
  else {
    router.replace({ path: '/search', query: { q } })
  }
}

// 搜索触发上收顶栏字段组件；总线注册本页搜索编排（handleSearch）
registerSearcher(handleSearch)

onUnmounted(() => {
  abortCrossSearch()
})

function quickSearch(q: string) {
  keyword.value = q
  handleSearch()
}

/** hit 行 → 详情页（跨源结果带 sourceId，单源走当前源） */
function goDetail(video: CmsVideo, siteId?: string) {
  router.push({
    path: `/detail/${video.id}`,
    query: siteId ? { site: siteId } : undefined,
  })
}

// 模式切换：cross → 走聚合（一次性，不分页）；single → 走无限滚动
watch(searchMode, async () => {
  const q = keyword.value.trim()
  if (!q) return
  if (searchMode.value === 'cross') {
    await doCrossSearch()
  }
  else if (currentAdapter.value) {
    await reload()
  }
})

// URL ?q= 变化：触发搜索（按当前模式分发）
watch(() => route.query.q, (q) => {
  if (q) {
    keyword.value = q as string
    void doSearch()
  }
}, { immediate: true })

// 返回发现态：清 URL 上的 q（URL 与视图状态保持一致），清单源残留列表防遮蔽
function backToDiscover() {
  if (!features.discover) return
  searched.value = false
  lastQuery.value = ''
  respopOpen.value = false
  if (String(route.query.q || '') !== '') router.replace({ path: '/search' })
  results.value = []
  hasMore.value = false
}

// ── 渲染辅助 ──
function pad2(n: number) {
  return String(n).padStart(2, '0')
}
/** 关键词高亮拆分（first match，大小写不敏感；模板侧 em 包裹，不走 v-html） */
function titleParts(name: string) {
  const t = String(name || '')
  const q = lastQuery.value
  if (!q) return { pre: t, match: '', post: '' }
  const i = t.toLowerCase().indexOf(q.toLowerCase())
  if (i < 0) return { pre: t, match: '', post: '' }
  return { pre: t.slice(0, i), match: t.slice(i, i + q.length), post: t.slice(i + q.length) }
}
/** hit 行 meta：年份 + 备注（与 VideoCard 卡片口径一致：year/area + remarks） */
function rowMeta(video: CmsVideo) {
  return [video.year, compactRemarks(video.last || video.note)].filter(Boolean).join(' · ')
}
/** 评分条：豆瓣 rating 0-10 → 宽度百分比；无评分给「暂无评分」 */
function ratingWidth(item: DiscoverItem) {
  return item.rating != null ? `${Math.max(0, Math.min(10, item.rating)) / 10 * 100}%` : '0%'
}
function ratingLabel(item: DiscoverItem) {
  return item.rating != null ? item.rating.toFixed(1) : '暂无评分'
}
/** 你可能也喜欢（结果 < 6 条或空态时）：从当前墙取 6 个（排除已命中条目按标题） */
const relatedTiles = computed<DiscoverItem[]>(() => {
  const hits = new Set(crossResults.value.map(r => r.video.name))
  return wallItems.value.filter(w => !hits.has(w.title)).slice(0, 6)
})
const showRelated = computed(() =>
  searched.value && !isLoading.value && crossResults.value.length > 0 && crossResults.value.length < 6,
)
</script>

<template>
  <div class="search-page -no-drag h-full flex flex-col overflow-hidden">
    <!-- ══ 发现态：hero + 热播榜墙 ══ -->
    <div v-if="!searched && features.discover" class="discover-scroll">
      <section class="hero" :class="{ 'hero--noart': !heroArtUrl }">
        <div class="hero-bg" aria-hidden="true">
          <div
            v-for="(u, i) in artUrls"
            :key="i"
            class="hero-art"
            :class="{ on: artFront === i }"
            :style="u ? { backgroundImage: `url(${u})` } : undefined"
          />
        </div>
        <div class="hero-veil" aria-hidden="true" />

        <div class="hero-in">
          <p class="eyebrow">影视搜索 · 聚合 {{ activeSites.length }} 个源</p>
          <h1>想看点什么<span class="q">？</span></h1>
          <p class="lede">在上方搜索框输入片名、演员或导演，回车即搜。聚合模式并发检索全部启用源。</p>

          <div class="ctrl">
            <div v-if="hasMultipleSources" class="seg" role="group" aria-label="搜索模式">
              <button type="button" :class="{ 'is-on': searchMode === 'cross' }" @click="searchMode = 'cross'">聚合搜索</button>
              <button type="button" :class="{ 'is-on': searchMode === 'single' }" @click="searchMode = 'single'">当前源</button>
            </div>

            <div v-if="siteStore.enabledSites.length" class="srcwrap">
              <button
                type="button"
                class="srcbtn"
                :class="{ bad: srcBtnBad }"
                :aria-expanded="srcpopOpen"
                @click="srcpopOpen = !srcpopOpen"
              >
                <i class="dot" :class="{ bad: srcBtnBad }" />
                <span>{{ srcSummary }}</span>
                <n-icon class="chev" :class="{ flip: srcpopOpen }" :size="12" :component="ChevronDownOutline" />
              </button>
              <div v-if="srcpopOpen" class="srcpop">
                <div class="sp-hd">
                  内容源 <b>{{ siteStore.enabledSites.length }}</b>
                  <button type="button" class="sp-mgmt" @click="router.push('/sources')">管理</button>
                </div>
                <div class="sp-body">
                  <div
                    v-for="s in siteStore.enabledSites"
                    :key="s.id"
                    class="srow"
                    :class="{ bad: isSiteDisabled(s) || chipOf(s.id)?.status === 'failed' }"
                  >
                    <i class="sdot" :class="{ bad: isSiteDisabled(s) || chipOf(s.id)?.status === 'failed' }" />
                    <span class="sname">{{ s.name }}</span>
                    <button
                      v-if="srcRowStatus(s).action === 'retry'"
                      type="button"
                      class="sre"
                      @click.stop="onSrcRowAction(s)"
                    >{{ srcRetryLabel(s) }}</button>
                    <button
                      v-if="srcRowStatus(s).action === 'restore'"
                      type="button"
                      class="sre"
                      @click.stop="onSrcRowAction(s)"
                    >已停用 · 恢复</button>
                  </div>
                  <p v-if="disabledSourceCount > 0" class="sp-note">停用源不参与搜索，恢复后立即生效</p>
                </div>
              </div>
            </div>
          </div>

          <div class="hist">
            <span class="lbl">
              <n-icon :size="12" :component="TimeOutline" />最近搜索
            </span>
            <span class="hist-links">
              <template v-for="(h, i) in history" :key="h">
                <span v-if="i" class="sep"> / </span>
                <button type="button" class="lnk" @click="quickSearch(h)">{{ h }}</button>
              </template>
              <span v-if="!history.length" class="hist-empty">还没有记录</span>
            </span>
            <button v-if="history.length" type="button" class="clr" @click="clearHistory">清空</button>
          </div>
        </div>

        <div
          v-if="hotItems.length"
          class="hotspot"
          role="group"
          aria-roledescription="轮播"
          aria-label="热播前三名"
          @pointerenter="stopHotTimer"
          @pointerleave="startHotTimer"
          @focusin="stopHotTimer"
          @focusout="startHotTimer"
        >
          <div class="hs-top">
            <span class="k"><n-icon :size="11" :component="FlameOutline" />本周热播</span>
            <span class="n"><b class="num">{{ pad2(hotIndex + 1) }}</b> / {{ pad2(hotItems.length) }}</span>
          </div>
          <div class="hs-main">
            <span class="hs-th">
              <img
                v-if="hotItem && hotItem.cover && coverOk(hotItem.cover)"
                :src="coverUrl(hotItem.cover)"
                :alt="`《${hotItem.title}》海报`"
                loading="lazy"
                @error="markCoverFailed(hotItem.cover)"
              >
              <span v-else class="hs-th-fb">{{ hotItem ? pad2(hotItem.rank) : '' }}</span>
            </span>
            <span class="hs-tx">
              <b>{{ hotItem?.title }}</b>
              <span class="m" v-if="hotItem?.episodesInfo">{{ hotItem.episodesInfo }}</span>
              <span class="h">评分 <em class="num">{{ hotItem?.rating != null ? hotItem.rating.toFixed(1) : '暂无' }}</em></span>
            </span>
          </div>
          <div class="hs-foot">
            <div class="hs-dots" role="tablist" aria-label="切换热播影片">
              <button
                v-for="(item, i) in hotItems"
                :key="item.title"
                type="button"
                role="tab"
                :class="{ 'is-on': i === hotIndex }"
                :aria-label="item.title"
                @click="setHotIndex(i)"
              />
            </div>
            <button type="button" class="hs-arrow" aria-label="上一部" @click="setHotIndex(hotIndex - 1)">
              <n-icon :size="13" :component="ChevronBackOutline" />
            </button>
            <button type="button" class="hs-arrow" aria-label="下一部" @click="setHotIndex(hotIndex + 1)">
              <n-icon :size="13" :component="ChevronForwardOutline" />
            </button>
            <button type="button" class="hs-go" :aria-label="`搜索《${hotItem?.title}》`" @click="hotItem && quickSearch(hotItem.title)">
              <n-icon :size="14" :component="SearchOutline" />
            </button>
          </div>
        </div>
      </section>

      <section v-if="!wallFailed && (wallLoading || wallItems.length)" class="wall">
        <div class="wall-in">
          <div class="wall-head">
            <div class="ttl"><span class="idx num">01</span><h2>热播榜</h2></div>
            <span class="sub">豆瓣实时热门 · 缓存 10 分钟</span>
            <div class="fchips" role="group" aria-label="热播榜分类">
              <button
                v-for="c in WALL_CHIPS"
                :key="c.key"
                type="button"
                :class="{ 'is-on': wallChip === c.key }"
                @click="wallChip = c.key"
              >{{ c.label }}</button>
            </div>
          </div>
          <div v-if="wallLoading && !wallItems.length" class="grid">
            <div v-for="i in 5" :key="i" class="card-skel">
              <n-skeleton animated height="0" :sharp="false" style="padding-bottom: 150%" class="skel-img" />
              <n-skeleton animated text style="width: 70%" />
            </div>
          </div>
          <div v-else class="grid">
            <button v-for="item in wallItems" :key="`${item.title}_${item.rank}`" type="button" class="card" @click="quickSearch(item.title)">
              <span class="ph">
                <img
                  v-if="coverOk(item.cover)"
                  :src="coverUrl(item.cover)"
                  :alt="`《${item.title}》海报`"
                  loading="lazy"
                  @error="markCoverFailed(item.cover!)"
                >
                <span v-else class="ph-fallback"><span class="ph-rank num">{{ pad2(item.rank) }}</span></span>
                <span class="rank num" :class="{ top: item.rank <= 3 }">{{ pad2(item.rank) }}</span>
                <span class="pick"><n-icon :size="14" :component="SearchOutline" /></span>
              </span>
              <b>{{ item.title }}</b>
              <span class="mt" v-if="item.episodesInfo">{{ item.episodesInfo }}</span>
              <span class="heat">
                <span class="bar"><i :style="{ width: ratingWidth(item) }" /></span>
                <span class="v num">{{ ratingLabel(item) }}</span>
              </span>
            </button>
          </div>
          <p class="foot-note">榜单来自豆瓣实时热门 · 点击条目直接搜索片源</p>
        </div>
      </section>
    </div>

    <!-- 极简构建：无发现态时的搜索引导 -->
    <div v-else-if="!searched" class="discover-minimal">
      <h2>搜索影片</h2>
      <p>在顶部输入关键词，搜索当前源或全部已启用源。</p>
    </div>

    <!-- ══ 结果态 ══ -->
    <div v-else class="results-state">
      <div class="res-top">
        <h2><em>{{ lastQuery }}</em> 的搜索结果</h2>
        <div class="res-meta">
          <template v-if="searchMode === 'cross'">
            <span><span class="num">{{ crossResults.length }}</span> 条结果</span>
            <span class="sep" />
            <span>来自 <span class="num">{{ crossOkCount }}/{{ sourceChips.length }}</span> 个源</span>
            <template v-if="crossLoading">
              <span class="sep" />
              <span class="muted">检索中…</span>
            </template>
            <template v-if="resultsTruncated">
              <span class="sep" />
              <span class="muted">仅显示前 {{ CROSS_SEARCH_MAX_TOTAL }} 条</span>
            </template>
            <template v-if="crossFailedChips.length || disabledSourceCount > 0">
              <span class="sep" />
              <div class="srcwrap">
                <button
                  type="button"
                  class="res-pill"
                  :class="{ bad: crossFailedChips.length > 0 }"
                  @click="respopOpen = !respopOpen"
                >
                  <n-icon v-if="crossFailedChips.length" :size="11" :component="AlertCircleOutline" />
                  <span v-if="crossFailedChips.length">{{ crossFailedChips.length }} 源失败</span>
                  <span v-if="crossFailedChips.length && disabledSourceCount" class="dis-sep">·</span>
                  <span v-if="disabledSourceCount" class="dis">{{ disabledSourceCount }} 已停用</span>
                  <n-icon class="chev" :class="{ flip: respopOpen }" :size="11" :component="ChevronDownOutline" />
                </button>
                <div v-if="respopOpen" class="srcpop respop">
                  <div class="sp-hd">源状态 <b>{{ crossFailedChips.length + disabledSites.length }}</b></div>
                  <div class="sp-body">
                    <p v-if="crossFailedChips.length" class="sp-group">失败 · 点击重试</p>
                    <div
                      v-for="chip in crossFailedChips"
                      :key="chip.siteId"
                      class="srow bad"
                      :title="chip.error || undefined"
                    >
                      <i />
                      <span class="sname">{{ chip.siteName }}</span>
                      <button type="button" class="sre" @click="retrySource(chip.siteId)">{{ failedRetryLabel(chip) }}</button>
                    </div>
                    <p v-if="disabledSites.length" class="sp-group">已自动停用 · 点击恢复</p>
                    <div
                      v-for="s in disabledSites"
                      :key="s.id"
                      class="srow bad"
                      :title="describeSourceDisable(healthStore.results[s.id]) || undefined"
                    >
                      <i />
                      <span class="sname">{{ s.name }}</span>
                      <button type="button" class="sre" @click="restoreSource(s.id)">已停用 · 恢复</button>
                    </div>
                  </div>
                </div>
              </div>
            </template>
          </template>
          <template v-else>
            <span><span class="num">{{ results.length }}</span> 条结果</span>
            <span class="sep" />
            <span>当前源 · {{ siteStore.currentSite?.name || '未选源' }}</span>
          </template>
        </div>
        <div class="res-actions">
          <div v-if="hasMultipleSources" class="seg" role="group" aria-label="搜索模式">
            <button type="button" :class="{ 'is-on': searchMode === 'cross' }" @click="searchMode = 'cross'">聚合</button>
            <button type="button" :class="{ 'is-on': searchMode === 'single' }" @click="searchMode = 'single'">当前源</button>
          </div>
          <button v-if="features.discover" type="button" class="gbtn" @click="backToDiscover">
            <n-icon :size="13" :component="ArrowBackOutline" />返回发现
          </button>
        </div>
      </div>

      <!-- 首屏骨架（检索中且无任何行） -->
      <div v-if="resultsInitialLoading" class="results-scroll">
        <div class="hits">
          <div v-for="i in 6" :key="i" class="hit-skel">
            <n-skeleton animated height="0" :sharp="false" style="padding-bottom: 143.75%" class="skel-th" />
            <span class="skel-lines">
              <n-skeleton animated text style="width: 46%" />
              <n-skeleton animated text style="width: 30%" />
            </span>
          </div>
        </div>
      </div>

      <!-- 单源模式：无限滚动 hit 行 -->
      <n-infinite-scroll
        v-else-if="searchMode === 'single' && results.length > 0"
        ref="scrollAreaRef"
        class="results-scroll"
        :distance="300"
        @load="handleLoad"
      >
        <div ref="rowsRef" class="hits">
          <button v-for="film in results" :key="`${film.id}_${film.name}`" type="button" class="hit" @click="goDetail(film)">
            <span class="th">
              <img v-if="film.pic" :src="posterUrl(film.pic)" :alt="`《${film.name}》海报`" loading="lazy" @error="markCoverFailed(film.pic!)">
              <span v-else class="th-fb"><n-icon :size="18" :component="FilmOutline" /></span>
            </span>
            <span class="tx">
              <b>{{ titleParts(film.name).pre }}<em v-if="titleParts(film.name).match">{{ titleParts(film.name).match }}</em>{{ titleParts(film.name).post }}</b>
              <span class="mt">{{ rowMeta(film) }} <span class="srcb">{{ siteStore.currentSite?.name }}</span></span>
              <span class="ds" v-if="film.desc">{{ film.desc }}</span>
            </span>
            <span class="act">详情 <n-icon :size="12" :component="ChevronForwardOutline" /></span>
          </button>
        </div>
        <template #loading>
          <div class="hits-more">
            <div v-for="i in SKELETON_GRID_COUNT" :key="i" class="hit-skel">
              <n-skeleton animated height="0" :sharp="false" style="padding-bottom: 143.75%" class="skel-th" />
              <span class="skel-lines">
                <n-skeleton animated text style="width: 46%" />
              </span>
            </div>
 more
          </div>
        </template>
      </n-infinite-scroll>

      <!-- 聚合模式：hit 行 + 你可能也喜欢 -->
      <div v-else-if="crossResults.length > 0" class="results-scroll">
        <div class="hits">
          <button v-for="item in crossResults" :key="`${item.sourceId}_${item.video.id}`" type="button" class="hit" @click="goDetail(item.video, item.sourceId)">
            <span class="th">
              <img v-if="item.video.pic" :src="posterUrl(item.video.pic)" :alt="`《${item.video.name}》海报`" loading="lazy" @error="markCoverFailed(item.video.pic!)">
              <span v-else class="th-fb"><n-icon :size="18" :component="FilmOutline" /></span>
            </span>
            <span class="tx">
              <b>{{ titleParts(item.video.name).pre }}<em v-if="titleParts(item.video.name).match">{{ titleParts(item.video.name).match }}</em>{{ titleParts(item.video.name).post }}</b>
              <span class="mt">{{ rowMeta(item.video) }} <span class="srcb">{{ item.source }}</span></span>
              <span class="ds" v-if="item.video.desc">{{ item.video.desc }}</span>
            </span>
            <span class="act">详情 <n-icon :size="12" :component="ChevronForwardOutline" /></span>
          </button>
        </div>
        <section v-if="showRelated" class="rel">
          <div class="rel-hd"><h3>你可能也喜欢</h3><span>来自豆瓣热播榜 · 点击直接搜索</span></div>
          <div class="tiles">
            <button v-for="w in relatedTiles" :key="w.title" type="button" class="tile" @click="quickSearch(w.title)">
              <span class="ph">
                <img v-if="coverOk(w.cover)" :src="coverUrl(w.cover)" :alt="`《${w.title}》海报`" loading="lazy" @error="markCoverFailed(w.cover!)">
                <span v-else class="ph-fallback"><span class="ph-rank num">{{ pad2(w.rank) }}</span></span>
                <span class="badge num" v-if="w.rating != null">★ {{ w.rating.toFixed(1) }}</span>
                <span class="pick"><n-icon :size="13" :component="SearchOutline" /></span>
              </span>
              <b>{{ w.title }}</b>
              <span class="mt" v-if="w.episodesInfo">{{ w.episodesInfo }}</span>
            </button>
          </div>
        </section>
      </div>

      <!-- 空态 -->
      <div v-else-if="!resultsInitialLoading" class="results-scroll empty-state">
        <div class="empty-res">
          <b>没有找到与「{{ lastQuery }}」直接相关的内容</b>
          <span>试试片名的一部分、演员名字，或者换一个更短的关键词；也可以从下面的推荐里挑一个。</span>
        </div>
        <section v-if="relatedTiles.length" class="rel">
          <div class="rel-hd"><h3>你可能也喜欢</h3><span>来自豆瓣热播榜 · 点击直接搜索</span></div>
          <div class="tiles">
            <button v-for="w in relatedTiles" :key="w.title" type="button" class="tile" @click="quickSearch(w.title)">
              <span class="ph">
                <img v-if="coverOk(w.cover)" :src="coverUrl(w.cover)" :alt="`《${w.title}》海报`" loading="lazy" @error="markCoverFailed(w.cover!)">
                <span v-else class="ph-fallback"><span class="ph-rank num">{{ pad2(w.rank) }}</span></span>
                <span class="badge num" v-if="w.rating != null">★ {{ w.rating.toFixed(1) }}</span>
                <span class="pick"><n-icon :size="13" :component="SearchOutline" /></span>
              </span>
              <b>{{ w.title }}</b>
              <span class="mt" v-if="w.episodesInfo">{{ w.episodesInfo }}</span>
            </button>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* ═══ Search.vue scoped styles — search.html 设计稿机械转换 + token 适配 ═══ */
.num{font-family:ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace;font-variant-numeric:tabular-nums}
/* z-index:1 必须保留：isolation:isolate 让 hero 自成层叠上下文，源 popover 的 z-index:30
   只在 hero 内部生效，否则会被后续兄弟 .wall 的卡片盖住（popover 下沿与热播榜重叠时）。 */
.hero{position:relative;isolation:isolate;z-index:1;border-bottom:1px solid var(--border);min-height:348px}
.hero-bg{position:absolute;inset:0;overflow:hidden;z-index:-2;pointer-events:none}
.hero-veil{position:absolute;inset:0;z-index:-1;background:
  linear-gradient(90deg,var(--bg-base) 4%,color-mix(in oklab, var(--bg-base) 94%, transparent) 24%,color-mix(in oklab, var(--bg-base) 60%, transparent) 46%,color-mix(in oklab, var(--bg-base) 22%, transparent) 68%,color-mix(in oklab, var(--bg-base) 46%, transparent) 100%),
  linear-gradient(180deg,color-mix(in oklab, var(--bg-base) 70%, transparent) 0%,color-mix(in oklab, var(--bg-base) 16%, transparent) 26%,color-mix(in oklab, var(--bg-base) 52%, transparent) 74%,var(--bg-base) 100%)}
.hero-in{position:relative;max-width:1180px;margin:0 auto;padding:36px 28px 34px;display:flex;flex-direction:column;justify-content:center;min-height:348px}
.eyebrow{display:flex;align-items:center;gap:9px;font-size:10.5px;letter-spacing:.18em;color:var(--accent-text)}
.eyebrow::before{content:"";width:20px;height:1px;background:color-mix(in oklab, var(--accent-text) 60%, transparent)}
.hero h1{font-family:'Songti SC','Noto Serif SC','Source Han Serif SC','STSong',SimSun,serif;font-size:clamp(38px,4.2vw,56px);line-height:1.04;font-weight:700;letter-spacing:.005em;margin-top:14px;text-shadow:0 10px 34px rgba(0,0,0,.5)}
.hero h1 .q{color:var(--accent-text)}
.lede{margin-top:14px;color:var(--text-secondary);font-size:13px;max-width:42ch}
.ctrl{display:flex;align-items:center;gap:7px;margin-top:22px;flex-wrap:wrap}
.seg{display:inline-flex;padding:3px;border:1px solid rgba(255,255,255,.13);border-radius:10px;background:color-mix(in oklab, var(--bg-elevated) 52%, transparent);backdrop-filter:blur(12px)}
.seg button{height:27px;padding:0 12px;border-radius:7px;font-size:12.5px;color:var(--text-secondary);transition:background .15s,color .15s}
.seg button:hover{color:#fff}
.seg button.is-on{background:var(--accent-gradient);color:var(--on-primary,#fff);font-weight:600;box-shadow:inset 0 0 0 1px rgba(255,255,255,.10)}
.srcwrap{position:relative}
.srcbtn{display:inline-flex;align-items:center;gap:7px;height:33px;padding:0 11px;border-radius:999px;border:1px solid rgba(255,255,255,.12);background:color-mix(in oklab, var(--bg-elevated) 52%, transparent);color:var(--text-secondary);font-size:11.5px;backdrop-filter:blur(12px);transition:border-color .15s,color .15s}
.srcbtn:hover{border-color:rgba(255,255,255,.26);color:#fff}
.srcbtn .dot{width:6px;height:6px;border-radius:50%;background:var(--success);box-shadow:0 0 6px rgba(63,178,127,.55);flex:none}
.srcbtn.bad .dot{background:var(--danger);box-shadow:0 0 6px rgba(229,100,92,.55)}
.srcbtn.bad{color:var(--danger);border-color:rgba(229,100,92,.32)}
.srcpop{position:absolute;left:0;top:calc(100% + 9px);width:272px;padding:7px;border-radius:12px;border:1px solid rgba(255,255,255,.14);background:color-mix(in oklab, var(--bg-elevated) 96%, transparent);backdrop-filter:blur(20px);box-shadow:0 24px 50px rgba(0,0,0,.62);z-index:30}
.sp-hd{display:flex;align-items:center;gap:6px;padding:5px 7px 9px;font-size:11px;color:var(--text-muted);border-bottom:1px solid rgba(255,255,255,.07)}
.sp-hd b{color:var(--text-primary);font-weight:600}
.sp-hd button{margin-left:auto;font-size:11px;color:var(--accent-text)}
.sp-hd button:hover{color:var(--accent-text)}
.srow{display:flex;align-items:center;gap:8px;height:31px;padding:0 7px;border-radius:7px;font-size:12px;color:var(--text-secondary)}
.srow:hover{background:rgba(255,255,255,.05)}
.srow i{width:6px;height:6px;border-radius:50%;background:var(--success);flex:none}
.srow.bad i{background:var(--danger)}
.srow .ms{margin-left:auto;font:500 10.5px ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace;color:var(--text-muted)}
.srow .re{margin-left:auto;font-size:10.5px;color:var(--danger);text-decoration:underline;text-underline-offset:2px}
.srow .re:hover{color:var(--danger)}
.hist{margin-top:20px;display:flex;align-items:center;gap:9px;flex-wrap:wrap;font-size:12.5px;max-width:640px}
.hist .lbl{color:var(--text-muted);display:inline-flex;align-items:center;gap:6px}
.hist .lnk{color:var(--text-primary);position:relative;padding-bottom:1px;transition:color .15s}
.hist .lnk:hover{color:#fff}
.hist .lnk::after{content:"";position:absolute;left:0;right:0;bottom:0;height:1px;background:rgba(255,255,255,.35);opacity:0;transition:opacity .15s}
.hist .lnk:hover::after{opacity:1}
.hist .sep{color:var(--text-muted)}
.hist .clr{margin-left:2px;color:var(--text-muted);font-size:11.5px}
.hist .clr:hover{color:var(--text-primary)}
.hero-art{transition:opacity .7s ease}
.hero-art.alt{opacity:0}
.hotspot{position:absolute;right:max(26px,calc((100% - 1180px) / 2 + 28px));bottom:24px;width:336px;padding:14px;border-radius:14px;border:1px solid rgba(255,255,255,.15);background:linear-gradient(180deg,rgba(16,19,26,.7),rgba(8,10,14,.8));backdrop-filter:blur(20px) saturate(1.1);box-shadow:0 24px 60px rgba(0,0,0,.55)}
.hs-top{display:flex;align-items:center;justify-content:space-between;font-size:9.5px;letter-spacing:.14em;color:var(--accent-text)}
.hs-top .k{display:flex;align-items:center;gap:5px}
.hs-top .n{font:600 10px ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace;color:var(--text-muted);letter-spacing:0}
.hs-top .n b{color:var(--accent-text)}
.hs-main{display:flex;gap:12px;margin-top:11px;align-items:center}
.hs-th{position:relative;width:62px;height:93px;border-radius:7px;overflow:hidden;border:1px solid rgba(255,255,255,.14);flex:none;box-shadow:0 10px 22px rgba(0,0,0,.5)}
.hs-th img{width:100%;height:100%;object-fit:cover;display:block}
.hs-tx{min-width:0;flex:1}
.hs-tx b{display:block;font-family:'Songti SC','Noto Serif SC','Source Han Serif SC','STSong',SimSun,serif;font-size:20px;font-weight:700;letter-spacing:.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hs-tx .m{display:block;margin-top:4px;font-size:11px;color:var(--text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hs-tx .h{display:flex;align-items:center;gap:6px;margin-top:7px;font-size:11px;color:var(--accent-text)}
.hs-tx .h em{font-style:normal;font-family:ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace;font-size:10.5px;color:var(--text-muted)}
.hs-foot{display:flex;align-items:center;gap:7px;margin-top:12px;padding-top:11px;border-top:1px solid rgba(255,255,255,.08)}
.hs-dots{display:flex;align-items:center;gap:5px;margin-right:auto}
.hs-dots button{width:15px;height:4px;border-radius:2px;background:rgba(255,255,255,.24);transition:width .2s,background .2s}
.hs-dots button.is-on{width:24px;background:var(--accent)}
.hs-arrow{width:26px;height:26px;border-radius:7px;border:1px solid rgba(255,255,255,.14);display:grid;place-items:center;color:var(--text-secondary);transition:background .15s,color .15s}
.hs-arrow:hover{background:rgba(255,255,255,.1);color:#fff}
.hs-go{width:32px;height:32px;border-radius:50%;background:var(--accent);color:#fff;display:grid;place-items:center;box-shadow:0 8px 18px var(--accent-glow);transition:background .15s,transform .15s}
.hs-go:hover{background:var(--accent-hover);transform:scale(1.05)}
/* z-index:0 建立层叠上下文：卡片内的 .rank(z2)/.pick(z3) 是 absolute 定位且无最近上下文，
   否则会直接挂到根上下文、盖在 hero 的源 popover 上（hero 隔离层内 popover 无法与之竞争）。 */
.wall{position:relative;z-index:0;padding:26px 0 44px}
.wall-in{max-width:1180px;margin:0 auto;padding:0 28px}
.wall-head{display:flex;align-items:flex-end;gap:14px;flex-wrap:wrap}
.wall-head .ttl{display:flex;align-items:center;gap:11px}
.wall-head .idx{font:700 10px ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace;color:var(--accent-text);letter-spacing:.14em;transform:translateY(-2px)}
.wall-head h2{font-family:'Songti SC','Noto Serif SC','Source Han Serif SC','STSong',SimSun,serif;font-size:22px;font-weight:700;letter-spacing:.01em}
.wall-head .sub{font-size:11.5px;color:var(--text-muted);padding-bottom:3px}
.fchips{margin-left:auto;display:flex;gap:2px;padding:3px;border-radius:10px;border:1px solid var(--border);background:var(--bg-elevated)}
.fchips button{height:26px;padding:0 12px;border-radius:7px;font-size:12px;color:var(--text-muted);transition:background .15s,color .15s}
.fchips button:hover{color:var(--text-primary)}
.fchips button.is-on{background:var(--bg-hover);color:var(--text-primary);font-weight:600;box-shadow:inset 0 0 0 1px var(--border-hover)}
.grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:22px 16px;margin-top:16px}
.card{display:block;width:100%;min-width:0;text-align:left}
.ph{display:block;position:relative;aspect-ratio:2/3;border-radius:10px;overflow:hidden;border:1px solid rgba(255,255,255,.07);background:var(--bg-elevated);box-shadow:0 12px 26px rgba(0,0,0,.35);transition:transform .18s ease,border-color .18s,box-shadow .18s}
.card:hover .ph{transform:translateY(-3px);border-color:rgba(255,255,255,.2);box-shadow:0 20px 40px rgba(0,0,0,.5)}
.ph img{width:100%;height:100%;object-fit:cover;display:block;transition:transform .45s ease}
.card:hover .ph img{transform:scale(1.04)}
.ph::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,rgba(6,8,12,.34) 0%,rgba(6,8,12,0) 34%,rgba(6,8,12,.62) 100%);pointer-events:none}
.rank{position:absolute;left:9px;top:9px;z-index:2;min-width:26px;height:24px;padding:0 6px;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;font:700 12px/1 ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace;color:#f4f6fb;background:rgba(8,10,14,.55);backdrop-filter:blur(8px);border:1px solid rgba(255,255,255,.16)}
.rank.top{color:#fff;background:var(--accent);border-color:var(--accent)}
/* hover 搜索钮：深色玻璃底 + 白图标（不用白底，深色海报上才不刺眼）。
   类名不能叫 .pl：UnoCSS 会把模板里裸类名 pl 当原子工具类生成 .pl{padding-left:1rem}，
   n-icon 因此右移 8px（实测根因）。.pick 不与任何 unprefixed utility 撞名。 */
.card .pick{position:absolute;right:9px;bottom:9px;z-index:3;width:32px;height:32px;border-radius:50%;display:flex;align-items:center;justify-content:center;line-height:0;background:color-mix(in oklab, #0b0e14 74%, transparent);border:1px solid rgba(255,255,255,.32);color:#f4f6fb;backdrop-filter:blur(8px);opacity:0;transform:translateY(4px);transition:opacity .16s,transform .16s,background .16s,border-color .16s}
.card:hover .pick,.card:focus-within .pick{opacity:1;transform:none}
.card .pick:hover{background:var(--accent);border-color:var(--accent)}
.card b{display:block;margin-top:10px;font-size:13.5px;font-weight:600;letter-spacing:-.005em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.card .mt{display:flex;align-items:center;gap:6px;margin-top:3px;font-size:11.5px;color:var(--text-muted);overflow:hidden;white-space:nowrap}
.card .mt .sep{width:2px;height:2px;border-radius:50%;background:var(--text-muted)}
.heat{display:flex;align-items:center;gap:8px;margin-top:8px}
.heat .bar{flex:1;height:2px;border-radius:2px;background:rgba(255,255,255,.10);overflow:hidden}
.heat .bar i{display:block;height:100%;border-radius:2px;background:linear-gradient(90deg,var(--accent),var(--accent-text))}
.heat .v{font:500 10.5px ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace;color:var(--text-muted);white-space:nowrap}
.heat .v .up{color:var(--success)}
.heat .v .down{color:var(--danger)}
.res-top{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding-bottom:15px;border-bottom:1px solid var(--border)}
.res-top h2{font-family:'Songti SC','Noto Serif SC','Source Han Serif SC','STSong',SimSun,serif;font-size:20px;font-weight:700}
.res-top h2 em{font-style:normal;color:var(--accent-text)}
.res-meta{font-size:11.5px;color:var(--text-muted);display:flex;align-items:center;gap:9px;flex-wrap:wrap}
.res-meta .sep{width:2px;height:2px;border-radius:50%;background:var(--text-muted)}
/* 结果态源问题胶囊：失败=danger 微染，仅停用=中性；清单收进 popover（复用发现态 srcpop 行样式） */
.res-pill{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 9px;border-radius:999px;border:1px solid rgba(255,255,255,.14);background:color-mix(in oklab, var(--bg-elevated) 52%, transparent);color:var(--text-secondary);font-size:11px;cursor:pointer;transition:border-color .15s,color .15s,background-color .15s}
.res-pill:hover{border-color:rgba(255,255,255,.28);color:#fff}
.res-pill .dis,.res-pill .dis-sep{color:var(--text-muted)}
.res-pill.bad{border-color:rgba(229,100,92,.30);background:color-mix(in oklab, var(--danger) 9%, transparent);color:var(--danger)}
.res-pill.bad:hover{border-color:rgba(229,100,92,.5)}
.res-pill.bad .dis,.res-pill.bad .dis-sep{color:color-mix(in oklab, var(--danger) 72%, var(--text-muted))}
.res-pill .chev{color:inherit;opacity:.65;transition:transform .18s}
.res-pill .chev.flip{transform:rotate(180deg)}
.respop{top:calc(100% + 6px)}
.sp-group{padding:8px 7px 4px;font-size:10.5px;color:var(--text-muted)}
.gbtn{margin-left:auto;display:inline-flex;align-items:center;gap:7px;height:31px;padding:0 12px;border-radius:8px;border:1px solid var(--border);color:var(--text-secondary);font-size:12px}
.gbtn:hover{color:var(--text-primary);border-color:var(--border-hover);background:var(--bg-hover)}
.hits{display:grid;gap:6px;margin-top:12px}
.hit{display:grid;grid-template-columns:64px minmax(0,1fr) auto;gap:16px;align-items:center;padding:9px;border-radius:10px;border:1px solid transparent;text-align:left;transition:background .15s,border-color .15s}
.hit:hover{background:var(--bg-surface);border-color:var(--border)}
.hit .th{width:64px;height:92px;border-radius:6px;overflow:hidden;border:1px solid var(--border);background:var(--bg-elevated)}
.hit.sq .th{height:64px}
.hit .th img{width:100%;height:100%;object-fit:cover;display:block}
.hit .tx{min-width:0}
.hit .tx b{display:block;font-size:14px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hit .tx b em{font-style:normal;color:var(--accent-text)}
.hit .tx .mt{display:block;margin-top:3px;font-size:11.5px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hit .tx .ds{display:block;margin-top:4px;font-size:12px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hit .tx .mt .srcb{margin-left:6px;vertical-align:1px}
.srcb{font-size:10.5px;color:var(--text-muted);border:1px solid var(--border);border-radius:5px;padding:2px 6px;white-space:nowrap;background:var(--bg-elevated)}
.hit .act{height:30px;padding:0 13px;border-radius:8px;border:1px solid var(--border-hover);font-size:12px;color:var(--text-secondary);display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
.hit:hover .act{color:var(--text-primary);background:var(--bg-hover)}
.tiles{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:20px 16px;margin-top:13px}
.tile{display:block;width:100%;min-width:0;text-align:left}
.tile .ph{aspect-ratio:2/3}
.tile.sq .ph{aspect-ratio:1}
.tile .badge{position:absolute;left:8px;top:8px;z-index:2;font-size:9.5px;color:var(--text-primary);background:rgba(8,10,14,.6);backdrop-filter:blur(8px);border:1px solid rgba(255,255,255,.14);border-radius:5px;padding:2px 5px;white-space:nowrap}
.tile .pick{position:absolute;right:8px;bottom:8px;z-index:3;width:30px;height:30px;border-radius:50%;display:flex;align-items:center;justify-content:center;line-height:0;background:color-mix(in oklab, #0b0e14 74%, transparent);border:1px solid rgba(255,255,255,.32);color:#f4f6fb;backdrop-filter:blur(8px);opacity:0;transform:translateY(4px);transition:opacity .16s,transform .16s,background .16s,border-color .16s}
.tile:hover .pick,.tile:focus-within .pick{opacity:1;transform:none}
.tile .pick:hover{background:var(--accent);border-color:var(--accent)}
.tile b{display:block;margin-top:8px;font-size:12.5px}
.tile b em{font-style:normal;color:var(--accent-text)}
.tile .mt{display:block;margin-top:3px;font-size:11px;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rel-hd{display:flex;align-items:center;gap:10px}
.rel-hd h3{font-family:'Songti SC','Noto Serif SC','Source Han Serif SC','STSong',SimSun,serif;font-size:15.5px;font-weight:700}
.rel-hd span{font-size:11.5px;color:var(--text-muted)}
.empty-res{display:flex;flex-direction:column;align-items:flex-start;gap:7px;padding:28px 0 6px;color:var(--text-muted);font-size:13px}
.empty-res b{color:var(--text-primary);font-size:14px}
.foot-note{margin-top:34px;font-size:11.5px;color:var(--text-muted)}
@media (max-width:1080px){
  .grid{grid-template-columns:repeat(4,minmax(0,1fr))}
  .tiles{grid-template-columns:repeat(4,minmax(0,1fr))}
  .hotspot{display:none}
}
@media (max-width:900px){
  .hero-in{padding:28px 16px 30px;min-height:320px}
  .hero{min-height:320px}
  .hero-art{background-position:70% 30%}
  .wall-in{padding:0 16px}
  .grid{grid-template-columns:repeat(3,minmax(0,1fr))}
  .tiles{grid-template-columns:repeat(3,minmax(0,1fr))}
  .fchips{margin-left:0}
}
@media (max-width:640px){
  .hist{font-size:12px}
  .tiles{grid-template-columns:repeat(2,minmax(0,1fr))}
}

/* ── 自定义补齐（template 有、设计稿 CSS 无的类，视觉语言对齐设计稿 + app tokens） ── */
.search-page{background:var(--bg-base)}
.discover-scroll{flex:1;min-height:0;overflow-y:auto}
/* 极简构建：无发现态时的搜索引导（居中 + 说明文字弱化） */
.discover-minimal{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:80px 24px;text-align:center}
.discover-minimal h2{margin:0;font-size:22px;font-weight:700;color:var(--text-primary)}
.discover-minimal p{margin:0;font-size:13px;line-height:1.7;color:var(--text-secondary)}
.results-state{flex:1;min-height:0;display:flex;flex-direction:column;width:100%;max-width:1180px;margin:0 auto;padding:24px 28px 46px}
.results-scroll{flex:1;min-height:0;overflow-y:auto}
.empty-state{display:flex;flex-direction:column;gap:4px}
.res-actions{margin-left:auto;display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.muted{color:var(--text-muted)}
.hero--noart{background:var(--bg-base)}
.hero-art{position:absolute;inset:-8% 0 -8%;z-index:0;background-position:58% 46%;background-size:cover;background-repeat:no-repeat;transform:scale(1.04);filter:saturate(1.06) brightness(.99);opacity:0}
.hero-art.on{opacity:1}
/* n-icon 是子组件（渲染成 inline-block 的 <i>），scoped 下需 :deep 才能收口成 flex 居中 */
.card .pick :deep(.n-icon),.tile .pick :deep(.n-icon){display:flex;align-items:center;justify-content:center;line-height:1}
.srcbtn .chev{color:var(--text-muted);transition:transform .18s}
.srcbtn .chev.flip{transform:rotate(180deg)}
.srcbtn .dot.bad{background:var(--danger)}
.srow .sdot.bad{background:var(--danger)}
.srow .sname{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.srow .sre{margin-left:auto;font-size:10.5px;color:var(--danger);text-decoration:underline;text-underline-offset:2px;flex:none}
.srow .sre:hover{color:var(--danger)}
.sp-hd .sp-mgmt{margin-left:auto;font-size:11px;color:var(--accent-text)}
.sp-hd .sp-mgmt:hover{color:var(--text-primary)}
.sp-body{max-height:248px;overflow-y:auto}
.sp-note{padding:6px 7px 3px;font-size:10.5px;color:var(--text-muted)}
.hist-links{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.hist-empty{color:var(--text-muted)}
.hs-th-fb{display:grid;place-items:center;width:100%;height:100%;font:700 20px/1 ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace;color:var(--text-muted)}
.ph-fallback{position:absolute;inset:0;display:grid;place-items:center;background:linear-gradient(160deg,rgba(255,255,255,.03),rgba(255,255,255,.01))}
.ph-rank{font:700 28px/1 ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace;color:rgba(255,255,255,.16);letter-spacing:.02em}
.th-fb{display:grid;place-items:center;width:100%;height:100%;color:var(--text-muted)}
.card-skel{display:flex;flex-direction:column;gap:10px;min-width:0}
.skel-img{width:100%;border-radius:10px}
.hit-skel{display:grid;grid-template-columns:64px minmax(0,1fr);gap:16px;align-items:center;padding:9px;border-radius:10px;border:1px solid transparent}
.skel-th{width:64px;border-radius:6px;overflow:hidden}
.skel-lines{display:flex;flex-direction:column;gap:8px;min-width:0}
.hits-more{display:grid;gap:6px;margin-top:12px}
.rel{margin-top:34px;padding-top:20px;border-top:1px solid var(--border)}
@media (max-width:900px){.results-state{padding:20px 16px 34px}}
</style>
