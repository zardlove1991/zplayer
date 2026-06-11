# 音乐 - 我的（听歌记录 / 我喜欢）设计

**日期**：2026-06-11
**状态**：待实施
**作者**：通过 brainstorming 流程产出

## 背景

zplayer 已完成音乐模块的基础能力：音乐发现页（`pages-sub/music/index.vue`）、音乐播放页（`pages-sub/music-player/index.vue`）、MiniPlayer、听歌历史 store（`useMusicHistoryStore`）、我喜欢 store（`useMusicFavoriteStore`）。

但**当前没有让用户查看和管理自己历史/收藏的页面**：
- 视频侧已在 `pages/favorites/index.vue` 通过 Tab 切换展示视频收藏和历史
- 音乐侧仅在 `pages-sub/music/index.vue` 列表行右侧支持单首「收藏/取消」按钮，但无总览页面

## 目标

为音乐模块添加「我的音乐」页面，集中展示和管理听歌历史和我喜欢的歌曲。

## 非目标

- 不做云端同步（与视频一致，全部本地持久化）
- 不做播放列表管理（playlist 概念当前在 `useMusicStore` 已存在但未暴露管理 UI）
- 不做收藏夹分类（单层收藏，与视频侧一致）
- 不做"歌单"概念（仅有"我喜欢"作为单一收藏列表）

## 数据隔离现状（已就位，无需改动）

| 维度 | 视频 | 音乐 |
|------|------|------|
| 收藏 store | `useFavoriteStore` (key: `favorite`) | `useMusicFavoriteStore` (key: `music-favorite`) |
| 历史 store | `useHistoryStore` (key: `history`) | `useMusicHistoryStore` (key: `music-history`) |
| 唯一键 | `(id, siteId, playFlag)` | `(id, source)` |
| 上限 | 500 条 | 200 条 |
| 持久化 | pinia-plugin-persistedstate | pinia-plugin-persistedstate |

`pinia-plugin-persistedstate` 会按 store key 在 localStorage 中分开存储，互不污染。

**本次工作不修改任何 store**，仅做 UI 呈现和入口打通。

## 设计

### 1. 入口

**位置**：`pages-sub/music/index.vue` 顶部右上角添加「我的」图标按钮（替换原 72rpx 占位）。

**路径**：点击 → `uni.navigateTo({ url: '/pages-sub/music-mine/index' })`

**原"我的"页面"音乐"行**：保持跳 `music/index`（发现页），路径变为「我的 → 音乐 → 我的音乐」。

**理由**：保持「我的」页面"音乐"行的"发现音乐"语义；"管理我喜欢/历史"的入口放在「音乐主页」右上角，符合主流音乐 App（QQ 音乐、网易云）的布局直觉。

### 2. 页面结构：`pages-sub/music-mine/index.vue`

```
┌──────────────────────────────────┐
│ ← 我的音乐                   ⋮  │  ← Header (statusBar + back + title + 预留)
├──────────────────────────────────┤
│   [我喜欢]       [最近]          │  ← Tab 切换（粘性，scroll-view 上方）
├──────────────────────────────────┤
│ 12 条记录            [清除]      │  ← 仅"最近"显示
├──────────────────────────────────┤
│ [cover] 标题                     │
│         歌手 · 专辑               │  ← 列表项
│         [网易云] 5/21 18:32     │
│         ────────────────────────│
│         ...                       │
└──────────────────────────────────┘
```

### 3. 状态与数据流

| 状态 | 类型 | 来源 |
|------|------|------|
| `activeTab` | `Ref<0 \| 1>` | 页面本地（0=我喜欢 / 1=最近） |
| `favSongs` | `ComputedRef<MusicFavoriteItem[]>` | `useMusicFavoriteStore().favorites` |
| `recentSongs` | `ComputedRef<MusicHistoryItem[]>` | `useMusicHistoryStore().history` |
| `currentList` | `ComputedRef<MusicSong[]>` | 根据 `activeTab` 派生，作为 playlist 传入 |

**点击播放**：
```ts
const { playSong } = useMusic()
function onSongTap(song: MusicSong, list: MusicSong[]) {
  playSong(song, list)  // 传入完整 list 配合 next/prev
  uni.navigateTo({ url: '/pages-sub/music-player/index' })
}
```

