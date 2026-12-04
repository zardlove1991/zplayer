<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch, type CSSProperties } from 'vue'
import { useCardTilt } from '@motion-effects/vue/engines'

/**
 * 黑胶唱片组件（QQ 音乐式）。
 *
 * 视觉层次（从底到顶）：
 *   1. 黑胶盘：圆形，盘心是圆形封面（唱片标签位，随盘一起转），无封面时
 *      回退到取色标签。转速由 rAF 循环 JS 驱动，带 rubato 弹性（古典乐式的
 *      缓慢正弦起伏）；暂停时带唱片机惯性缓缓停稳并完全静止（循环退出），
 *      播放时缓起。
 *   2. 高光 sheen：静止不转，模拟固定光源打在盘面上的反光。
 *   3. 整个 stage 用 useCardTilt 做 hover 3D 倾斜。
 *
 * 环绕盘缘的动态氛围由播放页的 AlbumFlowBackground（Apple Music 式封面
 * 流体背景）承担，本组件不再自带粒子/光环。
 */

const props = withDefaults(defineProps<{
  /** 封面图片 URL（空时显示取色标签占位） */
  src?: string
  /** 封面描述，用于 img alt + 标签文字 */
  alt?: string
  /** 是否正在播放；控制黑胶基础转速 */
  isPlaying?: boolean
  /** 封面取色（rgb()/#hex），驱动盘面染色（CSS 变量） */
  tint?: string
}>(), {
  src: '',
  alt: '',
  isPlaying: false,
  tint: '#c8a87c',
})

const stageRef = ref<HTMLElement | null>(null)
const discRef = ref<HTMLElement | null>(null)
const tilt = useCardTilt({ maxAngle: 10, scale: 1.03, perspective: 1100 })
onMounted(() => { if (stageRef.value) tilt.bind(stageRef.value) })
onUnmounted(() => {
  stopLoop()
})

// tilt.style 是 ComputedRef<CSSProperties>,显式取 .value 转成普通对象给 :style 数组绑。
const tiltStyle = computed<CSSProperties>(() => tilt.style.value)

// 标签文字：取前 2 字（中文）或前 2 字符，超长截断
const labelText = computed(() => {
  const s = props.alt || ''
  return s.length > 2 ? s.slice(0, 2) : s
})

// ── 黑胶 rubato 转速（JS 驱动，角度累积制）──

/** 播放时基础角速度（rad/s）：~13s 一圈，从容不机械 */
const spinOmegaPlay = (Math.PI * 2) / 13
/** rubato 起伏幅度（±18%）与周期（11s）：古典乐演奏式的弹性转速 */
const RUBATO_AMP = 0.18
const RUBATO_PERIOD = 11
/** 启停惯性：速度系数每秒向目标指数靠拢的速率，~1.5s 停稳/起转，像真实唱片机 */
const SPIN_EASE_RATE = 3

let discAngle = 0
let discSpeed = 0
let rafId = 0
let lastFrameAt = 0

const reducedMotion = typeof window !== 'undefined'
  && !!window.matchMedia
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches

function animate(now: number) {
  rafId = 0
  const dt = Math.min(0.1, Math.max(0, (now - lastFrameAt) / 1000))
  lastFrameAt = now
  // 启停缓动：播放 → 全速，暂停 → 0（角度累积制，起转/停稳相位都连续）
  const target = props.isPlaying ? 1 : 0
  discSpeed += (target - discSpeed) * Math.min(1, dt * SPIN_EASE_RATE)
  if (target === 0 && discSpeed < 0.005) {
    // 已停稳：暂停期间完全静止，退出循环（零 rAF 开销），恢复播放时 watch 再拉起
    discSpeed = 0
    return
  }
  // rubato：基础角速度 × 缓慢正弦起伏 × 启停系数
  const omega = spinOmegaPlay
    * (1 + RUBATO_AMP * Math.sin((Math.PI * 2 * now) / 1000 / RUBATO_PERIOD))
    * discSpeed
  discAngle += omega * dt
  const disc = discRef.value
  if (disc) disc.style.transform = `rotate(${discAngle.toFixed(4)}rad)`
  rafId = requestAnimationFrame(animate)
}

function startLoop() {
  if (rafId || reducedMotion) return
  lastFrameAt = performance.now()
  rafId = requestAnimationFrame(animate)
}

function stopLoop() {
  if (rafId) cancelAnimationFrame(rafId)
  rafId = 0
}

// 暂停 → 循环自然停稳后自行退出；播放 → 重新拉起
watch(() => props.isPlaying, (playing) => {
  if (playing) startLoop()
})

