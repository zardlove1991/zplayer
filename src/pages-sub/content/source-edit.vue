<template>
  <view class="source-edit">
    <view class="header">
      <text class="title">{{ kindLabel }}源管理</text>
    </view>
    <view v-if="sources.length" class="list">
      <view v-for="s in sources" :key="s.id" class="row">
        <view class="row-main">
          <text class="row-name">{{ s.name }}</text>
          <text class="row-id">{{ s.id }}</text>
        </view>
        <wd-switch v-model="s.enabled" @change="onToggle(s.id, s.enabled)" />
        <view class="row-del" @tap="onRemove(s.id)">
          <wd-icon name="delete" size="20px" color="var(--zy-text-dim)" />
        </view>
      </view>
    </view>
    <view v-else class="empty">
      <text class="empty-text">暂无{{ kindLabel }}源</text>
    </view>

    <view class="add-form">
      <text class="form-title">添加新源</text>
      <view class="form-row">
        <text class="form-label">名称</text>
        <input v-model="newName" placeholder="例如 我的漫画源" class="form-input" />
      </view>
      <view class="form-row">
        <text class="form-label">URL</text>
        <input v-model="newUrl" placeholder="https://..." class="form-input" />
      </view>
      <view class="add-btn" @tap="onAdd">
        <text class="add-btn-text">添加</text>
      </view>
    </view>
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import { useContentSourceStore } from '@/stores/content-source'
import { CONTENT_KIND_LABEL } from '@/content/types'
import type { ContentKind } from '@/content/types'

definePage({
  style: {
    navigationBarTitleText: '',
  },
})

const kind = ref<ContentKind>('comic')
const store = useContentSourceStore()
const sources = computed(() => store.sources.filter(s => s.kind === kind.value))
const kindLabel = computed(() => CONTENT_KIND_LABEL[kind.value])

const newName = ref('')
const newUrl = ref('')

onLoad((q: any) => {
  if (q?.kind === 'comic' || q?.kind === 'picture' || q?.kind === 'article') {
    kind.value = q.kind
  }
  uni.setNavigationBarTitle({ title: `${kindLabel.value}源管理` })
})

function onAdd() {
  if (!newName.value || !newUrl.value) {
    uni.showToast({ title: '请填写名称和 URL', icon: 'none' })
    return
  }
  const id = `${kind.value}-${Date.now()}`
  store.addSource({
    id,
    kind: kind.value,
    name: newName.value,
    url: newUrl.value,
    enabled: true,
  })
  newName.value = ''
  newUrl.value = ''
  uni.showToast({ title: '已添加', icon: 'success' })
}

function onToggle(id: string, enabled: boolean) {
  store.updateSource(id, { enabled })
}

function onRemove(id: string) {
  uni.showModal({
    title: '确认删除',
    content: '删除后该源的所有阅读历史和书签仍会保留，但无法继续访问。',
    success: (res) => {
      if (res.confirm) store.removeSource(id)
    },
  })
}
</script>

<style lang="scss" scoped>
.source-edit {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  background: var(--zy-bg);
}
.header {
  padding: 24rpx;
  .title { font-size: 36rpx; font-weight: 600; color: var(--zy-text); }
}
.list {
  padding: 0 24rpx;
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}
.row {
  display: flex;
  align-items: center;
  padding: 20rpx;
  background: var(--zy-bg-card);
  border-radius: 12rpx;
  gap: 16rpx;
}
.row-main {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4rpx;
}
.row-name { font-size: 28rpx; color: var(--zy-text); }
.row-id { font-size: 20rpx; color: var(--zy-text-dim); }
.row-del { padding: 8rpx; }
.empty {
  padding: 80rpx 24rpx;
  text-align: center;
  .empty-text { font-size: 26rpx; color: var(--zy-text-dim); }
}
.add-form {
  margin: 40rpx 24rpx;
  padding: 24rpx;
  background: var(--zy-bg-card);
  border-radius: 12rpx;
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}
.form-title { font-size: 28rpx; color: var(--zy-text); font-weight: 500; }
.form-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
}
.form-label {
  flex: 0 0 100rpx;
  font-size: 26rpx;
  color: var(--zy-text);
}
.form-input {
  flex: 1;
  padding: 12rpx 16rpx;
  background: var(--zy-bg);
  border-radius: 8rpx;
  color: var(--zy-text);
  font-size: 26rpx;
}
.add-btn {
  align-self: flex-end;
  padding: 12rpx 40rpx;
  background: var(--zy-accent);
  border-radius: 32rpx;
  margin-top: 8rpx;
}
.add-btn-text {
  font-size: 26rpx;
  color: #fff;
}
</style>
