# zplayer desktop 双功能实施级设计：外挂字幕 + 磁力/种子播放

> 依据：`docs/STREMIO-ARCHITECTURE-STUDY.md`（subtitles addon 体系与 streaming server 两节）。
> 所有行号与结构为 2026-09-09 在当前工作区实测。
> 与 `docs/FEATURE-CW-CALENDAR-SOURCE-PROBE-DESIGN.md` 平行，互不依赖。

---

## 0. 现状核实（全部读源码得出）

### 0.1 主进程与 IPC 体系（`apps/desktop/electron/main.js`）

| 结论 | 证据 |
|---|---|
| 主进程是 **ESM** | `package.json` `"type": "module"`；main.js 全程 `import` / `import.meta.url`；CJS 依赖用 `createRequire(import.meta.url)` 引入（main.js:243 undici、main.js:434 iconv-lite） |
| 主进程由 vite 打包 | `apps/desktop/vite.config.js:19-35`，vite-plugin-electron 入口 `electron/main.js` → `dist-electron/main.js`，`rollupOptions.external` **只有 `['electron', 'socket.io']`**——新引 node 重依赖必须加 external，否则被打进 bundle 必坏 |
| 渲染层无 Node | `nodeIntegration: false, contextIsolation: true`（main.js:51-56）；preload 是**手工复制不编译**的 CJS（vite.config.js:83 `copyPreloadPlugin`） |
| IPC 通道双白名单 | `preload.cjs:11` `INVOKE_CHANNEL_PREFIXES`（invoke 前缀白名单）、`preload.cjs:39` `PUSH_CHANNEL_PREFIXES`（`webContents.send` 推送白名单）。**新增推送通道必须加 PUSH 白名单；invoke 通道名以现有前缀开头则免改** |
| invoke 模式 | `ipcMain.handle('zplayer:fetch')` 入口先做 scheme 白名单校验（main.js:415-421，仅 http/https） |
| 进度推送模式 | 主进程持 sender 引用 + token/requestId 过滤，节流推送：`zplayer-cache:download-progress`（main.js:911，≥256KB 一推）、`zplayer:fetch-stream:chunk`（main.js:543，requestId 过滤） |
| 退出清理 | `before-quit` 逐个 stop 服务（main.js:1969-1974：watch-room / tvbox / tv-pairing）——torrent 必须挂进这里 |
| 本地 server 约定 | `server.listen(0, '127.0.0.1')` 随机端口只绑环回（`tvbox-server.js:100`）；`watch-room-server.js:519` 的 `0.0.0.0` 仅在显式 `lan: true` 时用 |
| 路径安全样板 | `resolveCachePath`（main.js:765-774）：逻辑路径拼绝对路径后 `path.relative` 校验越界；导出目标不得在缓存根内（main.js:813-816）；对话框统一走 `showOpenDialogSafe`/`dialogParent`（main.js:91-105，防主窗已关时 TypeError） |
| UA 注入 | `buildResourceHeaders`（main.js:202-226）给主进程 fetch 兜底注入 Chrome UA + Referer——接海外 API 前先 curl 验 UA 敏感性（AGENTS AniSkip 教训） |

### 0.2 播放器（`apps/desktop/src/views/Player.vue` + app-core）

- `initPlayer(url, seek)`（Player.vue:385）→ `createDPlayerLoader`（`packages/app-core/src/utils/createDPlayerLoader.ts:100`）。desktop 通过 `extendOptions` 钩子注弹幕 + contextmenu（Player.vue:411-487）。
- **已有「不经 resolvePlaybackSource 直接 initPlayer(任意 URL)」先例**：观影室房主推流 `handleRemoteChange` → `initPlayer(state.url, ...)`（Player.vue:724）。torrent 就绪后照此路径进播放器，不动 `usePlaybackSource` 解析链。
- `createDPlayerLoader.ts:103` 的直链判定 `/\.(?:mp4|webm|mkv|ogg|flv)/i` 按 URL 结尾匹配——webtorrent streamURL 以文件名结尾，`.mp4` 天然命中，走 DPlayer `normal` 直链（`<video src>` + Range seek）。
- 卸载链：`handoffToMiniPlayer()`（Player.vue:269）+ `destroyPlayer()`。字幕控制器必须挂进这条销毁链。
- DPlayer **1.27.1**（实测 `node_modules/dplayer/dist/DPlayer.min.js`，无 .d.ts）：

| subtitle 能力 | 实测结论 |
|---|---|
| 选项形态 | `subtitle.url` 为 string（单字幕，出显隐按钮）或 Array（多字幕切换面板，自动追加 `{lang:'off'}`）；数组项 `{ url, lang, name? }`；`defaultSubtitle` 按 lang/name 匹配或索引 |
| 格式 | **仅 webvtt**（min.js 全文只有 2 处 "webvtt"）。模板硬编码 `<track class="dplayer-subtrack" kind="metadata" default src="...">`，DPlayer 自己监听 cuechange 画到 `.dplayer-subtitle` div——`.srt`/`.rt` **必须转 VTT** |
| 运行时 API | 仅 `player.subtitle.hide()`；**没有** subtitle.update 之类的运行时换字幕 API，切换面板只限构造时传入的数组 |

