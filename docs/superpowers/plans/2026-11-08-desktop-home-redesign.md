# ZPlayer Desktop Home Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按 pen.dev 画板重构 desktop 首页，移除桌面「发现」，加入豆瓣分类 Hero 轮播、蓝紫主题与新版顶栏，同时保持 TV 和既有 CMS 业务不变。

**Architecture:** 共享 `app-core/views/Home.vue` 通过 `AppPlatformConfig.home` 接收 desktop 注入的 redesign 变体与 Hero 组件，默认 classic 路径不变。豆瓣数据继续走 shared discover client；桌面顶栏复用现有 TopBarHistory；主题通过共享 ThemeColorOption 与 CSS 语义令牌下发。

**Tech Stack:** Vue 3 `<script setup lang="ts">`、Pinia、Vue Router、Naive UI、Vitest、Vue Test Utils、CSS custom properties、Turborepo/pnpm。

**设计事实源:** `docs/superpowers/specs/2026-11-08-desktop-home-redesign-design.md`

---

## 文件地图

### 新增

- `packages/shared/src/video/__tests__/theme-color.test.ts`：蓝紫选项与旧主题回退契约。
- `packages/desktop-ui/src/composables/useThemeColor.test.ts`：CSS 变量注入测试。
- `packages/desktop-ui/src/components/settings/AppearanceSettings.test.ts`：渐变色卡与可访问性测试。
- `packages/desktop-ui/src/components/home/HomeHeroCarousel.vue`：豆瓣分类、五条轮播、暂停与搜索跳转。
- `packages/desktop-ui/src/components/home/HomeHeroCarousel.test.ts`：数据、轮播和交互测试。
- `packages/desktop-ui/src/components/home/HomeSearchBox.vue`：顶栏搜索与全局 Ctrl/Cmd+K。
- `packages/desktop-ui/src/components/home/HomeSearchBox.test.ts`：提交与快捷键测试。
- `packages/desktop-ui/src/components/home/HomeVariant.test.ts`：共享 Home 的 classic/redesign 分支测试。
- `packages/desktop-ui/src/components/TopBarHistory.test.ts`：expanded 续播入口测试。
- `packages/desktop-ui/src/views/settings-sections.ts`：设置 section 白名单与深链解析。
- `packages/desktop-ui/src/views/settings-sections.test.ts`：discover 旧深链回退测试。
- `packages/desktop-ui/src/components/SettingsNav.test.ts`：首页发现入口移除测试。

### 修改

- `packages/shared/src/video/stores/setting.ts`：主题选项增加可选 `secondary`，加入 `blue-violet`。
- `packages/app-core/src/composables/useThemeColor.ts`：注入第二强调色与渐变。
- `packages/app-core/src/styles/tokens.css`：补充 accent-text、rating、间距和动效令牌。
- `packages/app-core/src/platform/context.ts`：增加 `home` 平台配置。
- `packages/app-core/src/views/Home.vue`：增加 classic/redesign 渲染分支和新版样式。
- `packages/desktop-ui/src/bootstrap/createDesktopApp.ts`：注入 HomeHeroCarousel 与 redesign 变体。
- `packages/desktop-ui/src/App.vue`：接入首页标题、搜索、expanded 续播入口和 64px 顶栏。
- `packages/desktop-ui/src/components/TopBarHistory.vue`：增加 expanded 展示属性。
- `packages/desktop-ui/src/components/Sidebar.vue`：应用 232px 侧栏与渐变选中态。
- `packages/desktop-ui/src/components/settings/AppearanceSettings.vue`：原生 button 色卡与蓝紫渐变预览。
- `packages/desktop-ui/src/components/SettingsNav.vue`：删除首页发现导航。
- `packages/desktop-ui/src/views/Settings.vue`：使用共享 section 解析并删除 DiscoverSettings 分支。
- `packages/desktop-ui/src/style.css`：中文字体栈与新版桌面壳基础样式。

---

### Task 1: 蓝紫主题选项与语义令牌

**Files:**
- Modify: `packages/shared/src/video/stores/setting.ts:6-26`
- Modify: `packages/app-core/src/composables/useThemeColor.ts:14-28`
- Modify: `packages/app-core/src/styles/tokens.css:6-67`
- Modify: `packages/desktop-ui/src/components/settings/AppearanceSettings.vue`
- Test: `packages/shared/src/video/__tests__/theme-color.test.ts`
- Test: `packages/desktop-ui/src/composables/useThemeColor.test.ts`
- Test: `packages/desktop-ui/src/components/settings/AppearanceSettings.test.ts`

- [ ] **Step 1: 写主题选项失败测试**

创建 `packages/shared/src/video/__tests__/theme-color.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { themeColorOptions } from '../stores/setting'

describe('themeColorOptions', () => {
  it('提供画板一致的蓝紫主题', () => {
    const option = themeColorOptions.find(item => item.value === 'blue-violet')
    expect(option).toMatchObject({
      name: '蓝紫',
      primary: '#4F7CFF',
      secondary: '#8A5CFF',
      onPrimary: '#080B14',
    })
  })

  it('旧主题不配置第二色，由运行时回退为主色', () => {
    const legacy = themeColorOptions.filter(item => item.value !== 'blue-violet')
    expect(legacy).toHaveLength(8)
    expect(legacy.every(item => item.secondary === undefined)).toBe(true)
  })
})
```

- [ ] **Step 2: 运行并确认失败**

Run: `pnpm --filter @zplayer/shared exec vitest run src/video/__tests__/theme-color.test.ts`
Expected: FAIL，`toMatchObject` 找不到 `blue-violet`。

- [ ] **Step 3: 增加可选第二色和蓝紫选项**

在 `ThemeColorOption` 增加：

```ts
  /** 第二强调色；缺省由 useThemeColor 回退为 primary，旧主题保持单色。 */
  secondary?: string;
```

在 `themeColorOptions` 末尾增加：

```ts
  { name: '蓝紫', value: 'blue-violet', primary: '#4F7CFF', secondary: '#8A5CFF', onPrimary: '#080B14' },
```

