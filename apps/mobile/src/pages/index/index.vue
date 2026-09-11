<script setup lang="ts">
import type { CmsCategory, CmsVideo } from '@zplayer/shared/video';
import { createAdapter, useSettingStore , useSiteStore  } from '@zplayer/shared/video';


definePage({
  layout: 'tabbar',
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
});

const siteStore = useSiteStore();
const settingStore = useSettingStore();
const isMusicEnabled = !!(__MUSIC__);
const { statusBarHeight } = useStatusBar();

const REC_TAG = '__rec__';
const categories = ref<CmsCategory[]>([{ id: REC_TAG, name: '推荐' }]);
const activeCategory = ref(REC_TAG);
const categoriesLoaded = ref(false);
const headerHeight = ref(0);
const showSourcePopup = ref(false);

// 与 source-edit 的 adapterTypes 文案保持一致
const SITE_TYPE_LABELS: Record<string, string> = {
  t0: 'T0 XML',
  t1: 'T1 JSON',
  't3-alist': 'T3 Alist',
  't3-appys-v2': 'T3 AppYsV2',
  't4-drpys': 'T4 Drpys',
  't4-drpyjs0': 'T4 DrpyJs0',
  't4-catvod': 'T4 Catvod',
  bilibili: 'Bilibili',
};

function siteTypeLabel(type: string) {
  return SITE_TYPE_LABELS[type] || type;
}

function switchSite(id: string) {
  if (id !== siteStore.currentSiteId) {
    siteStore.setCurrentSite(id);
  }
  showSourcePopup.value = false;
}

function goToSourceManager() {
  showSourcePopup.value = false;
  uni.navigateTo({ url: '/pages-sub/source-manager/index' });
}

// z-paging 惰性挂载：tab 栏显示全部分类，但 z-paging 只在首次激活时创建。
// 聚合插件导入后分类会从 1 个瞬间涨到 N 个，若每个 wd-tab 都常驻一个 z-paging（内部
// wxs/renderjs），APP 端会触发 uni-app cli+HBuilderX 的已知渲染崩溃
// （vue.undefined is not a function，见 z-paging 官方 FAQ 第 28 条）。
const activatedTabs = reactive<Record<string, boolean>>({ [REC_TAG]: true });

// Per-tab independent data
const tabDataMap = reactive<Record<string, CmsVideo[]>>({});
const tabPagingRefs = reactive<Record<string, any>>({});
const tabLoadedMap = reactive<Record<string, boolean>>({});

const sysInfo = uni.getSystemInfoSync();

// 底部固定 wd-tabbar 的占位高度：自定义 tabbar 主体约 50px（iOS 49pt / Android 50dp 惯例）
// + safe-area-inset-bottom。fixed 定位不占文档流 —— 不从 windowHeight 里扣掉的话，
// 列表底部最后 1-2 行卡片会被 tabbar 永久遮挡、load-more 触发点也在视口外
// （2026-09 审计 P0：calcTabBarHeight 曾是从未被调用的死代码，高度从未扣减）。
// 注：APP 端 uni.hideTabBar() 隐藏原生 tabBar 后 windowHeight 的语义随运行时有差异，
// 这里统一按"视口含 tabbar 区域"处理，最坏情况是列表底部留 50px 空隙，好过内容被盖。
const tabBarHeight = 50 + (sysInfo.safeAreaInsets?.bottom || 0);

// z-paging 高度直接用 px：windowHeight/headerHeight/tabBarHeight 都是 px，绕 rpx 中转在平板
// （rpx 封顶 480 基准，见 utils/tablet.ts）上会算错换算基准，且手机上两种写法数值等价。
// computed：headerHeight 是 onMounted 异步实测的，测量回来后 z-paging 高度要跟着收缩。
const pagingStyle = computed<{ height: string; backgroundColor: string }>(() => ({
  height: `${Math.max(sysInfo.windowHeight - headerHeight.value - tabBarHeight, 200)}px`,
  backgroundColor: 'var(--zy-bg)',
}));

function goToSearch() {
  uni.navigateTo({ url: '/pages-sub/search/index' });
}

function goToMusic() {
  if (isMusicEnabled) uni.navigateTo({ url: '/pages-sub/music/index' });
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
    // capabilities 守卫：源不支持分类时降级为仅「推荐」tab（与 catch 分支同终态）
    const cats = adapter.capabilities.categories && adapter.getCategories
      ? await adapter.getCategories()
      : [];
    categories.value = [{ id: REC_TAG, name: '推荐' }, ...cats];
    categoriesLoaded.value = true;
  } catch {
    categories.value = [{ id: REC_TAG, name: '推荐' }];
    categoriesLoaded.value = true;
  }
}

