<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NSelect } from 'naive-ui'
import { DISCOVER_DOUBAN_TAGS, fetchDoubanSubjects, useDiscoverStore } from '@zplayer/shared/video'
import type { DiscoverDoubanType, DiscoverItem } from '@zplayer/shared/video'
import { getAppPlatform } from '@zplayer/app-core/platform/context'

const store = useDiscoverStore()
const router = useRouter()
// 共享 store 的历史默认是 tv；仅未使用过豆瓣发现偏好时把 desktop Hero 初始化为 movie。
// 不改 shared 默认值，避免 TV classic 的发现首 tab 发生回归。
if (store.source !== 'douban') {
  store.doubanType = 'movie'
  store.doubanTag = '热门'
}
const items = ref<DiscoverItem[]>([])
const loading = ref(true)
const activeIndex = ref(0)
const failedCovers = ref(new Set<string>())
let generation = 0

const current = computed(() => items.value[activeIndex.value])
const visible = computed(() => loading.value || items.value.length > 0)

async function load() {
  const token = ++generation
  loading.value = true
  try {
    const list = await fetchDoubanSubjects(store.doubanType, store.doubanTag)
    if (token !== generation) return
    items.value = list.slice(0, 5)
    activeIndex.value = 0
    failedCovers.value = new Set()
  } catch {
    if (token === generation) items.value = []
  } finally {
    if (token === generation) loading.value = false
  }
}

function setType(type: DiscoverDoubanType) {
  if (store.doubanType === type) return
  store.doubanType = type
  if (!DISCOVER_DOUBAN_TAGS[type].includes(store.doubanTag)) {
    store.doubanTag = DISCOVER_DOUBAN_TAGS[type][0]!
  }
}

const tagOptions = computed(() => DISCOVER_DOUBAN_TAGS[store.doubanType].map(tag => ({ label: tag, value: tag })))

// 触发器覆写成与 hero 控件同套的胶囊暗底描边；下拉菜单本体不吃这份覆写，
// teleport 出去后跟随全局暗色主题渲染。形状按 Select themeOverrides prop 结构检查。
const heroSelectTheme = {
  peers: {
    InternalSelection: {
      borderRadius: '999px',
      color: 'rgba(8,11,20,.62)',
      colorActive: 'rgba(8,11,20,.62)',
      colorDisabled: 'rgba(8,11,20,.62)',
      border: '1px solid rgba(255,255,255,.2)',
      borderHover: '1px solid rgba(255,255,255,.4)',
      borderActive: '1px solid rgba(255,255,255,.55)',
      borderFocus: '1px solid rgba(255,255,255,.55)',
      textColor: '#fff',
      arrowColor: '#c9d2e3',
      heightMedium: '32px',
    },
  },
}

watch(() => [store.doubanType, store.doubanTag] as const, load, { immediate: true })

const hovered = ref(false)
const focused = ref(false)
const active = ref(true)
const reducedMotion = ref(false)
let timer: ReturnType<typeof setInterval> | undefined

function stopRotation() {
  if (timer) clearInterval(timer)
  timer = undefined
}
function syncRotation() {
  stopRotation()
  if (!active.value || document.hidden || hovered.value || focused.value || reducedMotion.value || items.value.length < 2) return
  timer = setInterval(() => {
    activeIndex.value = (activeIndex.value + 1) % items.value.length
  }, 6000)
}
function onVisibilityChange() {
  if (document.hidden) stopRotation()
  else syncRotation()
}

watch([items, hovered, focused, active, reducedMotion], syncRotation)
onMounted(() => {
  reducedMotion.value = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  document.addEventListener('visibilitychange', onVisibilityChange)
  syncRotation()
})
onActivated(() => { active.value = true })
onDeactivated(() => { active.value = false; stopRotation() })
onBeforeUnmount(() => {
  stopRotation()
  document.removeEventListener('visibilitychange', onVisibilityChange)
})

