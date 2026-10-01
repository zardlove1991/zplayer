<script setup lang="ts">
import type { MergedSearchResult, NovelAuthorInfo } from '@zplayer/shared/novel'
/**
 * Novel Author Page
 *
 * 作者主页：作品集（聚合搜索按作者过滤，渐进上屏）+ 作者资料（360百科，尽力而为）。
 * shared 层逻辑三端共用（probeAuthorWorks / authorNameMatches / fetchNovelAuthorInfo），
 * 资料拉取经 UniHttpClient 平台层 —— APP 直连、H5 dev 自动走 /__proxy/，无需端上分支。
 * 交互与卡片样式对齐 novel-search（result-card）。
 */
import {
  authorNameMatches,
  fetchNovelAuthorInfo,
  probeAuthorWorks,
  setBookHandoff,
} from '@zplayer/shared/novel'
import { proxyResourceUrl } from '@/api/http'

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 0

const authorName = ref('')
const worksLoading = ref(true)
const works = ref<MergedSearchResult[]>([])
const authorInfo = ref<NovelAuthorInfo | null>(null)
const photoFailed = ref(false)
const descExpanded = ref(false)

/** 全源聚合搜索按作者过滤 —— 混合检索源（书名+作者）搜作者名即作品集；title 撞名的杂音被 author 过滤掉 */
const matchedWorks = computed(() => works.value.filter(r => authorNameMatches(r.author, authorName.value)))

const photoSrc = computed(() => proxyResourceUrl(authorInfo.value?.imageUrl || ''))

function goDetail(result: MergedSearchResult) {
  // 交接该书已知跨源候选给详情页（各源自带 bookId），换源列表零延迟上屏
  setBookHandoff(result.sources, result.title || '', result.author || '')
  const params = [
    `site=${result.preferredSite}`,
    `bookId=${encodeURIComponent(result.primary.bookId)}`,
    `title=${encodeURIComponent(result.title || '')}`,
    `author=${encodeURIComponent(result.author || '')}`,
  ].join('&')
  uni.navigateTo({ url: `/pages-sub/novel-detail/index?${params}` })
}

function loadWorks() {
  if (!authorName.value) {
    worksLoading.value = false
    return
  }
  // 渐进上屏：首个带结果的快照即渲染，不等最慢源（全源 allSettled 最坏 8s）
  const probe = probeAuthorWorks(authorName.value)
  probe.subscribe((snapshot) => {
    if (snapshot.results.length) {
      works.value = snapshot.results
      worksLoading.value = false
    }
  })
  probe.promise.then((final) => {
    works.value = final.results
    worksLoading.value = false
  })
  // 作者资料尽力而为：无词条/网络失败/撞软反爬 → null，资料区静默隐藏
  fetchNovelAuthorInfo(authorName.value).then((info) => {
    authorInfo.value = info
  })
}

function goBack() {
  const pages = getCurrentPages()
  if (pages.length > 1) {
    uni.navigateBack()
  }
  else {
    uni.switchTab({ url: '/pages/my/index' })
  }
}

onLoad((opts) => {
  // 与 novel-detail 的 query 解码同约定；非编码输入（含裸 %）不炸页
  const raw = String(opts?.name || '')
  try {
    authorName.value = decodeURIComponent(raw)
  }
  catch {
    authorName.value = raw
  }
  loadWorks()
})
</script>

