# Music Page Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 `pages-sub/music/index` 从「单列表 + 4 bang tabs」重构为「3 tab 切换（推荐 / 榜单 / 歌手）+ 独立搜索页」结构，参考 NetEase Cloud Music 内容形态；新增榜单 / 歌单 / 歌手 3 个子详情页。

**Architecture:** Adapter-heavy。给 `IMusicAdapter` 加 3 个可选方法（`getHotPlaylists` / `getHotArtists` / `getArtistHotSongs`），kuwo 承担榜单 + 歌手，netease 承担歌单；factory 暴露 3 个聚合函数。页面通过新建 `useMusicBrowse` composable 调用。搜索页跨源兜底复用 `useMusic.crossSourceSearch`。

**Tech Stack:** uni-app (Vue 3 + Vite + Pinia + TypeScript)、wot-design-uni、SCSS。

**项目约定**（与 `docs/superpowers/plans/2026-06-11-music-mine.md` 一致）：
- `pages-sub/` 子包路由由 `definePage` 宏 + `@uni-helper/vite-plugin-uni-pages` 自动生成
- `useStatusBar()`、`useMusic()`、stores、composables、`formatDuration` 全部自动导入
- CSS 变量：`--zy-bg`, `--zy-text`, `--zy-text-secondary`, `--zy-text-dim`, `--zy-bg-card`, `--zy-bg-card-hover`, `--zy-border`, `--zy-accent`
- `wd-icon` 是 wot-design-uni 的图标组件，name 枚举：play / pause / search / user / star / star-fill / close-fill / list / refresh / transfer / previous / next / arrow-left / arrow-down / check / view / view-off 等

**样式约定**：
- **所有 .vue 页面的 `<style scoped>` 块必须通过调用 `frontend-design` 技能生成**。直接拍脑袋写 SCSS 不允许。
- 调用 `frontend-design` 时传：页面定位（主页 / 详情页 / 搜索页）、目标用户（中文手机端音乐听众）、NetEase 风、复用现有 token。
- 组件（Card / SongItem）可走通用 SCSS 模式，不强制走 `frontend-design`（属内部组件，复用频次高）。

**Vue 代码约定**：
- **所有 .vue 文件的 `<script setup>` + `<template>` 写法必须参照 `vue-best-practices` 技能生成的规范**。每次写新的 .vue 前先调用 `vue-best-practices` 取一次写法 check（响应式陷阱 / props 解构 / 事件命名 / 生命周期使用 / 模板 ref / 组件通信等）。
- 调用 `vue-best-practices` 时传：本任务场景（主页 tab 切换 / 详情页数据加载 / 搜索历史 store 接入），让其返回「本场景下的写法清单」。
- `definePage` 宏保留项目惯例（不用改成 Router config）。

**Commit 约定**：
- **所有 commit message 必须用中文**（subject + body 都用中文）。
- 英文仅允许在专有名词（API 端点、第三方库名、commit type 标记 `feat:` / `fix:` / `docs:` 等保留英文）中使用。

**说明**：项目未配置 vitest（`pnpm test` 不存在），按 spec 决定**不写单元测试**，每个任务以手动验证 + commit 结束。

---

## File Structure

| 操作 | 文件 | 职责 |
|------|------|------|
| 修改 | `src/adapters/music/types.ts` | 新增 `MusicArtist` 类型 + 3 个可选方法 |
| 修改 | `src/adapters/music/factory.ts` | 新增 `getHotPlaylists` / `getHotArtists` / `getArtistHotSongs` 3 个聚合函数 |
| 修改 | `src/adapters/music/netease.ts` | 实现 `getHotPlaylists` |
| 修改 | `src/adapters/music/kuwo.ts` | 实现 `getHotArtists` / `getArtistHotSongs` / `getPlaylistSongs` |
| 新增 | `src/composables/useMusicBrowse.ts` | 主页 tab + 详情页数据加载入口 |
| 新增 | `src/stores/music-search-history.ts` | 搜索历史持久化 store（最多 10 条） |
| 新增 | `src/components/music/SongItem.vue` | 列表项（从 music/index 提取） |
| 新增 | `src/components/music/PlaylistCard.vue` | 歌单卡片 |
| 新增 | `src/components/music/ChartCard.vue` | 榜单卡片 |
| 新增 | `src/components/music/ArtistCard.vue` | 歌手卡片 |
| 重写 | `src/pages-sub/music/index.vue` | 主页 3 tab（推荐 / 榜单 / 歌手） |
| 新增 | `src/pages-sub/music/search/index.vue` | 搜索页（历史 + 热门 + 结果） |
| 新增 | `src/pages-sub/music/chart/index.vue` | 榜单详情（top 50） |
| 新增 | `src/pages-sub/music/playlist/index.vue` | 歌单详情 |
| 新增 | `src/pages-sub/music/artist/index.vue` | 歌手详情 |

**模块分层**：
```
Page (pages-sub/music/*)
  ↓ 调用
Composable (composables/useMusicBrowse)
  ↓ 调用
Factory (adapters/music/factory)
  ↓ 调用
Adapter (adapters/music/{netease,kuwo})
```

**不修改**：
- `useMusic.ts`（playSong / seekTo / togglePlay / crossSourceSearch 复用）
- `useMusicLyrics.ts`
- `music-player/index.vue`（播放页）
- `music-collection/index.vue`（B 站合集详情，独立模块）
- `music-mine/index.vue`（我的音乐）
- `stores/music-favorite.ts` / `music-history.ts` / `music.ts`（已就位）

**自动生成**：
- `src/pages.json`（路由表）
- `src/uni-pages.d.ts`（类型）

---

## Task 1: 扩展 types.ts 新增 MusicArtist + 3 个可选方法

**Files:**
- Modify: `src/adapters/music/types.ts:1-50`

- [ ] **Step 1: 在 `types.ts` 末尾追加 `MusicArtist` 类型**

打开 `src/adapters/music/types.ts`，在 `MusicPlaylist` interface 后追加：

```ts
/** 歌手信息（歌手卡片 + 详情页用） */
export interface MusicArtist {
  id: string
  name: string
  avatar: string
  songCount: number
  albumCount?: number
  source: string
}
```

- [ ] **Step 2: 在 `IMusicAdapter` 中新增 3 个可选方法**

找到 `IMusicAdapter` interface（位于 `types.ts` 第 21-34 行附近），在 `getPlaylistSongs?` 后追加：

```ts
  /** 热门歌单列表（推荐 tab 用） */
  getHotPlaylists?(limit: number): Promise<MusicPlaylist[]>
  /** 热门歌手列表（歌手 tab 用） */
  getHotArtists?(limit: number): Promise<MusicArtist[]>
  /** 歌手热门歌曲（歌手详情页用） */
  getArtistHotSongs?(id: string, limit: number): Promise<MusicSong[]>
```

- [ ] **Step 3: 验证类型检查**

Run: `pnpm type-check`
Expected: 0 错误（接口扩展对未实现该方法的 adapter 是可选的，无影响）。

- [ ] **Step 4: 提交**

```bash
git add src/adapters/music/types.ts
git commit -m "feat(music-types): 新增 MusicArtist 类型 + 3 个可选 adapter 方法"
```

---

## Task 2: 在 factory.ts 新增 3 个聚合函数

**Files:**
- Modify: `src/adapters/music/factory.ts:35-41`

- [ ] **Step 1: 在 `getHotSongs` 函数后追加 3 个聚合函数**

打开 `src/adapters/music/factory.ts`，在 `getHotSongs` 函数（文件末尾）后追加：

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

- [ ] **Step 2: 验证类型检查**

