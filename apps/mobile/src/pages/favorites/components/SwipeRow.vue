<script setup lang="ts">
/**
 * 可左滑删除的行容器（复刻 music-mine/MineSongItem 的手势交互）。
 *
 * - 右侧 140rpx 删除按钮（图标+文字），默认被内容层遮盖，左滑露出
 * - 拖动跟手、松手吸附（半宽阈值），边界阻尼
 * - 多行互斥：父组件用 openKey 统一管理，展开一个自动收起其他
 * - 展开态点内容只收起、不触发 press，防误触
 * slot 放卡片正文；卡片底色/圆角/描边由本组件提供。
 */
interface Props {
  itemKey: string
  /** 当前展开的行 key（父组件管理，null = 全部收起） */
  openKey: string | null
}
interface Emits {
  // 不用 'tap'：与 uni-app <view> 原生 tap 事件名冲突
  press: []
  delete: []
  open: [key: string | null]
}
const props = defineProps<Props>()
const emit = defineEmits<Emits>()

// delete-btn 宽度 140rpx；translateX 单位是 px，需 upx2px 换算保持一致，
// 否则左滑距离大于按钮宽度，内容会被多推出去露出中间空白
const DELETE_WIDTH = uni.upx2px(140)

const translateX = ref(0)
/** 仅在松手吸附时启用过渡；拖动跟手阶段关闭，避免位移延迟 */
const smooth = ref(true)

let startX = 0
let startY = 0
let startTranslate = 0
let horizontal = false
let decided = false

function onTouchStart(e: any) {
  const t = e.touches[0]
  startX = t.clientX
  startY = t.clientY
  startTranslate = translateX.value
  horizontal = false
  decided = false
  smooth.value = false
}

function onTouchMove(e: any) {
  const t = e.touches[0]
  const dx = t.clientX - startX
  const dy = t.clientY - startY
  if (!decided) {
    // 首次显著位移决定横/竖方向，避免抢占列表竖向滚动
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8)
      return
    decided = true
    horizontal = Math.abs(dx) > Math.abs(dy)
    if (horizontal)
      emit('open', props.itemKey)
  }
  if (!horizontal)
    return

  let next = startTranslate + dx
  if (next > 0)
    next = next * 0.3 // 关闭态向右滑的阻尼
  else if (next < -DELETE_WIDTH)
    next = -DELETE_WIDTH + (next + DELETE_WIDTH) * 0.3 // 超出按钮宽度的阻尼
  translateX.value = next
}

function onTouchEnd() {
  if (!horizontal)
    return
  smooth.value = true
  if (translateX.value < -DELETE_WIDTH / 2) {
    translateX.value = -DELETE_WIDTH
    emit('open', props.itemKey)
  }
  else {
    translateX.value = 0
    emit('open', null)
  }
}

// 父级 openKey 变化（滑开其他行）时，若自己处于展开则收起
watch(() => props.openKey, (key) => {
  if (key !== props.itemKey && translateX.value !== 0) {
    smooth.value = true
    translateX.value = 0
  }
})

function onContentTap() {
  if (translateX.value < 0) {
    // 展开态点击内容：先收起，不触发跳转，避免误触
    smooth.value = true
    translateX.value = 0
    emit('open', null)
    return
  }
  emit('press')
}

function onDelete() {
  emit('delete')
}
</script>

<template>
  <view class="swipe-row">
    <!-- 删除按钮：贴右侧，被内容层遮盖，左滑后露出 -->
    <view class="delete-btn" @tap.stop="onDelete">
      <wd-icon name="delete" size="20px" color="#fff" />
      <text class="delete-text">
        删除
      </text>
    </view>
    <view
      class="slide-content"
      :style="{ transform: `translateX(${translateX}px)`, transition: smooth ? 'transform 0.25s ease' : 'none' }"
      @touchstart="onTouchStart"
      @touchmove="onTouchMove"
      @touchend="onTouchEnd"
      @tap="onContentTap"
    >
      <slot />
    </view>
  </view>
</template>

<style lang="scss" scoped>
.swipe-row {
  position: relative;
  overflow: hidden;
  margin-bottom: 16rpx;
  border: 1rpx solid var(--zy-border);
  border-radius: 14rpx;
}

.delete-btn {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 140rpx;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6rpx;
  background: #e54545;

  &:active {
    background: #c73838;
  }
}

.delete-text {
  font-size: 22rpx;
  color: #fff;
}

.slide-content {
  position: relative;
  z-index: 2;
  background: var(--zy-bg-card);
}
</style>
