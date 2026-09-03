<script setup lang="ts">
import { computed, onMounted, ref, watch, type CSSProperties } from 'vue'
import { useCardTilt } from '@/composables/useCardTilt'

/**
 * 音乐封面 3D 组件。
 *
 * 视觉层次（从底到顶）：
 *   1. 黑胶盘：圆形，rAF 旋转，播放时 33 RPM（标准唱片转速），暂停时降到 1/6 速。
 *      盘面有同心圆纹路 + 中心彩色标签（跟随主色），黑色 + 反光质感。
 *   2. 封面：方块，居中叠在黑胶标签上方，慢速 Y 轴往返摇摆（播放/hover 时启动）。
 *   3. 整个 stage 用 useCardTilt 做 hover 3D 倾斜（perspective 1100px，比卡片更夸张）。
 *
 * 性能：
 *   - 旋转用 CSS animation（GPU 加速，不会触发 reflow）
 *   - 倾斜用 rAF + transform，不会触发 layout
 *   - 内部所有层都有 will-change: transform
 *
 * 无障碍：
 *   - 触屏 / prefers-reduced-motion → 倾斜自动关闭（useCardTilt 内部判断）
 *   - 黑胶盘在 disabled 情况下也保留旋转（rotation 本身是无障碍友好的视觉反馈，
 *     但用户明确要减少动效时也会被全局 @media 抑制）
 */
const props = withDefaults(defineProps<{
  /** 封面图片 URL（空时显示 ♪ 占位） */
  src?: string
  /** 封面描述，用于 img alt + 黑胶标签文字 */
  alt?: string
  /** 边长（px），默认 280 */
  size?: number
  /** 是否正在播放；控制黑胶转速 + 是否启动封面摇摆 */
  isPlaying?: boolean
}>(), {
  src: '',
  alt: '',
  size: 280,
  isPlaying: false,
})

const stageRef = ref<HTMLElement | null>(null)
const tilt = useCardTilt({ maxAngle: 14, scale: 1.04, perspective: 1100 })
onMounted(() => { if (stageRef.value) tilt.bind(stageRef.value) })

// tilt.style 是 ComputedRef<CSSProperties>,显式取 .value 转成普通对象给 :style 数组绑。
const tiltStyle = computed<CSSProperties>(() => tilt.style.value)

// 33 RPM = 60/33 ≈ 1.818s/圈；暂停时降到 1/6 让画面不显呆滞
const spinDuration = computed(() => (props.isPlaying ? '1.818s' : '11s'))

// 封面摇摆：默认关闭，播放 或 hover 时启动
const coverSwayActive = ref(false)
watch(() => props.isPlaying, (v) => {
  if (v) coverSwayActive.value = true
}, { immediate: true })
watch(tilt.isHovering, (v) => {
  if (v) coverSwayActive.value = true
})

// 标签文字：取前 2 字（中文）或前 2 字符，超长截断
const labelText = computed(() => {
  const s = props.alt || ''
  return s.length > 2 ? s.slice(0, 2) : s
})
</script>

<template>
  <div
    ref="stageRef"
    class="vinyl-stage"
    :style="[tiltStyle, { '--vinyl-size': size + 'px' }]"
    :aria-label="alt || '音乐封面'"
  >
    <!-- 黑胶盘（最底层，rAF 旋转） -->
    <div class="vinyl-disc" :style="{ animationDuration: spinDuration }">
      <!-- 同心圆纹路用伪元素比嵌套 div 更省 DOM -->
      <div class="vinyl-label">
        <span class="vinyl-label-text">{{ labelText }}</span>
      </div>
    </div>

    <!-- 封面（中上层，hover/播放时 Y 轴摇摆） -->
    <div class="vinyl-cover-wrap" :class="{ sway: coverSwayActive }">
      <div class="vinyl-cover">
        <img
          v-if="src"
          :src="src"
          :alt="alt"
          class="vinyl-cover-img"
          draggable="false"
        />
        <div v-else class="vinyl-cover-empty" aria-hidden="true">♪</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.vinyl-stage {
  position: relative;
  width: var(--vinyl-size, 280px);
  height: var(--vinyl-size, 280px);
  /* 入场用 fade，避免切换歌曲时突然出现 */
  animation: vinyl-in 0.5s ease-out both;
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
      transparent 0, transparent 1.4px,
      rgba(255, 255, 255, 0.045) 1.4px, rgba(255, 255, 255, 0.045) 2.4px
    ),
    radial-gradient(
      circle at 30% 30%,
      #2a2a2a 0%, #141414 35%, #050505 70%, #1a1a1a 100%
    );
  box-shadow:
    0 14px 44px rgba(0, 0, 0, 0.55),
    inset 0 0 0 1px rgba(255, 255, 255, 0.06),
    inset 0 0 32px rgba(0, 0, 0, 0.7);
  animation: vinyl-spin linear infinite;
  will-change: transform;
}
@keyframes vinyl-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.vinyl-label {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 38%;
  height: 38%;
  transform: translate(-50%, -50%);
  border-radius: 50%;
  background:
    linear-gradient(135deg,
      var(--accent),
      color-mix(in oklab, var(--accent) 65%, #000));
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow:
    inset 0 0 0 3px rgba(0, 0, 0, 0.45),
    inset 0 0 0 5px rgba(255, 255, 255, 0.14),
    0 0 14px rgba(0, 0, 0, 0.4);
  overflow: hidden;
}
.vinyl-label-text {
  color: white;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.05em;
  padding: 4px;
  text-align: center;
  /* 文字加一层细描边，增强在彩色背景上的对比度 */
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.3);
}

/* === 封面 === */
.vinyl-cover-wrap {
  position: absolute;
  inset: 15%; /* 封面占 70%，让黑胶在四角露出 */
  z-index: 2;
  transform-style: preserve-3d;
  transform-origin: center center;
}
.vinyl-cover-wrap.sway {
  animation: cover-sway 7s ease-in-out infinite;
}
@keyframes cover-sway {
  0%   { transform: rotateY(-14deg); }
  50%  { transform: rotateY(14deg); }
  100% { transform: rotateY(-14deg); }
}

.vinyl-cover {
  width: 100%;
  height: 100%;
  border-radius: 8px;
  overflow: hidden;
  background: var(--bg-elevated);
  box-shadow:
    0 10px 28px rgba(0, 0, 0, 0.5),
    0 0 0 1px rgba(255, 255, 255, 0.08);
  will-change: transform;
}
.vinyl-cover-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  user-select: none;
  -webkit-user-drag: none;
}
.vinyl-cover-empty {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 56px;
  color: var(--text-muted);
  background: linear-gradient(145deg, var(--bg-elevated), var(--bg-active));
}

/* === 减少动效兜底（与 useCardTilt 内的判断冗余防护） === */
@media (prefers-reduced-motion: reduce) {
  .vinyl-stage,
  .vinyl-disc,
  .vinyl-cover-wrap {
    animation: none !important;
  }
}
</style>
