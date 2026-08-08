<script setup lang="ts">

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})
import { useSiteStore } from '@zplayer/shared/video'
import { createAdapter } from '@zplayer/shared/video'
import type { CmsVideo } from '@zplayer/shared/video'

const siteStore = useSiteStore()

const keyword = ref('')
const pagingRef = ref<any>(null)
const films = ref<CmsVideo[]>([])

const pagingStyle = computed(() => {
  const sys = uni.getSystemInfoSync()
  return { height: `${sys.windowHeight - 52}px` }
})

async function queryList(pageNo: number) {
  if (!siteStore.currentSite || !keyword.value.trim()) {
    pagingRef.value?.complete([])
    return
  }
  try {
    const adapter = createAdapter(siteStore.currentSite)
    const result = await adapter.search(keyword.value.trim(), pageNo)
    pagingRef.value?.complete(result.list)
  }
  catch {
    pagingRef.value?.complete(false)
  }
}

function onSearch() {
  if (!keyword.value.trim()) return
  nextTick(() => pagingRef.value?.reload())
}

function goBack() {
  uni.navigateBack()
}

let pendingKeyword = ''

onLoad((options) => {
  const q = options?.keyword
  if (q) {
    keyword.value = q
    pendingKeyword = q
  }
})

// z-paging 挂载完成后才触发首次搜索（onLoad 里 nextTick 可能太早，导致带参数跳转不自动搜索）
onReady(() => {
  if (!pendingKeyword)
    return
  const q = pendingKeyword
  pendingKeyword = ''
  setTimeout(() => {
    if (keyword.value === q && pagingRef.value)
      pagingRef.value.reload()
  }, 50)
})
</script>

<template>
  <view class="search-page">
    <view class="search-header">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <view class="search-input-wrap">
        <wd-search
          v-model="keyword"
          placeholder="搜索影片..."
          @search="onSearch"
          @clear="films = []"
        />
      </view>
    </view>

    <view class="search-empty" v-if="!siteStore.currentSite">
      <text class="empty-text">请先配置数据源</text>
    </view>

    <z-paging
      v-else
      ref="pagingRef"
      v-model="films"
      :fixed="false"
      :paging-style="pagingStyle"
      :default-page-size="20"
      :auto="false"
      :refresher-enabled="true"
      :loading-more-enabled="true"
      :empty-view-enabled="false"
      @query="queryList"
    >
      <view class="film-grid" v-if="films.length">
        <FilmCard v-for="film in films" :key="film.id" :film="film" />
      </view>

      <template #empty>
        <view class="empty-state">
          <wd-icon name="search" size="40px" color="var(--zy-text-dim)" />
          <text class="empty-text">{{ keyword ? '未找到相关影片' : '输入关键词搜索影片' }}</text>
        </view>
      </template>
    </z-paging>
  </view>
</template>

<style lang="scss" scoped>
.search-page {
  min-height: 100vh;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
}

.search-header {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 56rpx 24rpx 12rpx;
  flex-shrink: 0;
}

.back-btn {
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.search-input-wrap {
  flex: 1;
}

.film-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 16rpx;
  padding: 16rpx 28rpx;
}

.search-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
}

.empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 120rpx 0;
  gap: 20rpx;
  color: var(--zy-text-dim);
}
</style>
