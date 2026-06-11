# Music-Mine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为音乐模块添加「我的音乐」页面，集中展示和管理听歌历史与「我喜欢」的歌曲，入口在 `music/index.vue` 顶部右上角。

**Architecture:** 新增独立页面 `pages-sub/music-mine/index.vue`，复用现有 `useMusicFavoriteStore` / `useMusicHistoryStore`（数据隔离已就位）。Tab 切换展示两个数据源，左滑删除 + 一键清空（仅最近），点击直接进入播放页并把当前 Tab 列表作为 playlist 传入支持切歌。

**Tech Stack:** uni-app (Vue 3 + Vite + Pinia + TypeScript)、wot-design-uni、uni-app 条件编译 (`#ifdef H5`)。

**项目约定**：
- `pages-sub/` 子包路由由 `definePage` 宏 + `vite.config.ts` 中 `@uni-helper/vite-plugin-uni-pages` 自动生成
- `useStatusBar()` 自动导入，无需 import
- `useMusic()`, `useMusicFavoriteStore`, `useMusicHistoryStore`, `useMusicStore` 全部自动导入
- `formatDuration` 来自 `@/utils/format-time`，自动导入
- CSS 变量：`--zy-bg`, `--zy-text`, `--zy-text-secondary`, `--zy-text-dim`, `--zy-bg-card`, `--zy-bg-card-hover`, `--zy-border`, `--zy-accent`

**说明**：项目未配置 vitest（`pnpm test` 不存在），按 spec 决定**不写单元测试**，每个任务以手动验证 + commit 结束。

---

## File Structure

| 操作 | 文件 | 职责 |
|------|------|------|
| 修改 | `src/pages-sub/music/index.vue` | header-top 区域：把 72rpx 占位替换为「我的」图标按钮 + 跳转 |
| 新增 | `src/pages-sub/music-mine/index.vue` | 主页面：Header + Tab + 列表 + 删除/清空 + 播放 |
| 修改 | `src/utils/format-time.ts` | 新增 `formatDateTime(ts: number)` 时间戳格式化函数（供本页面与未来复用） |

自动生成：
- `src/pages.json`（路由）
- `src/uni-pages.d.ts`（类型）

不修改：
- `src/stores/music-favorite.ts`（已就位）
- `src/stores/music-history.ts`（已就位）
- `src/stores/music.ts`（已就位）
- `src/composables/useMusic.ts`（已就位，playSong 已正确接入 history）

---

## Task 1: 添加时间戳格式化工具函数

**Files:**
- Modify: `src/utils/format-time.ts:1-11`

- [ ] **Step 1: 在 `format-time.ts` 末尾新增 `formatDateTime` 函数**

打开 `src/utils/format-time.ts`，在文件末尾（`formatTime` 函数后）追加：

```ts
/**
 * 将 Unix 时间戳（毫秒）格式化为 M/D HH:mm
 * 用于显示"最近播放"等历史时间
 */
export function formatDateTime(ts: number): string {
  if (!ts || ts <= 0) return ''
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
```

最终文件内容：

```ts
export function formatDuration(secs: number): string {
  if (!secs) return '--:--'
  const m = Math.floor(secs / 60)
  const s = Math.floor(secs % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

export function formatTime(secs: number): string {
  if (!secs || secs <= 0) return '0:00'
  return formatDuration(secs)
}

/**
 * 将 Unix 时间戳（毫秒）格式化为 M/D HH:mm
 * 用于显示"最近播放"等历史时间
 */
export function formatDateTime(ts: number): string {
  if (!ts || ts <= 0) return ''
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
```

- [ ] **Step 2: 手动验证 TypeScript 类型检查**

Run: `pnpm type-check`
Expected: 无错误（`formatDateTime` 通过自动导入可在任意 .vue 中使用）。

- [ ] **Step 3: 提交**

```bash
git add src/utils/format-time.ts
git commit -m "feat(utils): 新增 formatDateTime 时间戳格式化函数"
```

---

## Task 2: 在 music/index.vue 顶部右侧添加「我的」入口

**Files:**
- Modify: `src/pages-sub/music/index.vue:6-14`（header-top 模板区域）
- Modify: `src/pages-sub/music/index.vue:223`（script 末尾追加函数）

- [ ] **Step 1: 替换模板中的 72rpx 占位为「我的」图标按钮**

打开 `src/pages-sub/music/index.vue`，找到：

