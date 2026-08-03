import { ref } from 'vue'

interface PinchOptions {
  minScale?: number
  maxScale?: number
}

export function usePinchZoom(opts: PinchOptions = {}) {
  const min = opts.minScale ?? 1
  const max = opts.maxScale ?? 4
  const scale = ref(1)
  const tx = ref(0)
  const ty = ref(0)
  let startDist = 0
  let startScale = 1
  let startTx = 0
  let startTy = 0

  function dist(t0: any, t1: any): number {
    const dx = t0.x - t1.x
    const dy = t0.y - t1.y
    return Math.sqrt(dx * dx + dy * dy)
  }

  function onTouchStart(e: any) {
    if (e.touches.length < 2) return
    startDist = dist(e.touches[0], e.touches[1])
    startScale = scale.value
    startTx = tx.value
    startTy = ty.value
  }

  function onTouchMove(e: any) {
    if (e.touches.length < 2) return
    const d = dist(e.touches[0], e.touches[1])
    if (startDist <= 0) return
    let next = startScale * (d / startDist)
    if (next < min) next = min
    if (next > max) next = max
    scale.value = next
    if (next === 1) {
      tx.value = 0
      ty.value = 0
    }
  }

  function onTouchEnd() {
    if (scale.value < 1.05) {
      scale.value = 1
      tx.value = 0
      ty.value = 0
    }
  }

  function reset() {
    scale.value = 1
    tx.value = 0
    ty.value = 0
  }

  return {
    scale,
    tx,
    ty,
    onTouchStart,
    onTouchMove,
    onTouchEnd,
    reset,
  }
}