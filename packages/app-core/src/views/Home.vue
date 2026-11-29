<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount, onActivated, nextTick } from 'vue'
import { useRouter } from 'vue-router'
import { NEmpty, NSkeleton, NInfiniteScroll, NPopover } from 'naive-ui'
import VideoCard from '@zplayer/app-core/components/VideoCard.vue'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import TabBar from '@zplayer/app-core/components/TabBar.vue'
import DiscoverRail from '@zplayer/app-core/components/DiscoverRail.vue'
import HomeEmptyState from '@zplayer/app-core/components/HomeEmptyState.vue'
import { useSource } from '@zplayer/shared/video'
import { useFilm } from '@zplayer/shared/video'
import { useSiteStore } from '@zplayer/shared/video'
import { useHistoryStore } from '@zplayer/shared/video'
import { useDiscoverStore } from '@zplayer/shared/video'
import type { HistoryItem } from '@zplayer/shared/video'
import { getAppPlatform } from '@zplayer/app-core/platform/context'
import emptyIllustration from '../assets/empty-illustration.svg?raw'

// 首页（desktop 与 tv 共用，期 2 下沉）。
// 布局刻意不依赖 Tailwind：desktop 的 vite 没配 @tailwindcss/vite，utility 类实际
// 不生成（.home 上的 h-full/flex/flex-col 此前全是死类，desktop 首页靠外层
// .content-area 整页滚动）。共享版把布局写进 scoped 样式，两端统一为内部滚动：
// .home 撑满定高容器 → .scroll-shell 定高 → n-infinite-scroll 内部滚动。
// 这样 fillViewportIfShort 的「内容高度 vs 可视高度」判断才真正生效（铺满即止，
// 不用每次首屏都补满 MAX_FILL_PAGES 页）。

defineOptions({ name: 'Home' })

const REC_TAG = '__rec__'

// CMS 协议固定每页 20 条且不支持自定义页大小（见 t1-json / t0-xml 等 adapter）。
// 桌面端 grid 是 auto-fill 自适应列数：全屏（≈11 列）时 1 页 20 条只铺 2 行，
// 视口高度约 3~4 行 → 滚动条不出现，n-infinite-scroll 永远触发不了 @load。
// 这里用"补齐策略"：首次渲染后若 grid 内容高度 ≤ 视口高度，串行拉后续页直到铺满或达上限。
const MAX_FILL_PAGES = 4 // 上限 4 页 = 80 张，足够覆盖 4K 屏（3840px 宽约 23 列 × 4 行）

const siteStore = useSiteStore()
const { currentAdapter } = useSource()
const { getCategories, getVideoList } = useFilm()
const historyStore = useHistoryStore()
const discoverStore = useDiscoverStore()
const router = useRouter()

// 首页平台变体：desktop 注入 redesign + Hero；TV/mobile 不注入，保持经典布局。
const homeHooks = getAppPlatform().home
const isRedesign = homeHooks?.variant === 'redesign'
const HomeHero = homeHooks?.hero
/** 分类导航注入缝：desktop 液态导航变体；TV/mobile 缺省 undefined → 共享 TabBar 照旧 */
const CategoryNav = homeHooks?.categoryNav

// ─── 继续观看（第一档体验补齐）：本地历史中「有进度且未看完」的最近 8 条 ───
const continueWatching = computed<HistoryItem[]>(() =>
  historyStore.history
    .filter((h) => {
      if (!h.progress || !h.duration) return false
      return h.progress > 5 && h.progress < h.duration * 0.95
    })
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 8),
)

const cwOpen = ref(false)
function continuePercent(item: HistoryItem): number {
  if (!item.duration) return 0
  return Math.min(100, Math.round((item.progress / item.duration) * 100))
}

/** 历史 → 播放（带完整 playUrls；Player 自行从 history 恢复已看位置） */
function goHistoryPlay(item: HistoryItem) {
  if (!item.playUrls?.length) return
  // useSource 从未导出 switchSite；续播切源一直走 site store（此前是未触发的潜在运行时错误）
  siteStore.setCurrentSite(item.siteId)
  router.push({
    path: '/player',
    query: {
      id: item.id,
      name: encodeURIComponent(item.name),
      pic: encodeURIComponent(item.pic || ''),
      flag: encodeURIComponent(item.playFlag),
      index: String(item.episodeIndex),
      urls: encodeURIComponent(JSON.stringify(item.playUrls)),
    },
  })
}

