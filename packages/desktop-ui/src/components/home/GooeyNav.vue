<script setup lang="ts">
/**
 * 液态导航 GooeyNav —— Vue 3 壳移植自 motion-effects skill 的 React 原件（引擎逐行
 * 保真在 gooey-nav-engine.ts）。React 组件层映射：props→defineProps、activeIndex→
 * v-model:active-index、onChange→change 事件、layout-effect[items.length]→
 * onMounted/watch(nextTick) 重建、settingsRef/indexRef→watchEffect 同步普通对象。
 * 降级：无 WebGL2 → 引擎自动走 CPU 等值线 clip-path 兜底（同一 SDF 公式）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, watchEffect } from 'vue'
import {
  buildGooeySettings, contrastInk, createGooeyEngine, GOOEY_PILLS, GOOEY_SIZES, GOOEY_THEMES, parse,
  type GooeyEngineHandle, type GooeyNavItem,
} from './gooey-nav-engine'

const props = withDefaults(defineProps<{
  items?: GooeyNavItem[]
  initialActiveIndex?: number
  theme?: 'dark' | 'light'
  color?: string
  activeTextColor?: string
  colors?: string[]
  size?: 'sm' | 'md' | 'lg'
  frame?: boolean
  animationTime?: number
  particleCount?: number
  timeVariance?: number
  spread?: number
  gooeyness?: number
  wobble?: number
  hoverEffect?: boolean
}>(), {
  items: () => [],
  initialActiveIndex: 0,
  theme: 'dark',
  color: undefined,
  activeTextColor: undefined,
  colors: () => [],
  size: 'md',
  frame: true,
  animationTime: 600,
  particleCount: 15,
  timeVariance: 300,
  spread: 56,
  gooeyness: 0.5,
  wobble: 0.5,
  hoverEffect: true,
})

const emit = defineEmits<{ change: [index: number, item: GooeyNavItem] }>()
const model = defineModel<number | undefined>('activeIndex')
const innerIndex = ref(0)
const current = computed(() => {
  const idx = model.value ?? props.initialActiveIndex
  return Math.min(Math.max(0, idx), Math.max(0, props.items.length - 1))
})

function select(index: number) {
  if (index === current.value) return
  if (model.value === undefined) innerIndex.value = index
  emit('change', index, props.items[index]!)
  model.value = index
}

const stageRef = ref<HTMLElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const listRef = ref<HTMLElement | null>(null)
const overlayRef = ref<HTMLElement | null>(null)
const fallbackRef = ref<HTMLElement | null>(null)

/** React render 内联 settings → 引擎 live.current（watchEffect 随 props 重建） */
const live = { current: buildGooeySettings({
  theme: props.theme, color: props.color, colors: props.colors,
  animationTime: props.animationTime, particleCount: props.particleCount,
  timeVariance: props.timeVariance, spread: props.spread,
  gooeyness: props.gooeyness, wobble: props.wobble, hoverEffect: props.hoverEffect,
}) }
watchEffect(() => {
  live.current = buildGooeySettings({
    theme: props.theme, color: props.color, colors: props.colors,
    animationTime: props.animationTime, particleCount: props.particleCount,
    timeVariance: props.timeVariance, spread: props.spread,
    gooeyness: props.gooeyness, wobble: props.wobble, hoverEffect: props.hoverEffect,
  })
})
const indexRef = { current: current.value }
watchEffect(() => { indexRef.current = current.value })

let engine: { handle: GooeyEngineHandle, dispose(): void } | null = null
function setupEngine() {
  const stage = stageRef.value, canvas = canvasRef.value, list = listRef.value
  const overlay = overlayRef.value, fallback = fallbackRef.value
  if (!stage || !canvas || !list || !overlay || !fallback) return
  engine?.dispose()
  engine = createGooeyEngine({ stage, canvas, list, overlay, fallback }, live, indexRef)
}
onMounted(() => setupEngine())
watch(() => props.items.length, async () => {
  await nextTick()
  setupEngine()
})
watch(current, (idx) => { engine?.handle.go(idx) })
// React useEffect [pillColor, palette, gooeyness, size, frame] → refresh。
// 顺序红线：live.current 同步的 watchEffect（L76，先注册先跑）必须在 refresh 之前执行。
watch([() => props.color, () => props.theme, () => props.gooeyness, () => props.size, () => props.frame], () => {
  engine?.handle.refresh()
})
onBeforeUnmount(() => { engine?.dispose(); engine = null })

const palette = computed(() => (props.theme === 'light' ? 'light' : 'dark'))
const pillColor = computed(() => props.color || GOOEY_PILLS[palette.value].color)
const textColor = computed(() => props.activeTextColor || contrastInk(parse(pillColor.value)))
</script>