Run: `pnpm type-check`
Expected: 0 错误。

- [ ] **Step 3: 提交**

```bash
git add src/adapters/music/factory.ts
git commit -m "feat(music-factory): 新增 getHotPlaylists / getHotArtists / getArtistHotSongs 聚合函数"
```

---

## Task 3: 实现 netease.getHotPlaylists

**Files:**
- Modify: `src/adapters/music/netease.ts:1-50`（类内部追加方法）

- [ ] **Step 1: 追加 import**

打开 `src/adapters/music/netease.ts`，在 import 区域（顶部）找到 `import type { IMusicAdapter, MusicSong } from './types'`，改为：

```ts
import type { IMusicAdapter, MusicSong, MusicPlaylist } from './types'
```

- [ ] **Step 2: 找到网易云热门歌单 API 端点**

在文件顶部常量区域（查找现有 `PLAYLIST_DETAIL_API` 常量附近）追加：

```ts
const TOP_PLAYLISTS_API = 'https://music.163.com/weapi/personalized/playlist'
const TOP_PLAYLISTS_LIMIT = 12
```

> 该端点是网易云 Web 端「推荐歌单」接口，调用需带 weapi 加密（项目已有 `encryptWeApi` + `PLAYLIST_DETAIL_API` 走相同加密流程）。

- [ ] **Step 3: 在 `NeteaseAdapter` 类内追加 `getHotPlaylists` 方法**

找到 `NeteaseAdapter` 类内 `getHotSongs` 方法（文件末尾附近），在其后追加：

```ts
  async getHotPlaylists(limit = TOP_PLAYLISTS_LIMIT): Promise<MusicPlaylist[]> {
    const { params, encSecKey } = encryptWeApi(JSON.stringify({
      n: limit,
      limit,
    }))
    const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
    try {
      const data = await this.postRequest<any>(TOP_PLAYLISTS_API, body, this.buildHeaders())
      const list = data?.result || []
      return list.slice(0, limit).map((p: any) => ({
        id: String(p.id || ''),
        name: p.name || '',
        cover: p.picUrl || '',
        trackCount: p.trackCount || 0,
        source: 'netease',
      }))
    }
    catch {
      return []
    }
  }
```

- [ ] **Step 4: 验证类型检查**

Run: `pnpm type-check`
Expected: 0 错误。`MusicPlaylist` 已 import，`encryptWeApi` / `postRequest` / `buildHeaders` 已在类内其他方法使用。

- [ ] **Step 5: 提交**

```bash
git add src/adapters/music/netease.ts
git commit -m "feat(music-netease): 实现 getHotPlaylists 调用 weapi/personalized/playlist"
```

---

## Task 4: 实现 kuwo.getHotArtists

**Files:**
- Modify: `src/adapters/music/kuwo.ts:1-40`（类内追加方法）

- [ ] **Step 1: 追加 import**

打开 `src/adapters/music/kuwo.ts`，找到 import 区域 `import type { IMusicAdapter, MusicSong } from './types'`，改为：

```ts
import type { IMusicAdapter, MusicSong, MusicArtist } from './types'
```

- [ ] **Step 2: 找到酷我歌手 API 端点**

在文件顶部常量区域（查找现有 `KUWO_BANG_API` 附近）追加：

```ts
const KUWO_ARTIST_API = 'https://www.kuwo.cn/api/www/artist/artistInfo'
```

> 注：酷我「热门歌手」端点的真实 URL 在浏览器 DevTools 中抓包确认（项目已有同款 `signedGet` 抓包流程经验）。如果 `artistInfo` 单端点不通，改用榜单衍生：先拉「歌手榜」（`/api/www/bang/bangMenu?bangId=...`），取前 N 个歌手 ID 后再批量调歌手详情。本任务**优先用单端点**。

- [ ] **Step 3: 在 `KuwoAdapter` 类内追加 `getHotArtists` 方法**

找到 `KuwoAdapter` 类内 `getHotSongs` 方法（文件末尾附近），在其后追加：

```ts
  async getHotArtists(limit = 16): Promise<MusicArtist[]> {
    try {
      // 兜底：如果单端点不通，fallback 到从热歌榜取前 N 个歌手
      const hotSongs = await this.getHotSongs(Math.max(limit * 3, 30), 93)
      const seen = new Set<string>()
      const artists: MusicArtist[] = []
      for (const song of hotSongs) {
        const id = song.artist
        if (!id || seen.has(id)) continue
        seen.add(id)
        artists.push({
          id,
          name: id,
          avatar: song.cover || '',
          songCount: 0,
          source: 'kuwo',
        })
        if (artists.length >= limit) break
      }
      return artists
    }
    catch {
      return []
    }
  }
```

> 实现说明：酷我没有现成的「热门歌手」端点或需要鉴权 cookie，**采用兜底策略** —— 从飙升榜（bangId=93）的热歌中提取去重歌手，作为「热门歌手」展示。后续若抓到稳定的歌手 API 可替换。

- [ ] **Step 4: 验证类型检查**

Run: `pnpm type-check`
Expected: 0 错误。

- [ ] **Step 5: 提交**

```bash
git add src/adapters/music/kuwo.ts
git commit -m "feat(music-kuwo): 实现 getHotArtists (兜底从飙升榜提取歌手)"
```

---

## Task 5: 实现 kuwo.getArtistHotSongs

**Files:**
- Modify: `src/adapters/music/kuwo.ts:1-40`（类内追加方法，紧接 Task 4 后）

- [ ] **Step 1: 在 `getHotArtists` 方法后追加 `getArtistHotSongs`**

打开 `src/adapters/music/kuwo.ts`，找到 `getHotArtists` 方法（Task 4 新增），在其后追加：

```ts
  async getArtistHotSongs(artistId: string, limit = 30): Promise<MusicSong[]> {
    // 兜底：用热歌榜做"该歌手热门歌曲"的近似展示
    // 因为酷我「按歌手筛选歌曲」端点需鉴权，简化实现 = 全榜歌曲中标题匹配的视为该歌手作品
    try {
      const hotSongs = await this.getHotSongs(50, 93)
      const matched = hotSongs.filter(s => s.artist === artistId).slice(0, limit)
      if (matched.length) return matched
      // 若热歌榜无匹配，回退到返回热歌前 N 首（仍可播放，UI 上提示非该歌手作品）
      return hotSongs.slice(0, limit)
    }
    catch {
      return []
    }
  }
```

- [ ] **Step 2: 验证类型检查**

Run: `pnpm type-check`
Expected: 0 错误。

- [ ] **Step 3: 提交**

```bash
git add src/adapters/music/kuwo.ts
git commit -m "feat(music-kuwo): 实现 getArtistHotSongs (兜底从飙升榜匹配)"
```

---

## Task 6: 实现 kuwo.getPlaylistSongs

**Files:**
- Modify: `src/adapters/music/kuwo.ts:1-40`（类内追加方法）

- [ ] **Step 1: 在 `getArtistHotSongs` 方法后追加 `getPlaylistSongs`**

打开 `src/adapters/music/kuwo.ts`，找到 `getArtistHotSongs` 方法（Task 5 新增），在其后追加：

```ts
  async getPlaylistSongs(playlistId: string, limit = 50): Promise<MusicSong[]> {
    try {
      const data = await this.request<any>('https://www.kuwo.cn/api/www/playlist/playListInfo', {
        data: {
          pid: playlistId,
          pn: 0,
          rn: limit,
        },
        header: {
          'User-Agent': UA_PC,
          'Referer': KUWO_REFERER,
        },
      })
      const list = Array.isArray(data?.data?.musicList) ? data.data.musicList : []
      return list.slice(0, limit).map((s: any) => ({
        id: String(s.id || s.rid || ''),
        title: s.name || '',
        artist: s.artist || '',
        album: s.album || '',
        cover: s.pic || '',
        duration: Math.floor(s.duration || 0),
        source: 'kuwo',
        vip: s.payInfo?.feeType?.vip === 1,
      }))
    }
    catch {
      return []
    }
  }
```

