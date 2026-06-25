<template>
  <view class="reader-page">
    <view v-if="loading" class="loading">
      <text>加载中...</text>
    </view>
    <view v-else-if="error" class="error">
      <text>{{ error }}</text>
      <view class="retry" @tap="reload">
        <text>点此重试</text>
      </view>
    </view>
    <ContentReader
      v-else-if="detail"
      kind="comic"
      :detail="detail"
      :pages="pages"
      :source-id="sourceId"
      :resource-id="resourceId"
      @progress="onProgress"
    />
    <ContentReaderToolbar
      v-if="detail"
      :chapter-title="currentChapterTitle"
      :progress-text="progressText"
      :bookmarked="bookmarked"
      @prev="goPrev"
      @chapters="openChapterSheet"
      @bookmark="toggleBookmark"
    />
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
const adapter = computed(() => getAdapter('comic', sourceId.value))
const {
  detail, pages, currentChapterId, currentPage, loading, error,
  loadDetail, loadChapter, saveProgress, prevChapter,
} = useContentReader(adapter.value, { kind: 'comic', sourceId: sourceId.value, resourceId: resourceId.value })

const bookmarkStore = useContentBookmarkStore()
const historyStore = useContentHistoryStore()

const currentChapterTitle = computed(() => {
  if (!detail.value) return ''
  return detail.value.chapters.find(c => c.id === currentChapterId.value)?.title ?? ''
})

const progressText = computed(() => {
  if (!pages.value.length) return '0%'
  return `${Math.round(((currentPage.value + 1) / pages.value.length) * 100)}%`
})

const bookmarked = computed(() => {
  if (!currentChapterId.value) return false
  return bookmarkStore.has({
    kind: 'comic', sourceId: sourceId.value, resourceId: resourceId.value, chapterId: currentChapterId.value,
  })
})

onLoad(async (q: any) => {
  sourceId.value = q?.sourceId || ''
  resourceId.value = q?.resourceId || ''
  await loadDetail()
  if (detail.value?.chapters[0]) {
    await loadChapter(detail.value.chapters[0].id)
    const h = historyStore.find('comic', sourceId.value, resourceId.value)
    if (h) {
      const idx = detail.value.chapters.findIndex(c => c.id === h.chapterId)
      if (idx >= 0) {
        await loadChapter(h.chapterId)
        currentPage.value = h.page
      }
    }
  }
})

function reload() {
  loadDetail()
}

function onProgress(p: { page: number, progress: number }) {
  currentPage.value = p.page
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
    kind: 'comic',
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
  position: relative;
  width: 100%;
  min-height: 100vh;
  background: #000;
  padding-bottom: 100rpx;
}
.loading, .error {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  height: 100vh;
  color: #fff;
  gap: 24rpx;
}
.retry {
  padding: 12rpx 32rpx;
  background: var(--zy-accent);
  color: #fff;
  border-radius: 32rpx;
}
</style>