// 默认始终有"推荐" tab（对齐 H5 逻辑：推荐 tab 用空 tid 加载全部视频）
const categories = ref<{ id: string, name: string }[]>([{ id: REC_TAG, name: '推荐' }])
const activeCategory = ref(REC_TAG)
const videoList = ref<any[]>([])
const loadingCategories = ref(false)
const loadingList = ref(true)
const currentPage = ref(1)
const pageCount = ref(1)
const errorMsg = ref('')
// fillToken: 每次切换分类/换源/重新加载时 +1，旧请求完成后用 myToken !== fillToken 判断丢弃。
// 防止用户快速切换分类时，旧请求的 page/pageCount 覆盖新状态导致列表错位。
let fillToken = 0
// filling: viewport-fill 补页进行中的锁。没这把锁时补页与用户滚动触发的 handleLoad
// 会并发跑，两者都基于同一个 currentPage 计算下一页 → 重复拉同一页 / 列表错位。
const filling = ref(false)

// 模板 ref：用于 ResizeObserver 和 viewport-fill 判断。
// scrollShellRef 必须是真实 DOM（可视高度来源）：绑到 n-infinite-scroll 上拿到的是
// 组件实例，clientHeight 为 undefined，会让判断恒不成立。
const scrollShellRef = ref<HTMLElement | null>(null)
const posterGridRef = ref<HTMLElement | null>(null)
let resizeObserver: ResizeObserver | null = null

// 骨架屏占位：固定 12 个（auto-fill 网格按宽度自动排布，多出的在滚动容器内）
const SKELETON_COUNT = 12

const hasMore = computed(() => currentPage.value < pageCount.value)

const currentTid = computed(() => activeCategory.value === REC_TAG ? '' : activeCategory.value)
const categoryTabs = computed(() =>
  categories.value.map(c => ({ key: c.id, label: c.name })),
)

async function loadCategories() {
  if (!currentAdapter.value) { categories.value = [{ id: REC_TAG, name: '推荐' }]; activeCategory.value = REC_TAG; return }
  loadingCategories.value = true
  errorMsg.value = ''
  try {
    const cats = await getCategories() || []
    // 推荐 tab 始终在最前面，后面追加 API 返回的分类；默认保持推荐选中
    categories.value = [{ id: REC_TAG, name: '推荐' }, ...cats]
    activeCategory.value = REC_TAG
    console.log('[home] categories loaded:', cats.length, 'active:', activeCategory.value)
  } catch (e: any) {
    // 分类加载失败也保留推荐 tab
    categories.value = [{ id: REC_TAG, name: '推荐' }]
    activeCategory.value = REC_TAG
    console.error('[home] loadCategories error:', e)
  } finally { loadingCategories.value = false }
}

// 首次加载 / 切 tab：替换列表
async function loadFirstPage() {
  if (!currentAdapter.value || !activeCategory.value) { videoList.value = []; return }
  loadingList.value = true
  errorMsg.value = ''
  const myToken = ++fillToken
  try {
    const res = await getVideoList(currentTid.value, 1)
    if (myToken !== fillToken) return
    if (res) {
      videoList.value = res.list || []
      pageCount.value = res.pageCount || 1
      currentPage.value = res.page || 1
    }
  } catch (e: any) {
    if (myToken !== fillToken) return
    videoList.value = []
    errorMsg.value = `加载影片失败: ${e.message || '未知错误'}`
    console.error('[home] loadVideoList error:', e)
  } finally {
    if (myToken === fillToken) loadingList.value = false
  }
  // 渲染后检查可视区是否铺满，没铺满则串行补齐（最多 MAX_FILL_PAGES 页）
  await nextTick()
  fillViewportIfShort(myToken)
}