推论：动态加载/切换字幕不能靠 DPlayer 的 subtitle 选项重造播放器，应**自管字幕轨**（详见 1.2）。

### 0.3 网络与同步

- desktop HttpClient 双路：受限域走 `zplayer:fetch` IPC（`apps/desktop/src/api/http.ts:24` `IPC_HOST_PATTERNS` + `shouldUseIpc`），其余渲染层 fetch（session 已注 ACAO:*）。字幕 provider 的 HTTP 全走 `useHttpClient`/`zplayer:fetch` 通路即可，无 CORS 问题。
- **云同步范围**：`packages/shared/src/sync/useSync.ts:13-15` 只收集 site / favorite / history（+音乐歌单）。新建 desktop 本地 store **默认就不在同步载荷里**——torrent 历史的隐私要求（不进 WebDAV/Gist）天然满足，但要在测试里加防回归断言（见 2.8）。

### 0.4 外部依赖核实

- webtorrent：官方 docs/api.md 确认 Node 端 `client.createServer([opts], force)` 返回标准 `http.Server`，`server.listen(0)` 自动选端口；文件 URL 形如 `/webtorrent/<infoHash>/<filepath>`，支持 Range（`<video>` seek 可用）；`torrent.files[i].streamURL` 直接给流地址；`controller` 参数是**浏览器 ServiceWorker 专用**，Node 端不需要；opts 支持 `origin` / `hostname`（按 Host 头限制）/ `path`。当前主线为 v2.x（ESM-only）。

---

## 1. 设计一：外挂字幕（desktop 先行）

### 1.1 目标与范围

1. 本地字幕：文件选择器 + 拖拽，`.srt` / `.rt` / `.vtt`（`.ass/.ssa` v1 明确不支持并在文件过滤器外，诚实降级）。
2. 在线字幕搜索：provider 抽象；OpenSubtitles（需 API key）与 ASSRT（需 token）两个 key 源；**无任何内置假源**——没配 key 时搜索面板明示「没有可用在线源」。
3. 偏好记忆：字号 / 延迟 / 语言优先级 / 各 provider key，持久化。
4. mobile 端（yb-video iframe 播放器）字幕能力**待验证**，本期不动。

### 1.2 架构决策（含理由）

**D1：代码放 desktop 内部（`apps/desktop/src/subtitle/`），不放 `packages/shared/src/video/subtitle/`。**
理由：唯一消费者是 desktop Player.vue；provider 依赖 `window.electronAPI`；mobile 字幕能力未验证。srt→vtt 是零依赖纯函数，将来 mobile 验证通过后整体搬迁到 shared 是纯移动、零改写——现在不预付抽象成本。

**D2：字幕渲染走「自管 VTT 解析 + 自绘 overlay div」，不用 DPlayer 的 `subtitle` 选项，也不依赖 `<track>` 元素。**
理由（对照 0.2 实测）：
- DPlayer subtitle 选项只在构造时生效，无运行时切换 API，而「先起播、再搜字幕」是主流程；
- 自绘只依赖两样稳定的东西：`video.currentTime`（已有 onTimeUpdate hook）+ 一个我们自己 append 进 `.dplayer-video-wrap` 的绝对定位 div（放进 `.dplayer` 根内部，全屏时才可见；运行时探测类名，找不到则降级挂容器根并提示全屏不支持——1.27.1 版本被 lock，类名漂移风险可控）；
- VTT cue 解析写成纯函数，Node vitest 直接单测，不用模拟 DOM/track 行为。

**D3：编码处理在渲染层完成，GBK 必须处理。**
Chromium（Electron 渲染层）`TextDecoder` 带 full-ICU，`gbk`/`gb18030`/`utf-16le` 全可用。顺序：BOM 探测（UTF-8/UTF-16LE/BE）→ `TextDecoder('utf-8', { fatal: true })` 严格解码失败 → `gb18030`（GBK 超集）→ 仍失败报错 toast。不需要主进程参与。

**D4：provider 的 key 明文存 localStorage（跟随 `danmakuApi` 存 `usePlayerStore` 的既有先例）。**
key 是用户自己申请的敏感度有限凭据；safeStorage 加密落盘列为后续加固项，不做在 v1。

### 1.3 接口与协议

**纯函数层（`apps/desktop/src/subtitle/convert.ts`）**

