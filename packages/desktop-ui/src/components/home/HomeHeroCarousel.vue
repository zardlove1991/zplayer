<!-- 首页 Hero 轮播（desktop redesign）：Naive UI n-carousel（fade）承载轮转，
     组件只负责配置消费与数据加载；配置面唯一 = home-hero store。
     悬停暂停 + KeepAlive 失活暂停两路折叠进 autoplay 计算属性——n-carousel 内部
     watchEffect(resetAutoplay) 对 prop 翻转自动停/走，不再手写 setInterval；
     页面隐藏/聚焦刻意不暂停（静默冻结=「没有自动轮播」观感，节流由 Chromium 兜底）；
     reduced-motion 不停轮播只压动画。fade 模式全部 slide 常驻 DOM（非当前片库内自带 pointer-events:none），
     大图按「当前 ±1 环形窗口」懒挂载省流量。 -->
<script setup lang="ts">
import { computed, onActivated, onDeactivated, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NCarousel, NCarouselItem } from 'naive-ui'
import { fetchDoubanSubjects, upgradeDoubanPosterUrl } from '@zplayer/shared/video'
import type { DiscoverItem } from '@zplayer/shared/video'
import { getAppPlatform } from '@zplayer/app-core/platform/context'
import { useHomeHeroStore, normalizeHeroCombos } from '@/stores/home-hero'
import type { HomeHeroCombo } from '@/stores/home-hero'

const heroStore = useHomeHeroStore()
const router = useRouter()

/** 每个组合取榜单前 5 条进轮播。 */
const SLIDES_PER_COMBO = 5

/** 轮播片：一条豆瓣条目 + 它所属的配置组合（kicker 按组合标注来源）。 */
interface Slide { item: DiscoverItem, combo: HomeHeroCombo }

const slides = ref<Slide[]>([])
const loading = ref(true)
const activeIndex = ref(0)
const failedCovers = ref(new Set<string>())
let generation = 0

const visible = computed(() => heroStore.enabled && (loading.value || slides.value.length > 0))

async function load() {
  const token = ++generation
  const combos = normalizeHeroCombos(heroStore.combos)
  if (!heroStore.enabled || combos.length === 0) {
    slides.value = []
    loading.value = false
    return
  }
  loading.value = true
  try {
    // 并行拉全部配置组合；单组合失败只丢该组（部分降级照常展示其余组合），
    // 全部失败 → 空列表 → 整块隐藏，沿批次 G「失败降级不做重试风暴」约定。
    const results = await Promise.all(combos.map(combo =>
      fetchDoubanSubjects(combo.type, combo.tag)
        .then(list => ({ combo, list }))
        .catch(() => ({ combo, list: [] as DiscoverItem[] })),
    ))
    if (token !== generation) return
    slides.value = results.flatMap(({ combo, list }) =>
      list.slice(0, SLIDES_PER_COMBO).map(item => ({ item, combo })),
    )
    failedCovers.value = new Set()
    activeIndex.value = 0
  } finally {
    if (token === generation) loading.value = false
  }
}

// 配置驱动：组合增删（deep watch，settings 面板改 combos）与总开关切换都重新加载；
// 旧轮晚到结果不落屏（generation 代际守卫）。
watch(() => heroStore.combos, load, { deep: true, immediate: true })
watch(() => heroStore.enabled, load)

// ─── 轮播暂停：只认悬停（用户拍板的唯一暂停交互）+ KeepAlive 失活 ───
// 刻意不做 页面隐藏/聚焦 暂停——两路都是静默冻结：窗口被其他窗盖一下（Windows 遮挡
// 即 document.hidden=true）、点过一次圆点（focusin），轮播就无声停摆，真机表现就是
// 「没有自动轮播」（CDP 实证）。后台资源消耗由 Chromium 定时器节流兜底。
const hovered = ref(false)
const active = ref(true)

const autoplay = computed(() =>
  active.value && !hovered.value && slides.value.length > 1,
)

onActivated(() => { active.value = true })
onDeactivated(() => { active.value = false })

/** fade 轮播全部 slide 常驻 DOM——大图按「当前 ±1（环形）」窗口懒挂，其余只渲染渐变底。 */
function shouldLoadImage(index: number): boolean {
  const total = slides.value.length
  if (total <= 2) return true
  const diff = Math.abs(index - activeIndex.value)
  return Math.min(diff, total - diff) <= 1
}

function slideKey(slide: Slide): string {
  return `${slide.combo.type}|${slide.combo.tag}|${slide.item.doubanId || slide.item.title}`
}

function searchSlide(slide: Slide) {
  router.push(`/search?q=${encodeURIComponent(slide.item.title)}`)
}

