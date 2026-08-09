# 音乐「歌单」功能（桌面端 MVP）— 设计文档

日期：2026-08-09
范围：`packages/shared/src/music`（两端共享 store + 同步）+ `apps/desktop` 音乐 UI（Phase 1 MVP）
状态：待评审

---

## 1. 背景与目标

桌面端音乐模块目前缺的是**用户自建/管理歌单**（不是远程歌单浏览）：

- 已有：远程歌单**浏览**（`Music.vue` 推荐歌单 tab + `PlaylistDetail.vue` 拉远程歌单详情）、「我喜欢 / 最近」（`MusicMine.vue` 两个 tab）。
- 缺失：**没有任何让用户自建歌单、往歌单里加歌、管理歌单的能力**。
- 历史决策（`docs/superpowers/specs/2026-06-11-music-mine-design.md`）明确搁置过「不做歌单概念，仅有我喜欢作为单一收藏列表」；本次正式补上。

目标（Phase 1 MVP，桌面端）：

1. 用户可**新建 / 重命名 / 删除 / 清空**歌单。
2. 从**任意歌曲列表**（音乐库、搜索、远程歌单详情、歌手/专辑/榜单、收藏/历史）把单曲**加入歌单**；支持「新建歌单并加入」。
3. 歌单详情页：播放全部 / 单曲播放 / 移除单曲 / 清空 / 删除 / **从「我喜欢」一键导入**。
4. 歌单数据**纳入 WebDAV 跨端同步**（与 music-favorite 同级），store 放 `packages/shared/src/music/stores/`，mobile 后续直接复用。

**非目标**：云平台歌单（网易云/QQ 等账号体系）、社交分享、智能推荐、远程歌单「一键收藏整个歌单」（列 Phase 2）、移动端页面（列 Phase 2）。

## 2. 现状调研结论

### 2.1 已有能力（无需改动）

| 能力 | 位置 | 说明 |
|---|---|---|
| 远程歌单浏览 | `Music.vue`（推荐歌单 tab） | `getHotPlaylists()` → 卡片网格 → `/music/playlist?source=&id=` |
| 远程歌单详情 | `PlaylistDetail.vue` | `adapter.getPlaylistSongs(id, 100)`，query 参数 |
| 我喜欢 / 最近 | `MusicMine.vue` | `useMusicFavoriteStore` / `useMusicHistoryStore`，两个 tab |
| 播放队列 | `useMusicPlayer().playSong(song, list?)` | 每次传入完整数组作 playlist；`useMusicStore.playlist` 只是运行时队列，**不持久化** |

### 2.2 数据契约现状

- `MusicPlaylist`（`packages/shared/src/music/adapters/types.ts`）是**远程歌单**类型 `{ id, name, cover, trackCount, source }`，与用户歌单无关 → 用户歌单类型需新命名（避免冲突）。
- `MusicSong` 含 `{ id, title, artist, album, cover, duration, source, vip? }`；favorite/history 都存**完整歌曲快照**，按 `(id, source)` 唯一。用户歌单沿用同一约定：存快照、按 `(id, source)` 去重，允许多源混存。

### 2.3 Store 与同步模式（照抄 music-favorite）

- 收藏/历史均为 setup store + `persist: true`，`pinia-plugin-persistedstate` 按 key 分桶。
- WebDAV 同步在 `packages/shared/src/sync/useSync.ts`，接入一个集合 store 需改 5 处（见 §5）：
  `SyncStores` 类型（`types.ts`）、`ITEM_KEYS`、`ITEM_TS`、`collectCollectionItems()`、`exportStores()`、`mergeRemoteStores()` + `applyRemoteReplace()` + `applyRemoteTombstones()`（force pull/清理路径）。
- 桌面端每次变更后调 `scheduleDataSync()`（`apps/desktop/src/utils/webdav.ts`，防抖 3s 双向同步）。

### 2.4 UI 集成点

