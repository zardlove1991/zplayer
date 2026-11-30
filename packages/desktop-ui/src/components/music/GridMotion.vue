<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

/**
 * GridMotion —— 倾斜自动滚动的照片/文字墙 + 指针聚光 + 视差 + 边缘羽化。
 *
 * 移植自 motion-effects skill：`assets/react/components/ui/GridMotion.jsx`，
 * 样式取 `assets/demos/grid-motion.html` 的等价纯 CSS（项目未接 Tailwind）。
 * 结构、观感常量（INERTIA / PACE / feather 羽化 / spotlight 距离衰减）逐行保留，
 * 只替换框架胶水。差异：不支持 React 节点型瓦片（本项目只用图片/文本）；
 * 图片加载失败时隐藏该瓦片；IntersectionObserver/ResizeObserver 缺失时降级为常驻循环。
 *
 * 逐帧状态（offsets/shifts/pointer/intro）走普通对象，不穿响应式；
 * rAF / 两个 observer / window 指针监听在卸载时全部释放，离屏自动暂停。
 */

type Direction = 'alternate' | 'left' | 'right'
type GridMotionItem = string | { src: string, alt?: string }

interface ImageTile { kind: 'image', src: string, alt: string }
interface TextTile { kind: 'text', text: string }
interface EmptyTile { kind: 'empty' }
type Tile = ImageTile | TextTile | EmptyTile

const props = withDefaults(defineProps<{
  items?: GridMotionItem[]
  rows?: number
  aspectRatio?: number
  gap?: number
  radius?: number
  angle?: number
  tilt?: number
  speed?: number
  direction?: Direction
  parallax?: number
  spotlight?: number
  dim?: number
  grayscale?: boolean
  fade?: number
  tileColor?: string
  textColor?: string
  theme?: 'dark' | 'light'
}>(), {
  items: () => [],
  rows: 4,
  aspectRatio: 1.33,
  gap: 16,
  radius: 14,
  angle: -12,
  tilt: 0,
  speed: 24,
  direction: 'alternate',
  parallax: 0.5,
  spotlight: 0.6,
  dim: 0.35,
  grayscale: false,
  fade: 0.5,
  theme: 'dark',
})