```ts
export type SubtitleFormat = 'srt' | 'vtt' | 'rt'

export interface ConvertResult {
  vtt: string            // 保证以 "WEBVTT" 头开头、CRLF 归一、时间戳 HH:MM:SS.mmm
  cueCount: number
  warnings: string[]     // 如「3 条坏时间戳 cue 被跳过」；非空时 UI toast 提示
}

/** srt → vtt。容错：可选序号、CRLF、逗号毫秒、缺尾部空行、BOM。 */
export function srtToVtt(input: string): ConvertResult

/** RealText(.rt) 尽力转换：<time begin=H:MM:SS.m> 起 cue、<clear/> 结束、剥内联 tag。 */
export function rtToVtt(input: string): ConvertResult

/** vtt 规范化（补 WEBVTT 头、剥 BOM）；解析出 cue 供渲染。 */
export interface VttCue { start: number; end: number; text: string }
export function parseVttCues(vtt: string): { cues: VttCue[]; warnings: string[] }

/** 字节 → 解码文本（BOM → utf-8 fatal → gb18030 → throw）。 */
export function decodeSubtitleBytes(bytes: Uint8Array): { text: string; encoding: string }
```

**Provider 抽象（`apps/desktop/src/subtitle/providers/types.ts`）**

```ts
export interface SubtitleQuery {
  title: string
  episode?: number
  season?: number
  year?: number
  languages: string[]          // 偏好语言，['zh','en'] 形式
}

export interface SubtitleItem {
  providerId: string
  remoteId: string
  name: string                 // 展示名（含语言/格式后缀）
  language: string
  format: SubtitleFormat
  score?: number               // provider 内相关性排序
  downloads?: number
}

export interface SubtitleProvider {
  readonly id: 'opensubtitles' | 'assrt'
  readonly label: string
  readonly requiresKey: true   // v1 只做 key 源，接口保留 false 位
  isConfigured(): boolean      // 设置里填了 key 才 true；false = 源列表不出现
  search(query: SubtitleQuery, signal?: AbortSignal): Promise<SubtitleItem[]>
  /** 下载并解包，返回 1..n 个字幕文件（zip 内多条目时全返回，UI 让用户挑） */
  download(item: SubtitleItem, signal?: AbortSignal): Promise<{ name: string; format: SubtitleFormat; bytes: Uint8Array }[]>
}
```

- HTTP 全走 `useHttpClient()`（`@/api/http`），受限域自动分流入 `zplayer:fetch`。
- zip 解包用 `fflate`（新依赖，纯 JS ~8KB gzip）：`unzipSync` 后**条目名 sanitize**——`path.basename` + 拒绝含 `..`/绝对路径/`\` 的条目（防 zip-slip，防御性保留）；只取 `.srt/.vtt/.rt` 后缀条目。
- **诚实处理无 key**：`searchableProviders() = providers.filter(p => p.isConfigured())`；为空时搜索弹窗显示空态文案「没有可用在线源：请在 设置 → 播放 中填写 OpenSubtitles API key 或 ASSRT token」。不 mock 数据。
- OpenSubtitles：`GET /api/v1/subtitles`（header `Api-Key`，可带 `query`/`season_number`/`episode_number`/`languages`）+ `POST /api/v1/download` 拿临时直链。ASSRT：`/v1/sub/search?q=`（token 走 query）+ `/v1/sub/detail` 拿 `file` 列表（zip）。两者响应均为 JSON/直链下载，**实施第一步必须按 AGENTS 教训 curl A/B 验 UA 敏感性**（无 UA / Chrome UA 各一次），若 403 则在 `IPC_HOST_PATTERNS` 加对应域并考虑 `NO_BROWSER_SPOOF` 处理。
- 负缓存遵循 AGENTS「权威无数据 vs 网络垃圾」教训：仅 HTTP 200 且业务空结果才落「该查询无结果」的会话级缓存；401/429/5xx/网络错一律不落，直接报错（防一次网络抖动导致跨会话静默搜不到）。

**偏好 store（扩展 `packages/shared/src/video/stores/player.ts`，persist:true 自动持久化）**

```ts
// 新增字段（mobile 不消费，无副作用；与 danmakuApi 同级同策略）
const subtitleFontSize = ref(22)          // px
const subtitleDelayMs = ref(0)            // 正值 = 字幕延后
const subtitlePreferredLangs = ref<string[]>(['zh'])
const opensubtitlesApiKey = ref('')
const assrtToken = ref('')
```

**IPC（新增 2 条，通道名都以 `zplayer:` 开头 → preload INVOKE 白名单已覆盖，零 preload 改动）**

```
zplayer:subtitle:pick-and-read
  invoke {} → 主进程 showOpenDialogSafe(filters: srt/rt/vtt/所有文件)
            → 读选中文件字节 → { canceled: true }
            | { canceled: false, name: string, sizeBytes: number, base64: string }
  // 渲染层不做任何路径处理；字节 ≤ 5MB 上限超限报错

zplayer:subtitle:save-as            // v1 可选：另存当前字幕
  invoke { name, base64 } → showSaveDialogSafe + 写盘 → { canceled } | { canceled: false, filePath }