- 路由：`apps/desktop/src/router/index.js`；音乐详情页全部用 **query 参数**（`/music/playlist?source=&id=`、`/music/artist?source=&id=`），新页面沿用 query 风格。
- 侧边栏：`Sidebar.vue` 音乐组已有「我的音乐」；歌单入口放 MusicMine 内，**不新增侧边栏项**。
- `App.vue` KeepAlive include 已有 `MusicMine`（详情页惯例不 keepAlive）。
- 歌曲列表组件：`MusicSongList.vue` / `SongItem.vue`，操作列目前只有播放 + 收藏；歌单功能需扩展操作列（「加入歌单」下拉）。
- 桌面组件用 Naive UI；toast 走 `@/uni-shim/ui` 的 `showToast`。

## 3. 架构与数据流

```
用户歌单 store（packages/shared/src/music/stores/music-playlist.ts，persist + WebDAV sync）
   ↑ 任意列表页「加入歌单」/ 歌单详情页管理操作
   ↓ playSong(song, playlist.songs)   ← 复用 useMusicPlayer（不新增播放器逻辑）
桌面 UI：MusicMine「歌单」tab → /music/my-playlist?id=xxx 详情页
```

- **不新增 adapter / 网络请求**：歌单全部本地存储，歌曲用已有快照。
- **不改播放器**：歌单播放 = 把 `playlist.songs` 传给现有 `player.playSong(song, list)`，自动获得顺序/单曲/随机与跨源兜底。
- **跨端**：store 在 shared，mobile 后续接页面即可复用同一份数据 + 同一套同步。

## 4. 数据契约

### 4.1 新 store：`packages/shared/src/music/stores/music-playlist.ts`

```ts
import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { MusicSong } from '@zplayer/shared/music'

/** 用户自建歌单（与远程 MusicPlaylist 类型区分）。歌曲存完整快照，按 (id, source) 唯一，允许多源混存。 */
export interface MusicPlaylistItem {
  id: string
  name: string
  /** 预留：手动封面；MVP 不设置，UI 用首曲 cover 派生展示 */
  cover?: string
  songs: MusicSong[]
  createdAt: number
  updatedAt: number
}

export const MAX_PLAYLISTS = 50
export const MAX_SONGS_PER_PLAYLIST = 200

export const useMusicPlaylistStore = defineStore('music-playlist', () => {
  const playlists = ref<MusicPlaylistItem[]>([])

  function getPlaylist(id: string): MusicPlaylistItem | undefined
  function hasSong(id: string, songId: string, source: string): boolean
  /** 新建歌单；返回新 id。达到 MAX_PLAYLISTS 时返回 null */
  function create(name: string, songs: MusicSong[] = []): string | null
  function remove(id: string): void
  function rename(id: string, name: string): void
  function clear(id: string): void
  /** 单曲加入；返回 'ok' | 'exists' | 'full'（full = 达到 MAX_SONGS_PER_PLAYLIST） */
  function addSong(id: string, song: MusicSong): 'ok' | 'exists' | 'full'
  /** 批量加入（「从收藏导入」用）；返回实际新增数量 */
  function addSongs(id: string, songs: MusicSong[]): number
  function removeSong(id: string, songId: string, source: string): void

  return { playlists, getPlaylist, hasSong, create, remove, rename, clear, addSong, addSongs, removeSong }
}, { persist: true })
```

关键约定：

- **id 生成**：`crypto.randomUUID()`，不可用时降级 `Date.now().toString(36) + Math.random().toString(36).slice(2, 8)`。
- **去重键**：`${song.id}:${song.source}`（与 favorite/history 一致）。
- **快照字段**：与 `MusicFavoriteItem` 相同字段集合（id/title/artist/album/cover/duration/source/vip），`addSong` 内部用 `MusicSong` 展开成快照，避免把播放器运行时字段（streamUrl 等）带进持久层。
- **排序**：`songs` 数组顺序即用户可见顺序，新歌 push 到末尾；MVP 不做拖拽排序（Phase 2）。
- **上限**：50 个歌单 / 每单 200 首；`addSong` 返回 `'full'` 让 UI 精确 toast。
- **封面**：不持久化，`coverOf(playlist) = songs[0]?.cover ?? ''` 由 UI computed 派生；`cover?` 字段仅预留。

### 4.2 barrel 导出

`packages/shared/src/music/index.ts` 追加：

```ts
export * from './stores/music-playlist'
```

## 5. WebDAV 同步接入（照 music-favorite 5 处 + force 路径 2 处）

