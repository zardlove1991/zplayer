<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NSelect } from 'naive-ui'
import { DISCOVER_DOUBAN_TAGS, fetchDoubanSubjects, useDiscoverStore } from '@zplayer/shared/video'
import type { DiscoverDoubanType, DiscoverItem } from '@zplayer/shared/video'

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
/* 天气稿 Current Conditions 同款：深海军蓝渐变面板，不铺照片——
   豆瓣只有竖版海报，铺图必然切脸或发糊；渐变面板 + 排版层级是设计稿自己的语言。 */
.home-hero { position: relative; flex: 0 0 168px; height: 168px; overflow: hidden; border: 1px solid var(--border); border-radius: 16px; background: linear-gradient(90deg, #15233B, #101A2C); color: #fff; }
.hero-content { position: absolute; left: var(--space-6); bottom: 18px; display: flex; flex-direction: column; align-items: flex-start; gap: 7px; }
.hero-kicker { color: #AAB3FF; font-size: 11px; letter-spacing: .04em; }
.hero-title { margin: 0; max-width: 560px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 28px; }
.hero-meta { display: flex; gap: var(--space-3); color: #B1BDCE; font-size: 12px; }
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
