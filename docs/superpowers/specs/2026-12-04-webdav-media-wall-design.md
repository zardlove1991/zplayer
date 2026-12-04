# WebDAV 媒体墙（照片墙 + 空目录隐藏）设计

日期：2026-12-04
状态：待评审
参考：gaozhangmin/boxplayer（媒体库海报墙 + 可见区域懒加载缩略图 + 抽帧兜底）

## 意图与原因

桌面端「网盘文件 → WebDAV」当前是紧凑列表：每个视频只有一个摄像机图标，
NAS 里的影视资源看起来像一堆文件名；同时非视频文件被过滤后，很多目录
在列表里是空的，用户却要点进去才发现没内容。

目标是把 WebDAV 浏览升级成「媒体优先」的浏览体验：

1. **照片墙**：视频以海报/画面卡片展示，好看、可扫视；
2. **空目录隐藏**：递归确认目录里没有视频后不再展示（可开关）。

参考项目 boxplayer 的照片墙本质是「扫描 → TMDB 刮削 → 海报墙，缺图用原生
抽帧兜底，再缺用文件图标」，并且缩略图只按可见区域懒加载、离开目录即作废。
本设计取其形状，但不做完整媒体库（不建索引、不做季集详情页）。

## 目标

- WebDAV 目录新增「海报墙」视图（网格），与现有列表视图可切换，默认海报墙。
- 每个视频卡片按优先级取图：**同名图片 → 目录封面图 → TMDB 海报 → 抽帧画面 → 图标**。
- 卡片信息：文件名（始终作为主标题，避免刮错标题误导）、TMDB 命中时的年份/评分、
  文件大小与扩展名。
- 空目录（递归无视频）在目录列表加载后异步确认并隐藏；提供「显示空目录」开关。
  音乐文件同样算「有内容」——纯曲库目录不能因为没视频被误藏。
- 音乐文件（mp3/flac/m4a…）单独渲染为音频卡片，点开交给**项目内置音乐播放器**
  （`useMusicPlayer` → 底栏 `FooterPlayer`），不再用裸 `<video>`/`<audio>` 播代理流；
  音频不进入 TMDB/抽帧管线，也不走在线源歌词/跨源搜索。
- 视频播放统一用 `LocalPlayerStage`（内置 DPlayer + `createDPlayerLoader`），
  与主播放页同一套控件/音量/全屏手感；不再在页面里手写 `<video controls>`。
- 海报墙网格行高必须 `grid-auto-rows: max-content`：卡片高度由 `aspect-ratio`
  决定，窄窗时默认 auto 行会被压缩到小于卡片高度，导致卡片上下叠压。
- 所有网络请求（TMDB、抽帧、空目录探测）都必须可取消，切目录后不再回填旧结果。
- 失败一律降级，不阻塞浏览、不弹错误。

## 非目标

- 不做完整媒体库扫描/索引、不做影视详情页、不做季集聚合。
- 不做文件夹的 TMDB 海报（文件夹卡片保持文件夹样式）。
- 不做缩略图落盘持久缓存（v1 仅会话内存；TMDB 搜索自带会话缓存）。
- 不改动「网盘文件」（DriveTab）tab，本设计只作用于 WebDAV tab。
- 不涉及 mobile / tv。

## 约束

- WebDAV 无缩略图 API，图片与视频帧都必须经现有本地流代理
  `http://127.0.0.1:<port>/dav?token&acc&path=` 读取（代理补 Basic 认证）。
- `<video>` 能解码的格式有限：Chromium 实测 mp4/m4v/webm/mov/mkv（Matroska 里的
  H.264）可抽帧，AVI 不支持；TS 只有 URL 以 `.ts` 结尾才选 demuxer，而代理 URL 的
  扩展名在 query 里，故不排抽帧。HEVC 等解不了的编码抽帧返回 null，落回图标。
- 抽帧要用 canvas 读像素，需要代理响应带 `Access-Control-Allow-Origin`，
  视频元素设 `crossOrigin="anonymous"`，否则 canvas 被污染、`toDataURL` 抛错。
- TMDB Key 可选（设置页已有 `settingStore.tmdbApiKey`）；无 Key/未命中时静默跳过。
- NAS 上 PROPFIND 有成本：空目录探测必须限深度、限次数、并发受限并持久缓存。
- 现有 `listWebDAVDir` 的 entry.href 已统一为「相对账号 URL」（2026-12-04 修复），
  新代码直接复用，不要重新引入前缀拼接。

## 方案取舍