### 5.1 `packages/shared/src/sync/types.ts`

```ts
'music-playlist'?: { playlists: any[] }
```

### 5.2 `packages/shared/src/sync/useSync.ts`

| 位置 | 改动 |
|---|---|
| import | `useMusicPlaylistStore` |
| `ITEM_KEYS` | `'music-playlist': p => p.id` |
| `ITEM_TS` | `'music-playlist': p => p.updatedAt || p.createdAt || 0` |
| `collectCollectionItems()` | `for (const p of musicPlaylist.playlists) put('music-playlist', p.id, p.updatedAt || p.createdAt || 0)` |
| `exportStores()` | `'music-playlist': { playlists: musicPlaylist.playlists }` |
| `mergeRemoteStores()` | 见下 |
| `applyRemoteReplace()`（forcePull） | `useMusicPlaylistStore().playlists = [...(remote.stores['music-playlist']?.playlists || [])]` |
| `applyRemoteTombstones()` | `useMusicPlaylistStore().playlists = filterCollectionTombstones(..., t('music-playlist'), ITEM_KEYS['music-playlist'], ITEM_TS['music-playlist'])` |

### 5.3 合并策略：歌单级 LWW + 歌曲并集

```ts
/** 歌曲并集：base 顺序优先，mergee 只补充缺失；按 (id, source) 去重 */
function mergePlaylistSongs(base: MusicSong[], mergee: MusicSong[]): MusicSong[] {
  const seen = new Set<string>()
  const out: MusicSong[] = []
  for (const s of [...(base || []), ...(mergee || [])]) {
    const k = `${s.id}:${s.source}`
    if (!seen.has(k)) { seen.add(k); out.push(s) }
  }
  return out.slice(0, MAX_SONGS_PER_PLAYLIST)
}

if (remote['music-playlist']) {
  const pl = useMusicPlaylistStore()
  const before = pl.playlists.length
  pl.playlists = mergeCollection(pl.playlists, remote['music-playlist'].playlists, {
    key: ITEM_KEYS['music-playlist'],
    timestamp: ITEM_TS['music-playlist'],
    mergeMaps: (base, mergee) => ({
      ...base,                                  // 时间戳较新者的标量字段（name）胜出
      songs: mergePlaylistSongs(base.songs, mergee.songs),
      updatedAt: Math.max(base.updatedAt || 0, mergee.updatedAt || 0),
    }),
  })
  const tombstones = mergeTombstones(syncStore.tombstones['music-playlist'], remoteDeleted?.['music-playlist'])
  pl.playlists = filterCollectionTombstones(pl.playlists, tombstones, ITEM_KEYS['music-playlist'], ITEM_TS['music-playlist'])
  syncStore.tombstones['music-playlist'] = tombstones
  stats.added += Math.max(0, pl.playlists.length - before)
}
```

**取舍说明**：

- **歌单本身**：删除走墓碑（key = playlist id），跨端可传播删除。
- **歌单内歌曲**：并集合并（非破坏性）。好处：两端并发加歌不丢；代价：一端移除单曲、另一端旧快照仍含该曲时，移除可能被「复活」。这是 LWW 并集的已知边界，**MVP 接受**（歌单主要操作是加歌，丢歌比复活更糟）；后续如需精确同步，再升级为歌曲级 key + 嵌套墓碑（Phase 2+，复杂度高，暂不做）。
- **重命名**：两端并发改名时取 `updatedAt` 较新者（整项替换标量字段）。

## 6. 文件结构

```
packages/shared/src/music/
  stores/music-playlist.ts         新 store（含类型 + 上限常量）
  index.ts                         barrel 追加导出
  __tests__/music-playlist.test.ts store 单测
packages/shared/src/sync/
  types.ts                         SyncStores 加 'music-playlist'
  useSync.ts                       5 + 2 处接入（§5）
apps/desktop/src/
  views/music/MusicMine.vue        加第三个「歌单」tab（卡片网格）
  views/music/MusicMyPlaylist.vue  新：用户歌单详情页
  components/music/SongItem.vue    操作列加「加入歌单」下拉（+可选移除按钮）
  components/music/MusicSongList.vue 透传新增 props/事件
  router/index.js                  新路由 /music/my-playlist
```

