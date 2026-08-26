# 音频源统一 id 模型：kind:sourceId

**Status**: accepted (2026-08-26)

为支持 API 型源（懒人听书 / LRTS）加入 audio-subscription store，原 P0 阶段的 `feedUrl` 去重键改为跨源全局唯一的 `kind:sourceId`（`rss:<feedUrl>` / `lrts:<bookId>` / `itunes:<collectionId>`）。升级期写迁移代码把老订阅记录从 `Record<feedUrl, AudioShow>` 重写到 `Record<id, AudioShow>`；路由 query、下载目录命名、audio-history 的 showId 全部同步改用 id。

`AudioShow.feedUrl` 字段从必填改为可选（LRTS 没有 feedUrl），但保留字段以便 RSS/iTunes 节目走原有直链播放路径。

## 考虑过的选项

- **A. LRTS 独立 store**（双套数据、双套下载、双套历史）。代码 0 冲突但 UX 上"已订阅"section 漏掉 LRTS 节目。
- **B. LRTS 伪造 stable feedUrl**（如 `https://lrts.local/book/<bookId>`，store 不动，adapter 看 `sourceKind` 路由）。改动最小但 store 持有了假数据，未来想 grep "真实 feedUrl" 会被污染；不优雅。
- **C. 统一 id 模型**（本次方案）。**放弃**前两个因为：A 牺牲 UX 统一性，B 牺牲数据真实性。

## 后果

- 升级需写迁移代码（`audio-subscription store applyStoreMigration()` 在 hydrate 后跑一次，老 key `feedUrl` → 新 key `rss:<feedUrl>`）。迁移失败要可回滚（保留旧 key 一段时间）。
- 路由层从 `?feed=<feedUrl>` 改为 `?id=<kind:sourceId>`。AudioShow.vue / EpisodeRow.vue 同步改。
- `audio-download` 的下载目录命名规则从 `<showId=feedUrl>` 改为 `<showId=kind:sourceId>`（LRTS 用 `lrts:12345`，避免 URL 路径分隔符带来的文件系统坑）。
- 第三方分享 RSS feedUrl 的能力保留：AudioHome 提供"复制 feedUrl"按钮（仅 RSS/iTunes 节目可点，LRTS 节目按钮置灰）。
- store 接口命名：`isSubscribed(feedUrl: string)` → `isSubscribed(id: string)`；所有调用方同步改。