| 方案 | 说明 | 取舍 |
|---|---|---|
| A. 纯抽帧 | 所有卡片用首帧画面 | 快、无外部依赖；但大部分 NAS 资源是 mkv，退化成图标，效果差 |
| B. 纯 TMDB 海报 | 文件名解析后刮海报 | 效果最好看；无 Key/命名不规范时大量空卡 |
| C. 渐进混合（**已选定**） | 同名图 → 目录封面 → TMDB → 抽帧 → 图标 | 工作量最大，但每个来源都能兜底，最接近 boxplayer 的观感 |

用户已明确选择 C。

## 设计

### 1. 文件名解析（纯函数）

新文件 `packages/desktop-ui/src/utils/dav-media.ts`：

- `parseMediaName(filename)` → `{ title, year? }`
  - 去扩展名；`.`/`_`/`-` 归一为空格；
  - 先截断季集标记：`S01E02`、`第x季`、`第x集`、`EP01`、`01.` 等；
  - 提取第一个独立 4 位年份（19xx/20xx）作为 year，并截断其后内容；
  - 去噪：分辨率（2160p/1080p/720p）、编码（x264/x265/H265/HEVC/AV1）、
    来源（WEB-DL/BluRay/HDTV/Remux）、HDR/DV、音轨/字幕/国粤英等常见标签；
  - 去噪后为空则回退文件名主干。
  - 复用 `@zplayer/shared/torrent-search` 的 `parseReleaseName` 只做年份兜底，
    但季集/质量标签必须在调用前清掉（它不处理这些）。
- `THUMB_VIDEO_EXTENSIONS`：能抽帧的扩展名（`.mp4 .m4v .webm .mov .mkv`）。
- `SIDECAR_IMAGE_EXTENSIONS`：`.jpg .jpeg .png .webp`。
- `pickSidecarImage(videoName, siblingNames)`：同名图片 → 刮削器命名图
  （`片名 (年份) - poster.jpg` / `movie-fanart.jpg`，poster 优先于 fanart）
  → 最长前缀 → 解析片名 → `poster.*` → `folder.*` → `cover.*`；
  返回同目录兄弟文件中的匹配名（大小写不敏感）。
- `cacheKeyOf(accId, path)` 等辅助。

### 2. 卡片与视图

新组件 `packages/desktop-ui/src/components/dav/DavMediaCard.vue`：

- 2:3 竖版卡片（网格 `repeat(auto-fill, minmax(148px, 1fr))`），圆角、hover 抬升。
- 图片用 CSS `background-image`（与 FilmCard 一致的渲染路径），加载前显示骨架底色。
- 覆盖层：底部渐变 + 文件名（最多两行）+ 元信息（年份/评分 · 大小 · 扩展名）。
- 图片来源状态：`pending / poster / frame / icon`；`img.onerror` 降级到下一级。
- 文件夹卡片：文件夹图形底 + 名称，无海报。
- 正在播放的卡片高亮（与列表现有 active 逻辑一致）。

视图切换放在 WebDAV 工具条：

```
[返回] /电影                    24 项   [列表|墙]   □ 显示空目录
```

- 视图模式与「显示空目录」存 localStorage：
  `zplayer:dav:view-mode`（`wall` 默认）、`zplayer:dav:show-empty`（`false` 默认）。
- 列表视图保持现有 `.lp-row` 渲染不动。

### 3. 取图管线（逐卡异步补齐）

新 composable `packages/desktop-ui/src/composables/useDavMediaWall.ts`：

1. 目录 listing 返回后立即渲染全部卡片（无图状态）。
2. 用 `IntersectionObserver` 只对**进入视口**的卡片排队取图，避免一次刮整个目录。
3. 每张卡的解析顺序：
   - 统计同目录兄弟文件名，命中 sidecar → 代理 URL（`/dav?...path=`）作为图片；
   - 有 TMDB Key → `tmdbSearch(tmdbApiKey, title, year)` → `posterUrl` 换 `w342`；
   - 可抽帧扩展名 → 抽帧队列；
   - 全部失败 → 图标态。
4. 并发：
   - TMDB 队列并发 2；会话缓存由 `tmdbSearch` 内部按关键词缓存，重复目录/重复文件名不再请求。
   - 抽帧队列并发 1（单隐藏 video 元素串行 seek），每次最多处理可见卡片。
5. 取消：每次 `browseDav` 递增 `wallGen`；列表、TMDB、抽帧回调都检查代际，
   旧结果直接丢弃。离开 WebDAV tab 时同样作废。
