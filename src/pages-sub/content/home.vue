<template>
  <view class="content-home">
    <!-- Header -->
    <view class="header">
      <text class="title">{{ kindLabel }}</text>
      <view class="actions">
        <view class="icon-btn" @tap="goSourceEdit">
          <wd-icon name="add" size="22px" color="var(--zy-text)" />
        </view>
      </view>
    </view>

    <!-- Empty: no source -->
    <view v-if="!hasSource" class="empty">
      <view class="empty-icon-wrap">
        <wd-icon name="add-circle" size="64px" color="var(--zy-accent)" />
      </view>
      <text class="empty-title">还没有{{ kindLabel }}源</text>
      <text class="empty-desc">点击右上角添加，或加载示例源开始浏览</text>
      <view class="empty-action" @tap="loadExample">
        <text class="empty-action-text">加载示例源</text>
      </view>
    </view>

    <!-- Loading -->
    <view v-else-if="loading" class="state-block">
      <view class="loading-spinner" />
      <text class="loading-text">正在加载{{ kindLabel }}…</text>
    </view>

    <!-- Body -->
    <template v-else>
      <ContentCategoryGrid
        v-if="categories.length"
        v-model="selectedCategoryId"
        :categories="categories"
      />
      <view v-if="list.length" class="grid">
        <view
          v-for="item in list"
          :key="item.id"
          class="grid-cell"
        >
          <ContentCard :item="item" @click="goDetail(item)" />
        </view>
      </view>
      <view v-else class="empty">
        <view class="empty-icon-wrap">
          <wd-icon name="info-circle" size="48px" color="var(--zy-text-dim)" />
        </view>
        <text class="empty-title">暂无内容</text>
        <text class="empty-desc">换个分类试试</text>
      </view>
    </template>
  </view>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import ContentCategoryGrid from '@/components/content/ContentCategoryGrid.vue'
import ContentCard from '@/components/content/ContentCard.vue'
import { useContentSource } from '@/content/composables/useContentSource'
import { useContentBrowse } from '@/content/composables/useContentBrowse'
import { useContentSourceStore } from '@/stores/content-source'
import { CONTENT_KIND_LABEL } from '@/content/types'
import type { ContentCategory, ContentKind, ContentSummary } from '@/content/types'

definePage({
  style: {
    navigationBarTitleText: '',
  },
})

const kind = ref<ContentKind>('comic')
const selectedCategoryId = ref('all')
const categories = ref<ContentCategory[]>([])
const list = ref<ContentSummary[]>([])
const loading = ref(false)

const kindLabel = computed(() => CONTENT_KIND_LABEL[kind.value])
const { currentAdapter, sources } = useContentSource()
const adapter = computed(() => currentAdapter(kind.value).value)
const hasSource = computed(() => sources.value.some(s => s.kind === kind.value))

onLoad((q: any) => {
  if (q?.kind === 'comic' || q?.kind === 'picture' || q?.kind === 'article') {
    kind.value = q.kind
  }
  uni.setNavigationBarTitle({ title: kindLabel.value })
})

function currentSourceId(): string {
  const s = sources.value.find(s => s.kind === kind.value)
  return s?.id ?? ''
}

async function refresh() {
  if (!adapter.value) return
  const browse = useContentBrowse(adapter.value)
  loading.value = true
  try {
    categories.value = await browse.loadCategories()
    if (!selectedCategoryId.value && categories.value[0]) {
      selectedCategoryId.value = categories.value[0].id
    }
    const res = await browse.loadList(selectedCategoryId.value, 1)
    list.value = res?.list ?? []
  }
  finally {
    loading.value = false
  }
}

function goDetail(item: ContentSummary) {
  uni.navigateTo({
    url: `/pages-sub/content/${kind.value}/reader?sourceId=${currentSourceId()}&resourceId=${item.id}`,
  })
}

function goSourceEdit() {
  uni.navigateTo({ url: `/pages-sub/content/source-edit?kind=${kind.value}` })
}

async function loadExample() {
  const store = useContentSourceStore()
  const id = `example-${kind.value}`
  store.addSource({
    id,
    kind: kind.value,
    name: `示例${kindLabel.value}源`,
    url: 'https://example.com',
    enabled: true,
  })
  selectedCategoryId.value = 'all'
  await refresh()
}

onMounted(refresh)
</script>

<style lang="scss" scoped>
.content-home {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--zy-bg);
}

/* Header */
.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 24rpx 32rpx 16rpx;
  flex-shrink: 0;
}

.title {
  font-size: 44rpx;
  font-weight: 800;
  color: var(--zy-text);
  letter-spacing: 1rpx;
}

.actions {
  display: flex;
  align-items: center;
  gap: 16rpx;
}

.icon-btn {
  width: 72rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: var(--zy-bg-card);

  &:active {
    transform: scale(0.94);
  }
}

/* Category grid scroll padding handled by component */

/* Content grid */
.grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 20rpx;
  padding: 8rpx 24rpx 48rpx;
}

.grid-cell {
  width: 100%;
  min-width: 0;
}

/* Empty & loading states */
.empty,
.state-block {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 96rpx 32rpx;
  gap: 12rpx;
}

.empty-icon-wrap {
  position: relative;
  margin-bottom: 24rpx;

  &::after {
    content: '';
    position: absolute;
    inset: -20rpx;
    border-radius: 50%;
    background: color-mix(in srgb, var(--zy-accent) 15%, transparent);
    filter: blur(20rpx);
    z-index: -1;
  }
}

.empty-title {
  font-size: 32rpx;
  font-weight: 600;
  color: var(--zy-text);
}

.empty-desc {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  text-align: center;
  line-height: 1.5;
}

.empty-action {
  margin-top: 20rpx;
  padding: 20rpx 64rpx;
  background: var(--zy-accent);
  border-radius: 48rpx;
  box-shadow: 0 8rpx 24rpx rgba(var(--zy-accent-rgb), 0.3);

  &:active {
    transform: scale(0.97);
    opacity: 0.92;
  }
}

.empty-action-text {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-bg);
}

/* Loading spinner */
.loading-spinner {
  width: 48rpx;
  height: 48rpx;
  border: 4rpx solid rgba(var(--zy-accent-rgb), 0.2);
  border-top-color: var(--zy-accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
  margin-bottom: 16rpx;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.loading-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}
</style>