- [ ] **Step 4: 写 CSS 变量注入失败测试**

创建 `packages/desktop-ui/src/composables/useThemeColor.test.ts`：

```ts
// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useSettingStore } from '@zplayer/shared/video'
import { useThemeColor } from '@zplayer/app-core/composables/useThemeColor'

beforeEach(() => {
  const pinia = createPinia()
  setActivePinia(pinia)
  document.documentElement.removeAttribute('style')
})

it('蓝紫主题注入第二色和渐变', () => {
  const store = useSettingStore()
  store.setThemeColor('blue-violet')
  useThemeColor()
  const style = document.documentElement.style
  expect(style.getPropertyValue('--accent')).toBe('#4F7CFF')
  expect(style.getPropertyValue('--accent-secondary')).toBe('#8A5CFF')
  expect(style.getPropertyValue('--accent-gradient')).toBe('linear-gradient(90deg, #4F7CFF, #8A5CFF)')
  expect(style.getPropertyValue('--on-primary')).toBe('#080B14')
})

it('旧主题第二色回退为主色', () => {
  const store = useSettingStore()
  store.setThemeColor('green')
  useThemeColor()
  const style = document.documentElement.style
  expect(style.getPropertyValue('--accent-secondary')).toBe('#10b981')
  expect(style.getPropertyValue('--accent-gradient')).toBe('linear-gradient(90deg, #10b981, #10b981)')
})
```

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/composables/useThemeColor.test.ts`
Expected: FAIL，两个新增变量为空字符串。

- [ ] **Step 5: 实现变量注入与共享令牌**

在 `useThemeColor.apply` 中，`hex` / `onPrimary` 之后计算并写入：

```ts
    const secondary = opt?.secondary || hex
    withViewTransition(() => {
      const root = document.documentElement
      root.style.setProperty('--accent', hex)
      root.style.setProperty('--accent-secondary', secondary)
      root.style.setProperty('--accent-gradient', `linear-gradient(90deg, ${hex}, ${secondary})`)
      root.style.setProperty('--on-primary', onPrimary)
      root.style.setProperty('--accent-hover', 'color-mix(in oklab, ' + hex + ' 92%, white)')
      root.style.setProperty('--accent-pressed', 'color-mix(in oklab, ' + hex + ' 88%, black)')
      root.style.setProperty('--accent-glow', 'color-mix(in oklab, ' + hex + ' 35%, transparent)')
      root.style.setProperty('--accent-bg', 'color-mix(in oklab, ' + hex + ' 12%, transparent)')
    })
```

删除旧的单独 `withViewTransition` 包裹，避免同一次 apply 执行两次。`tokens.css :root` 增加：

```css
  --accent-secondary: var(--accent);
  --accent-gradient: linear-gradient(90deg, var(--accent), var(--accent-secondary));
  --accent-text: var(--accent);
  --rating: #ffc94d;
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 20px;
  --space-6: 24px;
  --space-7: 28px;
  --duration-fast: 150ms;
  --duration-base: 250ms;
  --ease-out: cubic-bezier(0.2, 0.7, 0.2, 1);
```

`html[data-theme="light"]` 增加：

```css
  --accent-text: color-mix(in oklab, var(--accent) 72%, #17233f);
```

- [ ] **Step 6: 写色卡可访问性失败测试**

创建 `AppearanceSettings.test.ts`，使用 happy-dom、真实 Pinia，挂载后断言：

```ts
// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'
import { useSettingStore } from '@zplayer/shared/video'
import AppearanceSettings from './AppearanceSettings.vue'

beforeEach(() => {
  const pinia = createPinia()
  setActivePinia(pinia)
})

it('蓝紫色卡是带名称和选中态的按钮', async () => {
  const store = useSettingStore()
  store.setThemeColor('blue-violet')
  const wrapper = mount(AppearanceSettings)
  const swatch = wrapper.get('button[aria-label="蓝紫"]')
  expect(swatch.attributes('aria-pressed')).toBe('true')
  expect(swatch.attributes('style')).toContain('linear-gradient')
  await swatch.trigger('click')
  expect(store.themeColorValue).toBe('blue-violet')
  wrapper.unmount()
})
```

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/components/settings/AppearanceSettings.test.ts`
Expected: FAIL，当前色卡是 div。

- [ ] **Step 7: 实现原生渐变色卡**

在 AppearanceSettings script 增加：

```ts
function swatchBackground(opt: { primary: string, secondary?: string }) {
  return opt.secondary
    ? `linear-gradient(135deg, ${opt.primary} 0 50%, ${opt.secondary} 50% 100%)`
    : opt.primary
}
```

把色卡 div 替换为：

```vue
        <button
          v-for="opt in themeOptions"
          :key="opt.value"
          type="button"
          class="swatch"
          :class="{ active: current === opt.value }"
          :style="{ background: swatchBackground(opt) }"
          :aria-label="opt.name"
          :aria-pressed="current === opt.value"
          :title="opt.name"
          @click="setTheme(opt.value)"
        ></button>
```

为 button 清零默认文字/字体外观，并添加 `.swatch:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }`，保留已有 `.swatch` 尺寸。

- [ ] **Step 8: 运行 Task 1 测试并提交**

Run:

```bash
pnpm --filter @zplayer/shared exec vitest run src/video/__tests__/theme-color.test.ts
pnpm --filter @zplayer/desktop-ui exec vitest run src/composables/useThemeColor.test.ts src/components/settings/AppearanceSettings.test.ts
pnpm --filter @zplayer/desktop-ui typecheck
```

Expected: 全部 PASS，typecheck 0 error。

```bash
git add packages/shared/src/video/stores/setting.ts packages/shared/src/video/__tests__/theme-color.test.ts packages/app-core/src/composables/useThemeColor.ts packages/app-core/src/styles/tokens.css packages/desktop-ui/src/components/settings/AppearanceSettings.vue packages/desktop-ui/src/components/settings/AppearanceSettings.test.ts packages/desktop-ui/src/composables/useThemeColor.test.ts
git commit -m "feat(theme): 新增蓝紫主题与语义渐变令牌"
```

---

### Task 2: 豆瓣 HomeHeroCarousel

**Files:**
- Create: `packages/desktop-ui/src/components/home/HomeHeroCarousel.vue`
- Test: `packages/desktop-ui/src/components/home/HomeHeroCarousel.test.ts`

- [ ] **Step 1: 写数据、轮播与导航失败测试**

创建测试文件，mock 豆瓣请求与 router，使用真实 discover store：

```ts
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'

const mocks = vi.hoisted(() => ({ fetchDoubanSubjects: vi.fn(), push: vi.fn() }))
vi.mock('@zplayer/shared/video', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, fetchDoubanSubjects: mocks.fetchDoubanSubjects }
})
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, useRouter: () => ({ push: mocks.push }) }
})

import { defineComponent, nextTick, ref } from 'vue'
import { useDiscoverStore } from '@zplayer/shared/video'
import HomeHeroCarousel from './HomeHeroCarousel.vue'

const items = Array.from({ length: 6 }, (_, index) => ({
  rank: index + 1,
  title: `影片${index + 1}`,
  rating: 8.8,
  cover: `https://img.example/${index + 1}.jpg`,
  episodesInfo: '更新至12集',
}))
let wrapper: ReturnType<typeof mount> | undefined