<template>
  <view class="author-page">
    <!-- Header -->
    <view class="page-header" :style="{ paddingTop: `${statusBarHeight }px` }">
      <view class="header-row">
        <view class="back-btn" @tap="goBack">
          <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
        </view>
        <text class="page-title">
          {{ authorName || '作者主页' }}
        </text>
      </view>
    </view>

    <!-- 作者资料（360百科，尽力而为：无词条/加载失败整块隐藏） -->
    <view v-if="authorInfo" class="bio-card">
      <view class="bio-avatar">
        <image
          v-if="authorInfo.imageUrl && !photoFailed"
          :src="photoSrc"
          mode="aspectFill"
          @error="photoFailed = true"
        />
        <view v-else class="bio-avatar-ph">
          <text>{{ (authorInfo.name || authorName)[0] }}</text>
        </view>
      </view>
      <view class="bio-body">
        <text class="bio-name">
          {{ authorInfo.name || authorName }}
        </text>
        <view v-if="authorInfo.facts.length" class="bio-facts">
          <text v-for="fact in authorInfo.facts" :key="fact.label" class="bio-fact">
            {{ fact.label }} {{ fact.value }}
          </text>
        </view>
        <text
          v-if="authorInfo.description"
          class="bio-desc"
          :class="{ 'bio-desc--clamped': !descExpanded }"
          @tap="descExpanded = !descExpanded"
        >
          {{ authorInfo.description }}
        </text>
        <text class="bio-source">
          资料来自 360百科
        </text>
      </view>
    </view>

    <!-- 作品集标题行 -->
    <view class="works-header">
      <text class="works-title">
        作品集
      </text>
      <text v-if="!worksLoading && matchedWorks.length" class="works-count">
        {{ matchedWorks.length }} 部作品
      </text>
    </view>

    <!-- Skeleton -->
    <view v-if="worksLoading" class="works-list">
      <view v-for="i in 5" :key="`sk${ i}`" class="result-card" style="opacity: 0.8;">
        <view class="nv-skel result-cover" />
        <view class="result-info">
          <view class="nv-skel" style="width: 50%; height: 32rpx; margin-bottom: 12rpx;" />
          <view class="nv-skel" style="width: 30%; height: 24rpx; margin-bottom: 16rpx;" />
          <view class="nv-skel" style="width: 70%; height: 24rpx;" />
        </view>
      </view>
    </view>

    <!-- Works -->
    <scroll-view v-else-if="matchedWorks.length" scroll-y class="works-scroll">
      <view class="works-list">
        <view
          v-for="item in matchedWorks"
          :key="item.key"
          class="result-card"
          @tap="goDetail(item)"
        >
          <view
            v-if="item.coverUrl"
            class="result-cover"
            :style="{ backgroundImage: `url(${proxyResourceUrl(item.coverUrl)})` }"
          />
          <view v-else class="result-cover result-cover-placeholder">
            <wd-icon name="read" size="32px" color="var(--zy-text-dim)" />
          </view>
          <view class="result-info">
            <text class="result-title">
              {{ item.title }}
            </text>
            <text class="result-author">
              {{ item.author || '未知作者' }}
            </text>
            <text v-if="item.description" class="result-desc">
              {{ item.description }}
            </text>
            <view class="result-meta">
              <text v-if="item.status" class="result-status">
                {{ item.status }}
              </text>
              <text class="result-site-badge">
                {{ item.preferredSite }}
              </text>
              <text v-if="item.sourceCount > 1" class="result-sources">
                +{{ item.sourceCount - 1 }} 源
              </text>
              <text v-if="item.latestChapter" class="result-latest">
                {{ item.latestChapter }}
              </text>
            </view>
          </view>
        </view>
      </view>
    </scroll-view>

    <!-- Empty -->
    <view v-else class="empty-state">
      <wd-icon name="search" size="48px" color="var(--zy-text-dim)" />
      <text class="empty-text">
        {{ authorName ? '各书源暂未搜到该作者的作品' : '未指定作者' }}
      </text>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.author-page {
  height: 100vh;
  overflow: hidden;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
}

.page-header {
  flex-shrink: 0;
  background: var(--zy-bg);
}

.header-row {
  display: flex;
  align-items: center;
  gap: 12rpx;
  padding: 12rpx 24rpx;
}

.back-btn {
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.page-title {
  font-size: 32rpx;
  font-weight: 600;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 作者资料卡 */
.bio-card {
  display: flex;
  gap: 20rpx;
  margin: 8rpx 24rpx 16rpx;
  padding: 24rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 16rpx;
  flex-shrink: 0;
}

.bio-avatar {
  width: 144rpx;
  height: 144rpx;
  border-radius: 12rpx;
  overflow: hidden;
  background: var(--zy-border);
  flex-shrink: 0;
}

.bio-avatar image {
  width: 100%;
  height: 100%;
}

.bio-avatar-ph {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.bio-avatar-ph text {
  font-size: 56rpx;
  font-weight: 700;
  color: var(--zy-accent);
}

.bio-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 10rpx;
}

.bio-name {
  font-size: 32rpx;
  font-weight: 700;
  color: var(--zy-text);
}

.bio-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 8rpx 20rpx;
}

.bio-fact {
  font-size: 22rpx;
  color: var(--zy-text-secondary);
}

.bio-desc {
  font-size: 24rpx;
  line-height: 1.6;
  color: var(--zy-text-secondary);
}

.bio-desc--clamped {
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.bio-source {
  font-size: 20rpx;
  color: var(--zy-text-dim);
}

/* 作品集标题行 */
.works-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  padding: 0 28rpx 12rpx;
  flex-shrink: 0;
}

.works-title {
  font-size: 30rpx;
  font-weight: 600;
  color: var(--zy-text);
}

.works-count {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}

/* 作品列表（与 novel-search result-card 同款） */
.works-scroll {
  flex: 1;
  overflow: hidden;
}

.works-list {
  padding: 0 24rpx 24rpx;
}

.result-card {
  display: flex;
  gap: 24rpx;
  padding: 24rpx;
  background: var(--zy-bg-card);
  border-radius: 16rpx;
  border: 1rpx solid var(--zy-border);
  margin-bottom: 16rpx;

  &:active {
    transform: scale(0.98);
  }
}

.result-cover {
  width: 120rpx;
  height: 160rpx;
  border-radius: 12rpx;
  background-color: var(--zy-bg-card);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
}

.result-cover-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-border);
}

.result-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6rpx;
}

.result-title {
  font-size: 30rpx;
  font-weight: 600;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.result-author {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

.result-desc {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.result-meta {
  display: flex;
  align-items: center;
  gap: 12rpx;
  margin-top: 4rpx;
}

.result-site-badge {
  font-size: 20rpx;
  color: var(--zy-accent);
  background: rgba(var(--wot-color-theme-rgb), 0.08);
  padding: 4rpx 12rpx;
  border-radius: 6rpx;
}

.result-status {
  font-size: 20rpx;
  color: var(--zy-text-secondary);
  padding: 4rpx 12rpx;
  border: 1rpx solid var(--zy-border);
  border-radius: 6rpx;
}

.result-sources {
  font-size: 20rpx;
  color: var(--zy-text-dim);
}

.result-latest {
  font-size: 20rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Empty */
.empty-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 20rpx;
}

.empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}
</style>