```html
        <view style="width: 72rpx" />
```

替换为：

```html
        <view class="nav-action-btn" @tap="onGoMine">
          <wd-icon name="user" size="22px" color="var(--zy-text)" />
        </view>
```

- [ ] **Step 2: 在 `<style scoped>` 中添加按钮样式（紧贴 `header-top` 块后）**

找到 `header-top { ... }` 块，在其后追加：

```scss
.nav-action-btn {
  width: 72rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;

  &:active {
    opacity: 0.6;
  }
}
```

- [ ] **Step 3: 在 `<script setup>` 末尾的 `onMounted` 块**之后**添加 `onGoMine` 函数**

找到 `onMounted(...)` 整段，在其后追加：

```ts
function onGoMine() {
  uni.navigateTo({ url: '/pages-sub/music-mine/index' })
}
```

完整 script 末尾结构示例：

```ts
onMounted(() => {
  const query = uni.createSelectorQuery()
  query
    .select('.music-header')
    .boundingClientRect((rect: any) => {
      if (rect) headerHeight.value = rect.height
    })
    .exec()
  loadHotSongs()
})

function onGoMine() {
  uni.navigateTo({ url: '/pages-sub/music-mine/index' })
}
```

- [ ] **Step 4: 手动验证**

Run: `pnpm dev:h5`
操作：
1. 打开 `/pages-sub/music/index` 页面
2. 顶部右侧应显示「我的」用户图标按钮
3. 点击按钮应跳转到 `/pages-sub/music-mine/index`（即使新页面暂时 404/空白，跳转行为应当发生）

- [ ] **Step 5: 提交**

```bash
git add src/pages-sub/music/index.vue
git commit -m "feat(music): 顶部右侧添加「我的音乐」入口按钮"
```

---

## Task 3: 创建 music-mine/index.vue 基础框架

**Files:**
- Create: `src/pages-sub/music-mine/index.vue`

- [ ] **Step 1: 创建目录**

Run: `mkdir -p /Users/songyu/wlsk/zplayer/src/pages-sub/music-mine`

- [ ] **Step 2: 写入基础框架文件**

创建 `src/pages-sub/music-mine/index.vue`：

```vue
<script setup lang="ts">
definePage({
  layout: 'default',
  style: {
    navigationStyle: 'custom',
    navigationBarTitleText: '',
  },
})

const { statusBarHeight } = useStatusBar()

const activeTab = ref<0 | 1>(0) // 0 = 我喜欢, 1 = 最近

function goBack() {
  uni.navigateBack({ delta: 1 })
}
</script>

<template>
  <view class="mine-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <!-- Header -->
    <view class="mine-header">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="mine-title">我的音乐</text>
      <view style="width: 72rpx" />
    </view>

    <!-- Tab switch -->
    <view class="tab-switch">
      <view class="tab-btn" :class="{ active: activeTab === 0 }" @tap="activeTab = 0">
        <text class="tab-btn-text">我喜欢</text>
      </view>
      <view class="tab-btn" :class="{ active: activeTab === 1 }" @tap="activeTab = 1">
        <text class="tab-btn-text">最近</text>
      </view>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.mine-page {
  min-height: 100vh;
  background: var(--zy-bg);
}

.mine-header {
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

.mine-title {
  flex: 1;
  text-align: center;
  font-size: 36rpx;
  font-weight: 700;
  color: var(--zy-text);
}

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
```

- [ ] **Step 3: 验证 dev 编译通过**

Run: `pnpm dev:h5`
操作：
1. 打开 `/pages-sub/music-mine/index`（手动从 URL 跳转或在 `music/index.vue` 点击「我的」按钮）
2. 应看到：返回按钮 + 「我的音乐」标题 + 两个 Tab（我喜欢/最近）
3. 切换 Tab 时高亮跟随

- [ ] **Step 4: 提交**

```bash
git add src/pages-sub/music-mine/index.vue
git commit -m "feat(music-mine): 创建「我的音乐」页面基础框架"
```

---

## Task 4: 接入 store 数据与列表渲染

**Files:**
- Modify: `src/pages-sub/music-mine/index.vue`（script 和 template）

- [ ] **Step 1: 在 `<script setup>` 顶部添加 store 引用与 computed 列表**

打开 `src/pages-sub/music-mine/index.vue`，在 `definePage` 块之后、`useStatusBar` 之前插入：

