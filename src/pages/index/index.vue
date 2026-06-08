<template>
  <view class="home">
    <view class="home-header">
      <view class="brand">
        <text class="brand-name">zyfun</text>
        <view class="brand-tag">MOBILE</view>
      </view>
      <view class="header-actions">
        <view v-if="siteStore.currentSite" class="source-pill" @tap="goToMy">
          <text class="source-pill-text">{{ siteStore.currentSite.name }}</text>
          <wd-icon name="arrow-down" size="12px" color="var(--zy-accent)" />
        </view>
        <view class="icon-btn" @tap="goToSearch">
          <wd-icon name="search" size="22px" color="var(--zy-text)" />
        </view>
      </view>
    </view>

    <template v-if="siteStore.currentSite">
      <wd-tabs
        v-model="activeCategory"
        sticky
        :sticky-offset="headerHeight"
        swipeable
        animated
        auto-line-width
        :color="settingStore.currentThemeColor.primary"
        inactive-color="var(--zy-text-secondary)"
        :slidable="categories.length > 5 ? 'always' : 'auto'"
        @change="onTabChange"
      >
        <wd-tab v-for="cat in categories" :key="cat.id" :title="cat.name" :name="cat.id">
          <!-- Skeleton -->
          <view v-if="!tabLoadedMap[cat.id] && !tabDataMap[cat.id]?.length" class="film-grid skeleton-grid">
            <view v-for="i in 9" :key="i" class="skeleton-card">
              <view class="skeleton-poster" />
              <view class="skeleton-info">
                <view class="skeleton-title" />
              </view>
            </view>
          </view>

          <z-paging
            :ref="(el: any) => setPagingRef(el, cat.id)"
            v-model="tabDataMap[cat.id]"
            :fixed="false"
            :paging-style="pagingStyle"
            :default-page-size="20"
            :auto="true"
            :refresher-enabled="true"
            :loading-more-enabled="true"
            :empty-view-enabled="false"
            refresher-background="transparent"
            @query="(pageNo: number, pageSize: number) => queryList(pageNo, pageSize, cat.id)"
          >
            <view class="film-grid">
              <FilmCard v-for="film in tabDataMap[cat.id] || []" :key="film.id" :film="film" />
            </view>

            <template #empty>
              <view class="empty-state">
                <wd-icon name="play-circle-stroke" size="48px" color="var(--zy-text-dim)" />
                <text class="empty-text">暂无影片数据</text>
              </view>
            </template>
          </z-paging>
        </wd-tab>
      </wd-tabs>
    </template>

    <view v-else class="home-empty">
      <view class="empty-icon-wrap">
        <wd-icon name="play-circle-stroke" size="64px" color="var(--zy-accent)" />
      </view>
      <text class="empty-title">还没有数据源</text>
      <text class="empty-desc">前往「我的」添加数据源开始观影</text>
      <view class="empty-action" @tap="goToMy">
        <text class="empty-action-text">去配置</text>
      </view>
    </view>

    <CustomTabbar :current="0" />
  </view>
</template>
<script setup lang="ts">
definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
});
import { createAdapter } from '@/adapters/factory';
import type { CmsCategory, CmsVideo } from '@/adapters/types';
import { useSettingStore } from '@/stores/setting';
import { useSiteStore } from '@/stores/site';

const siteStore = useSiteStore();
const settingStore = useSettingStore();

const REC_TAG = '__rec__';
const categories = ref<CmsCategory[]>([{ id: REC_TAG, name: '推荐' }]);
const activeCategory = ref(REC_TAG);
const categoriesLoaded = ref(false);
const headerHeight = ref(0);

// Per-tab independent data
const tabDataMap = reactive<Record<string, CmsVideo[]>>({});
const tabPagingRefs = reactive<Record<string, any>>({});
const tabLoadedMap = reactive<Record<string, boolean>>({});

const pagingStyle = computed(() => {
  const sys = uni.getSystemInfoSync();
  const tabbarH = 50 + (sys.safeAreaInsets?.bottom || 0);
  const bgColor = settingStore.isDark ? '#0d0d12' : '#f5f5f5';
  // headerHeight measured dynamically, tabs nav ~44px
  const tabsNavH = 44;
  return {
    height: `${sys.windowHeight - headerHeight.value - tabsNavH - tabbarH}px`,
    backgroundColor: bgColor,
  };
});

function goToSearch() {
  uni.navigateTo({ url: '/pages-sub/search/index' });
}

function goToMy() {
  uni.switchTab({ url: '/pages/my/index' });
}

function setPagingRef(el: any, tabId: string) {
  if (el) tabPagingRefs[tabId] = el;
}

async function loadCategories() {
  if (!siteStore.currentSite) return;
  try {
    const adapter = createAdapter(siteStore.currentSite);
    const cats = await adapter.getCategories();
    categories.value = [{ id: REC_TAG, name: '推荐' }, ...cats];
    categoriesLoaded.value = true;
  } catch {
    categories.value = [{ id: REC_TAG, name: '推荐' }];
    categoriesLoaded.value = true;
  }
}

