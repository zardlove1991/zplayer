<script setup lang="ts">
// 翻面海报卡（motion-effects 技能 FlipCard + ReflectiveCard 双特效宿主，2026-11-28）：
// 移植源 = share-dialog.html 设计稿（该稿自身就是两特效对分享弹窗的保真适配稿）。
// 正面 = 海报（金属渐变描边 + 指针眩光 + 周期扫光 + WebGL2 金属反射层）+ 装裱条 + 小二维码；
// 背面 = 分享凭证（大二维码 + 诚实提示）。拖拽/点击/键盘翻面（弹簧 STIFFNESS 170 / DAMPING 20，
// 观感常量勿改）。逐帧状态刻意不走 Vue 响应式（技能红线：每帧写 ref 会卡顿），DOM 直接操纵；
// a11y 属性（aria-pressed / aria-hidden）命令式切换。WebGL2 不可用或减弱动效时保留 CSS 降级
// （金属描边 + 扫光仍在，仅无反射层）。
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { initMetalReflection  } from '@/utils/metal-reflection'
import type {MetalReflectionHandle} from '@/utils/metal-reflection';

const props = defineProps<{
  /** 卡片正面标题（片名/专辑名） */
  title: string
  /** 正面装裱条分类标签：kindLabel · sourceName */
  tag: string
  /** 正面元信息行：episodeLabel */
  meta: string
  /** 正面二维码下标字（lan→扫码选集 / raw→扫码接着看） */
  caption: string
  /** 背面提示两行（诚实文案，按 qr 形态分流） */
  hints: string[]
  /** 二维码 dataURL（正/背面同一 payload） */
  qr: string
  coverUrl: string
  /** 刷新钮禁用（海报生成中） */
  refreshDisabled: boolean
}>()

const emit = defineEmits<{
  (e: 'refresh'): void
}>()

// ─── 封面比例自适应：竖版海报卡 2:3（h/w=1.5）；方形封面（音乐专辑）收紧到 1:1 免两侧裁切过重 ───
const coverOk = ref(true)
const cardRatio = ref(1.5)
function onCoverLoad(e: Event) {
  const img = e.target as HTMLImageElement
  const ratio = img.naturalHeight / Math.max(1, img.naturalWidth)
  cardRatio.value = Math.min(1.5, Math.max(1, ratio))
  coverOk.value = true
}
function onCoverError() {
  coverOk.value = false
}
watch(() => props.coverUrl, () => {
  coverOk.value = true
  cardRatio.value = 1.5
})
const aspectStyle = computed(() => ({ aspectRatio: `1 / ${cardRatio.value.toFixed(4)}` }))

// ─── 金属反射（WebGL2）：挂载即 init，降级返回 null 则 CSS 描边+扫光兜底 ───
const rootEl = ref<HTMLElement>()
const rotorEl = ref<HTMLElement>()
const frontEl = ref<HTMLElement>()
const backEl = ref<HTMLElement>()
const glCanvas = ref<HTMLCanvasElement>()
let reflection: MetalReflectionHandle | null = null

onMounted(() => {
  if (!rootEl.value || !frontEl.value || !glCanvas.value) return
  reflection = initMetalReflection({
    root: rootEl.value,
    poster: frontEl.value,
    canvas: glCanvas.value,
  })
})

// ─── FlipCard 翻面：弹簧常数/拖拽/点击/键盘逻辑原样保留（移植自设计稿 flipCard IIFE）───
const SLOP = { fine: 4, coarse: 8 }
const FLING = 0.16
/** 拖拽换算基数取卡片实测宽（设计稿卡片 ~300px；取实测宽保持同手感且随布局缩放） */
const FLIP_WIDTH_FALLBACK = 300
const HISTORY_MS = 90
const STIFFNESS = 170
const DAMPING = 20

interface Grip {
  id: number
  x: number
  y: number
  base: number
  moved: boolean
  slop: number
  hist: Array<{ t: number, v: number }>
}
let turn = 0
let grip: Grip | null = null
let spinRaf = 0
let shown = false
let gx = 50
let gy = 50
let sheen = 0

const isReduce = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const snap = (deg: number) => Math.round(deg / 180) * 180
const isBack = (deg: number) => Math.abs(Math.round(deg / 180)) % 2 === 1

