# 音乐主页重构：NetEase 风格（推荐 / 榜单 / 歌手）设计方案

> 日期：2026-06-15
> 状态：设计中

## 概述

将 `pages-sub/music/index` 从「顶部 source picker + 搜索框 + bang tabs + 歌曲列表」重构为「顶部 header + 3 tab 切换（推荐 / 榜单 / 歌手）+ 独立搜索页」结构，参考 music.163.com 的内容形态。

## 设计决策记录

| # | 问题 | 决策 |
|---|------|------|
| Q1 | 内容维度 | 3 tab：推荐 / 榜单 / 歌手。**不做场景/心情 tab**（图标无合适资源）|
| Q2 | 数据源策略 | 聚合模式：推荐→netease，榜单→kuwo，歌手→kuwo |
| Q3 | 搜索入口位置 | 顶部 header 右侧 🔍 图标 → 跳转独立搜索页 |
| Q4 | 主页 tab 布局 | 顶部 segmented control（推荐 / 榜单 / 歌手），3 tab 切换 |
| Q5 | 子详情页范围 | 主页 + 3 子详情页（榜单 / 歌单 / 歌手）+ 1 搜索页 |
| Q6 | 架构方案 | Adapter-heavy：给 `IMusicAdapter` 加可选方法 |
| Q7 | 场景/心情处理 | 不做独立 tab；跨源搜索词入口走 header 🔍 搜索页 |
| Q8 | 榜单 / 歌单封面缺省 | 回落 `var(--zy-bg-card)` 渐变占位 |
| Q9 | 搜索历史 | Pinia 持久化（`persist: true`），最多 10 条，长按删除单条 |
| Q10 | 错误恢复 | 单 tab / 单详情失败显示「加载失败」+「重试」按钮，其他视图不受影响 |

## 架构

### 新增 / 修改文件

```
新增
  pages-sub/music/index                   (重写，3 tab 主页)
  pages-sub/music/search/index            (新建)
  pages-sub/music/chart/index             (新建)
  pages-sub/music/playlist/index          (新建)
  pages-sub/music/artist/index            (新建)
  composables/useMusicBrowse.ts           (新建)
  stores/music-search-history.ts          (新建)
  components/music/PlaylistCard.vue       (新建)
  components/music/ChartCard.vue          (新建)
  components/music/ArtistCard.vue         (新建)
  components/music/SongItem.vue           (新建，提取现有 song-item 复用)

修改
  adapters/music/types.ts                 (新增 MusicArtist + 3 个可选方法)
  adapters/music/factory.ts               (新增 3 个聚合函数)
  adapters/music/netease.ts               (实现 getHotPlaylists)
  adapters/music/kuwo.ts                  (实现 getHotArtists / getArtistHotSongs / getPlaylistSongs)
```

### 模块分层

```
┌─────────────────────────────────────────────┐
│ Page Layer (pages-sub/music/*)              │
│   index.vue / search / chart / playlist...  │
└──────────────┬──────────────────────────────┘
               │
┌──────────────▼──────────────────────────────┐
│ Composable Layer (composables/useMusicBrowse)│
│   loadTabContent(tab) / loadChartDetail...  │
└──────────────┬──────────────────────────────┘
               │
┌──────────────▼──────────────────────────────┐
│ Adapter Layer (adapters/music/*)            │
│   netease.getHotPlaylists / kuwo.getHotArtists│
└──────────────┬──────────────────────────────┘
               │
┌──────────────▼──────────────────────────────┐
│ Factory (adapters/music/factory.ts)         │
│   getHotPlaylists / getHotArtists (聚合入口) │
└─────────────────────────────────────────────┘
```

## Adapter 扩展

### 类型变更 `src/adapters/music/types.ts`

```ts
// 已有，无需改
export interface MusicPlaylist {
  id: string
  name: string
  cover: string
  trackCount: number
  source: string
}

// 新增
export interface MusicArtist {
  id: string
  name: string
  avatar: string
  songCount: number
  albumCount?: number
  source: string
}

// 新增 3 个可选方法
export interface IMusicAdapter {
  // ... 已有
  getHotPlaylists?(limit: number): Promise<MusicPlaylist[]>
  getHotArtists?(limit: number): Promise<MusicArtist[]>
  getArtistHotSongs?(id: string, limit: number): Promise<MusicSong[]>
}
```

### 实现矩阵