6. 缓存：`Map<accId:path, WallInfo>`，LRU 上限 300，仅会话内存。
   （数据量：帧图 320×180 JPEG 约 10–20 KB，300 条约 3–6 MB。）

### 4. 抽帧实现

- 懒创建单个隐藏 `<video muted preload="metadata" crossOrigin="anonymous">`，
  `src` = 流代理 URL（复用 `playDav` 的 URL 构造，抽成 `davProxyUrl(acc, fullPath)`）。
- `loadedmetadata` → `currentTime = clamp(duration * 0.15, 3, 30)`；
  `seeked` → 画到 320×180 canvas → `toDataURL('image/jpeg', 0.72)`。
  **不要用 `requestVideoFrameCallback`**：抽帧的 `<video>` 是隐藏且暂停的，元素不进
  合成器、不会呈现新帧，rVFC 在真实 Chromium 里永远不回调，只会拖到 15s 超时
  （2026-12-05 实测：媒体墙因此对所有视频都只显示图标）。`seeked` 触发时目标帧已解码，
  直接 `drawImage` 即可。元素用移出视口 + 透明 + 1px 隐藏，不用 `display:none`。
- 超时 15 s / `error` / 解码失败 → 该卡进入图标态，不重试。
- 结束后清空 `src` 并 `load()`，避免媒体资源常驻。
- 代理服务补 CORS（**Electron + Tauri 双壳同步**）：
  - `apps/desktop/electron/webdav-media-service.js` 的 GET/HEAD 响应加
    `Access-Control-Allow-Origin: *`；
  - `apps/desktop-tauri/src-tauri/src/media_cmd.rs::serve_dav` 的成功响应头同样加
    `Access-Control-Allow-Origin: *`（本地 127.0.0.1 监听 + token 校验 + 路径前缀校验，
    风险可控）。Tauri 壳也在活跃构建（`build:desktop:tauri`），不能只修一侧，
    否则抽帧在 Tauri 上会全部静默失败。

### 5. 空目录探测

新文件 `packages/desktop-ui/src/utils/dav-content-probe.ts`：

- `probeHasVideo(list, opts)`：对**一个目录列表里的全部子目录**统一调度，BFS；
  - 每层 `listWebDAVDir`；命中 `WEBDAV_VIDEO_EXTENSIONS` 立即判该目录 `has=true`；
  - 否则把子目录入队；
  - 限制：深度 ≤ 3、并发 3、单请求沿用现有 15 s 超时；
  - **预算模型**：每个子目录单独上限 12 次 PROPFIND，同时整个目录浏览共享
    120 次总预算（按列表顺序轮转，避免第一个大目录吃光预算）；
  - **三值返回**：`true` / `false` / `unknown`。只有「深度 3 以内的整棵子树
    都完整枚举完且没有视频」才返回 `false`；触到深度上限、子目录返回 unknown、
    预算耗尽、出错或超时一律 `unknown`。这是 fail-open 的关键：
    `电影/片名/Season 1/...` 这类深目录宁可保留，也不能误藏。
- 调用时机：目录 listing 渲染完成后后台启动；不阻塞列表显示。
- 隐藏规则：只有 `has=false` 的目录隐藏；`true`/`unknown` 保留。
- 探测中给目录卡片一个极轻的「检查中」态（可选，不阻塞点击）。
- 持久缓存：`localStorage zplayer:dav:dir-videos:v1` →
  `{ [accId]: { [path]: { has: boolean | null, at: number } } }`；
  - `has=false` TTL 24 h（确认无视频，缓久一点）；
  - `unknown`（存 `has: null`）TTL 10 min（预算被吃掉的目录下次还有机会被确认，
    不会每次进目录都重打一遍，也不至于无限沉默）；
  - 超过 200 条按最旧淘汰。命中未过期缓存直接决定显隐，不再探测。
- **刷新即重探**：工具条的「刷新目录 / 重新连接」走 `browseDav(davPath, { forceProbe: true })`，
  跳过并覆盖当前层级（含其子目录）的缓存；普通导航/返回仍用缓存。
- 「显示空目录」开关打开时：跳过探测与隐藏，全部展示。
- 并发/取消：换目录或切 tab 时停止后续 BFS 入队，迟到结果丢弃。

### 6. 数据流

