<script setup lang="ts">
interface Props {
  count: number
  showClear: boolean
}
interface Emits {
  clear: []
}

defineProps<Props>()
const emit = defineEmits<Emits>()

function onClear() {
  emit('clear')
}
</script>

<template>
  <view class="top-bar">
    <text class="top-bar-count">
      {{ count }} 条记录
    </text>
    <text v-if="showClear" class="clear-link" @tap="onClear">
      清除
    </text>
  </view>
</template>

<style lang="scss" scoped>
.top-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16rpx 32rpx;
}

.top-bar-count {
  font-size: 24rpx;
  color: var(--zy-text-dim);
}

.clear-link {
  font-size: 26rpx;
  color: var(--zy-accent);
  padding: 8rpx 16rpx;

  &:active {
    opacity: 0.6;
  }
}
</style>