onMounted(() => {
  startLoop()
})
</script>

<template>
  <div
    ref="stageRef"
    class="vinyl-stage"
    role="img"
    :style="[tiltStyle, { '--tint': tint }]"
    :aria-label="alt || '音乐封面'"
  >
    <!-- 黑胶盘（rubato 转速，JS 驱动；盘心圆形封面随盘转） -->
    <div ref="discRef" class="vinyl-disc">
      <img
        v-if="src"
        :src="src"
        :alt="alt"
        class="vinyl-cover-img"
        draggable="false"
      />
      <div v-else class="vinyl-cover-fallback">
        <span class="vinyl-cover-note" aria-hidden="true">♪</span>
        <span class="vinyl-label-text">{{ labelText }}</span>
      </div>
    </div>

    <!-- 固定光源高光（不随盘旋转） -->
    <div class="vinyl-sheen" aria-hidden="true" />
  </div>
</template>

<style scoped>
.vinyl-stage {
  position: relative;
  width: 100%;
  height: 100%;
  /* 入场用 fade + backwards（fill:both 会永久压过 tilt 的 inline transform） */
  animation: vinyl-in 0.5s ease-out backwards;
}
@keyframes vinyl-in {
  from { opacity: 0; transform: scale(0.92); }
  to { opacity: 1; transform: scale(1); }
}

/* === 黑胶盘 === */
.vinyl-disc {
  position: absolute;
  inset: 0;
  border-radius: 50%;
  background:
    repeating-radial-gradient(
      circle at center,
      transparent 0, transparent 1.5px,
      rgba(255, 255, 255, 0.04) 1.5px, rgba(255, 255, 255, 0.04) 2.5px
    ),
    radial-gradient(
      circle at 32% 28%,
      color-mix(in oklab, var(--tint, #c8a87c) 24%, #17171a) 0%,
      color-mix(in oklab, var(--tint, #c8a87c) 9%, #0d0d10) 36%,
      #060607 70%,
      color-mix(in oklab, var(--tint, #c8a87c) 7%, #121215) 100%
    );
  box-shadow:
    0 18px 60px rgba(0, 0, 0, 0.6),
    0 0 90px -18px var(--tint, #c8a87c),
    inset 0 0 0 1px rgba(255, 255, 255, 0.07),
    inset 0 0 40px rgba(0, 0, 0, 0.72);
  /* 转速由 JS（animate 循环）写入 transform，rubato 弹性速度 */
  will-change: transform;
}

/* 盘心圆形封面（唱片标签位），随盘一起旋转 */
.vinyl-cover-img {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 56%;
  height: 56%;
  transform: translate(-50%, -50%);
  border-radius: 50%;
  object-fit: cover;
  display: block;
  user-select: none;
  -webkit-user-drag: none;
  box-shadow:
    0 0 0 1px rgba(255, 255, 255, 0.12),
    0 0 0 10px rgba(0, 0, 0, 0.42),
    0 8px 26px rgba(0, 0, 0, 0.55);
}

/* 无封面回退：取色标签 */
.vinyl-cover-fallback {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 56%;
  height: 56%;
  transform: translate(-50%, -50%);
  border-radius: 50%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  background:
    linear-gradient(135deg,
      var(--tint, #c8a87c),
      color-mix(in oklab, var(--tint, #c8a87c) 60%, #000));
  box-shadow:
    0 0 0 10px rgba(0, 0, 0, 0.42),
    inset 0 0 0 3px rgba(0, 0, 0, 0.4),
    inset 0 0 0 5px rgba(255, 255, 255, 0.14);
  font-size: 30px;
  color: rgba(255, 255, 255, 0.9);
}
.vinyl-cover-note { line-height: 1; }
.vinyl-label-text {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.05em;
  color: #fff;
  padding: 0 8px;
  text-align: center;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);
}

/* === 固定光源高光 === */
.vinyl-sheen {
  position: absolute;
  inset: 0;
  border-radius: 50%;
  background: linear-gradient(
    128deg,
    rgba(255, 255, 255, 0.1) 0%,
    rgba(255, 255, 255, 0.02) 24%,
    transparent 44%,
    transparent 60%,
    rgba(255, 255, 255, 0.05) 86%
  );
  mix-blend-mode: screen;
  pointer-events: none;
}

/* === 减少动效兜底（盘面静止） === */
@media (prefers-reduced-motion: reduce) {
  .vinyl-stage {
    animation: none !important;
  }
}
</style>
