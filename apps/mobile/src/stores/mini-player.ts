import { defineStore } from 'pinia'
import { ref } from 'vue'

/**
 * MiniPlayer 收起态圆球的悬浮位置。
 *
 * 设计为分辨率/旋转无关：
 * - side: 'left' | 'right' —— 圆球贴哪条竖直边
 * - yRatio: 0~1 —— 圆球中心在「可拖竖直区间」内的相对位置（0=顶部, 1=底部）
 *
 * 实际像素坐标由组件根据当前页面可拖区间实时算出，持久化只存这两项，
 * 换机型/横竖屏旋转后仍能正确还原相对位置。
 */
export const useMiniPlayerStore = defineStore('mini-player', () => {
  const side = ref<'left' | 'right'>('right')
  const yRatio = ref(0.5)
  // 半藏态全局持久化：跨页面/跨 layout 组件重建后仍保持
  const tucked = ref(false)

  function setPosition(newSide: 'left' | 'right', newYRatio: number) {
    side.value = newSide
    yRatio.value = Math.max(0, Math.min(1, newYRatio))
  }

  function setTucked(val: boolean) {
    tucked.value = val
  }

  return {
    side,
    yRatio,
    tucked,
    setPosition,
    setTucked,
  }
}, {
  persist: true,
})