```

拖拽路径不需要 IPC：`drop` 事件的 `File` 渲染层可直接 `file.arrayBuffer()` 读取，零新增权限面。

### 1.4 UI 插入点（真实路径）

1. **字幕按钮**：`Player.vue` 的 `extendOptions`（Player.vue:411）往 `options.contextmenu` 追加「字幕 → 加载本地字幕 / 在线搜索 / 关闭」；同时在 `.dp-wrap` 内（Player.vue:770 区域，quick-skip-btn 同层）加一个常驻小按钮。
2. **搜索弹窗**：新组件 `apps/desktop/src/components/SubtitleSearchModal.vue`（Naive UI `n-modal` + `n-input` + `n-select`（源/语言）+ 结果 `n-list` + 空态 `n-empty`），自动填入 `filmName` + `currentIndex+1` 作 episode。
3. **渲染 overlay**：`SubtitleOverlayController` 把 div append 进 `.dplayer-video-wrap`（运行时 `container.querySelector`，1.27.1 固定版本），样式：底部偏移 8%、居中、`font-size: var(--sub-font-size)`、`text-shadow` 描边，z-index 低于 DPlayer controller。
4. **设置页**：`apps/desktop/src/views/Settings.vue` 的 `playback` 面板（Settings.vue:1000）追加「字幕」section：字号 / 默认延迟 / 语言优先级 / OpenSubtitles API key / ASSRT token 输入框（`n-input`，password 型）。
5. **装载入口**：`Player.vue` 新增 `useSubtitle()` composable（`src/subtitle/useSubtitle.ts`）持 `loadFromBytes(name, bytes)` / `loadLocal()` / `openSearch()` / `clear()`；`destroyPlayer()`（Player.vue:639）链路上调用 `subtitle.dispose()`；`resolveAndPlay` 成功后不清偏好但清当前字幕（换集文件不通用），弹 toast「字幕已因换集卸载，可重新加载」。

### 1.5 边界情况

| 情况 | 处理 |
|---|---|
| GBK/UTF-16 字幕乱码 | D3 解码链；解码失败 toast「无法识别字幕编码」 |
| 坏 cue / 非法时间戳 | 转换器跳过并计数，`warnings` 非空 toast「已跳过 N 条无法解析的字幕行」 |
| 换集 / 切源 | dispose 当前字幕（文件与集不通用），保留字号/延迟偏好 |
| 小窗（MiniVideoPlayer） | 不渲染字幕（已知限制，明示） |
| 观影室 | 字幕纯本地，不同步、不影响房员 |
| 全屏 | overlay 挂 `.dplayer-video-wrap` 内部（在 `.dplayer` 根里），全屏可见；探测失败降级 + 提示 |
| 在线源 401/限流 | 报错文案区分「key 无效」/「请求过于频繁」，不落负缓存 |
| zip 内多条字幕 | 全列出按语言排序，用户点选加载 |
| `.ass` 文件被选中 | 过滤器不含 ass；用户「所有文件」强选 → 检测到 `[Script Info]` 头时明示「暂不支持 ASS 特效字幕，请转换 SRT/VTT」 |
| 延迟调节 | 快捷键 `[` `]`（±500ms，写入 store 持久化）+ 右键菜单项；渲染时 `t_render = t_video - delayMs/1000` 选 cue |

### 1.6 测试计划

单测（vitest，desktop）：
- `convert.spec.ts`：srt 标准样例 / CRLF / 无序号 / 逗号毫秒 / BOM / 坏时间戳跳过计数 / 缺尾空行；rt 基本样例 / `<clear/>` 边界 / 嵌套 tag 剥离；parseVttCues 对转换输出 roundtrip 一致；decodeSubtitleBytes 对 UTF-8/GBK 样例字节（用 iconv 预生成向量硬编码进用例）。
- `providers.spec.ts`：注入假 transport（不触网）：key 未配置不出现 / search 参数拼装 / 401→语义化错误且不落负缓存 / 空结果落负缓存 / zip 解包路径 sanitize（`../evil.srt` 条目被拒）/ 多条目返回。

真机（desktop dev）验证清单：
1. 选一个 GBK 编码 srt → 中文正常显示无乱码；2. VTT 直载；3. 字号/延迟即时生效且重启保留；4. `[` `]` 调延迟；5. 换集字幕卸载提示；6. 全屏字幕可见；7. 拖拽 srt 进窗口加载；8. 未填 key 时在线搜索显示空态文案；9. 填假 key → 「key 无效」文案；10. 填真 key 搜到并加载（网络环境允许时）。

### 1.7 改动文件清单

新增：
- `apps/desktop/src/subtitle/convert.ts`、`decode.ts`（或并入 convert）
- `apps/desktop/src/subtitle/useSubtitle.ts`
- `apps/desktop/src/subtitle/providers/types.ts` / `opensubtitles.ts` / `assrt.ts` / `index.ts`（注册表 + `searchableProviders()`）
- `apps/desktop/src/subtitle/__tests__/convert.spec.ts`、`providers.spec.ts`
- `apps/desktop/src/components/SubtitleSearchModal.vue`

修改：
- `apps/desktop/electron/main.js`：新增 2 个 `ipcMain.handle`（对话框走 `showOpenDialogSafe`）
- `apps/desktop/src/views/Player.vue`：contextmenu 项、字幕按钮、composable 接线、销毁链
- `packages/shared/src/video/stores/player.ts`：5 个新字段
- `apps/desktop/src/views/Settings.vue`：playback 面板加字幕 section
- `apps/desktop/src/types/electron.d.ts`：补 2 个方法签名
- `apps/desktop/package.json`：`fflate`

### 1.8 实施顺序与风险

1. convert.ts + 单测（半天，纯函数先行）
2. decode + 本地加载 + overlay 渲染 + 销毁链（1 天）
3. IPC pick-and-read + 文件选择/拖拽入口（半天）
4. provider 抽象 + 假 transport 单测（半天）
5. OpenSubtitles/ASSRT 实现（先 curl 验 UA，1 天）
6. 设置页 + 偏好持久化 + 快捷键（半天）

风险：DPlayer 内部类名依赖（`dplayer-video-wrap`）已用版本锁定 + 运行时探测兜底；海外 API 网络可达性（国内直连不稳时 OpenSubtitles 可能超时——文案提示，不默认走代理探测链）；fflate 是唯一新依赖（零传递依赖）。

---

## 2. 设计二：磁力/种子播放（desktop，一周级）

### 2.1 目标与合规边界

只做「播放用户自己提供的 magnet/.torrent」：无任何站内搜索/推荐/资源发现入口；不解析种子内容语义；DHT 默认开但设置可关；torrent 任务历史不进云同步。

### 2.2 架构决策（含理由）

**D1：webtorrent 只在主进程跑，`rollupOptions.external` + 运行时动态 import。**
主进程 ESM（0.1），Electron 40 支持完整 ESM main。`vite.config.js:30` external 追加 `'webtorrent'`；main 进程内 `const { default: WebTorrent } = await import('webtorrent')`（运行时从 node_modules 解析；`build.files` 已含 `node_modules/**/*`，打包链路现成）。**不 bundle**——webtorrent 依赖树大且含可选原生模块（utp-native），rollup 打进去必坏。配套 `new WebTorrent({ utp: false })` 关 uTP，绕开原生模块的 asarUnpack 问题（v1 接受丢内网 uTP 提速）。

**D2：流服务用 webtorrent 自带 `client.createServer()`（Node 端零 controller），`listen(0, '127.0.0.1')`，并传 `hostname: '127.0.0.1'` 限制 Host 头（spike 验证行为）。**
文件 URL：`http://127.0.0.1:<port>/webtorrent/<infoHash>/<filepath>`，`torrent.files[i].streamURL` 直接可用；Range 支持 → DPlayer seek 可用。文件路径落在 `isDirect` 正则内（`.mp4` 等）→ 走 DPlayer `normal` 直链，无 HLS 参与。