不新增依赖；不新增 adapter；不改 `useMusicPlayer` / `useMusicStore`。

## 7. Desktop UI 设计

### 7.1 路由

```ts
{ path: '/music/my-playlist', name: 'MusicMyPlaylist', component: MusicMyPlaylistView, meta: { title: '我的歌单' } },
```

- 用 query `?id=`（与 `/music/playlist`、`/music/artist` 等所有音乐详情页一致），避免与远程歌单路由 `/music/playlist` 冲突。
- 详情页不 keepAlive（对齐 PlaylistDetail）；`MusicMine` 已在 KeepAlive include。

### 7.2 MusicMine「歌单」tab

- `mineTabs` 追加 `{ key: 'playlists', label: '歌单', count: playlists.length }`；header 统计 chips 加「歌单」数量。
- tab 内容：
  - 顶部工具栏：`+ 新建歌单`（NInput 弹层/NModal 输名字，回车/确定创建）。
  - 卡片网格（复用 Music.vue 的 `.music-card` 样式，提取为本地模板或共享组件）：
    - 封面 = `songs[0]?.cover ?? 占位图标`；名称；`N 首`。
    - hover 操作：**播放全部**（`player.playSong(songs[0], songs)`）、**重命名**、**删除**（n-popconfirm）。
    - 点击卡片 → `/music/my-playlist?id=xxx`。
  - 空态：`暂无歌单` + 引导新建。
- 每次变更后 `scheduleDataSync()`。

### 7.3 用户歌单详情页 `MusicMyPlaylist.vue`

- 复用 `MusicDetailHeader`（title = 歌单名，count = 歌曲数，back / play-all）。
- 工具栏（pane-toolbar 风格）：**重命名**、**从收藏导入**（仅当 `favoriteStore.favorites.length`，`addSongs` 去重后 toast `新增 N 首`）、**清空**（popconfirm）、**删除歌单**（popconfirm，删除后 `router.back()`）。
- `MusicSongList`：
  - `:songs="playlist.songs"`，`@play` = `player.playSong(song, playlist.songs)`；
  - 开启「移除」：每行垃圾桶按钮 → `removeSong` + `scheduleDataSync()`；
  - 已存在歌单内时「加入歌单」下拉对该单不重复展示（或置灰）。

### 7.4 SongItem / MusicSongList 扩展（加入歌单入口）

- `SongItem` 新增可选 prop `showPlaylistAction?: boolean`（默认 `true`）与 `removeable?: boolean`（默认 `false`）、新增 emit `removeFromPlaylist: [song]`。
- 「加入歌单」交互：操作列收藏按钮旁新增 `AddCircleOutline` 按钮 → `n-dropdown` 列出：
  - 所有现有歌单（`名称 · N 首`）；
  - 底部固定项「＋ 新建歌单并加入」；
  - 选择已有歌单 → `addSong`：`'exists'` toast「已在歌单中」；`'full'` toast「歌单已满」；成功 toast「已加入歌单」；
  - 新建项 → 输名字 → `create(name)` → `addSong`（若 create 返回 null → toast「歌单数量已达上限」）。
  - 完成后 `scheduleDataSync()`。
- 实现方式：`SongItem` 直接 import `useMusicPlaylistStore` + `scheduleDataSync`（与 `MusicSongList` 已 import favorite store 的现状一致，避免每个父组件重复接线）。
- `MusicSongList` 透传：新增 props `showPlaylistActions?` / `removeable?` 与事件 `removeFromPlaylist`。

### 7.5 全屏播放器 `MusicPlayer.vue`（Phase 2）

- 收藏按钮旁加「加入歌单」下拉（复用 §7.4 的 dropdown 逻辑，抽成小组件 `AddToPlaylistButton.vue`）。
- MVP 不做，避免本次改动面过大；§7.4 已覆盖绝大多数加歌场景。

## 8. 交互流程汇总