```
browseDav(path, { forceProbe? })
  → listWebDAVDir (已有)
  → 渲染卡片（全部无图）
  → 后台：probeHasVideo(本次列表的全部子目录，共享预算) → 只隐去 has=false
  → 可见卡片：sidecar → tmdbSearch → 抽帧 → 图标
  → 点击视频卡片 → playDav → LocalPlayerStage（DPlayer，kind='direct'）
  → 点击音频卡片 → playDavAudio → useMusicPlayer.playSong(song.url) + 目录曲目列表
```

### 7. 涉及文件

新增：

- `packages/desktop-ui/src/utils/dav-media.ts`
- `packages/desktop-ui/src/utils/dav-content-probe.ts`
- `packages/desktop-ui/src/composables/useDavMediaWall.ts`
- `packages/desktop-ui/src/components/dav/DavMediaCard.vue`
- `packages/desktop-ui/src/components/local/LocalPlayerStage.vue`（DPlayer 播放舞台）
- 对应单测

修改：

- `packages/desktop-ui/src/views/LocalPlay.vue`：工具条、网格视图、空目录显隐接线、
  播放舞台接线（视频 → DPlayer；音频 → 全局音乐播放器）、
  「刷新目录 / 重新连接」传 `forceProbe`。
- `packages/app-core/src/utils/createDPlayerLoader.ts`：新增 `kind`（auto/direct/hls），
  代理 URL 无扩展名时由调用方告知播放类型。
- `packages/shared/src/music/adapters/types.ts`：`MusicSong.url` 可选直链。
- `packages/desktop-ui/src/composables/useMusicPlayer.ts`：直链歌曲直接起播，
  跳过 adapter / 跨源兜底 / 歌词搜索 / 历史（token 会过期）。
- `apps/desktop/electron/webdav-media-service.js`：CORS 头。
- `apps/desktop-tauri/src-tauri/src/media_cmd.rs`：`serve_dav` 成功响应加 CORS 头。
- `packages/desktop-ui/src/views/LocalPlay.test.ts`：视图切换 / 空目录隐藏回归。

### 8. 边界与降级

- TMDB 无 Key、网络失败、429：静默跳过，走抽帧/图标。
- 文件名解析不出可用标题：跳过 TMDB。
- sidecar 图片读取 401/404：`img.onerror` → 下一级。
- avi / ts（以及 mkv 里的 HEVC 等 Chromium 解不了的编码）：不排抽帧或抽帧失败，
  直接用图标（避免必然失败的网络请求）。
- 抽帧 / 探测在应用切到其他 tab 或换目录后不再回填。
- 目录项很多（>200）时网格分批渲染？**v1 不虚拟化**，沿用现有一次渲染；
  如果实测卡顿再补（记为已知限制）。

### 9. 测试

- `dav-media.test.ts`：文件名解析（电影/剧集/中文名/无年份/质量标签）、sidecar 匹配优先级。
- `dav-content-probe.test.ts`：注入 fake lister，验证
  命中视频 / 深度上限返回 `unknown`（不是 false）/ 子目录 unknown 向上传播 /
  单目录 12 次与全局 120 次预算 / `false` 缓存 24h 与 `unknown` 缓存 10min /
  出错 fail-open。
- `useDavMediaWall.test.ts`：取图优先级与代际取消（TMDB/抽帧打桩）。
- `LocalPlay.test.ts`：切换到海报墙渲染卡片；空目录探测后隐藏；
  「显示空目录」开关恢复展示；「刷新目录」强制重探覆盖缓存；
  舞台 URL/类型接线与错误文案；音频卡片交给 `playSong`（不占视频舞台）。
- `LocalPlayerStage.test.ts`：loader 参数（url/kind/seek）、续播 seek、
  timeupdate/ended/error 转发、媒体错误恢复上限、换片/卸载销毁。
- `useMusicPlayer.test.ts`：`song.url` 直链起播，不走 adapter / 跨源 / 歌词。
- 手工验收：真实 NAS 一个影视目录 + 一个混杂目录；Electron 与 Tauri 双壳各验一次抽帧。

## 已定的实现取舍（builder 可执行）

- 默认视图 = 海报墙；列表仍保留。
- 卡片主标题始终用文件名，TMDB 只贡献海报与年份/评分，避免刮错标题。
- 文件夹卡片不做 TMDB 海报（v1）。
- 缩略图 v1 只放内存，不落盘。
- 空目录探测 fail-open（不确定就显示），避免误藏。
- 抽帧格式白名单与 `<video>` 播放能力一致。

## 留给 builder 的细节

- 骨架屏与渐变的具体视觉参数。
- 网格列宽断点、卡片标题截断行数。
- 探测预算/缓存 TTL 若实测不合适可调。
- 是否对超大目录做分批渲染。