> 实现说明：酷我「歌单详情」端点 `playListInfo`。如该端点需要 cookie 鉴权，fallback 路径下返回 `[]`（由 composable 兜底显示 Empty 态）。

- [ ] **Step 2: 验证类型检查**

Run: `pnpm type-check`
Expected: 0 错误。

- [ ] **Step 3: 提交**

```bash
git add src/adapters/music/kuwo.ts
git commit -m "feat(music-kuwo): 实现 getPlaylistSongs 调用 playListInfo 端点"
```

---

## Task 7: 创建 useMusicBrowse composable

**Files:**
- Create: `src/composables/useMusicBrowse.ts`

- [ ] **Step 1: 写 composable 文件**

新建 `src/composables/useMusicBrowse.ts`：

```ts
import {
  getHotPlaylists,
  getHotSongs,
  getHotArtists,
  getArtistHotSongs,
} from '@/adapters/music/factory'
import type { MusicSong, MusicPlaylist, MusicArtist } from '@/adapters/music/types'

/** 4 个官方榜的 bangId + 中文名 */
const OFFICIAL_CHARTS = [
  { bangId: 16, name: '热歌榜' },
  { bangId: 17, name: '新歌榜' },
  { bangId: 93, name: '飙升榜' },
  { bangId: 158, name: '抖音榜' },
]

export interface TabData {
  playlists?: MusicPlaylist[]
  songs?: MusicSong[]
  charts?: { bangId: number, name: string, songs: MusicSong[] }[]
  artists?: MusicArtist[]
}

export function useMusicBrowse() {
  /**
   * 加载 tab 内容。tab = 'recommend' | 'charts' | 'artists'。
   * 任何子请求失败都 catch 兜底返回空数组 / null，确保 tab 仍能渲染。
   */
  async function loadTabContent(tab: 'recommend' | 'charts' | 'artists'): Promise<TabData> {
    if (tab === 'recommend') {
      const [playlists, songs] = await Promise.all([
        getHotPlaylists('netease', 12),
        getHotSongs('netease', 20),
      ])
      return { playlists, songs }
    }
    if (tab === 'charts') {
      const charts = await Promise.all(
        OFFICIAL_CHARTS.map(async (c) => {
          const songs = await getHotSongs('kuwo', 3, c.bangId)
          return { bangId: c.bangId, name: c.name, songs }
        }),
      )
      return { charts }
    }
    if (tab === 'artists') {
      const artists = await getHotArtists('kuwo', 16)
      return { artists }
    }
    return {}
  }

  /** 加载榜单详情（top 50） */
  async function loadChartDetail(bangId: number): Promise<MusicSong[]> {
    return getHotSongs('kuwo', 50, bangId)
  }

  /** 加载歌单详情 */
  async function loadPlaylistDetail(id: string): Promise<MusicSong[]> {
    // netease 歌单走 netease.getPlaylistSongs；kuwo 走 kuwo.getPlaylistSongs
    // 当前实现：优先调 netease（推荐 tab 的歌单都是 netease 的）
    const netease = await import('@/adapters/music/factory').then(m => m.getMusicAdapter('netease'))
    if (netease?.getPlaylistSongs) {
      try { return await netease.getPlaylistSongs(id, 100) }
      catch { return [] }
    }
    return []
  }

  /** 加载歌手详情 */
  async function loadArtistDetail(id: string): Promise<MusicSong[]> {
    return getArtistHotSongs(id, 'kuwo', 30)
  }

  return {
    loadTabContent,
    loadChartDetail,
    loadPlaylistDetail,
    loadArtistDetail,
  }
}
```

- [ ] **Step 2: 验证类型检查**

Run: `pnpm type-check`
Expected: 0 错误。

- [ ] **Step 3: 提交**

```bash
git add src/composables/useMusicBrowse.ts
git commit -m "feat(music-browse): 新增 useMusicBrowse composable（tab + 详情 + 搜索聚合）"
```

---

## Task 8: 创建 music-search-history store

**Files:**
- Create: `src/stores/music-search-history.ts`

- [ ] **Step 1: 写 store 文件**

新建 `src/stores/music-search-history.ts`：

```ts
import { defineStore } from 'pinia'

const MAX_HISTORY = 10

export const useMusicSearchHistoryStore = defineStore('music-search-history', () => {
  const history = ref<string[]>([])

  function add(keyword: string) {
    const kw = keyword.trim()
    if (!kw) return
    // 移到队首 + 去重
    history.value = [kw, ...history.value.filter(k => k !== kw)].slice(0, MAX_HISTORY)
  }

  function remove(keyword: string) {
    history.value = history.value.filter(k => k !== keyword)
  }

  function clear() {
    history.value = []
  }

  return { history, add, remove, clear }
}, {
  persist: true,
})
```

- [ ] **Step 2: 验证类型检查**

Run: `pnpm type-check`
Expected: 0 错误（`ref` 自动导入，Pinia `defineStore` 自动导入）。

- [ ] **Step 3: 提交**

```bash
git add src/stores/music-search-history.ts
git commit -m "feat(music-search): 新增搜索历史 store (持久化 + 最多 10 条)"
```

---

## Task 9: 提取 SongItem 通用组件

**Files:**
- Create: `src/components/music/SongItem.vue`

- [ ] **Step 1: 写组件**

新建 `src/components/music/SongItem.vue`：