function render() {
  const rotor = rotorEl.value
  if (!rotor) return
  if (!isReduce()) rotor.style.transform = `rotateY(${turn}deg)`
  rotor.style.setProperty('--fc-gx', `${gx}%`)
  rotor.style.setProperty('--fc-gy', `${gy}%`)
  rotor.style.setProperty('--fc-sheen', String(sheen))
  applyA11y()
}

function applyA11y() {
  const card = rootEl.value
  if (card) card.setAttribute('aria-pressed', String(shown))
  if (frontEl.value) frontEl.value.setAttribute('aria-hidden', String(shown))
  if (backEl.value) backEl.value.setAttribute('aria-hidden', String(!shown))
}

function animateTo(to: number, velocity: number) {
  cancelAnimationFrame(spinRaf)
  if (isReduce()) {
    turn = to
    render()
    return
  }
  let x = turn
  let v = velocity || 0
  let last = performance.now()
  function frame(now: number) {
    const dt = Math.min((now - last) / 1000, 1 / 60)
    last = now
    const a = -STIFFNESS * (x - to) - DAMPING * v
    v += a * dt
    x += v * dt
    if (Math.abs(x - to) < 0.15 && Math.abs(v) < 0.6) {
      turn = to
      render()
      return
    }
    turn = x
    render()
    spinRaf = requestAnimationFrame(frame)
  }
  spinRaf = requestAnimationFrame(frame)
}

function flip(instant: boolean) {
  const base = snap(turn)
  const to = isBack(base) ? base - 180 : base + 180
  if (instant || isReduce()) {
    cancelAnimationFrame(spinRaf)
    turn = to
    render()
  }
  else {
    animateTo(to, 0)
  }
  shown = !shown
  sheen = 0
  render()
}

function velocityOf(hist: Array<{ t: number, v: number }>): number {
  if (hist.length < 2) return 0
  const a = hist[0]
  const b = hist[hist.length - 1]
  if (b.t <= a.t) return 0
  return ((b.v - a.v) / (b.t - a.t)) * 1000
}

function onPointerDown(e: PointerEvent) {
  const card = rootEl.value
  if (!card) return
  if (e.target instanceof Element && e.target.closest('.repaint')) return
  if (e.button !== 0 || grip) return
  try { card.setPointerCapture(e.pointerId) }
  catch { /* capture 不可用照常翻面 */ }
  cancelAnimationFrame(spinRaf)
  grip = {
    id: e.pointerId,
    x: e.clientX,
    y: e.clientY,
    base: turn,
    moved: false,
    slop: e.pointerType === 'touch' ? SLOP.coarse : SLOP.fine,
    hist: [],
  }
}

function onPointerMove(e: PointerEvent) {
  const g = grip
  const card = rootEl.value
  if (!card) return
  if (g && g.id === e.pointerId) {
    const d = e.clientX - g.x
    if (!g.moved) {
      if (Math.abs(d) < g.slop || isReduce()) return
      g.moved = true
      card.dataset.dragging = ''
    }
    const w = card.getBoundingClientRect().width || FLIP_WIDTH_FALLBACK
    turn = g.base + (d / w) * 180
    const now = performance.now()
    g.hist.push({ t: now, v: turn })
    while (g.hist.length > 2 && now - g.hist[0].t > HISTORY_MS) g.hist.shift()
    render()
    return
  }
  if (isReduce() || e.pointerType === 'touch') return
  const r = card.getBoundingClientRect()
  gx = clamp((e.clientX - r.left) / r.width, 0, 1) * 100
  gy = clamp((e.clientY - r.top) / r.height, 0, 1) * 100
  sheen = 1
  render()
}

function release(e: PointerEvent, cancelled: boolean) {
  const g = grip
  const card = rootEl.value
  if (!g || !card || g.id !== e.pointerId) return
  grip = null
  delete card.dataset.dragging
  try {
    if (card.hasPointerCapture(e.pointerId)) card.releasePointerCapture(e.pointerId)
  }
  catch { /* 已释放忽略 */ }
  if (!g.moved) {
    if (!cancelled) flip(false)
    else animateTo(snap(g.base), 0)
    return
  }
  const v = cancelled ? 0 : velocityOf(g.hist)
  const base = snap(g.base)
  const to = cancelled ? base : clamp(snap(turn + v * FLING), base - 180, base + 180)
  shown = isBack(to)
  applyA11y()
  animateTo(to, v)
}