**D3：全部能力走 IPC（渲染层无 Node）。**
invoke 通道 `zplayer:torrent:*`（命中现有 `zplayer:` 白名单前缀）；推送通道 `zplayer:torrent:event` **必须加进 `preload.cjs:39` `PUSH_CHANNEL_PREFIXES`**（这是本功能唯一必改的 preload 行）。

**D4：种子数据存 `userData/torrent-cache/<infoHash>/`（独立根，不进 zplayer-cache）**，避免被缓存导出（`zplayer-cache:export` 全量复制 `zplayer-cache`）误打包；路径校验逻辑照抄 `resolveCachePath`（main.js:765-774）另起 `resolveTorrentPath`。

### 2.3 IPC 协议

```ts
// ===== invoke（全部 zplayer:torrent: 前缀，命中现有 INVOKE 白名单）=====

// 解析 + 添加任务。magnetURI 与 torrentDataBase64 二选一。
'zplayer:torrent:add' {
  magnetURI?: string
  torrentDataBase64?: string      // .torrent 文件字节（pick-file 拿到）
  path?: string                   // 可选：期望播放的种子内文件路径（重播场景）
  opts: { dht: boolean, diskCapBytes: number }   // 渲染层设置 store 传入
} => Promise<TorrentTaskSnapshot>  // 含 files[]，见下

'zplayer:torrent:list'    {} => TorrentTaskSnapshot[]            // 含未完成任务的持久化快照
'zplayer:torrent:pause'   { infoHash } => TorrentTaskSnapshot
'zplayer:torrent:resume'  { infoHash } => TorrentTaskSnapshot    // 客户端销毁过则重建 client + re-add
'zplayer:torrent:remove'  { infoHash, deleteData?: boolean } => void
                          // deleteData=true 才删盘（torrent.destroy({ destroyStore: true })）
'zplayer:torrent:pick-file'    {} => { canceled: true } | { canceled: false, name, base64 }
                          // showOpenDialogSafe filters [*.torrent]；读字节回 base64（≤20MB 上限）
'zplayer:torrent:stream-url'   { infoHash, filePath } => { url: string }  // 拼装 + 校验 infoHash/filePath 归属

// ===== push（preload PUSH 白名单新增 'zplayer:torrent:'）=====
'zplayer:torrent:event' {
  type: 'metadata' | 'progress' | 'ready' | 'warning' | 'error' | 'removed',
  infoHash: string,
  name?: string,
  progress?: number,        // 0..1
  downloadSpeed?: number,   // B/s
  uploadSpeed?: number,
  peers?: number,
  downloaded?: number, total?: number,
  message?: string,
}
// progress 每 ≥1s 或 ≥512KB 变化推一次（对齐 download-progress 的节流推送先例 main.js:911）
```

