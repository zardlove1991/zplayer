<script setup lang="ts">
interface Props {
  tabs: { key: string; label: string }[]
  modelValue: string
}
interface Emits {
  'update:modelValue': [value: string]
}

defineProps<Props>()
const emit = defineEmits<Emits>()

function select(key: string) {
  emit('update:modelValue', key)
}
</script>

<template>
  <view class="tab-switch">
    <view
      v-for="t in tabs"
      :key="t.key"
      class="tab-btn"
      :class="{ active: modelValue === t.key }"
      @tap="select(t.key)"
    >
      <text class="tab-btn-text">
        {{ t.label }}
      </text>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.tab-switch {
  display: flex;
  background: var(--zy-bg-card);
  border-radius: 32rpx;
  padding: 4rpx;
  margin: 8rpx 32rpx 16rpx;
  border: 1rpx solid var(--zy-border);
}

.tab-btn {
  flex: 1;
  text-align: center;
  padding: 14rpx 0;
  border-radius: 28rpx;
  transition: all 0.2s;

  &.active {
    background: var(--zy-accent);
  }
}

.tab-btn-text {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
}

.tab-btn.active .tab-btn-text {
  color: #fff;
  font-weight: 600;
}
</style>