function onPointerUp(e: PointerEvent) {
  release(e, false)
}

function onPointerCancel(e: PointerEvent) {
  release(e, true)
}

function onLostPointerCapture(e: PointerEvent) {
  release(e, true)
}

function onPointerLeave() {
  sheen = 0
  render()
}

function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Enter' && e.key !== ' ') return
  e.preventDefault()
  if (!e.repeat) flip(false)
}

function onClick(e: MouseEvent) {
  if (e.detail === 0) flip(false)
}

function onDragstart(e: DragEvent) {
  e.preventDefault()
}

function bindCard() {
  const card = rootEl.value
  if (!card) return
  card.addEventListener('pointerdown', onPointerDown)
  card.addEventListener('pointermove', onPointerMove)
  card.addEventListener('pointerup', onPointerUp)
  card.addEventListener('pointercancel', onPointerCancel)
  card.addEventListener('lostpointercapture', onLostPointerCapture)
  card.addEventListener('pointerleave', onPointerLeave)
  card.addEventListener('keydown', onKeydown)
  card.addEventListener('click', onClick)
  card.addEventListener('dragstart', onDragstart)
  applyA11y()
}

function unbindCard() {
  const card = rootEl.value
  if (!card) return
  card.removeEventListener('pointerdown', onPointerDown)
  card.removeEventListener('pointermove', onPointerMove)
  card.removeEventListener('pointerup', onPointerUp)
  card.removeEventListener('pointercancel', onPointerCancel)
  card.removeEventListener('lostpointercapture', onLostPointerCapture)
  card.removeEventListener('pointerleave', onPointerLeave)
  card.removeEventListener('keydown', onKeydown)
  card.removeEventListener('click', onClick)
  card.removeEventListener('dragstart', onDragstart)
  cancelAnimationFrame(spinRaf)
}

onMounted(bindCard)
onBeforeUnmount(unbindCard)
onBeforeUnmount(() => {
  reflection?.dispose()
  reflection = null
})
</script>

<template>
  <div ref="rootEl" class="fc" role="button" tabindex="0" data-axis="y" data-draggable :style="aspectStyle" aria-label="分享卡片，点击或拖拽翻面">
    <div ref="rotorEl" class="fc-rotor">
      <figure ref="frontEl" class="poster fc-face fc-face--front">
        <img v-if="coverOk && coverUrl" :src="coverUrl" :alt="`${title} 海报`" @load="onCoverLoad" @error="onCoverError">
        <div v-else class="poster-fallback"><span>zplayer</span></div>
        <canvas ref="glCanvas" class="rc-canvas" aria-hidden="true" />
        <button class="repaint" title="刷新二维码（分享被淘汰/失效后重新生成）" :disabled="refreshDisabled" aria-label="刷新二维码" @click.stop="emit('refresh')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.4-5.7" /><path d="M20 4v4h-4" /></g></svg>
        </button>
        <figcaption class="pcap">
          <span class="ptx">
            <span class="ptag">{{ tag }}</span>
            <h3>{{ title }}</h3>
            <span class="pm">{{ meta }}</span>
            <span class="pbrand">zplayer</span>
          </span>
          <span class="pqr">
            <span class="box"><img :src="qr" alt=""></span>
            <span class="cap">{{ caption }}</span>
          </span>
        </figcaption>
        <span class="fc-glare" aria-hidden="true" />
      </figure>
      <div ref="backEl" class="fc-face fc-face--back" aria-hidden="true">
        <div class="fback">
          <div class="fback-top">
            <span class="fb-logo">zplayer</span>
            <span class="fb-tag">分享凭证</span>
          </div>
          <h4 class="fback-title">{{ title }}</h4>
          <p class="fback-meta">{{ tag }}{{ meta ? ` · ${meta}` : '' }}</p>
          <img class="fback-qr" :src="qr" alt="">
          <p class="fback-qrcap">{{ caption }}</p>
          <p class="fback-hint">
            <template v-for="(line, i) in hints" :key="i">
              {{ line }}<br v-if="i < hints.length - 1">
            </template>
          </p>
        </div>
        <span class="fc-glare" aria-hidden="true" />
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 翻面卡样式（设计稿类逐条移植）：观感数值一字不改；主题色收敛为 --fcx-* 变量表，
   深色默认值在 .fc 上声明，浅色经 :global(html[data-theme='light']) 覆盖变量。
   --fc-gx/gy/sheen 与 --rc-* 是 JS 逐帧写入的动效变量，勿并入主题表。 */