```ts
interface TorrentTaskSnapshot {
  infoHash: string
  name: string
  status: 'fetching-metadata' | 'downloading' | 'paused' | 'ready' | 'error'
  progress: number
  downloadedBytes: number
  totalBytes: number
  downloadSpeed: number
  peers: number
  error?: string
  files: { path: string; name: string; length: number; isVideo: boolean; streamURL: string }[]
  addedAt: number
  lastAccessedAt: number
}
```

### 2.4 TorrentService（主进程，`apps/desktop/electron/torrent-service.js`）

独立文件，照 watch-room-server.js / tvbox-server.js 的「模块级单例 + start/stop/getInfo + main.js 只做 IPC 壳」结构：

```
ensureClient(opts)
  懒创建：await import('webtorrent') → new WebTorrent({ utp: false, dht: opts.dht !== false })
  server = client.createServer({ hostname: '127.0.0.1' })   // Node 端无 controller
  server.listen(0, '127.0.0.1') → 记录 port；退出时 server.close()

add(magnetOrBase64)
  1) magnet 输入：parseMagnetUri 校验（纯函数）——必须 btih xt（40 位 hex 或 32 位 base32），
     长度 ≤ 4KB；非法直接 throw 语义化错误
  2) 目标目录 userData/torrent-cache/<小写hex infoHash>（infoHash 白名单 [0-9a-f] 防穿越）
     建目录前 statfs 检查剩余磁盘 ≥ max(diskCapBytes 剩余额度, 1GB)（复用 zplayer-cache:disk-info 的 statfs 写法 main.js:1020）
  3) client.add(uri, { path: 目标目录 })
  4) 事件接线：torrent.on('metadata') → 广播 metadata + files[]（isVideo 按
     .mp4|.mkv|.webm|.avi|.mov|.m4v 后缀判定）；'download' → 节流广播 progress；
     'done' → ready；'error'/'warning' → 广播
  5) 元数据超时 90s 无 metadata → task.error('获取元数据超时：无可用 peer')，
     torrent 保留 paused，可手动 resume 重试

selectAndStream(infoHash, filePath)
  校验 filePath ∈ torrent.files（严格相等匹配，防穿越）→ file.select()（优先下载该文件）
  → 返回 file.streamURL（或 server URL 拼装）

LRU 清理 enforceDiskCap()
  触发时机：启动时 + 每次 add 后。扫描 torrent-cache 各 infoHash 目录大小，
  超 diskCapBytes（默认 10GB，设置可改）→ 按 lastAccessedAt 升序删除未在播放中的任务
  （remove({ destroyStore: true })），每次删后广播 warning 提示「已自动清理 <name>」

destroy()
  client.destroy()（内部停所有 torrent + server）→ before-quit 里与
  stopWatchRoomServer() 等并列调用（main.js:1969）
```

magnet 解析与 URL 拼装做成同文件导出的纯函数（`parseMagnetUri` / `buildStreamUrl`），供渲染层与单测复用（JS 文件 + vitest 直接测，desktop 已有 `shortcuts-service.test.js` 先例）。

### 2.5 UI 插入点与状态机

- **入口**：`Player.vue` 信息卡下方（cache-row 旁）加「磁力/种子」按钮 + `packages/app-core/src/views/Home.vue` 顶部工具区加同款入口（Home.vue:270 空态按钮不冲突）。两者打开同一组件 `apps/desktop/src/components/TorrentAddModal.vue`：`n-modal` 内 textarea 粘贴 magnet + 「选择 .torrent 文件」按钮。
- **等待元数据 UI**：Modal 内嵌状态条：`校验输入 → 连接 DHT/Tracker → 获取元数据 → 下载 x% (速度, peer 数) → 就绪`。事件全部来自 `zplayer:torrent:event` 推送（`electronAPI.on` 订阅 + unsubscribe）。
- **就绪后**：种子含多个视频文件时弹文件选择 `n-list`（按体积降序，默认最大者高亮）；选定 → `router.push({ path: '/player', query: { torrent: infoHash, file: <encoded filePath>, name } })`。
- **Player.vue 接线**：`onMounted` 检测 `route.query.torrent` → 走 torrent 分支：`useTorrentPlayer().attach(infoHash, filePath)` → `initPlayer(streamURL, 0)`（`handleRemoteChange` 先例，Player.vue:724）；隐藏选集/上一集/下一集/缓存按钮（torrent 模式 `isTorrent = computed` 统一 gate）；onUnmounted 调 `detach()`（pause 下载不删数据，回写 lastAccessedAt 供 LRU）。
- **队列管理**：`Settings.vue` 新增 `torrent` section（SettingsNav + `activeSection` 面板链，Settings.vue:516/633 模式）：任务列表（名称/进度/速度/peer/状态）、暂停/续传/删除（删数据需二次确认）、磁盘上限设置、DHT 开关、打开数据目录（单独 IPC `zplayer:torrent:open-dir`）。
- **store**：`apps/desktop/src/stores/torrent.ts`——`tasks: TorrentTaskSnapshot[]`（持久化 `infoHash/name/addedAt/lastAccessedAt/总大小` 元数据，**不持久化瞬时速度**）+ `settings: { dht: boolean, diskCapBytes }`。`persist: true`。**不注册进 `useSync`**（0.3 已核实其只收 site/favorite/history），另加防回归断言（2.8）。