function searchCurrent() {
  if (current.value) router.push(`/search?q=${encodeURIComponent(current.value.title)}`)
}
// 豆瓣分类接口给的是 s_ratio 小图（~130px 宽），hero 全宽横幅直接用会放大约 9 倍糊成色块；
// 同一路径存在 m/l 大图档，升到 l_ratio 后放大降到 ~2.5x。l 缺图时 @error 走渐变兜底。
function heroCoverUrl(item: DiscoverItem) {
  if (!item.cover) return ''
  const large = item.cover.replace('/view/photo/s_ratio_poster/', '/view/photo/l_ratio_poster/')
  return !failedCovers.value.has(large) ? getAppPlatform().imageUrl(large) : ''
}
function markCoverFailed(url: string) {
  if (url) failedCovers.value = new Set(failedCovers.value).add(url)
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
    @focusin="focused = true"
    @focusout="focused = false"
  >
    <div v-if="loading" class="hero-skeleton">正在加载豆瓣推荐…</div>
    <template v-else-if="current">
      <img
        v-if="heroCoverUrl(current)"
        class="hero-bg"
        :src="heroCoverUrl(current)"
        alt=""
        @error="markCoverFailed(heroCoverUrl(current))"
      >
      <div class="hero-scrim"></div>
      <div class="hero-content">
        <div class="hero-kicker">豆瓣 · {{ store.doubanType === 'movie' ? '电影' : '剧集' }} · {{ store.doubanTag }}</div>
        <h2 class="hero-title">{{ current.title }}</h2>
        <div class="hero-meta">
          <span v-if="current.rating" class="hero-rating">★ {{ current.rating.toFixed(1) }}</span>
          <span v-if="current.episodesInfo">{{ current.episodesInfo }}</span>
        </div>
        <button type="button" class="hero-search" @click="searchCurrent">查找片源</button>
      </div>
      <div class="hero-controls">
        <button type="button" class="hero-type" :class="{ active: store.doubanType === 'movie' }" :aria-pressed="store.doubanType === 'movie'" @click="setType('movie')">电影</button>
        <button type="button" class="hero-type" :class="{ active: store.doubanType === 'tv' }" :aria-pressed="store.doubanType === 'tv'" @click="setType('tv')">剧集</button>
        <n-select
          v-model:value="store.doubanTag"
          class="hero-tag-select"
          :options="tagOptions"
          :consistent-menu-width="false"
          :theme-overrides="heroSelectTheme"
          aria-label="豆瓣分类"
          placement="bottom-end"
        />
      </div>
      <div class="hero-dots">
        <button
          v-for="(item, index) in items"
          :key="item.doubanId || item.title"
          type="button"
          class="hero-dot"
          :class="{ active: activeIndex === index }"
          :aria-label="`显示 ${item.title}`"
          :aria-current="activeIndex === index ? 'true' : undefined"
          @click="activeIndex = index"
        ></button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.home-hero { position: relative; flex: 0 0 168px; height: 168px; overflow: hidden; border: 1px solid var(--border); border-radius: 16px; background: var(--accent-gradient); color: #fff; }
.hero-bg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: center 32%; }
/* 天气页同款语言：照片全幅可见（均匀轻遮罩压暗，不吃掉画面），
   文字可读性靠底部局部渐变 + 文字阴影兜底，不再用左半边实心黑墙。 */
.hero-scrim { position: absolute; inset: 0; background: linear-gradient(0deg, rgba(8,11,20,.66) 0%, rgba(8,11,20,0) 62%), rgba(8,11,20,.46); }
.hero-content { position: absolute; left: var(--space-6); bottom: 18px; display: flex; flex-direction: column; align-items: flex-start; gap: 7px; }
.hero-kicker { color: #c9d2e3; font-size: 11px; text-shadow: 0 1px 10px rgba(8,11,20,.6); }
.hero-title { margin: 0; max-width: 560px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 24px; text-shadow: 0 2px 14px rgba(8,11,20,.6); }
.hero-meta { display: flex; gap: var(--space-3); color: #c9d2e3; font-size: 12px; text-shadow: 0 1px 8px rgba(8,11,20,.6); }
.hero-rating { color: var(--rating); }
.hero-search { min-height: 36px; padding: 0 18px; border: 0; border-radius: 10px; background: var(--accent-gradient); color: var(--on-primary); font-weight: 700; cursor: pointer; transition: transform var(--duration-fast) var(--ease-out); }
.hero-search:active { transform: scale(.98); }
.hero-controls { position: absolute; top: 14px; right: var(--space-4); display: flex; gap: var(--space-2); }
.hero-controls button { min-height: 32px; border: 1px solid rgba(255,255,255,.2); border-radius: 999px; background: rgba(8,11,20,.62); color: #fff; padding: 0 var(--space-3); cursor: pointer; transition: background var(--duration-fast) var(--ease-out), border-color var(--duration-fast) var(--ease-out); }
.hero-controls button:hover { border-color: rgba(255,255,255,.4); }
.hero-controls button.active { border-color: transparent; background: var(--accent-gradient); color: var(--on-primary); font-weight: 600; }
.hero-tag-select { width: 104px; }
.hero-dots { position: absolute; right: 18px; bottom: var(--space-4); display: flex; gap: 6px; }
.hero-dot { width: 20px; height: 20px; padding: 7px; border: 0; border-radius: 50%; background: transparent; cursor: pointer; }
.hero-dot::after { content: ''; display: block; width: 6px; height: 6px; border-radius: 3px; background: rgba(255,255,255,.35); }
.hero-dot.active::after { width: 14px; background: #fff; }
.home-hero button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.hero-skeleton { display: grid; place-items: center; height: 100%; background: var(--bg-elevated); color: var(--text-secondary); }
@media (prefers-reduced-motion: reduce) { .home-hero * { scroll-behavior: auto; transition: none; } }
</style>