| 操作 | 入口 | 行为 |
|---|---|---|
| 新建歌单 | MusicMine「+ 新建歌单」/ SongItem 下拉「新建并加入」 | 输入名称 → create；上限 toast |
| 重命名 | 卡片 hover / 详情页工具栏 | rename；空名回退原名 |
| 删除歌单 | 卡片 hover / 详情页工具栏 | popconfirm → remove + 墓碑 + sync |
| 清空歌单 | 详情页工具栏 | popconfirm → clear（保留歌单） |
| 加歌 | 任意歌曲列表操作列 | addSong 去重；exists/full toast |
| 移除单曲 | 歌单详情页每行垃圾桶 | removeSong + sync |
| 从收藏导入 | 歌单详情页工具栏 | addSongs(favorites) 去重，toast 新增数 |
| 播放全部 | 歌单卡片 hover / 详情页 header | playSong(songs[0], songs) |
| 播放单曲 | 详情页列表 | playSong(song, songs) |

## 9. 测试

- `packages/shared/src/music/__tests__/music-playlist.test.ts`（仿 store 测试，`setActivePinia(createPinia())`）：
  - create/rename/remove/clear；
  - addSong 去重（同 `(id, source)`）、`exists` / `full` 上限、快照字段裁剪；
  - addSongs 批量去重与返回计数；
  - MAX_PLAYLISTS 上限返回 null。
- sync 合并单测（建议 `packages/shared/src/sync/__tests__/music-playlist-sync.test.ts`）：
  - 同 key 歌单：较新 updatedAt 的 name 胜出 + 歌曲并集去重；
  - 删除墓碑：远端删除后本地不复活；重新添加（updatedAt > 墓碑）恢复。
- 验证命令（根目录）：`pnpm type-check`、`pnpm test`、`pnpm lint`、`pnpm dev:desktop` 冒烟。

## 10. 阶段划分

**Phase 1（本次，桌面端 MVP）**：shared store + 同步接入 + MusicMine 歌单 tab + 用户歌单详情页 + SongItem 加入歌单 + 收藏导入 + 单测。

**Phase 2（后续）**：

- 全屏播放器「加入歌单」按钮（抽 `AddToPlaylistButton.vue`）；
- 歌单内拖拽排序 / 多选批量加歌；
- 远程歌单详情页「收藏整个歌单」（把 `adapter.getPlaylistSongs` 结果倒入用户歌单）；
- 移动端页面（store 与同步已在 shared，直接复用）；
- 自定义封面、歌单导出/导入 JSON；
- 歌曲级删除的精确同步（嵌套墓碑，仅当用户明确需要）。

**不做**：云平台账号歌单、社交分享、推荐算法。

## 11. 风险与权衡

| 风险 | 缓解 |
|---|---|
| localStorage / WebDAV 快照体积：50 单 × 200 首完整快照最坏可达数 MB | 上限硬约束；快照字段与 favorite 一致（无冗余字段）；如仍担心，后续可压缩/精简字段 |
| 跨端单曲移除可能被旧快照「复活」（并集合并） | MVP 接受并记录在案；歌单级删除不受影响（墓碑） |
| 与远程 `MusicPlaylist` 类型同名冲突 | 用户歌单类型命名 `MusicPlaylistItem`，路由/组件命名均带 `My` 前缀区分 |
| 多源混存导致播放失败率上升 | 播放走现有 `tryCrossSource` 跨源兜底，无需新逻辑；VIP 标记保留，列表照常显示 |
| B 站合集项（`isCollection`）存进歌单后不可直接播放 | 沿用现有 `playSong` 的 toast 拦截；不做特殊处理 |
| 重命名/删除误操作 | 删除/清空一律 popconfirm；重命名空名回退 |

## 12. 验证清单（Phase 1 完成标准）

- [ ] `pnpm type-check` / `pnpm test` / `pnpm lint` 全绿（新增单测覆盖 §9）。
- [ ] MusicMine 三个 tab（收藏 / 历史 / 歌单），歌单 tab 空态 + 新建。
- [ ] 从搜索、音乐库、远程歌单、歌手/专辑/榜单、收藏/历史任一列表点「加入歌单」成功；重复加入 toast；满员 toast。
- [ ] 歌单详情：播放全部、单曲播放、移除、清空、重命名、删除、从收藏导入。
- [ ] 重启应用后歌单仍在（persist）。
- [ ] 配置 WebDAV 后，桌面端变更触发延迟同步；另一台设备 forcePull/启动自动同步后歌单与歌曲并集正确；删除歌单跨端传播。