// viewport-fill：检查 grid 内容高度是否超过可视区高度，没超过则拉下一页。
// 全屏场景下用户初次进入看到 20 条铺不满视口 → 滚动条不出现 → handleLoad 永远不触发。
// 这个函数主动补齐 1~N 页让滚动条出现，但不会无限拉（MAX_FILL_PAGES 限制）。
async function fillViewportIfShort(token: number) {
  if (token !== fillToken || filling.value) return
  filling.value = true
  try {
    for (let i = 0; i < MAX_FILL_PAGES; i++) {
      if (token !== fillToken) return // 期间用户切换了分类/换源，丢弃本轮补齐
      if (currentPage.value >= pageCount.value) return // 已是最后一页

      await nextTick()
      const shell = scrollShellRef.value
      const grid = posterGridRef.value
      if (!shell || !grid) return
      // grid.scrollHeight: 内容总高度；shell.clientHeight: 可视高度
      // 内容高度 > 视口高度 → 滚动条已出现，无需再补
      if (grid.scrollHeight > shell.clientHeight) return

      const next = currentPage.value + 1
      try {
        const res = await getVideoList(currentTid.value, next)
        if (token !== fillToken) return
        if (!res?.list?.length) {
          // 拉到空页（CMS 返回 list=[]），把 pageCount 锁住避免后续无限滚动再发请求
          pageCount.value = currentPage.value
          return
        }
        videoList.value = [...videoList.value, ...res.list]
        currentPage.value = res.page || next
        pageCount.value = res.pageCount || pageCount.value
      } catch (e) {
        console.warn('[home] fill viewport page', next, 'error:', e)
        return
      }
    }
    // 达到 MAX_FILL_PAGES 后如果仍没铺满（4K 屏极端情况），放弃；
    // 用户实际滚动时 n-infinite-scroll 仍会接管后续加载。
  }
  finally {
    filling.value = false
  }
}

// 无限滚动加载下一页（naive-ui NInfiniteScroll 的 @load 需返回 Promise）
async function handleLoad() {
  if (!hasMore.value) return Promise.reject()
  if (loadingList.value || filling.value) return Promise.resolve()
  const myToken = fillToken
  try {
    const next = currentPage.value + 1
    const res = await getVideoList(currentTid.value, next)
    if (myToken !== fillToken) return Promise.resolve() // 旧请求丢弃
    if (res) {
      videoList.value = [...videoList.value, ...(res.list || [])]
      pageCount.value = res.pageCount || pageCount.value
      // 注意回退值必须是当前请求的页号：写成 || 1 会在 CMS 未返回 page 时把
      // 进度退回第一页，导致同一页被反复加载
      currentPage.value = res.page || next
    }
    return Promise.resolve()
  } catch (e) {
    console.error('[home] loadMore error:', e)
    return Promise.reject()
  }
}

watch(activeCategory, () => loadFirstPage())
// 换源：强制重载分类 + 刷新首页列表（activeCategory 可能仍是 REC_TAG，watch 不触发，需显式 loadFirstPage）
watch(currentAdapter, () => {
  loadCategories()
  loadFirstPage()
  nextTick(bindCategoryWheel)
})
onMounted(() => {
  loadCategories()
  loadFirstPage()
  nextTick(bindCategoryWheel)
  // 监听可视区尺寸：窗口变大时（用户拖窗口/全屏化/4K 屏）需要再补几页。
  // ResizeObserver 比 window.resize 更精准（容器本身尺寸变化才触发，不是视口本身）。
  nextTick(() => {
    if (scrollShellRef.value && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => fillViewportIfShort(fillToken))
      resizeObserver.observe(scrollShellRef.value)
    }
  })
})

// Home 是 keepAlive 的页面（router meta keepAlive: true），
// 从 Player/Detail 等页返回 Home 时不会重新 onMounted，但 onActivated 会触发。
// 此时需要重新评估可视区（用户可能从全屏 Player 回到小屏 Home）。
onActivated(() => {
  nextTick(() => fillViewportIfShort(fillToken))
})

// Desktop: translate vertical wheel to horizontal scroll while hovering the category tab bar
const categoryBarRef = ref<HTMLElement | null>(null)
let tabsScroller: HTMLElement | null = null

function onCategoryWheel(e: WheelEvent) {
  // Keep ctrl/meta + wheel (browser zoom) intact
  if (e.ctrlKey || e.metaKey) return
  const el = tabsScroller
  if (!el) return
  // While hovering the tab bar: block page vertical scroll, use the wheel for horizontal scrolling only
  e.preventDefault()
  const maxLeft = el.scrollWidth - el.clientWidth
  if (maxLeft <= 0) return
  const delta = e.deltaY || e.deltaX
  if (!delta) return
  const nextLeft = Math.min(Math.max(el.scrollLeft + delta, 0), maxLeft)
  if (nextLeft === el.scrollLeft) return
  el.scrollLeft = nextLeft
}