beforeEach(() => {
  vi.useFakeTimers()
  setActivePinia(createPinia())
  mocks.fetchDoubanSubjects.mockReset().mockResolvedValue(items)
  mocks.push.mockReset()
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('HomeHeroCarousel', () => {
  it('截断五条并每六秒切换，悬停暂停', async () => {
    wrapper = mount(HomeHeroCarousel)
    await flushPromises()
    expect(mocks.fetchDoubanSubjects).toHaveBeenCalledWith('movie', '热门')
    expect(wrapper.findAll('.hero-dot')).toHaveLength(5)
    expect(wrapper.text()).toContain('影片1')
    await vi.advanceTimersByTimeAsync(6000)
    expect(wrapper.text()).toContain('影片2')
    await wrapper.trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(12000)
    expect(wrapper.text()).toContain('影片2')
  })

  it('点击查找片源进入跨源搜索', async () => {
    wrapper = mount(HomeHeroCarousel)
    await flushPromises()
    await wrapper.get('.hero-search').trigger('click')
    expect(mocks.push).toHaveBeenCalledWith('/search?q=%E5%BD%B1%E7%89%871')
  })

  it('请求失败时卸载 Hero 内容', async () => {
    mocks.fetchDoubanSubjects.mockRejectedValue(new Error('频控'))
    wrapper = mount(HomeHeroCarousel)
    await flushPromises()
    expect(wrapper.find('.home-hero').exists()).toBe(false)
  })
})
```

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/components/home/HomeHeroCarousel.test.ts`
Expected: FAIL，组件文件不存在。

- [ ] **Step 2: 实现数据加载和分类状态**

组件 script 使用以下状态与加载函数：

```ts
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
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

watch(() => [store.doubanType, store.doubanTag] as const, load, { immediate: true })
```

- [ ] **Step 3: 实现可暂停轮播**

在同一 script 增加：

```ts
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
```

增加导航与封面方法：

```ts
function searchCurrent() {
  if (current.value) router.push(`/search?q=${encodeURIComponent(current.value.title)}`)
}
function coverUrl(item: DiscoverItem) {
  return item.cover && !failedCovers.value.has(item.cover)
    ? getAppPlatform().imageUrl(item.cover)
    : ''
}
function markCoverFailed(url: string) {
  failedCovers.value = new Set(failedCovers.value).add(url)
}
```

- [ ] **Step 4: 实现模板和固定尺寸样式**

模板使用：

```vue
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
        v-if="coverUrl(current)"
        class="hero-bg"
        :src="coverUrl(current)"
        alt=""
        @error="markCoverFailed(current.cover!)"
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
        <button type="button" :aria-pressed="store.doubanType === 'movie'" @click="setType('movie')">电影</button>
        <button type="button" :aria-pressed="store.doubanType === 'tv'" @click="setType('tv')">剧集</button>
        <label>
          <span class="sr-only">豆瓣分类</span>
          <select v-model="store.doubanTag" aria-label="豆瓣分类">
            <option v-for="tag in DISCOVER_DOUBAN_TAGS[store.doubanType]" :key="tag" :value="tag">{{ tag }}</option>
          </select>
        </label>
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
```

样式以这些完整规则为基础：

```css
.home-hero { position: relative; flex: 0 0 168px; height: 168px; overflow: hidden; border: 1px solid var(--border); border-radius: 16px; background: var(--accent-gradient); color: #fff; }
.hero-bg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: center 28%; }
.hero-scrim { position: absolute; inset: 0; background: linear-gradient(90deg, rgba(8,11,20,.96) 0%, rgba(8,11,20,.76) 48%, rgba(8,11,20,.12) 100%); }
.hero-content { position: absolute; left: var(--space-6); bottom: 18px; display: flex; flex-direction: column; align-items: flex-start; gap: 7px; }
.hero-kicker { color: #c9d2e3; font-size: 11px; }
.hero-title { margin: 0; max-width: 560px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 24px; }
.hero-meta { display: flex; gap: var(--space-3); color: #c9d2e3; font-size: 12px; }
.hero-rating { color: var(--rating); }
.hero-search { min-height: 36px; padding: 0 18px; border: 0; border-radius: 10px; background: var(--accent-gradient); color: var(--on-primary); font-weight: 700; cursor: pointer; transition: transform var(--duration-fast) var(--ease-out); }
.hero-search:active { transform: scale(.98); }
.hero-controls { position: absolute; top: 14px; right: var(--space-4); display: flex; gap: var(--space-2); }
.hero-controls button, .hero-controls select { min-height: 32px; border: 1px solid rgba(255,255,255,.2); border-radius: 999px; background: rgba(8,11,20,.62); color: #fff; padding: 0 var(--space-3); }
.hero-dots { position: absolute; right: 18px; bottom: var(--space-4); display: flex; gap: 6px; }
.hero-dot { width: 20px; height: 20px; padding: 7px; border: 0; border-radius: 50%; background: transparent; cursor: pointer; }
.hero-dot::after { content: ''; display: block; width: 6px; height: 6px; border-radius: 3px; background: rgba(255,255,255,.35); }
.hero-dot.active::after { width: 14px; background: #fff; }
.home-hero button:focus-visible, .home-hero select:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.hero-skeleton { display: grid; place-items: center; height: 100%; background: var(--bg-elevated); color: var(--text-secondary); }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0,0,0,0); }
@media (prefers-reduced-motion: reduce) { .home-hero * { scroll-behavior: auto; transition: none; } }
```

- [ ] **Step 5: 补充分类、代际、暂停与降级测试**

在测试 describe 中增加：

```ts
  it('切到剧集时钳到剧集首标签并重新加载', async () => {
    wrapper = mount(HomeHeroCarousel)
    await flushPromises()
    await wrapper.get('button[aria-pressed="false"]').trigger('click')
    await flushPromises()
    expect(mocks.fetchDoubanSubjects).toHaveBeenLastCalledWith('tv', '热门')
  })

  it('旧请求后返回时不会覆盖新分类', async () => {
    let resolveStale!: (value: typeof items) => void
    const stale = new Promise<typeof items>((resolve) => { resolveStale = resolve })
    const latest = items.map((item, index) => ({ ...item, title: `新剧${index + 1}` }))
    mocks.fetchDoubanSubjects
      .mockResolvedValueOnce(items)
      .mockImplementationOnce(() => stale)
      .mockResolvedValueOnce(latest)
    wrapper = mount(HomeHeroCarousel)
    await flushPromises()
    await wrapper.get('button[aria-pressed="false"]').trigger('click')
    const store = useDiscoverStore()
    store.doubanType = 'movie'
    await flushPromises()
    expect(wrapper.text()).toContain('新剧1')
    resolveStale(items)
    await flushPromises()
    expect(wrapper.text()).toContain('新剧1')
  })

  it('圆点、焦点和页面隐藏都遵守轮播暂停规则', async () => {
    wrapper = mount(HomeHeroCarousel)
    await flushPromises()
    await wrapper.findAll('.hero-dot')[2]!.trigger('click')
    expect(wrapper.text()).toContain('影片3')
    await wrapper.trigger('focusin')
    await vi.advanceTimersByTimeAsync(6000)
    expect(wrapper.text()).toContain('影片3')
    await wrapper.trigger('focusout')
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(6000)
    expect(wrapper.text()).toContain('影片3')
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(6000)
    expect(wrapper.text()).toContain('影片4')
  })

  it('KeepAlive deactivated 期间不轮播，激活后保留原项', async () => {
    const show = ref(true)
    const Host = defineComponent({
      components: { HomeHeroCarousel },
      setup: () => ({ show }),
      template: '<KeepAlive><HomeHeroCarousel v-if="show" /></KeepAlive>',
    })
    wrapper = mount(Host)
    await flushPromises()
    show.value = false
    await nextTick()
    await vi.advanceTimersByTimeAsync(12000)
    show.value = true
    await nextTick()
    await flushPromises()
    expect(wrapper.text()).toContain('影片1')
  })

  it('封面失败退化为渐变，空列表隐藏', async () => {
    wrapper = mount(HomeHeroCarousel)
    await flushPromises()
    await wrapper.get('.hero-bg').trigger('error')
    expect(wrapper.find('.hero-bg').exists()).toBe(false)
    expect(wrapper.find('.home-hero').exists()).toBe(true)
    wrapper.unmount()
    mocks.fetchDoubanSubjects.mockResolvedValue([])
    wrapper = mount(HomeHeroCarousel)
    await flushPromises()
    expect(wrapper.find('.home-hero').exists()).toBe(false)
  })

  it('reduced-motion 下不自动切换', async () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({
      matches: true,
      addEventListener() {},
      removeEventListener() {},
    } as unknown as MediaQueryList)
    wrapper = mount(HomeHeroCarousel)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(12000)
    expect(wrapper.text()).toContain('影片1')
  })
```

运行并修正真实组件行为，若 `window.matchMedia` 被 stub 而影响 useViewTransition，不在本测试修改全局主题。

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/components/home/HomeHeroCarousel.test.ts`
Expected: 全部 PASS。

- [ ] **Step 6: 提交**

```bash
git add packages/desktop-ui/src/components/home/HomeHeroCarousel.vue packages/desktop-ui/src/components/home/HomeHeroCarousel.test.ts
git commit -m "feat(home): 新增豆瓣分类 Hero 轮播"
```

---

### Task 3: 共享 Home 的 redesign 变体

**Files:**
- Modify: `packages/app-core/src/platform/context.ts:64-100`
- Modify: `packages/app-core/src/views/Home.vue`
- Modify: `packages/desktop-ui/src/bootstrap/createDesktopApp.ts`
- Test: `packages/app-core/src/platform/context.test.ts`
- Test: `packages/desktop-ui/src/components/home/HomeVariant.test.ts`

- [ ] **Step 1: 写平台配置失败测试**

在 `context.test.ts` 增加：

```ts
it('home 缺省为 classic 语义，desktop 可注入 redesign Hero', () => {
  expect(getAppPlatform().home).toBeUndefined()
  const Hero = { template: '<div />' }
  setAppPlatform({ home: { variant: 'redesign', hero: Hero } })
  expect(getAppPlatform().home).toEqual({ variant: 'redesign', hero: Hero })
})
```

在 beforeEach 增加 `home: undefined` 重置。运行：

Run: `pnpm type-check`
Expected: FAIL，测试中的对象字面量报 `home` 不是已知 `Partial<AppPlatformConfig>` 属性；这一步先用类型契约锁定注入缝，运行时断言在 Step 5 通过。

- [ ] **Step 2: 定义 Home 平台配置并注入**

`context.ts` 顶部使用 type import，接口增加：

```ts
import type { Component } from 'vue'

export interface HomePlatformHooks {
  variant: 'redesign'
  hero: Component
}
```

`AppPlatformConfig` 增加：

```ts
  /** 首页变体；缺省保持 TV/classic，desktop 注入 redesign 与专属 Hero。 */
  home?: HomePlatformHooks
```

`createDesktopApp.ts` 导入：

```ts
import HomeHeroCarousel from '../components/home/HomeHeroCarousel.vue'
```

`setAppPlatform({...})` 增加：

```ts
  home: { variant: 'redesign', hero: HomeHeroCarousel },
```

- [ ] **Step 3: 写 Home 两分支失败测试**

创建 `HomeVariant.test.ts`，mock 所有 CMS 数据为空并 stub Naive UI：

```ts
// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'

const mocks = vi.hoisted(() => ({
  adapter: null as object | null,
  getCategories: vi.fn(),
  getVideoList: vi.fn(),
}))

vi.mock('@zplayer/shared/video', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    useSource: () => ({ currentAdapter: ref(mocks.adapter), switchSite: vi.fn() }),
    useFilm: () => ({ getCategories: mocks.getCategories, getVideoList: mocks.getVideoList }),
    useHistoryStore: () => ({ history: [] }),
    useDiscoverStore: () => ({ enabled: true, collapsed: false }),
  }
})
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, useRouter: () => ({ push: vi.fn() }) }
})