### 2.6 安全与隐私清单

- 本地 server 仅 `127.0.0.1` + 随机端口 + `hostname` 限制 Host 头；DPlayer 连它属客户端→本地服务方向，合法。
- 「装源类逻辑不得指向私网」的既有反向约束不冲突：本功能的网络出口只有 webtorrent 的 P2P 流量（tracker/DHT/peer），没有「用户输入 URL → 主进程拉取」面；magnet 输入只被解析不内嵌 HTTP。
- magnet 校验（xt 格式/长度）防注入；infoHash 目录名白名单防穿越；streamURL 的 filePath 必须严格匹配 `torrent.files`。
- 隐私：torrent store 不进 `useSync`（未注册即不收集），并加单测断言同步载荷 key 集不含 torrent；种子历史仅本机。
- 不做内容发现：无搜索框、无推荐、无内置种子列表；文档与 UI 文案明确「仅播放用户自备的种子」。
- DHT 可关（设置项）；关闭后仅 tracker 模式（无 tracker 的磁力将无法连网，UI 明示）。

### 2.7 测试计划

单测（vitest，主进程纯函数层）：
- `parseMagnetUri`：合法 v1 hex / base32 / 多 xt / 无 xt 拒绝 / dn 中文解码 / 超 4KB 拒绝 / `&` 转义。
- `buildStreamUrl`：端口/路径拼装 + filePath 编码 + infoHash 白名单。
- 同步隔离：模拟 `collectLocal` 载荷断言无 torrent store id（guard test）。
- LRU：mock 目录大小表 → 断言删除顺序与播放中豁免。

集成验证清单（dev 真跑，用公开免费样本如 webtorrent 官方便利种子）：
1. spike 全链通；2. magnet 拉元数据 → 选文件 → 播放；3. 拖动进度条（Range seek）前后各一次；4. 暂停/继续；5. 删除任务（删/不删数据两态）；6. 磁盘上限触发 LRU；7. DHT 关闭后无 tracker 磁力的预期失败文案；8. 退出 app 进程无残留 node 进程、`torrent-cache` 目录可见；9. `pnpm build:win` 产物安装后全链复验（file:// 生产态 + 127.0.0.1 视频加载）；10. Settings 列表重启后任务还在（可续传）。

### 2.8 改动文件清单

新增：
- `apps/desktop/electron/torrent-service.js`（+ `torrent-service.test.js`）
- `apps/desktop/src/composables/useTorrentPlayer.ts`
- `apps/desktop/src/stores/torrent.ts`
- `apps/desktop/src/components/TorrentAddModal.vue`

修改：
- `apps/desktop/package.json`：`webtorrent`（dependencies）
- `apps/desktop/vite.config.js:30`：external 加 `'webtorrent'`
- `apps/desktop/electron/preload.cjs:39`：`PUSH_CHANNEL_PREFIXES` 加 `'zplayer:torrent:'`（INVOKE 白名单无需动）
- `apps/desktop/electron/main.js`：IPC 壳 + `before-quit` 加 `stopTorrentService()`
- `apps/desktop/src/views/Player.vue`：torrent 分支 + UI gate
- `apps/desktop/src/views/Settings.vue`：torrent section
- `packages/app-core/src/views/Home.vue`：入口按钮
- `apps/desktop/src/types/electron.d.ts`：补签名

### 2.9 实施拆分（每步可独立验证）

- **步骤 0 spike（半天，验证后即删码）**：装 webtorrent → external → main.js 临时 `ipcMain.handle('spike:torrent')` 起 client + server + add 官方便利种子 → curl streamURL 验 200/206 Range → 渲染层 DPlayer 临时播一次。spike 必须回答的 5 个问题：v2 在 Electron 40 主进程能否 import；`createServer({ hostname })` 是否按预期拒外部 Host；`streamURL` 形态；mkv 样本能否播；打包（`build:win`）后 external 解析是否正常。
- **步骤 1（1.5 天）**：torrent-service.js 骨架 + 纯函数单测 + main.js IPC 壳 + before-quit。
- **步骤 2（1 天）**：useTorrentPlayer + TorrentAddModal + Player.vue torrent 分支（最小可用：粘贴 magnet → 等 → 播）。
- **步骤 3（1 天）**：Settings 队列管理 + 磁盘上限 LRU + 打开目录。
- **步骤 4（1 天）**：打磨与打包验证：进度节流参数、错误文案、Home 入口、build:win/build:mac 全量回归、体积记录。