.fc {
  --fcx-serif: "Songti SC", "Noto Serif SC", "Source Han Serif SC", "STSong", SimSun, serif;
  --fcx-mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, monospace;
  --fcx-band: #0b0e14;
  --fcx-face-border: rgba(255, 255, 255, 0.13);
  --fcx-face-shadow: 0 34px 70px -18px rgba(0, 0, 0, 0.85), 0 0 0 1px rgba(0, 0, 0, 0.4);
  --fcx-title: #f2f5fb;
  --fcx-cap-ink: #a6b0c0;
  --fcx-cap-border: rgba(255, 255, 255, 0.1);
  --fcx-cap-tag: #ccd4e1;
  --fcx-cap-tag-bg: rgba(255, 255, 255, 0.07);
  --fcx-cap-tag-border: rgba(255, 255, 255, 0.15);
  --fcx-brand: #737f92;
  --fcx-cap-cap: #a7b1c0;
  --fcx-repaint-ink: #e6ebf6;
  --fcx-repaint-bg: rgba(9, 12, 18, 0.45);
  --fcx-repaint-border: rgba(255, 255, 255, 0.22);
  --fcx-repaint-bg-hover: rgba(9, 12, 18, 0.8);
  --fcx-qr-shadow: 0 8px 18px rgba(0, 0, 0, 0.5);
  --fcx-qr-border: none;
  --fcx-sheen-opacity: 0.78;
  --fcx-metal-opacity: 1;
  --fcx-back-title: #f2f5fb;
  --fcx-back-meta: #9aa6ba;
  --fcx-back-logo: #7b8698;
  --fcx-back-tag: #aab4c6;
  --fcx-back-tag-border: rgba(255, 255, 255, 0.18);
  --fcx-back-qrcap: #aab4c6;
  --fcx-back-hint: #8995a9;
  --fcx-back-foot: #737f92;
  --fcx-back-foot-b: #aab4c6;
  --fcx-back-border: rgba(255, 255, 255, 0.12);
  --fcx-back-line: rgba(255, 255, 255, 0.025);
  --fcx-fallback-ink: rgba(244, 241, 232, 0.42);
  position: relative;
  width: 100%;
  outline: none;
  cursor: pointer;
  perspective: 1100px;
  transform-style: preserve-3d;
  will-change: transform;
  transition: transform 0.45s cubic-bezier(0.2, 0.8, 0.3, 1);
  touch-action: pan-y;
  user-select: none;
  -webkit-user-select: none;
  -webkit-tap-highlight-color: transparent;
}

.fc[data-draggable] { cursor: grab }
.fc[data-dragging] { cursor: grabbing }
.fc:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; border-radius: 15px }
.fc-rotor { position: absolute; inset: 0; transform-style: preserve-3d; will-change: transform }
.fc-face {
  position: absolute; inset: 0; border-radius: 15px; overflow: hidden;
  background: var(--fcx-band);
  border: 1px solid var(--fcx-face-border);
  box-shadow: var(--fcx-face-shadow);
  backface-visibility: hidden;
  -webkit-backface-visibility: hidden;
}
.fc-face--back { transform: rotateY(180deg) }
.fc-glare { position: absolute; inset: 0; z-index: 4; pointer-events: none; border-radius: inherit;
  background: radial-gradient(circle farthest-side at var(--fc-gx, 50%) var(--fc-gy, 50%),
    rgba(255, 255, 255, 0.16) 0%, rgba(255, 255, 255, 0.08) 20%, rgba(255, 255, 255, 0) 60%);
  opacity: var(--fc-sheen, 0);
}