import Home from '@zplayer/app-core/views/Home.vue'
import { setAppPlatform } from '@zplayer/app-core/platform/context'

let wrapper: ReturnType<typeof mount> | undefined
const HeroStub = { name: 'HeroStub', template: '<div class="hero-stub">豆瓣轮播</div>' }
const DiscoverStub = { name: 'DiscoverRail', template: '<div class="discover-stub">旧发现</div>' }
const InfiniteStub = { name: 'NInfiniteScroll', template: '<div><slot /></div>' }
const VideoStub = { name: 'VideoCard', props: ['film'], template: '<div class="video-stub">{{ film.name }}</div>' }

beforeEach(() => {
  setActivePinia(createPinia())
  mocks.adapter = null
  mocks.getCategories.mockReset().mockResolvedValue([])
  mocks.getVideoList.mockReset().mockResolvedValue({ list: [], page: 1, pageCount: 1 })
  setAppPlatform({ home: undefined, settingsNavigation: true })
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.restoreAllMocks()
  setAppPlatform({ home: undefined })
})

function mountHome() {
  return mount(Home, { global: { stubs: { DiscoverRail: DiscoverStub, VideoCard: VideoStub, NInfiniteScroll: InfiniteStub, NEmpty: true, NPopover: true } } })
}

it('redesign 渲染 Hero 且不渲染发现与旧页头', () => {
  setAppPlatform({ home: { variant: 'redesign', hero: HeroStub } })
  wrapper = mountHome()
  expect(wrapper.find('.hero-stub').exists()).toBe(true)
  expect(wrapper.find('.discover-stub').exists()).toBe(false)
  expect(wrapper.find('.discover-entry').exists()).toBe(false)
})

