import { computed, onUnmounted, ref, type CSSProperties } from 'vue'

/**
 * 鼠标跟随 3D 倾斜（CSS 3D，无任何依赖）。
 *
 * 用法：
 *   const cardRef = ref<HTMLElement | null>(null)
 *   const tilt = useCardTilt({ maxAngle: 10, scale: 1.04 })
 *   onMounted(() => { if (cardRef.value) tilt.bind(cardRef.value) })
 *
 *   <div ref="cardRef" :style="tilt.style">...</div>
 *
 * 自动跳过：
 *   - prefers-reduced-motion: reduce（无障碍场景）
 *   - (pointer: coarse) 触屏设备（无 hover 概念）
 *   - 组件 unmount 时自动解绑 + 取消 rAF
 */
export interface UseCardTiltOptions {
  /** 最大倾斜角度（度）。默认 10。 */
  maxAngle?: number
  /** hover 时整体缩放，默认 1.04。 */
  scale?: number
  /** 透视距离（px），越小倾斜越夸张。默认 900。 */
  perspective?: number
  /** rAF lerp 跟随系数 (0-1)，越大越跟手。默认 0.18。 */
  follow?: number
  /** Y 轴方向反转：true → 卡片上沿朝向鼠标。默认 true。 */
  invertY?: boolean
}

export interface UseCardTiltReturn {
  bind: (el: HTMLElement) => void
  unbind: () => void
  transform: import('vue').ComputedRef<string>
  transition: string
  isHovering: import('vue').Ref<boolean>
  style: import('vue').ComputedRef<CSSProperties>
}

const REDUCED_MOTION = typeof window !== 'undefined'
  && !!window.matchMedia
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches
const COARSE_POINTER = typeof window !== 'undefined'
  && !!window.matchMedia
  && window.matchMedia('(pointer: coarse)').matches

export function useCardTilt(options: UseCardTiltOptions = {}): UseCardTiltReturn {
  const {
    maxAngle = 10,
    scale = 1.04,
    perspective = 900,
    follow = 0.18,
    invertY = true,
  } = options

  const disabled = REDUCED_MOTION || COARSE_POINTER

  const targetX = ref(0)
  const targetY = ref(0)
  const currentX = ref(0)
  const currentY = ref(0)
  const isHovering = ref(false)

  let rafId: number | null = null
  let el: HTMLElement | null = null

  function lerp(a: number, b: number, t: number) {
    return a + (b - a) * t
  }

  function tick() {
    currentX.value = lerp(currentX.value, targetX.value, follow)
    currentY.value = lerp(currentY.value, targetY.value, follow)
    if (Math.abs(currentX.value - targetX.value) < 0.05
      && Math.abs(currentY.value - targetY.value) < 0.05) {
      currentX.value = targetX.value
      currentY.value = targetY.value
      rafId = null
      return
    }
    rafId = requestAnimationFrame(tick)
  }

  function startLoop() {
    if (rafId === null) rafId = requestAnimationFrame(tick)
  }

  function onMouseMove(e: MouseEvent) {
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1
    const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1
    targetY.value = nx * maxAngle
    targetX.value = (invertY ? -ny : ny) * maxAngle
    if (!isHovering.value) isHovering.value = true
    startLoop()
  }

  function onMouseLeave() {
    isHovering.value = false
    targetX.value = 0
    targetY.value = 0
    startLoop()
  }

  function bind(target: HTMLElement) {
    el = target
    target.addEventListener('mousemove', onMouseMove)
    target.addEventListener('mouseleave', onMouseLeave)
  }

  function unbind() {
    if (el) {
      el.removeEventListener('mousemove', onMouseMove)
      el.removeEventListener('mouseleave', onMouseLeave)
      el = null
    }
    if (rafId !== null) {
      cancelAnimationFrame(rafId)
      rafId = null
    }
  }

  onUnmounted(unbind)

  const transform = computed(() => {
    if (disabled) return ''
    const s = isHovering.value ? scale : 1
    return `perspective(${perspective}px) rotateX(${currentX.value.toFixed(2)}deg) rotateY(${currentY.value.toFixed(2)}deg) scale3d(${s},${s},${s})`
  })

  const transition = 'transform 0.32s cubic-bezier(0.2, 0.7, 0.2, 1)'

  const style = computed<CSSProperties>(() => {
    if (disabled) return {}
    return {
      transform: transform.value,
      transition,
      willChange: 'transform',
    }
  })

  return { bind, unbind, transform, transition, isHovering, style }
}