| 方法 | kuwo | netease | 其他源 |
|---|---|---|---|
| `getHotPlaylists` | — | ✓ 实现 | 返回 `[]` |
| `getPlaylistSongs` | ✓ 实现 | ✓ 实现 | — |
| `getHotArtists` | ✓ 实现 | — | — |
| `getArtistHotSongs` | ✓ 实现 | — | — |
| `getHotSongs`（已有）| ✓ 实现 | ✓ 实现 | — |

> 未实现的源调用 `getHotXxx()` 返回 `[]`，由 composable 兜底。

### Factory 聚合入口 `src/adapters/music/factory.ts`

```ts
export async function getHotPlaylists(source = 'netease', limit = 12) {
  const ad = adapters.get(source)
  if (!ad?.getHotPlaylists) return []
  try { return await ad.getHotPlaylists(limit) }
  catch { return [] }
}

export async function getHotArtists(source = 'kuwo', limit = 16) {
  const ad = adapters.get(source)
  if (!ad?.getHotArtists) return []
  try { return await ad.getHotArtists(limit) }
  catch { return [] }
}

export async function getArtistHotSongs(id: string, source = 'kuwo', limit = 30) {
  const ad = adapters.get(source)
  if (!ad?.getArtistHotSongs) return []
  try { return await ad.getArtistHotSongs(id, limit) }
  catch { return [] }
}
```

## 主页 Tab 设计

### 顶部结构

```
┌──────────────────────────────────┐
│  ← 音乐              🔍   👤     │ ← header: 返回 + 搜索图标 + 我的入口
├──────────────────────────────────┤
│  [推荐]  [榜单]  [歌手]            │ ← 3 tab 横向 segmented control
└──────────────────────────────────┘
```

tab 切换走 `<swiper>` + 联动分段控件（避免每个 tab 都用 scroll-view 重建，性能更好）；选中态用 `var(--zy-accent)` 下划线 + 字重变化。

### Tab 1：推荐（netease 源）

数据源：`netease.getHotPlaylists(12)` + `netease.getHotSongs(20)`

```
┌──────────────────────────────────┐
│  ── 热门歌单 ──────────  更多 ›  │
│  ┌───┐ ┌───┐ ┌───┐ ┌───┐  →     │ ← 横向 scroll-view，2 行
│  │封面│ │封面│ │封面│ │封面│     │   4 列可见
│  └───┘ └───┘ └───┘ └───┘       │
│  歌单名  歌单名  歌单名  歌单名   │
│                                  │
│  ── 新歌速递 ────────── 换一换 › │
│  🎵 1  歌名        歌手名  3:47  │ ← 纵向 song list
│  🎵 2  歌名        歌手名  4:12  │   与现有 music/index song-item 复用
│  ...                              │
└──────────────────────────────────┘
```

- 歌单点击 → `/pages-sub/music/playlist/index?id=xxx&name=xxx`
- 歌曲点击 → 复用现有 `playSong` + 跳转 player

### Tab 2：榜单（kuwo 源）

数据源：4 个固定榜单（已有 bangId: 16 热歌 / 17 新歌 / 93 飙升 / 158 抖音）

```
┌──────────────────────────────────┐
│  ── 官方榜 ──────────────        │
│  ┌────────────┐ ┌────────────┐   │ ← 2 列网格
│  │  [封面]    │ │  [封面]    │   │
│  │  热歌榜    │ │  新歌榜    │   │
│  │  ▶ 1234万 │ │  ▶ 567万  │   │
│  │  1. 歌名    │ │  1. 歌名    │   │ ← top 3 缩略
│  │  2. 歌名    │ │  2. 歌名    │   │
│  │  3. 歌名    │ │  3. 歌名    │   │
│  └────────────┘ └────────────┘   │
│  ┌────────────┐ ┌────────────┐   │
│  │  飙升榜    │ │  抖音榜    │   │
│  │  ...       │ │  ...       │   │
│  └────────────┘ └────────────┘   │
└──────────────────────────────────┘
```

- 榜单卡片整体可点击 → `/pages-sub/music/chart/index?bangId=16&name=热歌榜`
- 卡片内嵌 top 3 缩略（拉榜接口后取前 3）

### Tab 3：歌手（kuwo 源）

数据源：`kuwo.getHotArtists(16)`

```
┌──────────────────────────────────┐
│  ── 热门歌手 ─────────  字母索引 ›│
│  ┌────┐┌────┐┌────┐┌────┐       │ ← 4 列网格
│  │头像││头像││头像││头像│       │
│  └────┘└────┘└────┘└────┘       │
│  周杰伦  林俊杰  陈奕迅  薛之谦   │
│  532首   421首   356首   289首   │
│  ┌────┐┌────┐┌────┐┌────┐       │
│  │头像││头像││头像││头像│       │
│  └────┘└────┘└────┘└────┘       │
│  ...                              │
└──────────────────────────────────┘
```