**左滑删除**：
- 收藏 → `useMusicFavoriteStore().remove(song.id, song.source)`
- 历史 → `useMusicHistoryStore().remove(song.id, song.source)`
- `uni.showModal` 二次确认

**清除全部**（仅"最近" Tab 显示）：
- `useMusicHistoryStore().clear()`
- `uni.showModal` 二次确认

**平台标签**：`getAllMusicPlatforms().find(p => p.source === song.source)?.name`

### 4. 列表项信息

每个列表项显示：

- **封面**：`background-image: url(${song.cover})`（与音乐发现页一致，避免走 uni-app `<image>` 原生渲染）
- **标题**：`song.title`
- **副标题**：`${song.artist}${song.album ? ` · ${song.album}` : ''}`
- **平台标签**：两个 Tab 都显示，避免同名歌曲被误认（不同源同名实际是不同歌）
- **时间戳**：仅"最近" Tab 显示，`formatTime(song.playedAt)` 输出 `M/D HH:mm`
- **删除**：通过左滑（uni-app `movable-area` + `movable-view`）触发；点击列表项播放

**注意**：根据 brainstorming 选择"多源平台标签 + 时间"方案，**两个 Tab 都显示平台标签**；收藏 Tab 不显示时间。

### 5. 错误处理

- 删除/清除前 `uni.showModal` 二次确认
- 列表为空时显示占位文案：「暂无我喜欢」/「暂无播放记录」
- `playSong` 失败由 `useMusic()` 现有逻辑处理（`uni.showToast`）

### 6. 文件变更清单

| 操作 | 文件 | 说明 |
|------|------|------|
| 新增 | `src/pages-sub/music-mine/index.vue` | 主页面 |
| 修改 | `src/pages-sub/music/index.vue` | 顶部右侧占位改为「我的」图标按钮 + 跳转 |
| 自动 | `src/pages.json` | 由 `definePage` 宏自动生成路由 |
| 不动 | `src/stores/music-favorite.ts` | 已就位 |
| 不动 | `src/stores/music-history.ts` | 已就位 |
| 不动 | `src/stores/music.ts` | 已就位 |

### 7. 样式约定

- 复用现有 CSS 变量：`--zy-bg`, `--zy-text`, `--zy-text-secondary`, `--zy-text-dim`, `--zy-bg-card`, `--zy-bg-card-hover`, `--zy-border`, `--zy-accent`
- 列表项卡片样式与 `pages-sub/music/index.vue` 的 `song-item` 一致
- Tab 切换样式与 `pages/favorites/index.vue` 的 `tab-switch` 一致

## 验证清单

项目无 vitest 配置（`pnpm test` 不存在），采用手动验证：

- [ ] 「音乐」主页右上角「我的」图标按钮可点击进入新页面
- [ ] 切换「我喜欢」/「最近」Tab 数据正确切换
- [ ] 「最近」Tab 顶部显示「清除」按钮，点击二次确认后清空
- [ ] 列表项左滑显示「删除」，二次确认后移除
- [ ] 点击列表项直接进入音乐播放页
- [ ] 进入播放页后「上一首/下一首」能在当前 Tab 列表内循环
- [ ] 列表为空时显示对应占位文案
- [ ] 平台标签显示正确（如「网易云」「QQ 音乐」等）
- [ ] 主题色切换后页面配色跟随变化
- [ ] H5 与 APP 行为一致（封面、布局无平台差异）

## 风险与权衡

| 风险 | 缓解 |
|------|------|
| 左滑删除在 H5 端 `movable-view` 兼容性 | 通过 `uni.showActionSheet` 提供备用删除入口（点击列表项右侧更多图标） |
| `useMusic().playSong(song, list)` 大 list 性能 | 上限 200 条，无需担忧 |
| 平台名硬编码不一致 | 通过 `getAllMusicPlatforms()` 统一获取，与 `music/index.vue` 源选择器同源 |

## 实施计划

下一步：调用 `superpowers:writing-plans` 技能输出实施任务清单，然后逐项实施 + TDD（如适用）。