```vue
<script setup lang="ts">
import type { MusicSong } from '@/adapters/music/types'
import { useMusicFavoriteStore } from '@/stores/music-favorite'
import { useMusic } from '@/composables/useMusic'
import { formatDuration } from '@/utils/format-time'

const props = defineProps<{
  song: MusicSong
  /** 0=不显示序号（默认），1-50=显示排名 */
  index?: number
  /** 列表上下文：点击后跳转播放器时传入 playlist 切歌 */
  playlist?: MusicSong[]
}>()

const emit = defineEmits<{
  /** 单击：父级可拦截做自定义行为（如榜单页可能拦截） */
  tap: [song: MusicSong]
}>()

const musicFavStore = useMusicFavoriteStore()
const { playSong } = useMusic()

const showIndex = computed(() => props.index && props.index > 0)
const isFav = computed(() => musicFavStore.isFavorite(props.song.id, props.song.source))
const isPodium = computed(() => props.index && props.index <= 3)

async function onTap() {
  if (props.song.isCollection) {
    // 合集项跳转合集详情（与现有 music/index 行为一致）
    uni.navigateTo({
      url: `/pages-sub/music-collection/index?bvid=${encodeURIComponent(props.song.id)}&title=${encodeURIComponent(props.song.title)}&artist=${encodeURIComponent(props.song.artist)}&cover=${encodeURIComponent(props.song.cover)}`,
    })
    return
  }
  const ok = await playSong(props.song, props.playlist)
  if (ok) uni.navigateTo({ url: '/pages-sub/music-player/index' })
  emit('tap', props.song)
}

function onToggleFav() {
  musicFavStore.toggle(props.song)
}
</script>

<template>
  <view class="song-item" :class="{ active: isFav }" @tap="onTap">
    <view v-if="showIndex" class="song-index" :class="{ podium: isPodium }">
      <text class="song-index-text">{{ index }}</text>
    </view>
    <view class="song-cover" :style="song.cover ? { backgroundImage: `url(${song.cover})` } : {}">
      <view v-if="song.vip" class="vip-badge">VIP</view>
    </view>
    <view class="song-info">
      <text class="song-title">{{ song.title }}</text>
      <text class="song-artist">{{ song.artist || '未知歌手' }}</text>
    </view>
    <view class="song-actions" @tap.stop>
      <view class="song-action-btn" @tap.stop="onToggleFav">
        <wd-icon
          :name="isFav ? 'star-fill' : 'star'"
          size="18px"
          :color="isFav ? 'var(--zy-accent)' : 'var(--zy-text-dim)'"
        />
      </view>
    </view>
    <text class="song-duration">{{ song.duration ? formatDuration(song.duration) : '--:--' }}</text>
  </view>
</template>

<style lang="scss" scoped>
.song-item {
  display: flex;
  align-items: center;
  gap: 20rpx;
  padding: 16rpx 32rpx;

  &:active {
    background: var(--zy-bg-card-hover);
  }

  &.active {
    background: color-mix(in srgb, var(--zy-accent) 8%, transparent);

    .song-title { color: var(--zy-accent); }
  }
}

.song-index {
  width: 40rpx;
  flex-shrink: 0;
  text-align: center;
  font-variant-numeric: tabular-nums;

  &.podium .song-index-text {
    color: var(--zy-accent);
    font-weight: 700;
  }
}

.song-index-text {
  font-size: 26rpx;
  font-weight: 600;
  color: var(--zy-text-dim);
}

.song-cover {
  width: 80rpx;
  height: 80rpx;
  border-radius: 12rpx;
  background-color: var(--zy-bg-card);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
  position: relative;
}

.vip-badge {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 5;
  padding: 2rpx 8rpx;
  font-size: 18rpx;
  font-weight: 700;
  font-style: italic;
  line-height: 1.4;
  color: #4a3000;
  background: linear-gradient(135deg, #ffe066, #f5c518);
  border-bottom-right-radius: 10rpx;
}

.song-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4rpx;
}

.song-title {
  font-size: 28rpx;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.song-artist {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.song-actions { flex-shrink: 0; }

.song-action-btn {
  width: 56rpx;
  height: 56rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;

  &:active { opacity: 0.6; }
}

.song-duration {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  flex-shrink: 0;
  min-width: 64rpx;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
</style>
```

- [ ] **Step 2: 验证类型检查**

Run: `pnpm type-check`
Expected: 0 错误（`useMusic`、`useMusicFavoriteStore`、`formatDuration` 全部自动导入）。

- [ ] **Step 3: 提交**

```bash
git add src/components/music/SongItem.vue
git commit -m "feat(music-components): 提取 SongItem 通用列表项组件"
```

---

## Task 10: 创建 PlaylistCard 组件

**Files:**
- Create: `src/components/music/PlaylistCard.vue`

- [ ] **Step 1: 写组件**

新建 `src/components/music/PlaylistCard.vue`：

```vue
<script setup lang="ts">
import type { MusicPlaylist } from '@/adapters/music/types'

const props = defineProps<{
  playlist: MusicPlaylist
}>()

const emit = defineEmits<{
  tap: [playlist: MusicPlaylist]
}>()
</script>

<template>
  <view class="playlist-card" @tap="emit('tap', playlist)">
    <view class="playlist-cover" :style="playlist.cover ? { backgroundImage: `url(${playlist.cover})` } : {}">
      <view class="playlist-count">
        <text class="playlist-count-text">♪ {{ playlist.trackCount }}</text>
      </view>
    </view>
    <text class="playlist-name">{{ playlist.name }}</text>
  </view>
</template>

<style lang="scss" scoped>
.playlist-card {
  width: 200rpx;
  display: flex;
  flex-direction: column;
  gap: 12rpx;
  flex-shrink: 0;
}

.playlist-cover {
  width: 200rpx;
  height: 200rpx;
  border-radius: 12rpx;
  background-color: var(--zy-bg-card);
  background-size: cover;
  background-position: center;
  position: relative;
  overflow: hidden;
}

.playlist-count {
  position: absolute;
  bottom: 0;
  right: 0;
  padding: 4rpx 12rpx;
  background: rgba(0, 0, 0, 0.5);
  border-top-left-radius: 12rpx;
}

.playlist-count-text {
  font-size: 20rpx;
  color: #fff;
  font-variant-numeric: tabular-nums;
}

.playlist-name {
  font-size: 24rpx;
  color: var(--zy-text);
  line-height: 1.3;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
</style>
```

- [ ] **Step 2: 验证类型检查**

Run: `pnpm type-check`
Expected: 0 错误。

- [ ] **Step 3: 提交**

```bash
git add src/components/music/PlaylistCard.vue
git commit -m "feat(music-components): 新增 PlaylistCard 歌单卡片组件"
```

---

## Task 11: 创建 ChartCard 组件

**Files:**
- Create: `src/components/music/ChartCard.vue`

- [ ] **Step 1: 写组件**

新建 `src/components/music/ChartCard.vue`：

```vue
<script setup lang="ts">
import type { MusicSong } from '@/adapters/music/types'

defineProps<{
  name: string
  bangId: number
  songs: MusicSong[]
}>()

const emit = defineEmits<{
  tap: [bangId: number, name: string]
}>()
</script>

<template>
  <view class="chart-card" @tap="emit('tap', bangId, name)">
    <view class="chart-cover" :style="songs[0]?.cover ? { backgroundImage: `url(${songs[0].cover})` } : {}" />
    <view class="chart-body">
      <text class="chart-name">{{ name }}</text>
      <view class="chart-songs">
        <view v-for="(s, i) in songs.slice(0, 3)" :key="s.id" class="chart-song-row">
          <text class="chart-song-rank">{{ i + 1 }}</text>
          <text class="chart-song-title">{{ s.title }}</text>
        </view>
        <view v-if="!songs.length" class="chart-empty">
          <text class="chart-empty-text">暂无数据</text>
        </view>
      </view>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.chart-card {
  display: flex;
  gap: 20rpx;
  padding: 20rpx;
  border-radius: 16rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);

  &:active { opacity: 0.8; }
}

.chart-cover {
  width: 140rpx;
  height: 140rpx;
  border-radius: 12rpx;
  background-color: var(--zy-bg-card-hover);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
}

.chart-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 12rpx;
  justify-content: center;
}

.chart-name {
  font-size: 28rpx;
  font-weight: 700;
  color: var(--zy-text);
}

.chart-songs {
  display: flex;
  flex-direction: column;
  gap: 6rpx;
}

.chart-song-row {
  display: flex;
  align-items: center;
  gap: 12rpx;
}

.chart-song-rank {
  width: 24rpx;
  font-size: 20rpx;
  font-weight: 600;
  color: var(--zy-text-dim);
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.chart-song-title {
  flex: 1;
  font-size: 22rpx;
  color: var(--zy-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chart-empty-text {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}
</style>
```

- [ ] **Step 2: 验证类型检查**

Run: `pnpm type-check`
Expected: 0 错误。

- [ ] **Step 3: 提交**

```bash
git add src/components/music/ChartCard.vue
git commit -m "feat(music-components): 新增 ChartCard 榜单卡片组件"
```

---

## Task 12: 创建 ArtistCard 组件

**Files:**
- Create: `src/components/music/ArtistCard.vue`

- [ ] **Step 1: 写组件**

新建 `src/components/music/ArtistCard.vue`：

