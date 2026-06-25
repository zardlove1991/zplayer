<template>
  <view class="reader-page">
    <view v-if="loading" class="loading"><text>加载中...</text></view>
    <view v-else-if="error" class="error">
      <text>{{ error }}</text>
      <view class="retry" @tap="reload"><text>点此重试</text></view>
    </view>
    <template v-else-if="detail">
      <view class="article-header">
        <text class="title">{{ detail.name }}</text>
        <text v-if="detail.author" class="author">{{ detail.author }}</text>
      </view>
      <ContentReader
        kind="article"
        :detail="detail"
        :pages="pages"
        :source-id="sourceId"
        :resource-id="resourceId"
        @progress="onProgress"
      />
      <ContentReaderToolbar
        :chapter-title="currentChapterTitle"
        :progress-text="progressText"
        :bookmarked="bookmarked"
        @prev="goPrev"
        @chapters="openChapterSheet"
        @bookmark="toggleBookmark"
      />
    </template>
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import ContentReader from '@/components/content/ContentReader.vue'
import ContentReaderToolbar from '@/components/content/ContentReaderToolbar.vue'
import { useContentSource } from '@/content/composables/useContentSource'
import { useContentReader } from '@/content/composables/useContentReader'
import { useContentBookmarkStore } from '@/stores/content-bookmark'
import { useContentHistoryStore } from '@/stores/content-history'

definePage({
  style: {
    navigationBarTitleText: '',
  },
})

const sourceId = ref('')
const resourceId = ref('')

const { getAdapter } = useContentSource()
const adapter = computed(() => getAdapter('article', sourceId.value))
const {
  detail, pages, currentChapterId, currentPage, loading, error,
  loadDetail, loadChapter, saveProgress, prevChapter,
} = useContentReader(adapter.value, { kind: 'article', sourceId: sourceId.value, resourceId: resourceId.value })

const bookmarkStore = useContentBookmarkStore()
const historyStore = useContentHistoryStore()

const currentChapterTitle = computed(() =>
  detail.value?.chapters.find(c => c.id === currentChapterId.value)?.title ?? '',
)
const progressText = ref('0%')
const bookmarked = computed(() => {
  if (!currentChapterId.value) return false
  return bookmarkStore.has({
    kind: 'article', sourceId: sourceId.value, resourceId: resourceId.value, chapterId: currentChapterId.value,
  })
})

onLoad(async (q: any) => {
  sourceId.value = q?.sourceId || ''
  resourceId.value = q?.resourceId || ''
  await loadDetail()
  if (detail.value?.chapters[0]) {
    await loadChapter(detail.value.chapters[0].id)
    const h = historyStore.find('article', sourceId.value, resourceId.value)
    if (h) {
      await loadChapter(h.chapterId)
      currentPage.value = h.page
    }
  }
})

function reload() {
  loadDetail()
}

function onProgress(p: { page: number, progress: number }) {
  currentPage.value = p.page
  progressText.value = `${Math.round(p.progress * 100)}%`
  saveProgress(p.page, p.progress)
}

function goPrev() {
  const prev = prevChapter()
  if (prev) loadChapter(prev.id)
}

function openChapterSheet() {
  uni.showActionSheet({
    itemList: detail.value?.chapters.map(c => c.title) ?? [],
    success: (e) => {
      const ch = detail.value?.chapters[e.tapIndex]
      if (ch) loadChapter(ch.id)
    },
  })
}

function toggleBookmark() {
  if (!currentChapterId.value || !detail.value) return
  bookmarkStore.toggle({
    kind: 'article',
    sourceId: sourceId.value,
    resourceId: resourceId.value,
    chapterId: currentChapterId.value,
    page: currentPage.value,
    title: `${detail.value.name} - ${currentChapterTitle.value}`,
  })
  uni.showToast({ title: bookmarked.value ? '已加书签' : '已取消书签', icon: 'none' })
}
</script>

<style lang="scss" scoped>
.reader-page {
  background: var(--zy-bg);
  min-height: 100vh;
  padding-bottom: 100rpx;
}
.article-header {
  padding: 32rpx 40rpx 16rpx;
  display: flex;
  flex-direction: column;
  gap: 8rpx;
}
.title {
  font-size: 40rpx;
  font-weight: 600;
  color: var(--zy-text);
}
.author {
  font-size: 24rpx;
  color: var(--zy-text-dim);
}
.loading, .error {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  height: 100vh;
  color: var(--zy-text);
  gap: 24rpx;
}
.retry {
  padding: 12rpx 32rpx;
  background: var(--zy-accent);
  color: #fff;
  border-radius: 32rpx;
}
</style>