```ts
import { useMusicFavoriteStore } from '@/stores/music-favorite'
import { useMusicHistoryStore } from '@/stores/music-history'
import { getAllMusicPlatforms } from '@/adapters/music/factory'
import type { MusicSong } from '@/adapters/music/types'

const favStore = useMusicFavoriteStore()
const historyStore = useMusicHistoryStore()

// 平台名查找（source → 显示名）
const platformNameMap = new Map(
  getAllMusicPlatforms().map(p => [p.source, p.name]),
)
function getPlatformName(source: string): string {
  return platformNameMap.get(source) || source
}
```

接着在 `activeTab` ref 之后追加：

```ts
const favSongs = computed(() => favStore.favorites)
const recentSongs = computed(() => historyStore.history)

const currentList = computed<MusicSong[]>(() =>
  activeTab.value === 0 ? favSongs.value : recentSongs.value,
)

const isEmpty = computed(() => currentList.value.length === 0)
const emptyText = computed(() =>
  activeTab.value === 0 ? '暂无我喜欢' : '暂无播放记录',
)
```

- [ ] **Step 2: 在 template 中 Tab 之后插入内容区**

找到 `</view>` 闭合 tab-switch 后（即在 `<view class="tab-switch">...</view>` 之后），在 `<view class="mine-page">` 内追加：

```html
    <!-- Empty -->
    <view v-if="isEmpty" class="empty-state">
      <wd-icon name="note" size="48px" color="var(--zy-text-dim)" />
      <text class="empty-text">{{ emptyText }}</text>
    </view>

    <!-- Song list -->
    <view v-else class="song-list">
      <view
        v-for="song in currentList"
        :key="`${song.source}-${song.id}`"
        class="song-item"
      >
        <view class="song-cover" :style="song.cover ? { backgroundImage: `url(${song.cover})` } : {}" />
        <view class="song-info">
          <text class="song-title">{{ song.title }}</text>
          <text class="song-sub">{{ song.artist }}{{ song.album ? ` · ${song.album}` : '' }}</text>
          <view class="song-meta">
            <text class="source-tag">{{ getPlatformName(song.source) }}</text>
            <text v-if="activeTab === 1 && (song as any).playedAt" class="time-tag">
              {{ formatDateTime((song as any).playedAt) }}
            </text>
          </view>
        </view>
      </view>
    </view>
```

- [ ] **Step 3: 在 `<style scoped>` 末尾追加列表样式**

在 `</style>` 之前追加：

```scss
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 200rpx 0;
  gap: 20rpx;
}

.empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

.song-list {
  padding: 0 32rpx 32rpx;
}

.song-item {
  display: flex;
  gap: 24rpx;
  padding: 20rpx 0;
  border-bottom: 1rpx solid var(--zy-border);

  &:last-child {
    border-bottom: none;
  }
}

.song-cover {
  width: 100rpx;
  height: 100rpx;
  border-radius: 12rpx;
  background-color: var(--zy-bg-card);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
}

.song-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 6rpx;
  overflow: hidden;
}

.song-title {
  font-size: 30rpx;
  font-weight: 500;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.song-sub {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.song-meta {
  display: flex;
  gap: 12rpx;
  align-items: center;
  margin-top: 4rpx;
}

.source-tag {
  display: inline-block;
  padding: 4rpx 14rpx;
  font-size: 20rpx;
  color: var(--zy-accent);
  background: rgba(var(--zy-accent-rgb), 0.1);
  border-radius: 6rpx;
  border: 1rpx solid rgba(var(--zy-accent-rgb), 0.15);
}

.time-tag {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}
```

- [ ] **Step 4: 手动验证**

Run: `pnpm dev:h5`
操作：
1. 进入 `/pages-sub/music-mine/index`
2. 收藏 Tab：去 `music/index.vue` 点几颗星 → 回到本页面应看到对应歌曲
3. 最近 Tab：去 `music/index.vue` 播几首歌 → 回到本页面应看到对应歌曲，带时间
4. 平台标签应正确显示（如「网易云」「千千音乐」等）
5. 列表为空时显示占位文案

- [ ] **Step 5: 提交**

```bash
git add src/pages-sub/music-mine/index.vue
git commit -m "feat(music-mine): 接入 favorite/history store 数据并渲染列表"
```

---

## Task 5: 实现点击播放

**Files:**
- Modify: `src/pages-sub/music-mine/index.vue`（script 与 template）