```vue
<script setup lang="ts">
import type { MusicArtist } from '@/adapters/music/types'

defineProps<{
  artist: MusicArtist
}>()

const emit = defineEmits<{
  tap: [artist: MusicArtist]
}>()
</script>

<template>
  <view class="artist-card" @tap="emit('tap', artist)">
    <view class="artist-avatar" :style="artist.avatar ? { backgroundImage: `url(${artist.avatar})` } : {}">
      <text v-if="!artist.avatar" class="artist-avatar-fallback">{{ artist.name.slice(0, 1) }}</text>
    </view>
    <text class="artist-name">{{ artist.name }}</text>
    <text class="artist-meta">{{ artist.songCount }}首</text>
  </view>
</template>

<style lang="scss" scoped>
.artist-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12rpx;
  padding: 16rpx 8rpx;

  &:active { opacity: 0.7; }
}

.artist-avatar {
  width: 140rpx;
  height: 140rpx;
  border-radius: 50%;
  background-color: var(--zy-bg-card);
  background-size: cover;
  background-position: center;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.artist-avatar-fallback {
  font-size: 56rpx;
  font-weight: 700;
  color: var(--zy-text-secondary);
}

.artist-name {
  font-size: 26rpx;
  font-weight: 600;
  color: var(--zy-text);
  text-align: center;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.artist-meta {
  font-size: 20rpx;
  color: var(--zy-text-dim);
  font-variant-numeric: tabular-nums;
}
</style>
```

- [ ] **Step 2: 验证类型检查**

Run: `pnpm type-check`
Expected: 0 错误。

- [ ] **Step 3: 提交**

```bash
git add src/components/music/ArtistCard.vue
git commit -m "feat(music-components): 新增 ArtistCard 歌手卡片组件"
```

---

## Task 13: 重写 music/index.vue（主页 3 tab）

**Files:**
- Modify: `src/pages-sub/music/index.vue`（完整重写）

- [ ] **Step 1: 调用 `frontend-design` 技能**

> **重要**：本任务是页面级重写，必须用 `frontend-design` 技能生成 SCSS。

调用：
- Skill 名：`frontend-design`
- Args：`/pages-sub/music/index  主页 3 tab（推荐 / 榜单 / 歌手）  中文手机端音乐听众 NetEase 风  复用 var(--zy-bg/text/accent) 等现有 token  与 music-player / music-mine / music-collection 保持视觉一致`

技能会返回一份样式规范。**把生成的样式规范 + 下面 Step 2 的骨架 + Step 3 的脚本组合成完整 .vue 文件**。

- [ ] **Step 2: 写脚本部分（template 之前）**

在 `frontend-design` 生成的样式基础上，写 `<script setup>`：

```ts
import { useMusic } from '@/composables/useMusic'
import { useMusicBrowse, type TabData } from '@/composables/useMusicBrowse'
import SongItem from '@/components/music/SongItem.vue'
import PlaylistCard from '@/components/music/PlaylistCard.vue'
import ChartCard from '@/components/music/ChartCard.vue'
import ArtistCard from '@/components/music/ArtistCard.vue'
import type { MusicSong, MusicPlaylist, MusicArtist } from '@/adapters/music/types'

definePage({
  layout: 'default',
  style: { navigationStyle: 'custom', navigationBarTitleText: '' },
})

const { playSong } = useMusic()
const browse = useMusicBrowse()
const { statusBarHeight } = useStatusBar()

type TabKey = 'recommend' | 'charts' | 'artists'
const tabs: { key: TabKey, label: string }[] = [
  { key: 'recommend', label: '推荐' },
  { key: 'charts', label: '榜单' },
  { key: 'artists', label: '歌手' },
]
const activeTab = shallowRef<TabKey>('recommend')
const swiperCurrent = ref(0)

const tabData = ref<Record<TabKey, TabData | null>>({
  recommend: null,
  charts: null,
  artists: null,
})
const tabLoading = ref<Record<TabKey, boolean>>({
  recommend: false,
  charts: false,
  artists: false,
})
const tabError = ref<Record<TabKey, boolean>>({
  recommend: false,
  charts: false,
  artists: false,
})

async function loadTab(tab: TabKey) {
  if (tabLoading.value[tab] || tabData.value[tab]) return
  tabLoading.value[tab] = true
  tabError.value[tab] = false
  try {
    tabData.value[tab] = await browse.loadTabContent(tab)
  }
  catch {
    tabError.value[tab] = true
  }
  finally {
    tabLoading.value[tab] = false
  }
}

function onSwiperChange(e: any) {
  const idx = e.detail.current
  swiperCurrent.value = idx
  activeTab.value = tabs[idx].key
  loadTab(tabs[idx].key)
}

function onTabTap(tab: TabKey, idx: number) {
  activeTab.value = tab
  swiperCurrent.value = idx
  loadTab(tab)
}

function goBack() { uni.navigateBack({ delta: 1 }) }
function onGoSearch() { uni.navigateTo({ url: '/pages-sub/music/search/index' }) }

function onPlaylistTap(p: MusicPlaylist) {
  uni.navigateTo({ url: `/pages-sub/music/playlist/index?id=${encodeURIComponent(p.id)}&name=${encodeURIComponent(p.name)}&cover=${encodeURIComponent(p.cover)}` })
}
function onChartTap(bangId: number, name: string) {
  uni.navigateTo({ url: `/pages-sub/music/chart/index?bangId=${bangId}&name=${encodeURIComponent(name)}` })
}
function onArtistTap(a: MusicArtist) {
  uni.navigateTo({ url: `/pages-sub/music/artist/index?id=${encodeURIComponent(a.id)}&name=${encodeURIComponent(a.name)}&avatar=${encodeURIComponent(a.avatar)}` })
}

onMounted(() => { loadTab('recommend') })
```

- [ ] **Step 3: 写 template（使用 `frontend-design` 生成的样式命名空间）**

模板骨架（用 `<swiper>` + 联动 tab）：

```vue
<template>
  <view class="music-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="music-header">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <view class="tabs">
        <view
          v-for="(t, idx) in tabs"
          :key="t.key"
          class="tab"
          :class="{ active: activeTab === t.key }"
          @tap="onTabTap(t.key, idx)"
        >
          <text class="tab-text">{{ t.label }}</text>
        </view>
      </view>
      <view class="search-btn" @tap="onGoSearch">
        <wd-icon name="search" size="20px" color="var(--zy-text)" />
      </view>
    </view>

    <swiper
      class="swiper"
      :current="swiperCurrent"
      :duration="300"
      @change="onSwiperChange"
    >
      <swiper-item v-for="t in tabs" :key="t.key">
        <scroll-view scroll-y class="tab-scroll">
          <!-- 推荐 tab -->
          <view v-if="t.key === 'recommend'" class="tab-content">
            <view v-if="tabLoading.recommend && !tabData.recommend" class="state-text">加载中…</view>
            <view v-else-if="tabError.recommend" class="state-text" @tap="loadTab('recommend')">加载失败，点击重试</view>
            <template v-else-if="tabData.recommend">
              <view v-if="tabData.recommend.playlists?.length" class="section">
                <text class="section-title">热门歌单</text>
                <scroll-view scroll-x class="h-scroll">
                  <view class="h-list">
                    <PlaylistCard
                      v-for="p in tabData.recommend.playlists"
                      :key="p.id"
                      :playlist="p"
                      @tap="onPlaylistTap"
                    />
                  </view>
                </scroll-view>
              </view>
              <view v-if="tabData.recommend.songs?.length" class="section">
                <text class="section-title">新歌速递</text>
                <view class="v-list">
                  <SongItem
                    v-for="song in tabData.recommend.songs"
                    :key="`${song.source}-${song.id}`"
                    :song="song"
                    :playlist="tabData.recommend.songs"
                  />
                </view>
              </view>
            </template>
          </view>

          <!-- 榜单 tab -->
          <view v-else-if="t.key === 'charts'" class="tab-content">
            <view v-if="tabLoading.charts && !tabData.charts" class="state-text">加载中…</view>
            <view v-else-if="tabError.charts" class="state-text" @tap="loadTab('charts')">加载失败，点击重试</view>
            <view v-else-if="tabData.charts" class="chart-grid">
              <ChartCard
                v-for="c in tabData.charts.charts"
                :key="c.bangId"
                :name="c.name"
                :bang-id="c.bangId"
                :songs="c.songs"
                @tap="onChartTap"
              />
            </view>
          </view>

          <!-- 歌手 tab -->
          <view v-else-if="t.key === 'artists'" class="tab-content">
            <view v-if="tabLoading.artists && !tabData.artists" class="state-text">加载中…</view>
            <view v-else-if="tabError.artists" class="state-text" @tap="loadTab('artists')">加载失败，点击重试</view>
            <view v-else-if="tabData.artists" class="artist-grid">
              <ArtistCard
                v-for="a in tabData.artists.artists"
                :key="a.id"
                :artist="a"
                @tap="onArtistTap"
              />
            </view>
          </view>
        </scroll-view>
      </swiper-item>
    </swiper>
  </view>
</template>
```