async function queryList(pageNo: number, _pageSize: number, tabId: string) {
  const siteAtStart = siteStore.currentSite;
  if (!siteAtStart) {
    tabPagingRefs[tabId]?.complete([]);
    return;
  }
  if (!categoriesLoaded.value) {
    await loadCategories();
  }
  try {
    const adapter = createAdapter(siteAtStart);
    const tid = tabId === REC_TAG ? '' : tabId;
    // capabilities 守卫：源不支持列表时降级为空列表（与 catch 分支同终态）
    const result = adapter.capabilities.list && adapter.getVideoList
      ? await adapter.getVideoList(tid, pageNo)
      : { page: pageNo, pageCount: 0, total: 0, list: [] };
    // 切源竞态守卫:await 期间用户切换源,旧源回包不再写入新源的列表
    // (2026-09 审计 4.10)
    if (siteStore.currentSite?.id !== siteAtStart.id) {
      tabPagingRefs[tabId]?.complete(false);
      return;
    }
    tabDataMap[tabId] = tabDataMap[tabId] || [];
    tabPagingRefs[tabId]?.complete(result.list);
    tabLoadedMap[tabId] = true;
  } catch {
    tabPagingRefs[tabId]?.complete(false);
  }
}

function onTabChange({ name }: { name: string | number }) {
  activeCategory.value = String(name);
  activatedTabs[String(name)] = true;
}

// 重置状态并刷新列表
function reloadAll() {
  categoriesLoaded.value = false;
  activeCategory.value = REC_TAG;
  categories.value = [{ id: REC_TAG, name: '推荐' }];
  Object.keys(activatedTabs).forEach((k) => delete activatedTabs[k]);
  activatedTabs[REC_TAG] = true;
  Object.keys(tabDataMap).forEach((k) => delete tabDataMap[k]);
  Object.keys(tabLoadedMap).forEach((k) => delete tabLoadedMap[k]);
  nextTick(() => {
    tabPagingRefs[REC_TAG]?.reload();
  });
}

// Site changed (including type/url/ext) → reload
watch(
  () => JSON.stringify({
    id: siteStore.currentSiteId,
    type: siteStore.currentSite?.type,
    url: siteStore.currentSite?.url,
    ext: siteStore.currentSite?.ext,
  }),
  () => {
    reloadAll();
  },
);

// 首次添加数据源 / 导入默认源后切回首页：watch 的 reload 可能因 z-paging 尚未挂载而落空。
// 这里按「推荐 tab 是否真正成功加载过数据」判断（tabLoadedMap 仅在 queryList 拿到数据后置 true），
// 比 categoriesLoaded 更准——避免「分类拉到了但列表请求失败/为空」被误判成已加载而跳过刷新。
onShow(() => {
  if (siteStore.currentSite && !tabLoadedMap[REC_TAG]) {
    nextTick(() => {
      tabPagingRefs[REC_TAG]?.reload();
    });
  }
});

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
<template>
  <view class="home">
    <view class="home-header" :style="{ paddingTop: `${statusBarHeight + 12}px` }">
      <view class="brand">
        <text class="brand-name">
          zplayer
        </text>
      </view>
      <view class="header-actions">
        <view v-if="siteStore?.currentSite" class="source-pill" @tap="showSourcePopup = true">
          <text class="source-pill-text">
            {{ siteStore.currentSite.name }}
          </text>
          <wd-icon name="arrow-down" size="12px" color="var(--zy-accent)" />
        </view>
        <view v-if="isMusicEnabled" class="icon-btn" @tap="goToMusic">
          <!-- wot 图标库没有音符（note 实为名片/sound 是音量喇叭），用系统 ♪ 字形 -->
          <text class="music-note-glyph">
            ♪
          </text>
        </view>
        <view class="icon-btn" @tap="goToSearch">
          <wd-icon name="search" size="20px" color="var(--zy-text)" />
        </view>
      </view>
    </view>

    <template v-if="siteStore?.currentSite">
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
          <!-- 未激活过的 tab 只渲染骨架占位，z-paging 首次激活才挂载（惰性挂载，见 activatedTabs 注释） -->
          <view
            v-if="!activatedTabs[cat.id]"
            class="film-grid skeleton-grid"
            :style="{ minHeight: pagingStyle.height }"
          >
            <view v-for="i in 9" :key="i" class="skeleton-card">
              <view class="skeleton-poster" />
              <view class="skeleton-info">
                <view class="skeleton-title" />
              </view>
            </view>
          </view>

          <template v-else>
            <!-- Skeleton -->
            <view
              v-if="!tabLoadedMap[cat.id] && !tabDataMap[cat.id]?.length"
              class="film-grid skeleton-grid"
              :style="{ minHeight: pagingStyle.height }"
            >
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
                  <text class="empty-text">
                    暂无影片数据
                  </text>
                </view>
              </template>
            </z-paging>
          </template>
        </wd-tab>
      </wd-tabs>
    </template>

    <view v-else class="home-empty">
      <view class="empty-icon-wrap">
        <wd-icon name="play-circle-stroke" size="64px" color="var(--zy-accent)" />
      </view>
      <text class="empty-title">
        还没有数据源
      </text>
      <text class="empty-desc">
        前往「我的」添加数据源开始观影
      </text>
      <view class="empty-action" @tap="goToMy">
        <text class="empty-action-text">
          去配置
        </text>
      </view>
    </view>

    <!-- 快捷切换数据源弹层 -->
    <wd-popup
      v-model="showSourcePopup"
      position="bottom"
      :safe-area-inset-bottom="true"
      :z-index="500"
      custom-style="border-radius: 24rpx 24rpx 0 0;"
    >
      <view class="source-popup">
        <view class="source-popup-header">
          <text class="source-popup-title">
            切换数据源
          </text>
          <view class="source-popup-close" @tap="showSourcePopup = false">
            <wd-icon name="close" size="20px" color="var(--zy-text-dim)" />
          </view>
        </view>

        <scroll-view scroll-y class="source-list">
          <view
            v-for="s in siteStore.enabledSites"
            :key="s.id"
            class="source-item"
            :class="{ active: s.id === siteStore.currentSiteId }"
            @tap="switchSite(s.id)"
          >
            <view class="source-item-main">
              <text class="source-item-name">
                {{ s.name }}
              </text>
              <text class="source-item-type">
                {{ siteTypeLabel(s.type) }}
              </text>
            </view>
            <wd-icon
              v-if="s.id === siteStore.currentSiteId"
              name="check"
              size="18px"
              color="var(--zy-accent)"
            />
          </view>
        </scroll-view>

        <view class="source-manage" @tap="goToSourceManager">
          <wd-icon name="setting" size="16px" color="var(--zy-text-secondary)" />
          <text class="source-manage-text">
            管理数据源
          </text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
    </wd-popup>
  </view>