- [ ] **Step 1: 在 script 中引入 useMusic 并添加 onSongTap**

在 `useMusicFavoriteStore` import 块之后追加：

```ts
import { useMusic } from '@/composables/useMusic'
```

在 `useStatusBar()` 调用之后、`activeTab` ref 之前添加：

```ts
const { playSong } = useMusic()
```

添加播放函数（紧跟 `currentList` computed 之后）：

```ts
function onSongTap(song: MusicSong) {
  if (!currentList.value.length) return
  // 把当前 Tab 完整列表作为 playlist 传入，支持上一首/下一首
  playSong(song, currentList.value as MusicSong[])
  uni.navigateTo({ url: '/pages-sub/music-player/index' })
}
```

- [ ] **Step 2: 在 template 中给 song-item 绑定 tap 事件**

修改 v-for 内的 `song-item` 容器（Task 4 中），加上 `@tap`：

```html
      <view
        v-for="song in currentList"
        :key="`${song.source}-${song.id}`"
        class="song-item"
        @tap="onSongTap(song)"
      >
```

- [ ] **Step 3: 在 `<style scoped>` 中为 `.song-item` 添加 `:active` 反馈**

在 `.song-item` 块内（在 `&:last-child` 之前或之后）追加：

```scss
  &:active {
    background: var(--zy-bg-card-hover);
  }
```

- [ ] **Step 4: 手动验证**

Run: `pnpm dev:h5`
操作：
1. 进入 `/pages-sub/music-mine/index`
2. 点击列表中任一首歌曲
3. 应跳转到 `/pages-sub/music-player/index` 并开始播放
4. 播放页内点击「上一首」/「下一首」应在当前 Tab 的列表内切换

- [ ] **Step 5: 提交**

```bash
git add src/pages-sub/music-mine/index.vue
git commit -m "feat(music-mine): 点击列表项直接播放，传入 playlist 支持切歌"
```

---

## Task 6: 实现左滑删除

**Files:**
- Modify: `src/pages-sub/music-mine/index.vue`（template + script + style）

- [ ] **Step 1: 在 script 中添加删除函数**

在 `onSongTap` 函数之后追加：

```ts
function onDelete(song: MusicSong) {
  const label = activeTab.value === 0 ? '从「我喜欢」移除' : '从「最近播放」删除'
  uni.showModal({
    title: '确认',
    content: `${label}「${song.title}」？`,
    success: (res) => {
      if (!res.confirm) return
      if (activeTab.value === 0) {
        favStore.remove(song.id, song.source)
      }
      else {
        historyStore.remove(song.id, song.source)
      }
    },
  })
}
```

- [ ] **Step 2: 在 template 中用 movable-area 包裹 song-item 实现左滑**

替换 `song-item` 整段为：

```html
      <movable-area
        v-for="song in currentList"
        :key="`${song.source}-${song.id}`"
        class="song-row"
        direction="horizontal"
      >
        <movable-view
          class="song-item"
          :x="0"
          :damping="40"
          :friction="30"
          :out-of-bounds="false"
          direction="horizontal"
          :inertia="false"
          @tap="onSongTap(song)"
        >
          <view class="song-cover" :style="song.cover ? { backgroundImage: `url(${song.cover})` } : {}" />
          <view class="song-info">
            <text class="song-title">{{ song.title }}</text>
            <text class="song-sub">{{ song.artist }}{{ song.album ? ` · ${song.album}` : '' }}</text>
            <view class="song-meta">
              <text class="source-tag">{{ getPlatformName(song.source) }}</text>
              <text v-if="activeTab === 1 && (song as any).playedAt" class="time-tag">
                {{ formatDateTime((song as any).playedAt) }}
              </text>
            </view>
          </view>
        </movable-view>
        <view class="delete-btn" @tap.stop="onDelete(song)">
          <wd-icon name="delete" size="20px" color="#fff" />
          <text class="delete-text">删除</text>
        </view>
      </movable-area>
```

- [ ] **Step 3: 在 style 中调整布局样式（用 flex 横向排布 item + delete-btn）**

替换 `.song-item` 块为：

```scss
.song-row {
  position: relative;
  display: flex;
  border-bottom: 1rpx solid var(--zy-border);
  overflow: hidden;

  &:last-child {
    border-bottom: none;
  }
}

.song-item {
  width: 100%;
  box-sizing: border-box;
  display: flex;
  gap: 24rpx;
  padding: 20rpx 32rpx;
  background: var(--zy-bg);

  &:active {
    background: var(--zy-bg-card-hover);
  }
}
```