it('classic 保留旧发现与页头', () => {
  wrapper = mountHome()
  expect(wrapper.find('.discover-stub').exists()).toBe(true)
  expect(wrapper.find('.page-header').exists()).toBe(true)
  expect(wrapper.find('.hero-stub').exists()).toBe(false)
})

it('redesign 保留下方 CMS 分类、网格与无限滚动', async () => {
  setAppPlatform({ home: { variant: 'redesign', hero: HeroStub } })
  mocks.adapter = {}
  mocks.getCategories.mockResolvedValue([{ id: 'c1', name: '电影' }])
  mocks.getVideoList.mockImplementation((_tid: string, page: number) => Promise.resolve({
    list: [{ id: `v${page}`, name: `CMS影片${page}` }],
    page,
    pageCount: 3,
  }))
  // happy-dom 无布局：固定为「内容已铺满」，避免 onMounted 的补页逻辑抢先加载第二页。
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(800)
  wrapper = mountHome()
  await flushPromises()
  expect(wrapper.text()).toContain('电影')
  expect(wrapper.text()).toContain('CMS影片1')
  await wrapper.findComponent(InfiniteStub).vm.$emit('load')
  await flushPromises()
  expect(mocks.getVideoList).toHaveBeenLastCalledWith('', 2)
  expect(wrapper.text()).toContain('CMS影片2')
})
```

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/components/home/HomeVariant.test.ts`
Expected: redesign 用例 FAIL。

- [ ] **Step 4: 接入 Home 分支**

Home script 增加：

```ts
const homeHooks = getAppPlatform().home
const isRedesign = homeHooks?.variant === 'redesign'
const HomeHero = homeHooks?.hero
```

根节点改为：

```vue
  <div class="home -no-drag" :class="{ 'home--redesign': isRedesign }">
```

`PageHeader` 改为 `v-if="!isRedesign"`。Hero 放在 PageHeader 之后、空态判断之前：

```vue
    <component :is="HomeHero" v-if="isRedesign && HomeHero" />
```

三处 DiscoverRail 的条件分别增加 `!isRedesign`；不要删除 classic 代码。`template v-else` 内、分类 tabs 之前保留 CMS 逻辑，分类后增加：

```vue
      <div v-if="isRedesign" class="home-section-head">
        <h2>最新更新</h2>
      </div>
```

新版样式增加：

```css
.home--redesign { padding: var(--space-5) var(--space-7) var(--space-6); gap: 18px; }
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
.home--redesign .onboard-secondary { color: var(--accent-text); }
.home--redesign .empty-wrap { flex-direction: column; gap: var(--space-5); }
```

- [ ] **Step 5: 运行变体与回归测试并提交**

Run:

```bash
pnpm --filter @zplayer/app-core exec vitest run src/platform/context.test.ts
pnpm --filter @zplayer/desktop-ui exec vitest run src/components/home/HomeVariant.test.ts src/components/home/HomeHeroCarousel.test.ts
pnpm --filter @zplayer/desktop-ui typecheck
```

Expected: 全部 PASS。

```bash
git add packages/app-core/src/platform/context.ts packages/app-core/src/platform/context.test.ts packages/app-core/src/views/Home.vue packages/desktop-ui/src/bootstrap/createDesktopApp.ts packages/desktop-ui/src/components/home/HomeVariant.test.ts
git commit -m "feat(home): 接入 desktop redesign 首页变体"
```

---

### Task 4: 首页顶栏搜索与续播入口

**Files:**
- Create: `packages/desktop-ui/src/components/home/HomeSearchBox.vue`
- Create: `packages/desktop-ui/src/components/home/HomeSearchBox.test.ts`
- Modify: `packages/desktop-ui/src/components/TopBarHistory.vue`
- Modify: `packages/desktop-ui/src/App.vue`
- Test: `packages/desktop-ui/src/components/TopBarHistory.test.ts`

- [ ] **Step 1: 写搜索失败测试**

创建 `HomeSearchBox.test.ts`：

```ts
// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'

const mocks = vi.hoisted(() => ({ push: vi.fn() }))
const route = reactive({ name: 'Home' })
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, useRouter: () => ({ push: mocks.push }), useRoute: () => route }
})
import HomeSearchBox from './HomeSearchBox.vue'

let wrapper: ReturnType<typeof mount> | undefined
beforeEach(() => { route.name = 'Home'; mocks.push.mockReset() })
afterEach(() => { wrapper?.unmount(); wrapper = undefined })

it('Enter 提交非空搜索', async () => {
  wrapper = mount(HomeSearchBox)
  await wrapper.get('input').setValue('  炼气十万年  ')
  await wrapper.get('input').trigger('keydown', { key: 'Enter' })
  expect(mocks.push).toHaveBeenCalledWith({ path: '/search', query: { q: '炼气十万年' } })
})

it('Ctrl+K 在非首页先回首页再聚焦', async () => {
  route.name = 'Settings'
  wrapper = mount(HomeSearchBox)
  const input = wrapper.get('input')
  const focus = vi.spyOn(input.element, 'focus')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))
  await flushPromises()
  expect(mocks.push).toHaveBeenCalledWith('/')
  expect(focus).toHaveBeenCalled()
})
```

注意实际只保留 document 事件断言，不能同时触发 wrapper 与 document，避免同一用例执行两次。

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/components/home/HomeSearchBox.test.ts`
Expected: FAIL，组件不存在。

- [ ] **Step 2: 实现搜索框与快捷键**

`HomeSearchBox.vue` script：

```ts
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

const keyword = ref('')
const inputRef = ref<HTMLInputElement | null>(null)
const router = useRouter()
const route = useRoute()

function submit() {
  const q = keyword.value.trim()
  if (q) router.push({ path: '/search', query: { q } })
}
async function onShortcut(event: KeyboardEvent) {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return
  event.preventDefault()
  if (route.name !== 'Home') await router.push('/')
  await nextTick()
  inputRef.value?.focus()
}
onMounted(() => document.addEventListener('keydown', onShortcut))
onBeforeUnmount(() => document.removeEventListener('keydown', onShortcut))
```

模板：

```vue
<template>
  <label class="home-search">
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
    <input ref="inputRef" v-model="keyword" type="search" placeholder="搜索影片、音乐、漫画、小说…" aria-label="全站搜索" @keydown.enter="submit">
    <kbd>Ctrl K</kbd>
  </label>
</template>
```

样式：

```css
.home-search { display: flex; align-items: center; gap: 8px; flex: 0 1 300px; min-width: 160px; height: 36px; padding: 0 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--bg-elevated); color: var(--text-muted); }
.home-search:focus-within { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-bg); }
.home-search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--text-primary); font: inherit; }
.home-search kbd { padding: 2px 6px; border-radius: 5px; background: var(--bg-hover); color: var(--text-muted); font-size: 10px; white-space: nowrap; }
```

- [ ] **Step 3: 写 TopBarHistory expanded 与既有恢复链路测试**

创建 happy-dom 测试，内联弹层以覆盖真实历史点击行为：

```ts
// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'
import { useHistoryStore, useSiteStore } from '@zplayer/shared/video'
import TopBarHistory from './TopBarHistory.vue'

const mocks = vi.hoisted(() => ({ push: vi.fn() }))
vi.mock('vue-router', async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  useRouter: () => ({ push: mocks.push }),
}))

function mountHistory(expanded = true) {
  return mount(TopBarHistory, {
    props: { expanded },
    global: {
      stubs: {
        NPopover: { template: '<div><slot name="trigger" /><slot /></div>' },
        NIcon: true,
        teleport: true,
      },
    },
  })
}

beforeEach(() => {
  setActivePinia(createPinia())
  mocks.push.mockReset()
})

it('expanded 显示文字和真实去重数量', () => {
  const store = useHistoryStore()
  store.history = [
    { id: 'a', siteId: 's1', playFlag: 'f', name: '甲', updatedAt: 2 },
    { id: 'a', siteId: 's1', playFlag: 'f2', name: '甲', updatedAt: 1 },
  ] as any
  const wrapper = mountHistory()
  const button = wrapper.get('button[aria-label^="继续观看"]')
  expect(button.text()).toContain('继续观看')
  expect(button.text()).toContain('1')
  wrapper.unmount()
})

it('无历史仍显示空态入口', () => {
  const wrapper = mountHistory()
  expect(wrapper.text()).toContain('暂无观看记录')
  wrapper.unmount()
})

it('无 playUrls 时回退详情页', async () => {
  const store = useHistoryStore()
  store.history = [{ id: 'a', siteId: 's1', playFlag: 'f', name: '甲', updatedAt: 2, playUrls: [] }] as any
  const wrapper = mountHistory()
  await wrapper.get('.hist-item').trigger('click')
  expect(mocks.push).toHaveBeenCalledWith('/detail/a')
  wrapper.unmount()
})