### 2.10 风险与开放问题（诚实列出）

| 风险 | 说明与缓解 |
|---|---|
| webtorrent 在 Electron 主进程的兼容性 | v2 ESM + Electron 40 理论可行，但 node 端依赖树未在 Electron 验证过 → 步骤 0 spike 一票否决项；若主进程失败，备选方案是**独立 utilityProcess**（Electron 官方子进程机制）跑同一 service，IPC 面不变，只换宿主——协议已按进程无关设计 |
| 杀软误报 | DHT UDP 流量 + 无签名安装包可能触发 Windows Defender/SmartScreen 提示；本仓库无代码签名配置，属既有风险被放大；缓解：文档说明 + 可选设置默认隐藏入口 |
| mkv/编码兼容 | Chromium 对 mkv(h264/aac) 一般可播但非承诺；HEVC 依赖硬件/系统；AVI/RMVB 基本不可播 → 文件列表对不可播后缀标灰并注明 |
| 打包体积 | webtorrent 依赖树约 +15~25MB 解包 / +3~6MB 安装包（估算，步骤 4 实测记录） |
| 元数据无 peer 卡死 | 90s 超时 + 可重试 + 文案「该种子当前无人做种」 |
| 观影室/小窗不覆盖 | torrent 流不广播观影室、不交小窗（detach 即停），v1 明示限制 |
| 深链扩展（开放问题） | `zplayer://torrent?url=magnet:...` 需放宽 main.js:1841 的 http/https 白名单并单独校验 magnet scheme，v1 不做 |
| 限速（开放问题） | 上传/下载限速 v1 不做（webtorrent 有 throttling 方案，后续版本再评估） |

---

## 3. 两功能实施顺序建议

**先做字幕（约 4 天），再做 torrent（约 5 天+）**，理由：

1. 字幕无新重依赖、无主进程常驻资源、风险面小，可独立发布一版验证全链（IPC/dialog/Naive 弹窗/持久化）约定；
2. 字幕先落地的 `pick-and-read` IPC、`Settings.vue` 新 section 模式、`electronAPI.on` 订阅封装，torrent 直接复用；
3. torrent 的 spike（步骤 0）可与字幕步骤 3-5 并行跑（半天出结论），若 spike 失败改 utilityProcess 方案不影响字幕交付；
4. 两者唯一交叉点是 Player.vue——字幕先改完并回归，torrent 分支再加，避免同文件两功能同时改的冲突。

## 4. 验收标准

**字幕**：
- AC1 三个格式样例（UTF-8 srt / GBK srt / vtt）加载渲染正确、无乱码、无控制台报错；
- AC2 字号/延迟/语言偏好重启保留；`[` `]` 调延迟生效；
- AC3 未配任何 key 时在线搜索为诚实空态；配假 key 得到「key 无效」；连续网络失败不产生跨会话负缓存（重试可恢复）；
- AC4 换集卸载字幕有提示；全屏可见；小窗/观影室行为与文档一致；
- AC5 `convert.spec.ts` + `providers.spec.ts` 全绿，`pnpm lint` / `pnpm typecheck` 通过。

**torrent**：
- AC1 spike 五问全部有结论且全链（含 build:win 产物）可播可 seek；
- AC2 磁力/文件两条输入路径 → 元数据 → 选文件 → 播放全流程可用；暂停/续传/删除（含删数据）符合 2.5 定义；
- AC3 本地流服务仅监听 127.0.0.1 随机端口（`netstat` 验证）；magnet 非法输入被拒；streamURL filePath 不可穿越；
- AC4 磁盘上限触发 LRU 自动清理并提示；退出进程无残留、client 已销毁；
- AC5 torrent 任务数据不出现在 WebDAV/Gist 同步载荷（guard test 绿）；UI 无任何内容发现入口；
- AC6 `torrent-service.test.js` 全绿；打包体积增量记录在案。

## 5. mobile 端待验证注记

- yb-video（iframe 内部 HTML 播放器）的字幕能力未验证：其内部 `<video>` 是否暴露 track/字幕注入点、iframe 通信面是否支持，均待真机核实后才谈迁移；本设计的 `convert.ts` 纯函数届时可整体搬 `packages/shared/src/video/subtitle/`。
- torrent 能力明确**不做** mobile 端（uni-app 逻辑层无 Node）。

## Sources

- [WebTorrent API docs (docs/api.md)](https://github.com/webtorrent/webtorrent/blob/master/docs/api.md)
- [WebTorrent 官方文档站](https://webtorrent.io/docs)
- [webtorrent npm](https://www.npmjs.com/package/webtorrent)