<template>
  <nav
    class="gooey-nav"
    :class="[GOOEY_SIZES[size] ?? GOOEY_SIZES.md, { 'gooey-nav--framed': frame }]"
    :style="{ ...GOOEY_THEMES[palette], '--gn-pill': pillColor, '--gn-active-ink': textColor }"
  >
    <span v-if="frame" class="gooey-nav__rim" />
    <div ref="stageRef" class="gooey-nav__stage">
      <canvas ref="canvasRef" class="gooey-nav__canvas" aria-hidden="true" />
      <span ref="fallbackRef" class="gooey-nav__fallback" aria-hidden="true" />
      <ul ref="listRef" class="gooey-nav__list" data-tabs-scroller>
        <li
          v-for="(item, index) in items"
          :key="index"
          class="gooey-nav__item"
          :data-gooey-index="index"
          :data-active="index === current ? '' : undefined"
        >
          <a v-if="item.href" :href="item.href" class="gooey-nav__link" @click.prevent="select(index)">
            <span v-if="item.icon" class="gooey-nav__icon">{{ item.icon }}</span>
            <span v-if="item.label" class="gooey-nav__label">{{ item.label }}</span>
          </a>
          <button v-else type="button" class="gooey-nav__link" :aria-current="index === current ? 'page' : undefined" @click="select(index)">
            <span v-if="item.icon" class="gooey-nav__icon">{{ item.icon }}</span>
            <span v-if="item.label" class="gooey-nav__label">{{ item.label }}</span>
          </button>
        </li>
      </ul>
      <ul ref="overlayRef" class="gooey-nav__list gooey-nav__list--active" aria-hidden="true">
        <li v-for="(item, index) in items" :key="index" class="gooey-nav__item">
          <span class="gooey-nav__link">
            <span v-if="item.icon" class="gooey-nav__icon">{{ item.icon }}</span>
            <span v-if="item.label" class="gooey-nav__label">{{ item.label }}</span>
          </span>
        </li>
      </ul>
    </div>
  </nav>
</template>

<style lang="scss">
/* GooeyNav.css 原样搬移（React Bits / motion-effects skill，全局类名 gooey-nav 前缀无碰撞） */
.gooey-nav {
  --gn-pad: 6px;
  --gn-gap: 4px;
  --gn-font: 14px;
  --gn-x: 16px;
  --gn-y: 9px;
  position: relative;
  display: inline-flex;
  max-width: 100%;
  font-size: var(--gn-font);
  line-height: 1.2;
}

.gooey-nav--sm {
  --gn-pad: 5px;
  --gn-gap: 2px;
  --gn-font: 13px;
  --gn-x: 13px;
  --gn-y: 7px;
}

.gooey-nav--lg {
  --gn-pad: 7px;
  --gn-gap: 6px;
  --gn-font: 16px;
  --gn-x: 20px;
  --gn-y: 11px;
}

.gooey-nav--framed {
  padding: var(--gn-pad);
  border-radius: 999px;
  background: var(--gn-frame);
  box-shadow: var(--gn-frame-shadow);
  -webkit-backdrop-filter: blur(20px) saturate(1.6);
  backdrop-filter: blur(20px) saturate(1.6);
}

.gooey-nav__stage {
  position: relative;
  max-width: 100%;
}

.gooey-nav__canvas {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
}

.gooey-nav__fallback {
  position: absolute;
  top: 0;
  left: 0;
  display: none;
  border-radius: 999px;
  background: var(--gn-pill);
  pointer-events: none;
}

.gooey-nav__list {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  gap: var(--gn-gap);
  margin: 0;
  padding: 0;
  list-style: none;
}

.gooey-nav__list--active {
  position: absolute;
  inset: 0;
  color: var(--gn-active-ink);
  visibility: hidden;
  clip-path: inset(100%);
  pointer-events: none;
}

.gooey-nav__item {
  display: flex;
}

.gooey-nav__link {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: var(--gn-y) var(--gn-x);
  border: none;
  border-radius: 999px;
  background: none;
  color: var(--gn-muted);
  font: inherit;
  font-weight: 500;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition: color 0.2s ease;
  -webkit-tap-highlight-color: transparent;
}

.gooey-nav__list--active .gooey-nav__link {
  color: inherit;
}

.gooey-nav__item[data-active] .gooey-nav__link {
  color: var(--gn-ink);
}

.gooey-nav__link:focus-visible {
  outline: 2px solid var(--gn-ink);
  outline-offset: 2px;
}

.gooey-nav__icon {
  display: inline-flex;
  flex: none;
}

.gooey-nav__icon svg {
  width: 1.15em;
  height: 1.15em;
}

.gooey-nav__rim {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  box-shadow:
    inset 0 0 0 1px var(--gn-frame-edge),
    inset 0 1px 0 var(--gn-frame-highlight);
  pointer-events: none;
}

@media (hover: hover) {
  .gooey-nav__link:hover {
    color: var(--gn-ink);
  }
}
</style>