it('有 playUrls 时切源并进入 Player', async () => {
  const store = useHistoryStore()
  store.history = [{
    id: 'a', siteId: 's1', playFlag: 'f', name: '甲', pic: '', updatedAt: 2,
    episodeIndex: 0, playUrls: ['https://media.example/play.m3u8'],
  }] as any
  const siteStore = useSiteStore()
  const switchSite = vi.spyOn(siteStore, 'setCurrentSite').mockImplementation(() => {})
  const wrapper = mountHistory()
  await wrapper.get('.hist-item').trigger('click')
  expect(switchSite).toHaveBeenCalledWith('s1')
  expect(mocks.push).toHaveBeenCalledWith(expect.objectContaining({ path: '/player' }))
  wrapper.unmount()
})
```

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/components/TopBarHistory.test.ts`
Expected: expanded 用例 FAIL；空态、详情回退和 Player 恢复三个用例 PASS，作为展示层修改前的行为基线。

- [ ] **Step 4: 实现 expanded 并接入 App**

TopBarHistory script 增加：

```ts
const props = withDefaults(defineProps<{ expanded?: boolean }>(), { expanded: false })
```

触发按钮替换为：

```vue
      <button
        class="tb-btn"
        :class="{ 'tb-btn--expanded': props.expanded }"
        :aria-label="props.expanded ? `继续观看，${recent.length} 条记录` : '继续观看'"
        :title="props.expanded ? undefined : '继续观看'"
      >
        <n-icon :component="TimeOutline" size="16" />
        <template v-if="props.expanded">
          <span class="tb-history-label">继续观看</span>
          <span v-if="recent.length" class="tb-history-count">{{ recent.length }}</span>
        </template>
      </button>
```

增加：

```css
.tb-btn--expanded { width: auto; height: 36px; gap: 7px; padding: 0 12px; border: 1px solid var(--border); background: var(--bg-elevated); border-radius: 999px; }
.tb-history-label { color: var(--text-primary); font-size: 12px; }
.tb-history-count { min-width: 18px; height: 18px; padding: 0 5px; display: grid; place-items: center; border-radius: 9px; background: var(--accent-gradient); color: var(--on-primary); font-size: 10px; }
```

App 导入 HomeSearchBox，给 header 增加首页限定类，并在 toggle 后使用 `v-show` 保持搜索组件常驻：

```vue
<header class="top-bar -drag" :class="{ 'top-bar--home': route.name === 'Home' }" data-tauri-drag-region>
```

```vue
                <div v-show="route.name === 'Home'" class="tb-home-context -no-drag">
                  <div class="tb-home-title"><strong>首页</strong><span>聚合多源影片 · 按分类快速浏览</span></div>
                  <HomeSearchBox />
                </div>
                <div v-show="route.name !== 'Home'" class="tb-spacer" data-tauri-drag-region></div>
```

删除原来的常驻 `.tb-spacer`，TopBarHistory 改为：

```vue
<TopBarHistory :expanded="route.name === 'Home'" />
```

顶栏保留基础 48px 高度，仅 `.top-bar--home` 改为 64px，非首页布局不变；`.tb-home-context` 使用 `flex:1; min-width:0; display:flex; align-items:center; gap:20px;`，标题块不换行，副标题用 secondary。窗口窄于 1200px 隐藏副标题，窄于 1000px 隐藏 `.tb-history-label`。

- [ ] **Step 5: 运行测试并提交**

Run:

```bash
pnpm --filter @zplayer/desktop-ui exec vitest run src/components/home/HomeSearchBox.test.ts src/components/TopBarHistory.test.ts
pnpm --filter @zplayer/desktop-ui typecheck
```

Expected: 全部 PASS。

```bash
git add packages/desktop-ui/src/components/home/HomeSearchBox.vue packages/desktop-ui/src/components/home/HomeSearchBox.test.ts packages/desktop-ui/src/components/TopBarHistory.vue packages/desktop-ui/src/components/TopBarHistory.test.ts packages/desktop-ui/src/App.vue
git commit -m "feat(home): 新增桌面搜索顶栏并复用续播入口"
```

---

### Task 5: 侧栏、字体与发现设置清理

**Files:**
- Modify: `packages/desktop-ui/src/components/Sidebar.vue`
- Modify: `packages/desktop-ui/src/components/SettingsNav.vue`
- Modify: `packages/desktop-ui/src/views/Settings.vue`
- Modify: `packages/desktop-ui/src/style.css`
- Create: `packages/desktop-ui/src/views/settings-sections.ts`
- Test: `packages/desktop-ui/src/views/settings-sections.test.ts`
- Test: `packages/desktop-ui/src/components/SettingsNav.test.ts`

- [ ] **Step 1: 写设置清理失败测试**

`settings-sections.test.ts`：

```ts
import { expect, it } from 'vitest'
import { resolveSettingsSection, SETTINGS_SECTIONS } from './settings-sections'

it('旧 discover 深链不再解析为设置页', () => {
  expect(SETTINGS_SECTIONS).not.toContain('discover')
  expect(resolveSettingsSection('discover')).toBeNull()
  expect(resolveSettingsSection('appearance')).toBe('appearance')
})
```

`SettingsNav.test.ts` 使用 happy-dom 挂载并断言：

```ts
// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import SettingsNav from './SettingsNav.vue'

it('不再显示首页发现', () => {
  const wrapper = mount(SettingsNav, { props: { modelValue: 'appearance' } })
  expect(wrapper.text()).not.toContain('首页发现')
  expect(wrapper.text()).toContain('外观主题')
  wrapper.unmount()
})
```

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/views/settings-sections.test.ts src/components/SettingsNav.test.ts`
Expected: 两文件 FAIL，解析模块不存在且导航仍含首页发现。

- [ ] **Step 2: 抽取 section 白名单并删除发现设置**

创建 `settings-sections.ts`：

```ts
export const SETTINGS_SECTIONS = [
  'sources', 'rule-debug', 'appearance', 'shortcuts', 'wallpaper', 'sync', 'config-qr', 'tmdb', 'playback', 'video-data',
  'music', 'novel', 'novel-data', 'cache', 'ai', 'pan', 'torrent', 'magnet-search', 'tvbox', 'news', 'emby', 'share', 'extension-bridge', 'network', 'about',
] as const

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

