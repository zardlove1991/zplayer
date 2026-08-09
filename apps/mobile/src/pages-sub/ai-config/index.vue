<script setup lang="ts">
import { AI_PRESETS, useAiStore } from '@zplayer/shared/ai'

definePage({
  layout: 'default',
  style: { navigationBarTitleText: 'AI 配置', navigationStyle: 'custom' },
})

const aiStore = useAiStore()
const { statusBarHeight } = useStatusBar()

const baseURL = ref(aiStore.baseURL)
const model = ref(aiStore.model)
const apiKey = ref(aiStore.apiKey)
const customModelInput = ref('')

function onSelectPreset(id: string) {
  aiStore.applyPreset(id)
  baseURL.value = aiStore.baseURL
  model.value = aiStore.model
}

function onSave() {
  aiStore.setConfig({ baseURL: baseURL.value, model: model.value, apiKey: apiKey.value })
  uni.showToast({ title: '已保存', icon: 'success' })
  setTimeout(() => uni.navigateBack(), 500)
}

function onClear() {
  apiKey.value = ''
  aiStore.setConfig({ apiKey: '' })
  uni.showToast({ title: '已清除 Key', icon: 'none' })
}

function onAddCustomModel() {
  const value = customModelInput.value.trim()
  if (!value) return
  aiStore.addCustomModel(value)
  customModelInput.value = ''
  uni.showToast({ title: '已添加常用模型', icon: 'none' })
}

function onRemoveCustomModel(m: string) {
  aiStore.removeCustomModel(m)
}

function onBack() {
  uni.navigateBack()
}
</script>

<template>
  <view class="page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="nav-bar">
      <view class="back-btn" @tap="onBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="nav-title">AI 配置</text>
      <view class="nav-placeholder" />
    </view>

    <view class="section">
      <view class="section-bar">
        <text class="section-label">服务商</text>
      </view>
      <view
        v-for="preset in AI_PRESETS"
        :key="preset.id"
        class="preset-row"
        :class="{ active: aiStore.presetId === preset.id }"
        @tap="onSelectPreset(preset.id)"
      >
        <view class="preset-info">
          <text class="preset-name">{{ preset.name }}</text>
          <text class="preset-note">{{ preset.note || preset.baseURL }}</text>
        </view>
        <wd-icon
          v-if="aiStore.presetId === preset.id"
          name="check"
          size="18px"
          color="var(--zy-accent)"
        />
      </view>
    </view>

    <view class="form">
      <view class="field">
        <text class="label">接口地址（baseURL）</text>
        <wd-input v-model="baseURL" placeholder="https://opencode.ai/zen/go/v1" custom-class="input" />
      </view>
      <view class="field">
        <text class="label">模型 ID</text>
        <wd-input v-model="model" placeholder="deepseek-v4-flash" custom-class="input" />
      </view>
      <view class="field">
        <text class="label">API Key</text>
        <wd-input v-model="apiKey" placeholder="sk-..." :show-password="true" custom-class="input" />
      </view>
      <text class="tip">OpenCode Go 套餐：在 https://opencode.ai/auth 获取 Key，模型为 deepseek-v4-flash，套餐内计费。</text>
      <text class="tip">本地 Ollama（http://localhost:11434/v1）可留空 Key。</text>

      <view class="actions">
        <wd-button plain @click="onClear">
          清除 Key
        </wd-button>
        <wd-button type="primary" @click="onSave">
          保存
        </wd-button>
      </view>
    </view>

    <view class="section">
      <view class="section-bar">
        <text class="section-label">常用模型（聊天页快速切换）</text>
      </view>
      <view class="custom-add">
        <wd-input
          v-model="customModelInput"
          placeholder="输入模型 ID，如 glm-4-plus"
          custom-class="input"
          @confirm="onAddCustomModel"
        />
        <wd-button size="small" type="primary" @click="onAddCustomModel">
          添加
        </wd-button>
      </view>
      <view v-if="aiStore.customModels.length === 0" class="custom-empty">
        <text class="custom-empty-text">暂无常用模型，可在此添加后到聊天页一键切换</text>
      </view>
      <view
        v-for="m in aiStore.customModels"
        :key="m"
        class="custom-row"
      >
        <text class="custom-model">{{ m }}</text>
        <view class="custom-remove" @tap="onRemoveCustomModel(m)">
          <wd-icon name="close" size="18px" color="var(--zy-text-dim)" />
        </view>
      </view>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.page {
  min-height: 100vh;
  background: var(--zy-bg);
  padding-bottom: 40rpx;
}
.nav-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12rpx 32rpx 16rpx;
}
.back-btn {
  width: 72rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}
.nav-title {
  flex: 1;
  text-align: center;
  font-size: 36rpx;
  font-weight: 700;
  color: var(--zy-text);
}
.nav-placeholder {
  width: 72rpx;
}
.section {
  margin: 20rpx 32rpx;
  background: var(--zy-bg-card);
  border-radius: 16rpx;
  overflow: hidden;
  border: 1rpx solid var(--zy-border);
}
.section-bar {
  padding: 24rpx 28rpx 8rpx;
}
.section-label {
  font-size: 22rpx;
  font-weight: 600;
  color: var(--zy-text-dim);
  letter-spacing: 2px;
  text-transform: uppercase;
}
.preset-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
  padding: 24rpx 28rpx;
  border-bottom: 1rpx solid var(--zy-border);

  &:last-child {
    border-bottom: none;
  }

  &.active {
    background: rgba(var(--wot-color-theme-rgb, 232, 168, 56), 0.06);
  }
}
.preset-info {
  display: flex;
  flex-direction: column;
  gap: 4rpx;
}
.preset-name {
  font-size: 28rpx;
  color: var(--zy-text);
}
.preset-note {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}
.form {
  margin: 20rpx 32rpx;
  padding: 24rpx 28rpx;
  background: var(--zy-bg-card);
  border-radius: 16rpx;
  border: 1rpx solid var(--zy-border);
  display: flex;
  flex-direction: column;
  gap: 24rpx;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 10rpx;
}
.label {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
}
:deep(.input) {
  background: var(--zy-bg);
  border-radius: 16rpx;
  padding: 16rpx 20rpx;
}
.tip {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  line-height: 1.6;
}
.actions {
  display: flex;
  gap: 20rpx;
  margin-top: 8rpx;
}
.actions :deep(.wd-button) {
  flex: 1;
}
.custom-add {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 16rpx 28rpx;
}
.custom-add :deep(.input) {
  flex: 1;
  background: var(--zy-bg);
  border-radius: 16rpx;
  padding: 12rpx 20rpx;
}
.custom-empty {
  padding: 24rpx 28rpx;
}
.custom-empty-text {
  font-size: 24rpx;
  color: var(--zy-text-dim);
}
.custom-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20rpx 28rpx;
  border-top: 1rpx solid var(--zy-border);
}
.custom-model {
  font-size: 26rpx;
  color: var(--zy-text);
}
.custom-remove {
  width: 56rpx;
  height: 56rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}
</style>