async function queryList(pageNo: number, _pageSize: number, tabId: string) {
  if (!siteStore.currentSite) {
    tabPagingRefs[tabId]?.complete([]);
    return;
  }
  if (!categoriesLoaded.value) {
    await loadCategories();
  }
  try {
    const adapter = createAdapter(siteStore.currentSite);
    const tid = tabId === REC_TAG ? '' : tabId;
    const result = await adapter.getVideoList(tid, pageNo);
    tabDataMap[tabId] = tabDataMap[tabId] || [];
    tabPagingRefs[tabId]?.complete(result.list);
    tabLoadedMap[tabId] = true;
  } catch {
    tabPagingRefs[tabId]?.complete(false);
  }
}

function onTabChange({ name }: { name: string | number }) {
  activeCategory.value = String(name);
}

// Site changed → reload
watch(
  () => siteStore.currentSiteId,
  () => {
    categoriesLoaded.value = false;
    activeCategory.value = REC_TAG;
    categories.value = [{ id: REC_TAG, name: '推荐' }];
    Object.keys(tabDataMap).forEach((k) => delete tabDataMap[k]);
    Object.keys(tabLoadedMap).forEach((k) => delete tabLoadedMap[k]);
    nextTick(() => {
      tabPagingRefs[REC_TAG]?.reload();
    });
  },
);

onMounted(() => {
  categories.value.forEach((cat) => {
    if (!tabDataMap[cat.id]) tabDataMap[cat.id] = [];
    if (tabLoadedMap[cat.id] === undefined) tabLoadedMap[cat.id] = false;
  });

  // Measure header height for sticky offset and paging height
  const query = uni.createSelectorQuery();
  query
    .select('.home-header')
    .boundingClientRect((rect: any) => {
      if (rect) headerHeight.value = rect.height;
    })
    .exec();
});
</script>
<style lang="scss" scoped>
.home {
  min-height: 100vh;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
}

.home-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 60rpx 32rpx 16rpx;
  flex-shrink: 0;
}

.brand {
  display: flex;
  align-items: baseline;
  gap: 12rpx;
}

.brand-name {
  font-size: 44rpx;
  font-weight: 800;
  color: var(--zy-text);
  letter-spacing: -0.5px;
}

.brand-tag {
  font-size: 16rpx;
  font-weight: 700;
  color: var(--zy-accent);
  letter-spacing: 2px;
  padding: 4rpx 12rpx;
  border: 1rpx solid var(--zy-accent);
  border-radius: 6rpx;
  line-height: 1;
  opacity: 0.7;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 20rpx;
}

.source-pill {
  display: flex;
  align-items: center;
  gap: 6rpx;
  padding: 8rpx 20rpx;
  border-radius: 24rpx;
  border: 1rpx solid var(--zy-border);
  background: color-mix(in srgb, var(--zy-accent) 10%, transparent);
}

.source-pill-text {
  font-size: 22rpx;
  color: var(--zy-accent);
  max-width: 140rpx;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.icon-btn {
  width: 72rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: var(--zy-border);
}

/* Film Grid */
.film-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 16rpx;
  padding: 16rpx 28rpx;
}

/* Skeleton */
.skeleton-grid {
  min-height: 600rpx;
}

.skeleton-card {
  display: flex;
  flex-direction: column;
  border-radius: 12rpx;
  overflow: hidden;
  background: var(--zy-bg-card);
}

.skeleton-poster {
  width: 100%;
  aspect-ratio: 2 / 3;
  background: linear-gradient(110deg, var(--zy-bg-card) 30%, var(--zy-bg-card-hover) 50%, var(--zy-bg-card) 70%);
  background-size: 200% 100%;
  animation: skeletonShimmer 1.5s ease-in-out infinite;
}

.skeleton-info {
  padding: 10rpx 12rpx 14rpx;
}

.skeleton-title {
  height: 24rpx;
  border-radius: 4rpx;
  background: linear-gradient(110deg, var(--zy-bg-card) 30%, var(--zy-bg-card-hover) 50%, var(--zy-bg-card) 70%);
  background-size: 200% 100%;
  animation: skeletonShimmer 1.5s ease-in-out infinite;
}

@keyframes skeletonShimmer {
  0% {
    background-position: 200% 0;
  }
  100% {
    background-position: -200% 0;
  }
}

/* Empty States */
.home-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding-bottom: 120rpx;
}

.empty-icon-wrap {
  position: relative;
  margin-bottom: 32rpx;

  &::after {
    content: '';
    position: absolute;
    inset: -20rpx;
    border-radius: 50%;
    background: color-mix(in srgb, var(--zy-accent) 15%, transparent);
    filter: blur(20rpx);
  }
}

.empty-title {
  font-size: 34rpx;
  font-weight: 600;
  color: var(--zy-text);
  margin-bottom: 12rpx;
}

.empty-desc {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  margin-bottom: 40rpx;
}

.empty-action {
  padding: 20rpx 64rpx;
  background: var(--zy-accent);
  border-radius: 48rpx;
}

.empty-action-text {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-bg);
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 120rpx 0;
  gap: 20rpx;
}

.empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}
</style>
