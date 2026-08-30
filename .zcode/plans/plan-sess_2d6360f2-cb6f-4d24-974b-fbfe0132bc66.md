# 音乐功能移植 mobile 端（三阶段）

背景：shared 适配器层的 MV/歌单/搜索接口两端共享，mobile 只缺 UI 和播放联动。mobile 是 uni-app（H5+APP 双端），MV 播放照抄 `pages-sub/player/index.vue` 的 yb-video 骨架（H5 render-type=web / APP-VUE renderjs 条件编译）。

## M1 — MV 播放核心 + 行内入口（先做，真机验证点）

1. **shared**：把链接解析抽成 `packages/shared/src/music/playlist-link.ts`（`parsePlaylistLink`，desktop MusicMine 改为引用，行为不变）——M3 的 mobile 导入复用
2. **mobile `useMusic.ts`**：加 `pauseForOverlay`/`resumeForOverlay`（镜像桌面语义：overlayPaused 标记 + innerAudioContext pause/play + store.setPlaying，`loadAndPlay`/`stopMusic` 重置标记）
3. **新页面 `pages-sub/music-mv/index.vue`**：
   - query 传 `mvId/title/artist/cover/source`（uni-app 惯例，encodeURIComponent）
   - yb-video 播 mp4 直链（`getMvDetail` 取 brs，默认最高档，uni.showActionSheet 切清晰度）
   - onLoad 暂停音乐（pauseForOverlay）+ onUnload 恢复；video @error 重取直链一次
4. **mobile `SongItem.vue`**：行操作区加「看 MV」按钮（`song.mvId` 时显示，navigateTo MV 页）；歌手名可点跳歌手页（页面已存在，encodeURIComponent 传 id/name/avatar）；**专辑跳转不做**（mobile 无专辑详情页，新建页面超出本次范围）
5. **播放页 `music-player/index.vue`**：controls 区加「MV」（当前歌有 mvId 时）与「换源」（uni.showActionSheet 列其他源 → `switchToSource`）

6. **mobile `useMusic.ts` 加 `switchToSource(target)`**：镜像桌面实现——adapter.search + matchSong + 同位替换 playlist + loadAndPlay(match) + 尽量恢复进度（loadAndPlay 完成后 seekTo(pos)）

## M2 — MV 库 tab + 歌手 MV + 搜索 MV

7. **`components/music/MvCard.vue`**（mobile 版）：view + image 16:9（rpx）、播放数/时长角标、点击跳 MV 页（navigateTo，不弹窗）
8. **`pages-sub/music/index.vue`**：tabs/TabKey/数据 map 加第 4 个「MV」tab + swiper-item（MvCard 网格 + 手动「加载更多」按钮——沿用搜索页的分页习惯）；数据走 shared `getMvList`（factory wrapper）
9. **`pages-sub/music/artist/index.vue`**：歌曲列表下加「MV」区块（`getArtistMvs` 懒加载 + MvCard）
10. **搜索页**：搜索头下加「单曲/MV」切换 chips + MV 网格（searchMvs 分页，加载更多按钮）+ 搜索历史「清空全部」按钮（store.clear 现成）

## M3 — 队列操作 + 歌单导入

11. **播放页队列抽屉**：controls 区加队列按钮 → 底部弹层列 `musicStore.playlist`（点击切歌、行删除、清空）——store 的 `removeAt/clearQueue/insertAfterCurrent` 已就绪
12. **SongItem**：加「下一首播放」按钮（`insertAfterCurrent` + toast）
13. **music-mine 歌单 tab**：加「从链接导入」入口（自建 sheet + input 惯例）→ shared `parsePlaylistLink`（网易/QQ/酷我）→ `getPlaylistDetail/getPlaylistSongs` → `playlistStore.create`

## 明确不做
- mobile 专辑详情页（不存在，需整页新建，另立项）
- MV 小窗/迷你播放（mobile 无此惯例，VideoMiniPlayer 是视频模块的）
- 搜索联想/热搜词（接口已实测不可用）

## 验证
- 每阶段：`pnpm --filter @zplayer/mobile type-check`（过滤本次文件，存量报错已知）+ `build:h5` 抽查
- 真机清单（M1 后先验一轮）：歌行 MV 按钮 → MV 页播放/切清晰度/返回音乐恢复；播放页 MV/换源；搜索 MV 结果
- 全部完成后 H5 + APP 双端过一遍（APP 端 yb-video renderjs 路径）