</template>
<style lang="scss" scoped>
.home {
  // 锁死 100vh + overflow:hidden 让 .home 高度固定在 viewport，z-paging 撑大时不会把整个页面拉长滚动
  // 只有 z-paging 内部列表区域能滚
  height: 100vh;
  overflow: hidden;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
}

// 让 wd-tabs 撑满 .home 剩余空间（header 之下到视口底），wd-tab 内的 z-paging 才能正确算高度
:deep(.wd-tabs) {
  flex: 1;
  min-height: 0;
}

.home-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16rpx 32rpx 20rpx;
  flex-shrink: 0;
}

.brand {
  display: flex;
  align-items: baseline;
  gap: 12rpx;
}

.brand-name {
  font-size: 48rpx;
  font-weight: 700;
  color: var(--zy-text);
  letter-spacing: -0.6px;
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
  padding: 10rpx 24rpx;
  border-radius: 28rpx;
  border: 1rpx solid color-mix(in srgb, var(--zy-accent) 25%, transparent);
  background: color-mix(in srgb, var(--zy-accent) 6%, transparent);
}

.source-pill-text {
  font-size: 22rpx;
  font-weight: 500;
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
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);

  .music-note-glyph {
    /* 音符字形视觉重量略大于同号描边图标，字号微调对齐 wd-icon 20px 的观感 */
    font-size: 22px;
    line-height: 1;
    color: var(--zy-text);
  }
}

/* 快捷切换数据源弹层 */
.source-popup {
  padding: 32rpx 32rpx 16rpx;
}

.source-popup-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 24rpx;
}

.source-popup-title {
  font-size: 32rpx;
  font-weight: 600;
  color: var(--zy-text);
}

.source-popup-close {
  width: 56rpx;
  height: 56rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.source-list {
  max-height: 55vh;
}

.source-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 24rpx 20rpx;
  border-radius: 16rpx;

  &.active {
    background: color-mix(in srgb, var(--zy-accent) 8%, transparent);
  }

  &:active {
    background: var(--zy-bg-card);
  }
}

.source-item-main {
  display: flex;
  align-items: baseline;
  gap: 16rpx;
  min-width: 0;
  flex: 1;
}

.source-item-name {
  font-size: 28rpx;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.source-item-type {
  flex-shrink: 0;
  font-size: 20rpx;
  color: var(--zy-text-dim);
  padding: 4rpx 12rpx;
  border-radius: 8rpx;
  background: var(--zy-bg-card);
}

.source-manage {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12rpx;
  margin-top: 16rpx;
  padding: 24rpx 0 8rpx;
  border-top: 1rpx solid var(--zy-border);
}

.source-manage-text {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
}

/* Film Grid */
.film-grid {
  display: grid;
  /* auto-fill：列数随屏宽自适应（手机 3 列，平板 5-8 列海报墙），min 200rpx 保手机列数不变 */
  grid-template-columns: repeat(auto-fill, minmax(200rpx, 1fr));
  gap: 20rpx;
  padding: 20rpx 28rpx;
}

/* Skeleton */
.skeleton-grid {
  // 兜底：未拿到 pagingStyle.height 时保留 600rpx 最小高度
  // 实际高度由 inline style 的 :style="{ minHeight: pagingStyle.height }" 覆盖
  min-height: 600rpx;
  background: var(--zy-bg);
}

.skeleton-card {
  display: flex;
  flex-direction: column;
  border-radius: 16rpx;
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
  background: var(--zy-accent-darker);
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