// 豆瓣分类接口给的是 s_ratio 小图（~130px 宽），hero 全宽横幅直接用会放大约 9 倍糊成色块；
// 同一路径存在 m/l 大图档，升到 l_ratio 后放大降到 ~2.5x。升级逻辑收编为 shared
// upgradeDoubanPosterUrl（S10，MarcoMovie 借鉴）。l 缺图时 @error 走渐变兜底。
function heroCoverUrl(item: DiscoverItem) {
  if (!item.cover) return ''
  const large = upgradeDoubanPosterUrl(item.cover)
  return !failedCovers.value.has(large) ? getAppPlatform().imageUrl(large) : ''
}
function markCoverFailed(url: string) {
  if (url) failedCovers.value = new Set(failedCovers.value).add(url)
}

// 圆点配色对齐旧版 hero（白系半透明 + active 实白）；形状/间距交给 n-carousel。
const heroCarouselTheme = {
  dotColor: 'rgba(255,255,255,.35)',
  dotColorActive: '#fff',
}
</script>

<template>
  <section
    v-if="visible"
    class="home-hero"
    aria-label="豆瓣推荐"
    aria-roledescription="轮播"
    @mouseenter="hovered = true"
    @mouseleave="hovered = false"
  >
    <div v-if="loading" class="hero-skeleton">正在加载豆瓣推荐…</div>
    <n-carousel
      v-else
      class="hero-carousel"
      :current-index="activeIndex"
      :autoplay="autoplay"
      :interval="6000"
      effect="fade"
      :show-dots="slides.length > 1"
      dot-type="line"
      :theme-overrides="heroCarouselTheme"
      @update:current-index="activeIndex = $event"
    >
      <n-carousel-item v-for="(slide, index) in slides" :key="slideKey(slide)">
        <div class="hero-slide">
          <img
            v-if="shouldLoadImage(index) && heroCoverUrl(slide.item)"
            class="hero-bg"
            :src="heroCoverUrl(slide.item)"
            alt=""
            @error="markCoverFailed(heroCoverUrl(slide.item))"
          >
          <div class="hero-scrim"></div>
          <div class="hero-content">
            <div class="hero-kicker">豆瓣 · {{ slide.combo.type === 'movie' ? '电影' : '剧集' }} · {{ slide.combo.tag }}</div>
            <h2 class="hero-title">{{ slide.item.title }}</h2>
            <div class="hero-meta">
              <span v-if="slide.item.rating" class="hero-rating">★ {{ slide.item.rating.toFixed(1) }}</span>
              <span v-if="slide.item.episodesInfo">{{ slide.item.episodesInfo }}</span>
            </div>
            <button type="button" class="hero-search" @click="searchSlide(slide)">查找片源</button>
          </div>
        </div>
      </n-carousel-item>
    </n-carousel>
  </section>
</template>

<style scoped>
.home-hero { position: relative; flex: 0 0 168px; height: 168px; overflow: hidden; border: 1px solid var(--border); border-radius: 16px; background: var(--accent-gradient); color: #fff; }
.hero-carousel { height: 100%; }
.hero-slide { position: relative; height: 100%; }
.hero-bg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: center 32%; }
.hero-scrim { position: absolute; inset: 0; background: linear-gradient(90deg, rgba(8,11,20,.96) 0%, rgba(8,11,20,.76) 48%, rgba(8,11,20,.12) 100%); }
.hero-content { position: absolute; left: var(--space-6); bottom: 18px; display: flex; flex-direction: column; align-items: flex-start; gap: 7px; }
.hero-kicker { color: #c9d2e3; font-size: 11px; }
.hero-title { margin: 0; max-width: 560px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 24px; }
.hero-meta { display: flex; gap: var(--space-3); color: #c9d2e3; font-size: 12px; }
.hero-rating { color: var(--rating); }
.hero-search { min-height: 36px; padding: 0 18px; border: 0; border-radius: 10px; background: var(--accent-gradient); color: var(--on-primary); font-weight: 700; cursor: pointer; }
.hero-search:active { transform: scale(.98); }
.home-hero button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.hero-skeleton { display: grid; place-items: center; height: 100%; background: var(--bg-elevated); color: var(--text-secondary); }
/* reduced-motion 只压动画不停轮播：n-carousel 过渡是内联样式，:deep(*) + !important
   才压得住（scoped 的 .home-hero * 选择器不带子组件内部元素的作用域属性，压不到轮播片） */
@media (prefers-reduced-motion: reduce) { .home-hero :deep(*) { transition: none !important; animation: none !important; } }
</style>