function bindCategoryWheel() {
  const bar = categoryBarRef.value
  if (!bar) return
  unbindCategoryWheel()
  tabsScroller = bar.querySelector<HTMLElement>('[data-tabs-scroller]')
    ?? bar.querySelector<HTMLElement>('[role="tablist"]')
  if (!tabsScroller) return
  bar.addEventListener('wheel', onCategoryWheel, { passive: false })
}

function unbindCategoryWheel() {
  categoryBarRef.value?.removeEventListener('wheel', onCategoryWheel)
  tabsScroller = null
}

onBeforeUnmount(() => {
  unbindCategoryWheel()
  resizeObserver?.disconnect()
  resizeObserver = null
})

function goSources() {
  // 端差异经 AppPlatformConfig 注入：desktop 默认去源管理，TV 注入配对引导
  const action = getAppPlatform().sourceEmptyAction ?? { label: '前往源管理', target: '/sources' }
  window.dispatchEvent(new CustomEvent('zplayer-nav', { detail: action.target }))
}
const sourceEmptyLabel = getAppPlatform().sourceEmptyAction?.label ?? '前往源管理'

/** 批次 H：onboarding 次级行内入口（capability 判定 desktop——有设置页可深链；TV 无设置页裁剪）。
 *  description/icon 供 redesign 空态备选卡路径使用（OD home-empty-state.html），classic 只消费 label。 */
const onboardSecondaryLinks = getAppPlatform().settingsNavigation === true
  ? [
      { label: '导入 TVBox 订阅', description: '已有 TVBox、影视仓或 LunaTV 配置？粘贴地址即可接入', target: '/settings?section=tvbox', icon: 'tvbox' as const },
      { label: '导入聚合插件', description: '通过聚合插件，批量导入现成的源合集与订阅', target: '/settings?section=sync', icon: 'plugin' as const },
    ]
  : []
function goOnboard(target: string) {
  window.dispatchEvent(new CustomEvent('zplayer-nav', { detail: target }))
}

/** 三轮审核修：导入链路只 importSites 不设 currentSiteId——「有源未选」要与「无源」分开说话 */
const siteCount = computed(() => siteStore.sites.length)

/** 空结果情境出口：分类无数据时给「回推荐 / 去换源」（单源换源无意义，多源才显示） */
const canBackRec = computed(() => activeCategory.value !== REC_TAG)
function backToRec() {
  activeCategory.value = REC_TAG
}
const hasSitesButNoneSelected = computed(() => siteCount.value > 0 && !currentAdapter.value)
</script>