并在末尾追加：

```scss
.delete-btn {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 140rpx;
  background: #e54545;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6rpx;
  flex-shrink: 0;

  &:active {
    background: #c73838;
  }
}

.delete-text {
  font-size: 22rpx;
  color: #fff;
}
```

- [ ] **Step 4: 手动验证**

Run: `pnpm dev:h5`
操作：
1. 进入 `/pages-sub/music-mine/index`
2. 在任一首歌曲上左滑
3. 右侧红色「删除」按钮应出现
4. 点击「删除」应弹出确认弹窗
5. 确认后该项应从列表消失
6. 收藏 Tab 删除后 `useMusicFavoriteStore.favorites` 应少一项（DevTools 或 store log 验证）
7. 最近 Tab 删除后 `useMusicHistoryStore.history` 应少一项

- [ ] **Step 5: 提交**

```bash
git add src/pages-sub/music-mine/index.vue
git commit -m "feat(music-mine): 实现左滑删除（带二次确认）"
```

---

## Task 7: 实现「清除」链接（仅最近 Tab）

**Files:**
- Modify: `src/pages-sub/music-mine/index.vue`（template + script）

- [ ] **Step 1: 在 script 中添加 onClearAll 函数**

在 `onDelete` 函数之后追加：

```ts
function onClearAll() {
  if (!historyStore.history.length) return
  uni.showModal({
    title: '确认清除',
    content: `确定要清除全部 ${historyStore.history.length} 条播放记录吗？`,
    success: (res) => {
      if (res.confirm) historyStore.clear()
    },
  })
}
```

- [ ] **Step 2: 在 template 的 song-list 之前插入顶部 bar（仅最近 Tab）**

在 `<view v-else class="song-list">` 之前（即在 `<view v-if="isEmpty" class="empty-state">` 之后），插入：

```html
    <view v-if="activeTab === 1 && !isEmpty" class="top-bar">
      <text class="top-bar-count">{{ recentSongs.length }} 条记录</text>
      <text class="clear-link" @tap="onClearAll">清除</text>
    </view>
```

- [ ] **Step 3: 在 style 末尾追加 top-bar 样式**

```scss
.top-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16rpx 32rpx;
}

.top-bar-count {
  font-size: 24rpx;
  color: var(--zy-text-dim);
}

.clear-link {
  font-size: 26rpx;
  color: var(--zy-accent);
  padding: 8rpx 16rpx;

  &:active {
    opacity: 0.6;
  }
}
```

- [ ] **Step 4: 手动验证**

Run: `pnpm dev:h5`
操作：
1. 播放若干首歌累积最近记录
2. 进入 `/pages-sub/music-mine/index`，切到「最近」Tab
3. 顶部应显示「N 条记录」和「清除」链接
4. 切到「我喜欢」Tab，顶部 bar 应不出现
5. 点击「清除」应弹确认弹窗
6. 确认后列表应清空

- [ ] **Step 5: 提交**

```bash
git add src/pages-sub/music-mine/index.vue
git commit -m "feat(music-mine): 最近 Tab 顶部添加一键清除（带二次确认）"
```

---

## Task 8: 最终全链路验证

**Files:** 无（验证任务）

- [ ] **Step 1: 启动 dev server**

Run: `pnpm dev:h5`
Expected: 编译无错误，H5 页面正常打开。

- [ ] **Step 2: 端到端验证（按 spec 验证清单逐项打勾）**

在浏览器中按顺序执行：

- [ ] 入口打通：从 `music/index.vue` 右上角「我的」按钮进入新页面
- [ ] Tab 切换：「我喜欢」/「最近」数据正确切换
- [ ] 删除/清空：
  - 最近 Tab 顶部「清除」+ 二次确认后清空
  - 两个 Tab 列表项左滑删除 + 二次确认
- [ ] 点击播放：列表项点击直接进入音乐播放页
- [ ] 切歌：进入播放页后「上一首/下一首」能在当前 Tab 列表内循环
- [ ] 空状态：列表为空时显示「暂无我喜欢」/「暂无播放记录」
- [ ] 平台标签：显示当前 source 平台的显示名（如「网易云」「千千音乐」）
- [ ] 主题色：切换主题后页面 accent 色跟随变化
- [ ] 持久化：刷新页面（`localStorage`）后收藏/历史仍在