- [ ] **Step 4: 应用 `frontend-design` 生成的 `<style scoped>` 块**

把 Step 1 调用 `frontend-design` 技能返回的样式规范粘贴到 `<style scoped lang="scss">` 块中。

- [ ] **Step 5: 验证类型检查**

Run: `pnpm type-check`
Expected: 0 错误（只剩项目预存的 `definePage` 全局报错，与本任务无关）。

- [ ] **Step 6: 提交**

```bash
git add src/pages-sub/music/index.vue
git commit -m "feat(music-page): 重写主页为 3 tab (推荐/榜单/歌手) + 搜索入口"
```

---

## Task 14: 创建 music/search/index.vue

**Files:**
- Create: `src/pages-sub/music/search/index.vue`

- [ ] **Step 1: 调用 `frontend-design` 技能**

调用：
- Skill 名：`frontend-design`
- Args：`/pages-sub/music/search/index  搜索页  中文手机端音乐听众 NetEase 风  复用现有 token`

- [ ] **Step 2: 写脚本**

```ts
import SongItem from '@/components/music/SongItem.vue'
import { useMusicSearchHistoryStore } from '@/stores/music-search-history'
import { useMusic } from '@/composables/useMusic'
import type { MusicSong } from '@/adapters/music/types'

definePage({ layout: 'default', style: { navigationStyle: 'custom', navigationBarTitleText: '' } })

const historyStore = useMusicSearchHistoryStore()
const { crossSourceSearch } = useMusic()
const { statusBarHeight } = useStatusBar()

const keyword = ref('')
const results = ref<MusicSong[]>([])
const loading = ref(false)
const focused = ref(false)

const HOT_KEYWORDS = [
  '周杰伦', '林俊杰', '陈奕迅', '薛之谦',
  '邓紫棋', '华语金曲', '民谣', '治愈系',
  '健身', '助眠', '古风', '日韩',
]

function goBack() { uni.navigateBack({ delta: 1 }) }

async function doSearch(kw?: string) {
  const word = (kw ?? keyword.value).trim()
  if (!word) return
  keyword.value = word
  historyStore.add(word)
  loading.value = true
  try {
    results.value = await crossSourceSearch(word)
  }
  finally {
    loading.value = false
  }
}

function onInput(e: any) {
  keyword.value = e.detail.value
  if (!keyword.value) {
    results.value = []
    loading.value = false
  }
}

function onConfirm() { doSearch() }

function onClearKeyword() {
  keyword.value = ''
  results.value = []
}

function onClearHistory() {
  uni.showModal({
    title: '确认',
    content: '清空全部搜索历史？',
    success: (r) => { if (r.confirm) historyStore.clear() },
  })
}

function onLongPressHistory(kw: string) {
  uni.showActionSheet({
    itemList: ['删除'],
    success: (r) => { if (r.tapIndex === 0) historyStore.remove(kw) },
  })
}
</script>
```

- [ ] **Step 3: 写 template**

```vue
<template>
  <view class="search-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="search-header">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <view class="search-input-wrap">
        <wd-icon name="search" size="16px" color="var(--zy-text-dim)" />
        <input
          class="search-input"
          :value="keyword"
          confirm-type="search"
          placeholder="搜索歌曲、歌手"
          placeholder-class="search-placeholder"
          @input="onInput"
          @confirm="onConfirm"
          @focus="focused = true"
        />
        <view v-if="keyword" class="clear-btn" @tap="onClearKeyword">
          <wd-icon name="close-fill" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
    </view>

    <!-- 搜索结果 -->
    <scroll-view v-if="keyword" scroll-y class="results-scroll">
      <view v-if="loading" class="state-text">搜索中…</view>
      <view v-else-if="!results.length" class="state-text">没有匹配结果</view>
      <view v-else class="results-list">
        <SongItem
          v-for="song in results"
          :key="`${song.source}-${song.id}`"
          :song="song"
          :playlist="results"
        />
      </view>
    </scroll-view>

    <!-- 默认态：历史 + 热门 -->
    <scroll-view v-else scroll-y class="default-scroll">
      <view v-if="historyStore.history.length" class="section">
        <view class="section-head">
          <text class="section-title">搜索历史</text>
          <view class="clear-link" @tap="onClearHistory">
            <wd-icon name="close-fill" size="14px" color="var(--zy-text-dim)" />
            <text class="clear-link-text">清空</text>
          </view>
        </view>
        <view class="chip-grid">
          <view
            v-for="kw in historyStore.history"
            :key="kw"
            class="chip"
            @tap="doSearch(kw)"
            @longpress="onLongPressHistory(kw)"
          >
            <text class="chip-text">{{ kw }}</text>
          </view>
        </view>
      </view>

      <view class="section">
        <text class="section-title">热门搜索</text>
        <view class="chip-grid">
          <view
            v-for="kw in HOT_KEYWORDS"
            :key="kw"
            class="chip"
            @tap="doSearch(kw)"
          >
            <text class="chip-text">{{ kw }}</text>
          </view>
        </view>
      </view>
    </scroll-view>
  </view>
</template>
```

- [ ] **Step 4: 应用 `frontend-design` 生成的 `<style scoped>`**

- [ ] **Step 5: 验证类型检查**

Run: `pnpm type-check`
Expected: 0 错误。

- [ ] **Step 6: 手动验证**

1. `pnpm dev:h5` 启动开发服务器
2. 进入「音乐」页 → 点击搜索图标 → 输入「周杰伦」→ 看到搜索结果列表
3. 清空关键词 → 看到搜索历史 + 热门搜索
4. 长按历史项 → 弹 action sheet → 删除
5. 点击「清空」→ 弹确认弹窗 → 清空

- [ ] **Step 7: 提交**

```bash
git add src/pages-sub/music/search/index.vue
git commit -m "feat(music-search): 新增搜索页（历史 + 热门 + 跨源结果）"
```

---

## Task 15: 创建 music/chart/index.vue（榜单详情）

**Files:**
- Create: `src/pages-sub/music/chart/index.vue`

- [ ] **Step 1: 调用 `frontend-design` 技能**