.poster { position: relative; width: 100%; height: 100%; margin: 0; --mx: 50%; --my: 26% }
.poster > img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: center 32%; display: block }
.poster-fallback { position: absolute; inset: 0; display: grid; place-items: center; background: linear-gradient(165deg, #1a2030 0%, #10131c 60%, #0a0d13 100%) }
.poster-fallback span { font: 600 13px/1 var(--fcx-mono); letter-spacing: 0.26em; color: var(--fcx-fallback-ink); text-transform: uppercase }
.rc-canvas { position: absolute; inset: 0; z-index: 1; display: block; width: 100%; height: 100%; mix-blend-mode: screen; pointer-events: none; opacity: 0; transition: opacity 0.55s; filter: brightness(0.55) }
.fc.rc-ready { transform: perspective(900px) translate3d(0, var(--rc-lift, 0px), 0) rotateX(var(--rc-rotate-x, 0deg)) rotateY(var(--rc-rotate-y, 0deg)); transition: none }
.fc.rc-ready .rc-canvas { opacity: 0.42 }
.fc.rc-ready .poster::after { display: none }
.poster::before {
  content: ""; position: absolute; inset: 0; z-index: 5; pointer-events: none; border-radius: inherit; padding: 1.6px;
  background: linear-gradient(135deg, rgba(255, 255, 255, 0.92) 0%, rgba(176, 192, 220, 0.3) 16%, rgba(255, 255, 255, 0.04) 38%, rgba(150, 170, 208, 0.62) 60%, rgba(255, 255, 255, 0.82) 80%, rgba(120, 140, 180, 0.34) 100%);
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor; mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); mask-composite: exclude;
  opacity: var(--fcx-metal-opacity);
}
.poster::after {
  content: ""; position: absolute; inset: 0; z-index: 1; pointer-events: none; border-radius: inherit;
  background:
    radial-gradient(circle at var(--mx) var(--my), rgba(255, 255, 255, 0.34), rgba(255, 255, 255, 0.08) 26%, transparent 56%),
    linear-gradient(112deg, transparent 32%, rgba(255, 255, 255, 0.18) 46%, rgba(255, 255, 255, 0.04) 54%, transparent 68%);
  background-size: 100% 100%, 260% 100%;
  mix-blend-mode: screen; opacity: var(--fcx-sheen-opacity); transition: opacity 0.3s;
  animation: metalSheen 6s cubic-bezier(0.45, 0, 0.25, 1) infinite;
}
.fc:hover .poster::after { opacity: 1 }
@keyframes metalSheen { 0%, 14% { background-position: 0 0, 130% 0 } 46%, 100% { background-position: 0 0, -130% 0 } }

.pcap {
  position: absolute; left: 0; right: 0; bottom: 0; z-index: 2;
  display: grid; grid-template-columns: minmax(0, 1fr) 62px; gap: 14px; align-items: end;
  padding: 12px 15px 14px; background: var(--fcx-band); border-top: 1px solid var(--fcx-cap-border);
}
.ptx { min-width: 0 }
.ptag { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: 5px; font-size: 9.5px; color: var(--fcx-cap-tag); background: var(--fcx-cap-tag-bg); border: 1px solid var(--fcx-cap-tag-border) }
.pcap h3 { font-family: var(--fcx-serif); font-size: 22px; font-weight: 700; letter-spacing: 0.015em; margin-top: 7px; line-height: 1.18; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--fcx-title) }
.pcap .pm { display: block; margin-top: 3px; font-size: 10.5px; color: var(--fcx-cap-ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
.pbrand { display: block; margin-top: 9px; font: 600 8.5px/1 var(--fcx-mono); letter-spacing: 0.26em; color: var(--fcx-brand); text-transform: uppercase }
.pqr { text-align: center }
.pqr .box { display: block; width: 62px; height: 62px; background: #fff; border-radius: 8px; padding: 4px; box-shadow: var(--fcx-qr-shadow); border: var(--fcx-qr-border) }
.pqr .box img { display: block; width: 100%; height: 100% }
.pqr .cap { display: block; margin-top: 5px; font-size: 9px; letter-spacing: 0.02em; color: var(--fcx-cap-cap); white-space: nowrap }
.repaint { position: absolute; right: 11px; top: 11px; z-index: 3; width: 30px; height: 30px; border-radius: 9px; display: grid; place-items: center; color: var(--fcx-repaint-ink); background: var(--fcx-repaint-bg); border: 1px solid var(--fcx-repaint-border); backdrop-filter: blur(10px); transition: background 0.15s; cursor: pointer; padding: 0 }
.repaint:hover:not(:disabled) { background: var(--fcx-repaint-bg-hover) }
.repaint:disabled { opacity: 0.4; cursor: default }
.repaint svg { width: 16px; height: 16px }

.fback { position: relative; z-index: 1; display: flex; flex-direction: column; height: 100%; padding: 20px 19px 19px }
.fback::before { content: ""; position: absolute; inset: 0; z-index: -1; opacity: 0.5; pointer-events: none;
  background: repeating-linear-gradient(135deg, transparent 0 11px, var(--fcx-back-line) 11px 12px) }
.fback-top { display: flex; align-items: center; justify-content: space-between }
.fback-top .fb-logo { font: 600 9px/1 var(--fcx-mono); letter-spacing: 0.24em; color: var(--fcx-back-logo); text-transform: uppercase }
.fback-top .fb-tag { font-size: 9px; color: var(--fcx-back-tag); border: 1px solid var(--fcx-back-tag-border); border-radius: 5px; padding: 3px 7px }
.fback-title { font-family: var(--fcx-serif); font-size: 26px; font-weight: 700; line-height: 1.2; color: var(--fcx-back-title); margin: 22px 0 0 }
.fback-meta { font-size: 11px; color: var(--fcx-back-meta); margin-top: 6px }
.fback-qr { display: block; width: 104px; height: 104px; padding: 7px; background: #fff; border-radius: 10px; box-shadow: 0 10px 26px rgba(0, 0, 0, 0.5); margin: 24px auto 0 }
.fback-qrcap { font-size: 10px; color: var(--fcx-back-qrcap); text-align: center; margin-top: 9px }
.fback-hint { font-size: 10px; line-height: 1.55; color: var(--fcx-back-hint); text-align: center; margin-top: 14px; margin-bottom: 0 }
.fback-foot { margin-top: auto; display: flex; align-items: center; justify-content: space-between; padding-top: 13px; border-top: 1px solid var(--fcx-back-border); font-size: 9px; color: var(--fcx-back-foot) }
.fback-foot b { font-weight: 600; letter-spacing: 0.02em; color: var(--fcx-back-foot-b) }

/* 浅色主题：设计稿 [data-theme="light"] 规则逐条转变量覆盖。
   注意必须用 :global(选择器 .fc) 整段包裹形式——前缀形式
   :global(html[data-theme='light']) .fc 会在 scoped 编译时丢弃后代段（弹窗组件实证坑）。 */
:global(html[data-theme='light'] .fc) {
  --fcx-band: #ffffff;
  --fcx-face-border: rgba(18, 28, 48, 0.12);
  --fcx-face-shadow: 0 30px 62px -20px rgba(22, 36, 66, 0.4), 0 0 0 1px rgba(18, 28, 48, 0.05);
  --fcx-title: #0f131b;
  --fcx-cap-ink: #5f6a7a;
  --fcx-cap-border: #e7ebf3;
  --fcx-cap-tag: #3b4763;
  --fcx-cap-tag-bg: #eef2fb;
  --fcx-cap-tag-border: #dbe4f6;
  --fcx-brand: #7b8698;
  --fcx-cap-cap: #6b7686;
  --fcx-repaint-ink: #1d2536;
  --fcx-repaint-bg: rgba(255, 255, 255, 0.78);
  --fcx-repaint-border: rgba(18, 28, 48, 0.14);
  --fcx-repaint-bg-hover: #ffffff;
  --fcx-qr-shadow: 0 8px 16px rgba(22, 36, 66, 0.12);
  --fcx-qr-border: 1px solid #e6eaf2;
  --fcx-sheen-opacity: 0.6;
  --fcx-metal-opacity: 0.5;
  --fcx-back-title: #0f131b;
  --fcx-back-meta: #5f6a7a;
  --fcx-back-tag: #3d4759;
  --fcx-back-tag-border: #dbe2ee;
  --fcx-back-qrcap: #5f6a7a;
  --fcx-back-hint: #6b7689;
  --fcx-back-foot: #7b8698;
  --fcx-back-foot-b: #3d4759;
  --fcx-back-border: #e3e8f1;
  --fcx-back-line: rgba(16, 24, 40, 0.035);
  --fcx-fallback-ink: rgba(18, 28, 48, 0.35);
}

@media (prefers-reduced-motion: reduce) {
  .poster::after { animation: none; background-position: 0 0, 120% 0 }
}
</style>