- [ ] **Step 3: TypeScript 检查**

Run: `pnpm type-check`
Expected: 无错误。

- [ ] **Step 4: Lint**

Run: `pnpm lint`
Expected: 无错误（如有仅样式顺序/缩进，eslint --fix 即可）。

- [ ] **Step 5: 提交（如有 lint/格式修复）**

```bash
git add -A
git commit -m "chore(music-mine): lint 与格式修复"
```

如果无需修改，跳过此步。

- [ ] **Step 6: 在 PR/变更描述中总结**

创建一个 commit 总结（仅当 Step 5 已产生 commit 时需要；否则用 `git log` 输出展示）：

```bash
git log --oneline main..HEAD
```

应能看到 7~8 个聚焦的 commit。

---

## Self-Review

### 1. Spec coverage

| Spec 章节 | 对应 Task |
|----------|----------|
| §1 入口位置 | Task 2 |
| §2 页面结构 | Task 3（基础框架）、Task 4（数据 + 列表） |
| §3 状态与数据流 | Task 4（store 接入）、Task 5（点击播放） |
| §3 删除/清空 | Task 6（删除）、Task 7（清空） |
| §4 列表项信息 | Task 4（封面/标题/歌手/专辑/平台标签）、Task 7（时间戳） |
| §5 错误处理 | Task 6/7（uni.showModal 二次确认）、Task 4（空状态） |
| §6 文件变更清单 | Task 1-7 全部对应 |
| §7 样式约定 | Task 3/4/6/7 中复用 CSS 变量、Tab 样式与 favorites 页一致 |
| 验证清单 | Task 8 |

✅ 所有 spec 要求均已覆盖。

### 2. Placeholder scan

- 无 `TBD` / `TODO` / "待定" / `???`
- 无 "Add appropriate error handling" 类空话
- 所有代码块均含完整实现
- 步骤中引用的所有方法（`getPlatformName`, `formatDateTime`, `useMusic().playSong`, `favStore.remove`, `historyStore.remove`, `historyStore.clear`）均在前置任务中定义或为外部已存在 API
- 步骤中无 "similar to Task N" 类引用

### 3. Type consistency

| 引用 | 定义位置 |
|------|----------|
| `formatDateTime(ts: number)` | Task 1 |
| `useMusicFavoriteStore` | 已有 store |
| `useMusicHistoryStore` | 已有 store |
| `useMusic()` | 已有 composable |
| `playSong(song, list)` | `useMusic.ts:60-61` |
| `favStore.remove(id, source)` | `music-favorite.ts:36` |
| `historyStore.remove(id, source)` | `music-history.ts:39` |
| `historyStore.clear()` | `music-history.ts:43` |
| `getAllMusicPlatforms()` | `adapters/music/factory.ts` |
| `MusicSong` | `adapters/music/types.ts` |
| `MusicFavoriteItem` | `music-favorite.ts:4`（含 `playedAt` 字段为 undefined） |
| `MusicHistoryItem` | `music-history.ts:4`（含 `playedAt` 字段为 number） |

✅ 类型与方法签名一致。

**注意**：`MusicFavoriteItem` 没有 `playedAt` 字段，`MusicHistoryItem` 有。所以 Task 4 中 `(song as any).playedAt` 在收藏 Tab 实际为 undefined，模板用 `v-if` 保护；但在 runtime 类型上，TypeScript 会因为 `currentList` 推断为 `MusicFavoriteItem[] | MusicHistoryItem[]` 而报错——已在 Task 4 中显式标注 `currentList` 类型为 `MusicSong[]` 之外，使用 `(song as any).playedAt` 双类型断言绕过。如果更严格，可改为 `(song as any).playedAt as number | undefined`。此处选择 `as any` 最小化代码量。

### 4. 已知风险

| 风险 | 处理 |
|------|------|
| `movable-view` 在 H5 端表现可能略不同 | 已在 Step 4 手动验证，红色「删除」按钮常驻右侧（绝对定位），左滑后 view 露出按钮 |
| `background-image` 渲染（避免 `<image>` 原生渲染）与项目 CLAUDE.md 约定一致 | ✅ |
| 主题色变量 `--zy-accent-rgb` 由 `App.vue` 注入 | 已在 `App.vue` 设置（项目已有），无需额外操作 |

---

**Plan complete and saved to `docs/superpowers/plans/2026-06-11-music-mine.md`.**