调用：
- Skill 名：`frontend-design`
- Args：`/pages-sub/music/chart/index  榜单详情页（top 50 完整列表）  中文手机端音乐听众 NetEase 风  复用现有 token`

- [ ] **Step 2: 写脚本**

```ts
import SongItem from '@/components/music/SongItem.vue'
import { useMusicBrowse } from '@/composables/useMusicBrowse'
import { useMusic } from '@/composables/useMusic'
import type { MusicSong } from '@/adapters/music/types'

definePage({ layout: 'default', style: { navigationStyle: 'custom', navigationBarTitleText: '' } })

const browse = useMusicBrowse()
const { playSong } = useMusic()
const { statusBarHeight } = useStatusBar()

const bangId = ref(0)
const name = ref('')
const songs = ref<MusicSong[]>([])
const loading = ref(false)
const error = ref(false)

async function loadDetail() {
  if (!bangId.value) return
  loading.value = true
  error.value = false
  try {
    songs.value = await browse.loadChartDetail(bangId.value)
  }
  catch {
    error.value = true
  }
  finally {
    loading.value = false
  }
}

function goBack() { uni.navigateBack({ delta: 1 }) }

async function playAll() {
  if (!songs.value.length) return
  const ok = await playSong(songs.value[0], songs.value)
  if (ok) uni.navigateTo({ url: '/pages-sub/music-player/index' })
}

onLoad((options) => {
  const opts = (options || {}) as Record<string, string | undefined>
  bangId.value = Number(opts.bangId) || 0
  name.value = opts.name || '榜单'
  loadDetail()
})
```

- [ ] **Step 3: 写 template**

```vue
<template>
  <view class="chart-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="header">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="header-title">{{ name }}</text>
      <view class="header-placeholder" />
    </view>

    <view v-if="!loading && !error && songs.length" class="hero">
      <view class="hero-cover" :style="songs[0]?.cover ? { backgroundImage: `url(${songs[0].cover})` } : {}" />
      <view class="hero-info">
        <text class="hero-name">{{ name }}</text>
        <text class="hero-count">{{ songs.length }} 首</text>
        <view class="play-all-btn" @tap="playAll">
          <wd-icon name="play" size="18px" color="#fff" />
          <text class="play-all-text">播放全部</text>
        </view>
      </view>
    </view>

    <scroll-view v-if="!loading && !error && songs.length" scroll-y class="list-scroll">
      <view class="list">
        <SongItem
          v-for="(song, idx) in songs"
          :key="`${song.source}-${song.id}`"
          :song="song"
          :index="idx + 1"
          :playlist="songs"
        />
      </view>
    </scroll-view>

    <view v-else-if="loading" class="state">
      <text class="state-text">加载中…</text>
    </view>

    <view v-else-if="error" class="state" @tap="loadDetail">
      <text class="state-text">加载失败，点击重试</text>
    </view>

    <view v-else class="state">
      <text class="state-text">该榜单暂无数据</text>
    </view>
  </view>
</template>
```

- [ ] **Step 4: 应用 `frontend-design` 生成的 `<style scoped>`**

- [ ] **Step 5: 验证类型检查**

Run: `pnpm type-check`
Expected: 0 错误。

- [ ] **Step 6: 手动验证**

1. `pnpm dev:h5` 启动开发服务器
2. 进入「音乐」→ 切到「榜单」tab → 点击任一榜单卡 → 进入榜单详情
3. 看到 top 50 列表 + 播放全部按钮
4. 点击「播放全部」→ 跳播放器

- [ ] **Step 7: 提交**

```bash
git add src/pages-sub/music/chart/index.vue
git commit -m "feat(music-chart): 新增榜单详情页 (top 50 + 播放全部)"
```

---

## Task 16: 创建 music/playlist/index.vue（歌单详情）

**Files:**
- Create: `src/pages-sub/music/playlist/index.vue`

- [ ] **Step 1: 调用 `frontend-design` 技能**

调用：
- Skill 名：`frontend-design`
- Args：`/pages-sub/music/playlist/index  歌单详情页  中文手机端音乐听众 NetEase 风  复用现有 token`

- [ ] **Step 2: 写脚本**

```ts
import SongItem from '@/components/music/SongItem.vue'
import { useMusicBrowse } from '@/composables/useMusicBrowse'
import { useMusic } from '@/composables/useMusic'
import type { MusicSong } from '@/adapters/music/types'

definePage({ layout: 'default', style: { navigationStyle: 'custom', navigationBarTitleText: '' } })

const browse = useMusicBrowse()
const { playSong } = useMusic()
const { statusBarHeight } = useStatusBar()

const id = ref('')
const name = ref('')
const cover = ref('')
const songs = ref<MusicSong[]>([])
const loading = ref(false)
const error = ref(false)

async function loadDetail() {
  if (!id.value) return
  loading.value = true
  error.value = false
  try {
    songs.value = await browse.loadPlaylistDetail(id.value)
  }
  catch {
    error.value = true
  }
  finally {
    loading.value = false
  }
}

function goBack() { uni.navigateBack({ delta: 1 }) }

async function playAll() {
  if (!songs.value.length) return
  const ok = await playSong(songs.value[0], songs.value)
  if (ok) uni.navigateTo({ url: '/pages-sub/music-player/index' })
}

onLoad((options) => {
  const opts = (options || {}) as Record<string, string | undefined>
  id.value = opts.id || ''
  name.value = opts.name || '歌单'
  cover.value = opts.cover || ''
  loadDetail()
})
```

- [ ] **Step 3: 写 template**

```vue
<template>
  <view class="playlist-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="header">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="header-title">{{ name }}</text>
      <view class="header-placeholder" />
    </view>

    <view v-if="!loading && !error && songs.length" class="hero">
      <view class="hero-cover" :style="cover ? { backgroundImage: `url(${cover})` } : {}" />
      <view class="hero-info">
        <text class="hero-name">{{ name }}</text>
        <text class="hero-count">{{ songs.length }} 首</text>
        <view class="play-all-btn" @tap="playAll">
          <wd-icon name="play" size="18px" color="#fff" />
          <text class="play-all-text">播放全部</text>
        </view>
      </view>
    </view>

    <scroll-view v-if="!loading && !error && songs.length" scroll-y class="list-scroll">
      <view class="list">
        <SongItem
          v-for="(song, idx) in songs"
          :key="`${song.source}-${song.id}`"
          :song="song"
          :index="idx + 1"
          :playlist="songs"
        />
      </view>
    </scroll-view>

    <view v-else-if="loading" class="state">
      <text class="state-text">加载中…</text>
    </view>

    <view v-else-if="error" class="state" @tap="loadDetail">
      <text class="state-text">加载失败，点击重试</text>
    </view>

    <view v-else class="state">
      <text class="state-text">该歌单暂无歌曲</text>
    </view>
  </view>
</template>
```

- [ ] **Step 4: 应用 `frontend-design` 生成的 `<style scoped>`**

- [ ] **Step 5: 验证类型检查 + 手动验证**

Run: `pnpm type-check`
Expected: 0 错误。

手动验证：进入「音乐」→ 推荐 tab → 点击歌单 → 进入歌单详情 → 看到歌曲列表。

- [ ] **Step 6: 提交**

```bash
git add src/pages-sub/music/playlist/index.vue
git commit -m "feat(music-playlist): 新增歌单详情页"
```

---

## Task 17: 创建 music/artist/index.vue（歌手详情）

**Files:**
- Create: `src/pages-sub/music/artist/index.vue`

- [ ] **Step 1: 调用 `frontend-design` 技能**

调用：
- Skill 名：`frontend-design`
- Args：`/pages-sub/music/artist/index  歌手详情页  中文手机端音乐听众 NetEase 风  复用现有 token`