<template>
  <div class="home -no-drag" :class="{ 'home--redesign': isRedesign }">
    <PageHeader v-if="!isRedesign" kicker="影视中心" title="首页" description="聚合多源影片，按分类快速浏览">
      <template #side>
        <!-- 发现入口（批次 G，用户反馈「再隐蔽一点」）：收起态正文零占用，
             入口只活在 header 这里——展开后正文渲染 DiscoverRail，收起按钮在 rail 头部 -->
        <button
          v-if="discoverStore.enabled && currentAdapter && discoverStore.collapsed"
          class="discover-entry"
          data-tv-focus
          title="展开首页发现（热榜 / 豆瓣分类）"
          @click="discoverStore.collapsed = false"
        >发现 ▾</button>
        <!-- 继续观看快捷入口（右上角下拉，不占首屏——2026-09-29 按用户反馈重构） -->
        <n-popover v-if="continueWatching.length" trigger="click" placement="bottom-end" :width="300" :show="cwOpen" @update:show="v => cwOpen = v">
          <template #trigger>
            <button class="cw-entry" data-tv-focus>
              继续观看
              <span class="cw-badge">{{ continueWatching.length }}</span>
            </button>
          </template>
          <template #header>
            <span class="cw-header">继续观看</span>
          </template>
          <div class="cw-list">
            <button
              v-for="item in continueWatching"
              :key="`${item.siteId}:${item.id}`"
              class="cw-item"
              @click="goHistoryPlay(item); cwOpen = false"
            >
              <span class="cw-item-name">{{ item.name }}</span>
              <span class="cw-item-meta">第{{ item.episodeIndex + 1 }}集 · {{ continuePercent(item) }}%</span>
            </button>
          </div>
        </n-popover>
        <span class="source-badge">
          <span class="source-dot"></span>
          {{ siteStore.currentSite?.name || '未选择源' }}
        </span>
      </template>
    </PageHeader>

    <!-- desktop 新版 Hero：放在无源空态之外，未配置 CMS 源时也能浏览豆瓣推荐 -->
    <component :is="HomeHero" v-if="isRedesign && HomeHero" />

    <!-- 未配置源：空态即引导（批次 H——不做向导：常驻可复得，加源成功后就地消散）。
         状态分支（三轮审核修）：导入链路不设 currentSiteId——「已有源但未选中」时
         文案必须指向侧栏选择，不能再说「不内置任何内容源」对刚导入的用户撒谎。
         批次 G：发现区块当空态首屏内容——没配源也有热榜可看，点条目引导去配源 -->
    <div v-if="!currentAdapter" class="empty-wrap">
      <DiscoverRail v-if="discoverStore.enabled && !isRedesign" variant="empty" />
      <!-- desktop redesign：OD home-empty-state.html 重设计空态（轨道 mark + 主 CTA + 备选路径卡） -->
      <HomeEmptyState
        v-if="isRedesign"
        :site-count="siteCount"
        :unselected="hasSitesButNoneSelected"
        :cta-label="sourceEmptyLabel"
        :secondary-links="onboardSecondaryLinks"
        @cta="goSources"
        @navigate="goOnboard"
      />
      <!-- TV classic：保留 n-empty 引导 -->
      <n-empty v-else :description="hasSitesButNoneSelected
        ? `已有 ${siteCount} 个源，去左侧边栏选择一个开始浏览`
        : 'zplayer 不内置任何内容源。源由你添加，数据只存在你的设备上。'">
        <template #extra>
          <div class="onboard-actions">
            <button v-if="!hasSitesButNoneSelected" class="btn-primary" data-tv-focus @click="goSources">{{ sourceEmptyLabel }}</button>
            <button
              v-for="l in onboardSecondaryLinks"
              v-show="!hasSitesButNoneSelected"
              :key="l.target"
              class="onboard-secondary"
              data-tv-focus
              @click="goOnboard(l.target)"
            >{{ l.label }}</button>
          </div>
        </template>
      </n-empty>
    </div>

    <template v-else>
      <!-- 发现区块（批次 G）：外部榜单内容层，不依赖任何配置源；设置里可关 -->
      <DiscoverRail v-if="discoverStore.enabled && !isRedesign" />

      <!-- 分类 tabs（desktop 经 platform.home.categoryNav 注入液态导航变体；缺省 TabBar 照旧） -->
      <div ref="categoryBarRef" class="category-bar">
        <component :is="CategoryNav" v-if="CategoryNav" :tabs="categoryTabs" v-model="activeCategory" />
        <TabBar v-else :tabs="categoryTabs" v-model="activeCategory" />
      </div>

      <!-- desktop redesign：栏目头（无 CMS 源时不出现，空态另有引导） -->
      <div v-if="isRedesign" class="home-section-head">
        <h2>最新更新</h2>
      </div>

      <!-- 错误提示 -->
      <div v-if="errorMsg" class="error-banner">{{ errorMsg }}</div>

      <!-- 首屏骨架屏 -->
      <div v-if="loadingList" class="scroll-area">
        <div class="skeleton-grid">
          <div v-for="i in SKELETON_COUNT" :key="i" class="skeleton-card">
            <n-skeleton animated height="0" :sharp="false" style="padding-bottom: 150%;" class="skeleton-img" />
            <n-skeleton animated text :repeat="2" class="skeleton-text" />
          </div>
        </div>
      </div>

      <!-- 空结果：用户手绘线稿的分层 SVG 空态（五组独立动画）+ 情境出口 -->
      <div v-else-if="!videoList.length" class="empty-state">
        <div class="empty-art" aria-hidden="true" v-html="emptyIllustration"></div>
        <p class="empty-caption">暂无内容</p>
        <div class="empty-actions">
          <button v-if="canBackRec" class="empty-btn is-primary" data-tv-focus @click="backToRec">回推荐</button>
          <button v-if="siteCount > 1" class="empty-btn" data-tv-focus @click="goSources">去换源</button>
        </div>
      </div>

      <!-- 无限滚动海报网格（scroll-shell 定高，n-infinite-scroll 内部滚动） -->
      <div v-else ref="scrollShellRef" class="scroll-shell">
        <n-infinite-scroll
          class="scroll-area"
          :distance="300"
          @load="handleLoad"
        >
          <div ref="posterGridRef" class="poster-grid">
            <VideoCard v-for="film in videoList" :key="film.id" :film="film" />
          </div>

          <!-- 加载更多骨架屏 -->
          <template #loading>
            <div class="loading-more">
              <n-skeleton v-for="i in SKELETON_COUNT" :key="i" animated height="0" :sharp="false" style="padding-bottom: 150%; border-radius: 12px;" />
            </div>
          </template>
        </n-infinite-scroll>
      </div>
    </template>
  </div>