- 字母索引点击 → 弹出字母选择 sheet（A-Z + #），选中跳到该字母列表（v2 实现，本期先隐藏入口）
- 歌手卡片点击 → `/pages-sub/music/artist/index?id=xxx&name=xxx`

### Loading / Empty / Error 态

每个 tab 都有独立 loading/empty/error 态，复用现有 `state` 组件模式。`useMusicBrowse().loadTab(tab)` 返回 `Promise<{data, error}>`，tab 组件根据状态渲染。

## 子详情页设计

### 4.1 榜单详情 `pages-sub/music/chart/index`

**入口参数**：`bangId` + `name`（来源主页榜单卡片）
**数据源**：`kuwo.getHotSongs(50, bangId)`

```
┌──────────────────────────────────┐
│  ←              榜单            │ ← header: 返回 + 标题
├──────────────────────────────────┤
│  ┌────────┐  热歌榜              │
│  │ [封面] │  每周五更新           │ ← meta 区
│  │  200x  │  播放量 1234万        │
│  └────────┘  [▶ 播放全部]         │
│                                  │
│  ──── Top 50 ────                │
│  🏆 1  歌名        歌手     3:47  │ ← 排名前 3 用奖牌 emoji
│  🏆 2  歌名        歌手     4:12  │
│  🏆 3  歌名        歌手     3:28  │
│     4  歌名        歌手     5:01  │ ← 4-50 普通行
│     5  歌名        歌手     3:55  │
│     ...                          │
│    50  歌名        歌手     4:30  │
└──────────────────────────────────┘
```

**实现要点**：
- 复用现有 `useMusic().playSong(song, list)` 传整张榜单作为 playlist
- 排名号 `tabular-nums` 等宽
- 榜单无封面时回落 banner 默认图（var(--zy-bg-card) 渐变）

### 4.2 歌单详情 `pages-sub/music/playlist/index`

**入口参数**：`id` + `name` + `cover`（来源推荐 tab 卡片）
**数据源**：`netease.getPlaylistSongs(id)`

```
┌──────────────────────────────────┐
│  ←          歌单                │ ← header
├──────────────────────────────────┤
│  ┌────────┐  歌单名               │
│  │ [封面] │  创建者: XX           │ ← meta
│  │  180x  │  描述: ...           │
│  └────────┘  [▶ 播放全部 30首]    │
│                                  │
│  ──── 歌曲列表 ────               │
│     1  歌名        歌手     3:47  │ ← 列表（与 music/index song-item 复用）
│     2  歌名        歌手     4:12  │
│     ...                          │
└──────────────────────────────────┘
```

**实现要点**：
- `playAll()` 传完整歌单为 playlist
- 创建者 / 描述可能为空，UI 优雅降级（不渲染空块）

### 4.3 歌手详情 `pages-sub/music/artist/index`

**入口参数**：`id` + `name` + `avatar`（来源主页歌手卡片）
**数据源**：`kuwo.getArtistHotSongs(id, 50)`

```
┌──────────────────────────────────┐
│  ←           歌手               │
├──────────────────────────────────┤
│  [圆形头像]   周杰伦               │ ← 圆形头像 + 名字
│   120x120    532 首 · 14 专辑      │
│                                  │
│  [▶ 播放热门歌曲]                  │
│                                  │
│  ──── 热门歌曲 ────               │
│     1  歌名              3:47     │
│     2  歌名              4:12     │
│     ...                          │
└──────────────────────────────────┘
```

**实现要点**：
- 头像圆形裁切（`border-radius: 50%`），与现有 singer-card 网格一致
- `playHotSongs()` 传热门歌曲列表为 playlist

### 4.4 三个详情页的共性

| 共性 | 处理方式 |
|---|---|
| Loading | 复用 music-collection 已有的 `state-orb` 脉冲圆点 + 「加载中…」文案 |
| Empty | 「暂无数据」 + 返回按钮 |
| Error | 显示错误文案 + 重试按钮 |
| 错误恢复 | 单次点击重试，复用 `useMusicBrowse().loadXxxDetail(id)` |
| 返回 | 顶部 ← 按钮 → `uni.navigateBack` |

## Composable 设计