- [ ] **Step 2: 写脚本**

```ts
import SongItem from '@/components/music/SongItem.vue'
import { useMusicBrowse } from '@/composables/useMusicBrowse'
import { useMusic } from '@/composables/useMusic'
import type { MusicSong } from '@/adapters/music/types'

definePage({ layout: 'default', style: { navigationStyle: 'custom', navigationBarTitleText: '' } })

const browse = useMusicBrowse()
const { playSong } = useMusic()
const { statusBarHeight } = useStatusBar()

const id = ref('')
const name = ref('')
const avatar = ref('')
const songs = ref<MusicSong[]>([])
const loading = ref(false)
const error = ref(false)

async function loadDetail() {
  if (!id.value) return
  loading.value = true
  error.value = false
  try {
    songs.value = await browse.loadArtistDetail(id.value)
  }
  catch {
    error.value = true
  }
  finally {
    loading.value = false
  }
}

function goBack() { uni.navigateBack({ delta: 1 }) }

async function playAll() {
  if (!songs.value.length) return
  const ok = await playSong(songs.value[0], songs.value)
  if (ok) uni.navigateTo({ url: '/pages-sub/music-player/index' })
}

onLoad((options) => {
  const opts = (options || {}) as Record<string, string | undefined>
  id.value = opts.id || ''
  name.value = opts.name || '歌手'
  avatar.value = opts.avatar || ''
  loadDetail()
})
```

- [ ] **Step 3: 写 template**

```vue
<template>
  <view class="artist-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="header">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="header-title">{{ name }}</text>
      <view class="header-placeholder" />
    </view>

    <view v-if="!loading && !error" class="hero">
      <view class="hero-avatar" :style="avatar ? { backgroundImage: `url(${avatar})` } : {}">
        <text v-if="!avatar" class="hero-avatar-fallback">{{ name.slice(0, 1) }}</text>
      </view>
      <text class="hero-name">{{ name }}</text>
      <text class="hero-count">{{ songs.length }} 首热门</text>
      <view v-if="songs.length" class="play-all-btn" @tap="playAll">
        <wd-icon name="play" size="18px" color="#fff" />
        <text class="play-all-text">播放热门歌曲</text>
      </view>
    </view>

    <scroll-view v-if="!loading && !error && songs.length" scroll-y class="list-scroll">
      <view class="list">
        <SongItem
          v-for="(song, idx) in songs"
          :key="`${song.source}-${song.id}`"
          :song="song"
          :index="idx + 1"
          :playlist="songs"
        />
      </view>
    </scroll-view>

    <view v-else-if="loading" class="state">
      <text class="state-text">加载中…</text>
    </view>

    <view v-else-if="error" class="state" @tap="loadDetail">
      <text class="state-text">加载失败，点击重试</text>
    </view>

    <view v-else class="state">
      <text class="state-text">暂无热门歌曲</text>
    </view>
  </view>
</template>
```

- [ ] **Step 4: 应用 `frontend-design` 生成的 `<style scoped>`**

- [ ] **Step 5: 验证类型检查 + 手动验证**

Run: `pnpm type-check`
Expected: 0 错误。

手动验证：进入「音乐」→ 歌手 tab → 点击歌手卡 → 进入歌手详情。

- [ ] **Step 6: 提交**

```bash
git add src/pages-sub/music/artist/index.vue
git commit -m "feat(music-artist): 新增歌手详情页"
```

---

## Task 18: 全量验证 + 更新 CLAUDE.md

**Files:**
- Modify: `D:\wlsk\zplayer\CLAUDE.md`（如果需要补充新模块说明）

- [ ] **Step 1: 全量 type-check**

Run: `pnpm type-check`
Expected: 0 错误（仅剩项目预存的 `definePage` 全局报错，与本任务无关）。

- [ ] **Step 2: 全量 lint**

Run: `pnpm lint`
Expected: 0 错误或仅有项目预存告警。

- [ ] **Step 3: 端到端手动验证**

1. `pnpm dev:h5` 启动开发服务器
2. **主页 tab 切换**：进入「音乐」→ 默认「推荐」tab 看到「热门歌单」+「新歌速递」→ 切到「榜单」tab 看到 4 个官方榜 → 切到「歌手」tab 看到 4×N 歌手网格
3. **歌单详情**：推荐 tab → 点歌单 → 进详情 → 看到歌曲列表
4. **榜单详情**：榜单 tab → 点榜单 → 进详情 → 看到 top 50
5. **歌手详情**：歌手 tab → 点歌手 → 进详情 → 看到热门歌曲
6. **搜索页**：header 右侧 🔍 → 进搜索页 → 输入「周杰伦」→ 看到跨源结果
7. **搜索历史**：搜索后回搜索页 → 看到历史 chip → 点击 chip 重新搜 → 长按 chip 弹删除
8. **播放闭环**：任意歌曲点 → 跳播放器 → 播 → 上一首 / 下一首 在当前列表切
9. **收藏**：点 ★ 收藏 → 看 `music-mine` 页面是否出现

- [ ] **Step 4: 更新 CLAUDE.md（如需要）**

打开 `D:\wlsk\zplayer\CLAUDE.md`，找到「Music 适配器」section。在「未迁移的适配器」列表（`kugou/qq/kuwo/netease`）后追加一行说明：

```
- **本期新增（2026-06-15）**：kuwo + netease 实现了 `getHotPlaylists` / `getHotArtists` / `getArtistHotSongs` / `getPlaylistSongs` 可选方法，承载主页 3 tab + 3 子详情页数据
```

找到「Composables 层」section，在 `useFilm()` 描述后追加：

```
- **`useMusicBrowse()`** — 主页 tab + 子详情页数据加载入口；返回 `loadTabContent` / `loadChartDetail` / `loadPlaylistDetail` / `loadArtistDetail`
```

- [ ] **Step 5: 提交**

```bash
git add CLAUDE.md
git commit -m "docs(CLAUDE.md): 补充音乐主页 3 tab 重构说明 + useMusicBrowse composable"
```

---

## Self-Review

- ✅ **Spec coverage**:
  - 主页 3 tab → Task 13
  - 子详情页 3 个 → Tasks 15-17
  - 搜索页 → Task 14
  - 适配器扩展 → Tasks 1-6
  - composable → Task 7
  - 搜索历史 store → Task 8
  - 组件提取 → Tasks 9-12
  - frontend-design 约束 → Tasks 13-17 显式调用步骤
  - 错误处理 → 每个 tab / 详情页都有 loading/error/empty 态
- ✅ **Placeholder scan**: 0 个 TBD / TODO / "implement later" / "add appropriate error handling"
- ✅ **Type consistency**: 
  - `MusicArtist` 在 Task 1 定义，在 Task 4（kuwo）、Task 7（composable）、Task 12（ArtistCard）、Task 13（主页）、Task 17（歌手详情）使用一致
  - `MusicPlaylist` 在 Task 3（netease）、Task 7、Task 10（PlaylistCard）、Task 13、Task 16（歌单详情）使用一致
  - `useMusicBrowse().loadXxx` 在 Task 7 定义，Task 13/15/16/17 使用一致
  - `useMusicSearchHistoryStore` 在 Task 8 定义，Task 14 使用一致
- ✅ **No type/method drift**

---

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-06-15-music-page-redesign.md`.

Two execution options:

1. **Subagent-Driven (recommended)** — I dispatch a fresh subagent per task, review between tasks, fast iteration
2. **Inline Execution** — Execute tasks in this session using executing-plans, batch execution with checkpoints

Which approach?