</template>

<style scoped>
.home {
  /* 布局不依赖 Tailwind（desktop 未编译 utility 类）：两端统一为内部滚动 */
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-sizing: border-box;
  padding: 18px 24px 26px;
}

/* === 当前源 badge === */
.source-badge {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  max-width: 260px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.source-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-bg);
  flex-shrink: 0;
}

/* 批次 H：onboarding 分级入口——主 CTA + 次级行内（非对称层级，禁三等卡） */
.onboard-actions { display: flex; flex-direction: column; gap: 10px; align-items: center; }
.onboard-secondary {
  font-size: 13px;
  padding: 4px 12px;
  border: 1px solid var(--border-hover);
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary, inherit);
  cursor: pointer;
}
.onboard-secondary:hover { opacity: 1; border-color: var(--accent, #7c6ff0); background: var(--bg-hover, transparent); }
.empty-wrap {
  flex: 1;
  min-height: 0;
  display: flex;  align-items: center;
  justify-content: center;
}

/* 空结果（分类无数据）：单线稿少女（透明分层 SVG）+ 分部件错峰动画。
   深浅两套外观走 tokens.css 的 --empty-ink / --empty-halo / --empty-glow：
   深色是霓虹描边（双层 drop-shadow 柔光 + 暗色聚光），浅色是纸面墨线（无光晕 + 白色光池）。
   五组按 弧线→少女→波形→音符→星点 顺序错峰入场，入场完毕才接循环动画；
   transform-box: fill-box 让 transform-origin 相对各自元素而非整个画布 */
.empty-state {
  flex: 1;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
}
.empty-state::before {
  content: "";
  position: absolute;
  inset: 0;
  background: var(--empty-halo);
  pointer-events: none;
}
.empty-art {
  position: relative;
  /* SVG 根是 fill="currentColor"，墨色只在这里定义，深浅主题只换 --empty-ink */
  color: var(--empty-ink);
  filter: var(--empty-glow);
}
.empty-art :deep(svg) {
  display: block;
  width: 300px;
  height: auto;
}
/* fill 由 SVG 根的 currentColor 继承下来，stroke 再描一圈补足矢量化后的纤细感 */
.empty-art :deep(path) {
  stroke: currentColor;
  stroke-width: 2.4;
  stroke-linejoin: round;
}
.empty-art :deep(#zp-arc) {
  transform-box: fill-box;
  transform-origin: center;
  animation: part-in 1s ease both, empty-sway 7s ease-in-out 1.8s infinite;
}
.empty-art :deep(#zp-girl) {
  transform-box: fill-box;
  transform-origin: center;
  animation: part-in 1.2s ease 0.3s both, empty-float 5.5s ease-in-out 1.8s infinite;
}
.empty-art :deep(#zp-wave) {
  animation: part-in 1s ease 0.6s both;
}
/* 波形走中心线 polyline（pathLength=1 归一化）：dashoffset 1→0 逐笔画出、保持、→-1 从尾擦除 */
.empty-art :deep(#zp-wave polyline) {
  fill: none;
  stroke: currentColor;
  stroke-width: 3;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-dasharray: 1;
  animation: wave-draw 5.2s ease-in-out 2s infinite;
}
.empty-art :deep(#zp-note) {
  transform-box: fill-box;
  transform-origin: center;
  animation: part-in 1s ease 0.9s both, empty-nod 3.4s ease-in-out 2s infinite;
}
/* 星点逐颗差异化：入场与闪烁都按序错峰 */
.empty-art :deep(#zp-dots path) {
  animation: part-in 1s ease 1.2s both, empty-twinkle 3s ease-in-out 2.2s infinite;
}
.empty-art :deep(#zp-dots path:nth-of-type(2)) { animation-delay: 1.35s, 2.7s; }
.empty-art :deep(#zp-dots path:nth-of-type(3)) { animation-delay: 1.5s, 3.2s; }
.empty-art :deep(#zp-dots path:nth-of-type(4)) { animation-delay: 1.65s, 2.4s; }
.empty-art :deep(#zp-dots path:nth-of-type(5)) { animation-delay: 1.8s, 3.6s; }
.empty-art :deep(#zp-dots path:nth-of-type(6)) { animation-delay: 1.95s, 3s; }
/* 文案与出口先于插画入场（0.5s / 0.65s）：插画是装饰，可以慢慢画；
   按钮若等到 1.5s 才可见，TV 遥控器可能在看不见时就把焦点移上去了 */
.empty-actions {
  position: relative;
  display: flex;
  gap: 10px;
  animation: part-in 1s ease 0.65s both;
}
.empty-btn {
  font-size: 12px;
  padding: 5px 14px;
  border: 1px solid var(--border-hover);
  border-radius: 999px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.empty-btn:hover {
  border-color: var(--accent, #7c6ff0);
  color: var(--text-primary);
  background: var(--bg-hover, transparent);
}
.empty-btn.is-primary {
  border-color: var(--accent, #7c6ff0);
  color: var(--text-primary);
}
.empty-caption {
  position: relative;
  margin: 0;
  font-size: 14px;
  letter-spacing: 0.12em;
  color: var(--text-secondary);
  animation: part-in 1s ease 0.5s both;
}
@keyframes part-in {
  from { opacity: 0; transform: translateY(12px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes empty-float {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-7px); }
}
@keyframes empty-sway {
  0%, 100% { transform: rotate(0deg); }
  50% { transform: rotate(2.2deg); }
}
@keyframes wave-draw {
  0% { stroke-dashoffset: 1; }
  30% { stroke-dashoffset: 0; }
  62% { stroke-dashoffset: 0; }
  100% { stroke-dashoffset: -1; }
}
@keyframes empty-nod {
  0%, 100% { transform: translateY(0) rotate(0deg); }
  50% { transform: translateY(-5px) rotate(-4deg); }
}
@keyframes empty-twinkle {
  0%, 100% { opacity: 0.45; }
  50% { opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .empty-art :deep(#zp-girl),
  .empty-art :deep(#zp-arc),
  .empty-art :deep(#zp-wave),
  .empty-art :deep(#zp-wave polyline),
  .empty-art :deep(#zp-note),
  .empty-art :deep(#zp-dots path),
  .empty-actions,
  .empty-caption {
    animation: none;
  }
}

/* === 分类 bar（sticky 钉在顶部，滚动时内容从下方穿过） === */
.category-bar {
  position: sticky;
  top: 0;
  z-index: 20;
  margin-bottom: 10px;
  padding: 2px 0;
  background: var(--bg-base);
  flex-shrink: 0;
}

/* === 滚动区（scroll-shell 定高，n-infinite-scroll 在其内部滚动） === */
.scroll-shell {
  flex: 1;
  min-height: 0;
  display: flex;
}
.scroll-area {
  flex: 1;
  min-height: 0;
}

/* === 海报网格（auto-fill 自适应：列宽 ≥170px，窗口多宽铺几列，充分利用宽度） === */
.poster-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 12px;
}

/* === 骨架屏 === */
.skeleton-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 12px;
}
.skeleton-card {
  border-radius: var(--radius-lg);
  overflow: hidden;
  background: var(--bg-surface);
  border: 1px solid var(--border);
}
.skeleton-img {
  display: block;
  width: 100%;
  background: var(--skeleton-bg, rgba(255, 255, 255, 0.06));
}
.skeleton-text {
  padding: 10px 12px 12px;
}
.skeleton-card :deep(.n-skeleton) {
  background: var(--skeleton-bg, rgba(255, 255, 255, 0.06));
}
.loading-more {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 12px;
  margin-top: 12px;
  padding-bottom: 8px;
}
.loading-more :deep(.n-skeleton) {
  background: var(--skeleton-bg, rgba(255, 255, 255, 0.06));
}

.error-banner {
  flex-shrink: 0;
  padding: 10px 16px;
  margin-bottom: 12px;
  background: color-mix(in oklab, var(--danger) 10%, transparent);
  border: 1px solid color-mix(in oklab, var(--danger) 25%, transparent);
  border-radius: var(--radius-sm);
  color: var(--danger);
  font-size: 12px;
}

/* ─── 继续观看快捷入口（右上角下拉） ─── */
.cw-entry {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 6px 12px; border-radius: var(--radius-md);
  border: 1px solid var(--border); background: var(--bg-surface);
  color: var(--text-primary); font-size: 13px; cursor: pointer;
}

/* 发现入口（批次 G）：比继续观看更低调——无边框 ghost 小字，hover 才浮出底色 */
.discover-entry {
  display: inline-flex; align-items: center;
  padding: 6px 10px; border-radius: var(--radius-md);
  border: none; background: transparent;
  color: var(--text-muted); font-size: 12px; cursor: pointer;
  font-family: inherit; transition: all 0.15s;
}
.discover-entry:hover, .discover-entry.tv-focused {
  color: var(--accent); background: var(--bg-hover, transparent);
}
.cw-entry:hover { border-color: var(--accent); color: var(--accent); }
.cw-badge {
  min-width: 18px; height: 18px; border-radius: 9px; padding: 0 5px;
  background: var(--accent); color: #fff; font-size: 11px; font-weight: 700;
  display: inline-flex; align-items: center; justify-content: center;
}
.cw-header { font-size: 13px; font-weight: 700; color: var(--text-primary); }
.cw-list { display: flex; flex-direction: column; gap: 2px; }
.cw-item {
  display: flex; justify-content: space-between; gap: 10px; align-items: baseline;
  padding: 7px 10px; border: none; border-radius: var(--radius-sm);
  background: transparent; cursor: pointer; text-align: left; width: 100%;
}
.cw-item:hover { background: var(--bg-hover); }
.cw-item-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; color: var(--text-primary); }
.cw-item-meta { font-size: 11px; color: var(--text-muted); flex-shrink: 0; font-variant-numeric: tabular-nums; }

/* === desktop redesign（画板 ZPlayer Redesign）：仅 desktop 注入时生效 === */
.home--redesign { padding: var(--space-5) var(--space-7) var(--space-6); gap: var(--space-5); }
.home--redesign .home-section-head { flex-shrink: 0; display: flex; align-items: center; min-height: 28px; }
.home--redesign .home-section-head h2 { margin: 0; color: var(--text-primary); font-size: 16px; }
.home--redesign .category-bar { position: static; margin: 0; padding: 0; background: transparent; }
.home--redesign .category-bar :deep(.tab-bar) { gap: var(--space-2); padding: 0; border: 0; background: transparent; }
.home--redesign .category-bar :deep(.btn-action) { min-height: 32px; padding: 0 14px; border: 1px solid var(--border); border-radius: 999px; background: var(--bg-surface); color: var(--text-secondary); transition: background-color var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out); }
.home--redesign .category-bar :deep(.btn-action.active) { border-color: transparent; background: var(--accent-gradient); color: var(--on-primary); box-shadow: none; }
.home--redesign .poster-grid, .home--redesign .skeleton-grid, .home--redesign .loading-more { gap: var(--space-4); grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); }
.home--redesign :deep(.poster-card) { border: 1px solid var(--border); border-radius: 12px; background: var(--bg-surface); }
.home--redesign :deep(.poster-wrap) { border-radius: 11px 11px 0 0; }
.home--redesign :deep(.poster-card .title) { color: var(--text-primary); font-size: 13px; }
.home--redesign :deep(.poster-card .sub) { color: var(--text-secondary); font-size: 11px; }
/* redesign 空态内容较高（mark + CTA + 备选卡）：矮窗允许内滚。垂直居中用子件
   margin auto 而非 justify-content center——后者溢出时顶部裁切不可滚达 */
.home--redesign .empty-wrap { flex-direction: column; gap: var(--space-5); overflow-y: auto; justify-content: flex-start; }
.home--redesign .empty-wrap > .home-empty { margin-top: auto; margin-bottom: auto; }
</style>