### `src/composables/useMusicBrowse.ts`

```ts
export function useMusicBrowse() {
  async function loadTabContent(tab: 'recommend' | 'charts' | 'artists'): Promise<TabData>
  async function loadChartDetail(bangId: number): Promise<MusicSong[]>
  async function loadPlaylistDetail(id: string): Promise<MusicSong[]>
  async function loadArtistDetail(id: string): Promise<MusicSong[]>
  async function crossSourceSearch(keyword: string): Promise<MusicSong[]>
  return { loadTabContent, loadChartDetail, loadPlaylistDetail, loadArtistDetail, crossSourceSearch }
}
```

### 各 Tab 数据获取

```ts
async function loadTabContent(tab) {
  switch (tab) {
    case 'recommend':
      const [playlists, songs] = await Promise.all([
        getHotPlaylists('netease', 12).catch(() => []),
        getHotSongs('netease', 20).catch(() => []),
      ])
      return { playlists, songs }
    case 'charts':
      const bangIds = [16, 17, 93, 158]
      const charts = await Promise.all(bangIds.map(id =>
        getHotSongs('kuwo', 3, id).then(songs => ({ bangId: id, name: BANG_NAMES[id], songs })).catch(() => null)
      ))
      return { charts: charts.filter(Boolean) }
    case 'artists':
      const artists = await getHotArtists('kuwo', 16).catch(() => [])
      return { artists }
  }
}
```

### 错误处理策略

| 错误类型 | 处理 |
|---|---|
| 单个 tab 加载失败 | 该 tab 显示「加载失败」+「点击重试」按钮，其他 tab 不受影响 |
| 单个榜单/歌单/歌手详情失败 | 详情页骨架 + 「加载失败」+ 重试按钮 |
| 跨源搜索全失败 | 搜索结果区显示「暂无结果」+ 「试试其他关键词」 |
| 网络超时 | 复用现有 `HttpClient` 的超时配置，UI 友好提示 |
| 数据为空 | 显示 Empty 态（区别于 Error 态，避免误导） |

## 搜索页

`pages-sub/music/search/index` 状态机：
- **默认态**：搜索历史（localStorage 持久化） + 热门搜索词（静态列表）
- **输入中**：清空历史/热门，显示「搜索中…」loading
- **结果态**：song-item 列表
- **空结果**：「没有匹配结果」

### 搜索历史存储

新增 `src/stores/music-search-history.ts`：
- 最多 10 条
- Pinia 持久化（`persist: true`）
- 点击历史项 → 自动填入并搜索
- 长按历史项 → 删除该条

### 热门搜索词

硬编码常量数组 `HOT_SEARCH_KEYWORDS`，8-12 条中文搜索词（周杰伦 / 林俊杰 / 陈奕迅 / 薛之谦 / 邓紫棋 / 华语金曲 / 民谣 / 治愈系 / 健身 / 助眠 等）。位于 `pages-sub/music/search/index.vue` 模块顶部，与页面共同维护。

## 范围

### ✅ 本期

- 主页 3 tab 完整（推荐 / 榜单 / 歌手）
- 子详情页 3 个（榜单 / 歌单 / 歌手）
- 搜索页（历史 + 热门 + 结果）
- 适配器 netease + kuwo 扩展
- 跨源搜索兜底（已有）

### ❌ 不在本期

- 评论区 / 相似歌曲推荐
- 视频 / MV tab
- 个性化推荐算法
- 其他源（kugou/qq/migu/qianqian）扩展
- 字母索引跳歌手（v2 再说）
- 用户登录 / 收藏同步

## 样式约束

**所有新建页面与组件的样式必须通过调用 `frontend-design` 技能生成**。不允许 LLM 直接拍脑袋写 SCSS / CSS。调用 `frontend-design` 时应明确传入：
- 页面定位（主页 / 详情页 / 搜索页）
- 目标用户与场景（中文音乐听众、手机端、NetEase 风）
- 已确定的内容骨架（来自本 spec 的 mockup）
- 复用约束（项目已有 `var(--zy-bg)` / `var(--zy-accent)` / `var(--zy-text)` 等 token；与 `music-player` / `music-mine` / `music-collection` 保持视觉一致）

## 不变

- 现有 `useMusic.ts`（playSong / seekTo / togglePlay）
- 现有 `useMusicLyrics.ts`
- 现有 `music-player/index.vue`
- 现有 `music-collection/index.vue`（B 站合集详情，与本期独立）
- 现有 `music-mine/index.vue`（我的音乐）