const THEMES = {
  dark: { tile: '#1b1922', text: 'rgba(255, 255, 255, 0.78)', border: 'rgba(255, 255, 255, 0.07)' },
  light: { tile: '#f4f4f5', text: '#3f3f46', border: 'rgba(24, 24, 27, 0.08)' },
}
const DIRECTIONS: readonly Direction[] = ['alternate', 'left', 'right']
const IMAGE = /^(https?:\/\/|\/\/|\/|\.\.?\/|data:image\/|blob:)|\.(avif|gif|jpe?g|png|svg|webp)(\?.*)?$/i
const INERTIA = [0.42, 0.32, 0.26, 0.22]
const PACE = [1, 0.86, 1.12, 0.94]

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const wrap = (value: number, total: number) => ((value % total) + total) % total
const smoothstep = (edge0: number, edge1: number, value: number) => {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

const feather = (side: string, zone: number) => {
  const stops: string[] = []
  for (let i = 0; i <= 12; i++) {
    const t = i / 12
    const alpha = t * t * t * (t * (t * 6 - 15) + 10)
    stops.push(`rgba(0, 0, 0, ${alpha.toFixed(4)}) ${(t * zone).toFixed(2)}%`)
  }
  const mirrored = stops.map((_, i) => {
    const t = (12 - i) / 12
    const alpha = t * t * t * (t * (t * 6 - 15) + 10)
    return `rgba(0, 0, 0, ${alpha.toFixed(4)}) ${(100 - t * zone).toFixed(2)}%`
  })
  return `linear-gradient(${side}, ${stops.join(', ')}, ${mirrored.join(', ')})`
}

const EMPTY: EmptyTile = { kind: 'empty' }

function toTile(item: GridMotionItem | null | undefined): Tile {
  if (item === null || item === undefined) return EMPTY
  if (typeof item === 'object' && 'src' in item && typeof item.src === 'string') {
    return { kind: 'image', src: item.src, alt: item.alt ?? '' }
  }
  const text = String(item).trim()
  return IMAGE.test(text) ? { kind: 'image', src: text, alt: '' } : { kind: 'text', text }
}

const rootRef = ref<HTMLElement | null>(null)
const planeRef = ref<HTMLElement | null>(null)
const size = ref({ width: 0, height: 0 })

// 高频逐帧状态：普通对象，不走响应式
const motion = {
  offsets: [] as number[],
  shifts: [] as number[],
  intro: 0,
  pointer: { x: 0, y: 0, active: false },
}

const settings = computed(() => ({
  rows: clamp(Math.round(props.rows), 1, 12),
  aspect: clamp(props.aspectRatio, 0.3, 4),
  gap: Math.max(0, props.gap),
  angle: props.angle,
  tilt: clamp(props.tilt, 0, 75),
  speed: props.speed,
  direction: DIRECTIONS.includes(props.direction) ? props.direction : 'alternate',
  parallax: clamp(props.parallax, 0, 1),
  spotlight: clamp(props.spotlight, 0, 1),
  dim: clamp(props.dim, 0, 1),
  fade: clamp(props.fade, 0, 1),
}))

interface Layout {
  planeWidth: number
  planeHeight: number
  tileWidth: number
  tileHeight: number
  step: number
  perRow: number
  period: number
  copies: number
  top: number
  perspective: number
}

const layout = computed<Layout | null>(() => {
  const { width, height } = size.value
  if (!width || !height) return null
  const s = settings.value
  const turn = (s.angle * Math.PI) / 180
  const lean = (s.tilt * Math.PI) / 180
  const cos = Math.abs(Math.cos(turn))
  const sin = Math.abs(Math.sin(turn))
  const planeHeight = ((width * sin + height * cos) / Math.max(0.3, Math.cos(lean))) * 1.12
  const planeWidth = (width * cos + height * sin) * (1 + Math.sin(lean) * 0.9) * 1.12
  const tileHeight = Math.max(16, (planeHeight - s.gap * (s.rows - 1)) / s.rows)
  const tileWidth = tileHeight * s.aspect
  const step = tileWidth + s.gap
  const perRow = Math.ceil(planeWidth / step) + 1
  const period = perRow * step
  return {
    planeWidth,
    planeHeight,
    tileWidth,
    tileHeight,
    step,
    perRow,
    period,
    copies: Math.ceil(planeWidth / period) + 2,
    top: (planeHeight - s.rows * tileHeight - (s.rows - 1) * s.gap) / 2,
    perspective: Math.max(width, height) * 1.5,
  }
})

const tiles = computed(() => props.items.map(toTile))

/** 每行的基础序列（React 版 rowTiles） */
const rowTiles = computed<Tile[][]>(() => {
  const l = layout.value
  if (!l) return []
  const s = settings.value
  const list = tiles.value
  return Array.from({ length: s.rows }, (_, r) =>
    Array.from({ length: l.perRow }, (_, j) =>
      list.length ? list[(r * l.perRow + j) % list.length] : EMPTY,
    ),
  )
})

/** 渲染用：每行展开到 copies * perRow 个瓦片（React 模板里的 sequence[k % perRow]） */
const displayRows = computed<Tile[][]>(() => {
  const l = layout.value
  if (!l) return []
  const total = l.copies * l.perRow
  return rowTiles.value.map(sequence =>
    Array.from({ length: total }, (_, k) => sequence[k % l.perRow]),
  )
})

const rootStyle = computed<Record<string, string | number | undefined>>(() => {
  const palette = THEMES[props.theme] ?? THEMES.dark
  const s = settings.value
  const l = layout.value
  const style: Record<string, string | number | undefined> = {
    '--gm-tile': props.tileColor ?? palette.tile,
    '--gm-text': props.textColor ?? palette.text,
    '--gm-border': palette.border,
    '--gm-radius': `${Math.max(0, props.radius)}px`,
    '--gm-dim': s.dim,
    perspective: l && s.tilt > 0 ? `${l.perspective}px` : undefined,
  }
  if (s.fade > 0) {
    const mask = `${feather('to right', s.fade * 34)}, ${feather('to bottom', s.fade * 44)}`
    style.maskImage = mask
    style.webkitMaskImage = mask
    style.maskComposite = 'intersect'
    style.webkitMaskComposite = 'source-in'
  }
  return style
})

const planeStyle = computed<Record<string, string | undefined>>(() => {
  const l = layout.value
  if (!l) return {}
  const s = settings.value
  return {
    width: `${l.planeWidth}px`,
    height: `${l.planeHeight}px`,
    transform: `translate(-50%, -50%) rotateX(${s.tilt}deg) rotateZ(${s.angle}deg)`,
    '--gm-gap': `${s.gap}px`,
    '--gm-tile-w': `${l.tileWidth}px`,
    '--gm-tile-h': `${l.tileHeight}px`,
    '--gm-font': `${clamp(l.tileHeight * 0.12, 12, 32)}px`,
  }
})

function onTileError(event: Event) {
  const el = event.target as HTMLImageElement | null
  if (el) el.style.opacity = '0'
}

/* ── 指针（window 级：聚光/视差跟随，移出窗口/触摸抬起即失活） ── */

function onPointerMove(event: PointerEvent) {
  motion.pointer.x = event.clientX
  motion.pointer.y = event.clientY
  motion.pointer.active = true
}
function onPointerUp(event: PointerEvent) {
  if (event.pointerType === 'touch') motion.pointer.active = false
}
function onPointerLeave() {
  motion.pointer.active = false
}

/* ── 逐帧引擎（等价 React useEffect([layout, tiles])） ── */

let resizeObserver: ResizeObserver | null = null
let stopLoop: (() => void) | null = null

function stopMotionLoop() {
  stopLoop?.()
  stopLoop = null
}

function startMotionLoop() {
  stopMotionLoop()
  const root = rootRef.value
  const plane = planeRef.value
  const l = layout.value
  if (!root || !plane || !l) return

  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  const rowEls = Array.from(plane.children) as HTMLElement[]
  const tileEls = rowEls.map(row => Array.from(row.children) as HTMLElement[])
  const spots = tileEls.map(list => new Float32Array(list.length))
  const written = tileEls.map(list => new Float32Array(list.length))
  let raf = 0
  let last = performance.now()
  let visible = true
  let disposed = false

  if (motion.intro >= 1) plane.style.opacity = '1'

  const frame = (now: number) => {
    raf = 0
    if (disposed) return
    const s = settings.value
    const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000))
    last = now

    if (motion.intro < 1) {
      motion.intro = Math.min(1, motion.intro + dt / 0.9)
      plane.style.opacity = String(1 - (1 - motion.intro) ** 3)
    }

    const rect = root.getBoundingClientRect()
    const scale = rect.width ? root.clientWidth / rect.width : 1
    const halfWidth = root.clientWidth / 2 || 1
    const halfHeight = root.clientHeight / 2 || 1
    const px = (motion.pointer.x - rect.left) * scale - halfWidth
    const py = (motion.pointer.y - rect.top) * scale - halfHeight
    const inside = motion.pointer.active && Math.abs(px) <= halfWidth && Math.abs(py) <= halfHeight
    const lean = (s.tilt * Math.PI) / 180
    const turn = (s.angle * Math.PI) / 180
    const depth = l.perspective
    let flatY = py
    let flatX = px
    if (lean > 0.0001) {
      flatY = (py * depth) / (depth * Math.cos(lean) + py * Math.sin(lean))
      flatX = (px * (depth - flatY * Math.sin(lean))) / depth
    }
    const planeX = flatX * Math.cos(turn) + flatY * Math.sin(turn)
    const planeY = -flatX * Math.sin(turn) + flatY * Math.cos(turn)
    const nudge = motion.pointer.active ? clamp(px / halfWidth, -1, 1) : 0
    const reach = (0.6 + 2.2 * s.spotlight) * Math.max(l.tileWidth, l.tileHeight)
    const settle = 1 - Math.exp(-dt / 0.22)

    rowEls.forEach((row, r) => {
      const drift = s.direction === 'left' ? -1 : s.direction === 'right' ? 1 : r % 2 ? 1 : -1
      if (motion.offsets[r] === undefined) {
        motion.offsets[r] = r * l.step * 0.37
        motion.shifts[r] = 0
      }
      if (!reduce) motion.offsets[r] += s.speed * drift * PACE[r % PACE.length] * dt
      const target = reduce ? 0 : s.parallax * l.tileWidth * 1.2 * nudge * (r % 2 ? -1 : 1)
      motion.shifts[r] += (target - motion.shifts[r]) * (1 - Math.exp(-dt / INERTIA[r % INERTIA.length]))
      const x = -l.period + wrap(motion.offsets[r] + motion.shifts[r], l.period)
      row.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0)`

      const rowY = l.top + r * (l.tileHeight + s.gap) + l.tileHeight / 2 - l.planeHeight / 2
      const left = x - l.planeWidth / 2 + l.tileWidth / 2
      const list = tileEls[r]
      const values = spots[r]
      const marks = written[r]
      for (let k = 0; k < list.length; k++) {
        let wanted = 0
        if (inside && s.spotlight > 0) {
          const distance = Math.hypot(left + k * l.step - planeX, rowY - planeY) / reach
          wanted = 1 - smoothstep(0.25, 1, distance)
        }
        values[k] += (wanted - values[k]) * settle
        if (Math.abs(values[k] - marks[k]) > 0.004 || (wanted === 0 && values[k] < 0.004 && marks[k] !== 0)) {
          marks[k] = values[k] < 0.004 ? 0 : values[k]
          list[k].style.setProperty('--spot', marks[k].toFixed(3))
        }
      }
    })

    if (visible) raf = requestAnimationFrame(frame)
  }

  let visibility: IntersectionObserver | null = null
  if (typeof IntersectionObserver !== 'undefined') {
    visibility = new IntersectionObserver((entries) => {
      visible = entries.some(entry => entry.isIntersecting)
      if (visible && !raf) {
        last = performance.now()
        raf = requestAnimationFrame(frame)
      }
    })
    visibility.observe(root)
  }
  raf = requestAnimationFrame(frame)

  stopLoop = () => {
    disposed = true
    cancelAnimationFrame(raf)
    visibility?.disconnect()
  }
}

onMounted(() => {
  const root = rootRef.value
  if (!root) return
  const measure = () => {
    const width = Math.round(root.clientWidth)
    const height = Math.round(root.clientHeight)
    if (size.value.width !== width || size.value.height !== height) size.value = { width, height }
  }
  measure()
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(measure)
    resizeObserver.observe(root)
  }
  window.addEventListener('pointermove', onPointerMove, { passive: true })
  window.addEventListener('pointerdown', onPointerMove, { passive: true })
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('blur', onPointerLeave)
  document.documentElement.addEventListener('pointerleave', onPointerLeave)
})

// DOM 更新后再取行/瓦片元素引用并重启循环（flush: 'post' 对齐 React 的渲染后 effect）
watch([layout, displayRows], startMotionLoop, { flush: 'post' })

onBeforeUnmount(() => {
  stopMotionLoop()
  resizeObserver?.disconnect()
  resizeObserver = null
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerdown', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
  window.removeEventListener('blur', onPointerLeave)
  document.documentElement.removeEventListener('pointerleave', onPointerLeave)
})
</script>

<template>
  <div ref="rootRef" class="gm-root" :style="rootStyle">
    <div v-if="layout" ref="planeRef" class="gm-plane" aria-hidden="true" :style="planeStyle">
      <div
        v-for="(row, r) in displayRows"
        :key="r"
        class="gm-row"
        :style="{ top: `${layout.top + r * (layout.tileHeight + settings.gap)}px` }"
      >
        <div
          v-for="(tile, k) in row"
          :key="k"
          class="gm-tile"
          :class="{ 'gm-tile--gray': grayscale }"
        >
          <img
            v-if="tile.kind === 'image'"
            :src="tile.src"
            :alt="tile.alt"
            draggable="false"
            decoding="async"
            @error="onTileError"
          >
          <span v-else-if="tile.kind === 'text'" class="gm-pad">{{ tile.text }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<!-- 全局样式：类名与 demo 等价（`.gm-` 独有前缀，不会污染其余页面） -->
<style>
.gm-root { position: relative; isolation: isolate; height: 100%; width: 100%; overflow: hidden; }
.gm-plane { position: absolute; top: 50%; left: 50%; opacity: 0; }
.gm-row { position: absolute; left: 0; display: flex; gap: var(--gm-gap); will-change: transform; }
.gm-tile {
  position: relative;
  display: flex;
  height: var(--gm-tile-h);
  width: var(--gm-tile-w);
  flex: none;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: var(--gm-radius);
  background: var(--gm-tile);
  text-align: center;
  font-size: var(--gm-font);
  line-height: 1.2;
  color: var(--gm-text);
  opacity: calc(1 - var(--gm-dim) * (1 - var(--spot, 0)));
}
.gm-tile::after {
  pointer-events: none;
  position: absolute;
  inset: 0;
  border-radius: inherit;
  box-shadow: inset 0 0 0 1px var(--gm-border);
  content: '';
}
.gm-tile--gray { filter: grayscale(calc(1 - var(--spot, 0))); }
.gm-tile img {
  pointer-events: none;
  display: block;
  height: 100%;
  width: 100%;
  object-fit: cover;
  user-select: none;
}
.gm-tile .gm-pad { padding-left: 1em; padding-right: 1em; }
</style>