export function resolveSettingsSection(value: unknown): SettingsSection | null {
  if (typeof value !== 'string') return null
  const section = value === 'aggregate-plugin' ? 'sync' : value
  return (SETTINGS_SECTIONS as readonly string[]).includes(section) ? section as SettingsSection : null
}
```

Settings.vue 删除本地 SETTINGS_SECTIONS、SettingsSection 和 resolveSettingsSection，改为：

```ts
import { resolveSettingsSection, type SettingsSection } from './settings-sections'
```

删除 DiscoverSettings import 与 `<DiscoverSettings ... />` 分支。SettingsNav 删除 discover 行和未再使用的 CompassOutline import。

- [ ] **Step 3: 应用侧栏与字体样式**

Sidebar 展开宽度改为 232px，padding 改为 `20px 14px 16px`。选中态替换为：

```css
.nav-item.router-link-active {
  background: var(--accent-gradient);
  color: var(--on-primary);
  box-shadow: 0 4px 14px var(--accent-glow);
}
.nav-item.router-link-active::before { display: none; }
.nav-item { transition: background-color var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out); }
.nav-item:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
```

普通项高度保持至少 34px，分组间距和底部 SourceCard 使用现有 tokens。收起态 56px 与所有徽标规则保持不变。

`style.css` 字体栈改为：

```css
  --font-display: 'Outfit', 'Noto Sans SC', system-ui, sans-serif;
  --font-body: 'Plus Jakarta Sans', 'Noto Sans SC', system-ui, sans-serif;
```

新增动效降级：

```css
@media (prefers-reduced-motion: reduce) {
  .sidebar, .nav-item, .home-search, .tb-btn { transition: none; }
}
```

- [ ] **Step 4: 运行测试并提交**

Run:

```bash
pnpm --filter @zplayer/desktop-ui exec vitest run src/views/settings-sections.test.ts src/components/SettingsNav.test.ts
pnpm --filter @zplayer/desktop-ui typecheck
```

Expected: 全部 PASS，DiscoverSettings.vue 保留在仓库但不再被桌面设置引用。

```bash
git add packages/desktop-ui/src/components/Sidebar.vue packages/desktop-ui/src/components/SettingsNav.vue packages/desktop-ui/src/components/SettingsNav.test.ts packages/desktop-ui/src/views/Settings.vue packages/desktop-ui/src/views/settings-sections.ts packages/desktop-ui/src/views/settings-sections.test.ts packages/desktop-ui/src/style.css
git commit -m "feat(home): 对齐桌面侧栏并移除首页发现设置"
```

---

### Task 6: 全量回归与视觉验收

**Files:**
- Modify only if verification exposes a defect in files listed above.

- [ ] **Step 1: 运行聚焦测试**

Run:

```bash
pnpm --filter @zplayer/shared exec vitest run src/video/__tests__/theme-color.test.ts src/video/discover/__tests__/discover.test.ts
pnpm --filter @zplayer/app-core exec vitest run src/platform/context.test.ts
pnpm --filter @zplayer/desktop-ui exec vitest run src/components/home/HomeHeroCarousel.test.ts src/components/home/HomeSearchBox.test.ts src/components/home/HomeVariant.test.ts src/components/TopBarHistory.test.ts src/components/settings/AppearanceSettings.test.ts src/components/SettingsNav.test.ts src/views/settings-sections.test.ts src/composables/useThemeColor.test.ts
```

Expected: 全部 PASS；若失败，先修本计划引入的回归，不跳过断言。

- [ ] **Step 2: 运行包级与全仓静态检查**

Run:

```bash
pnpm --filter @zplayer/shared typecheck
pnpm --filter @zplayer/desktop-ui typecheck
pnpm lint
pnpm test
```

Expected: 全部成功。已知历史失败只能按仓库已有记录区分，不得把新增失败归为存量。

- [ ] **Step 3: 启动 desktop 做真实页面验收**

Run: `pnpm dev:desktop`

按顺序验证：

1. 蓝紫主题下首页 Hero、侧栏选中项、分类和按钮均为同一 `#4F7CFF → #8A5CFF` 语义。
2. 豆瓣电影/剧集与标签切换后 Hero 更新，圆点切换、6 秒自动切换、悬停/聚焦暂停正常。
3. 查找片源进入跨源搜索；Ctrl/Cmd+K 在设置页也能回首页并聚焦。
4. 无 CMS 源时 Hero 与加源引导同时可见；豆瓣断网时 CMS 网格不受影响。
5. 有/无历史、窗口收起侧栏、1000px 窄窗口、1440×1000 和 4K 宽度均无横向溢出。
6. 浅色/深色模式与 reduce-motion 下文字、焦点、轮播均可用。
7. TV classic 不注入 `home`，仍显示旧 PageHeader 与 DiscoverRail。

- [ ] **Step 4: 对照 pen.dev 截图并修复视觉差异**

读取 `z4Eqh` 画板截图，与 desktop 实际首页对照。只允许修改本计划列出的样式；修复后重跑受影响组件测试和 typecheck。重点检查 168px Hero、232px 侧栏、64px 顶栏、28px 内容间距、16px 卡片间距与文字对比度。

- [ ] **Step 5: 提交最终视觉修正**

若无差异，不制造空提交；若有修正：

```bash
git add packages/app-core/src packages/desktop-ui/src packages/shared/src/video/stores/setting.ts packages/shared/src/video/__tests__/theme-color.test.ts
git commit -m "fix(home): 对齐 redesign 视觉与交互验收"
```
