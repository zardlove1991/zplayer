# mygo-cloudmusic 深挖调研（2026-11）

> 对标对象：[egoist/mygo-cloudmusic](https://github.com/egoist/mygo-cloudmusic) — Go + MyGo 原生（无 WebView）网易云音乐桌面客户端。
> 本文档是调研沉淀 + 改进项依据；P0 批次实施计划见 `docs/superpowers/plans/2026-11-02-music-experience-mygo-parity.md`。
> 源码快照：`/tmp/mgc/`（如还在）。行号以 2026-11-02 main 为准。

## 1. 项目定位与架构

- 单源网易（无跨源），自研播放链路：`download`（边下边播）→ `stream`（go-mp3 / FLAC 解码）→ `audio.Player`（系统输出）。
- 双通道 API：
  - **web API**（`music.163.com/api/...` 明文，匿名）— 部分浏览/搜索接口。
  - **eapi**（`interfacepc.music.163.com/eapi/...`，AES-128-ECB，key `e82ckenh8dichen8`，伪装 PC 客户端）— 登录/日推/喜欢/FM/逐字歌词/VIP 取流**必须**走这里。
- 测试文化值得注意：`internal/app/` 下 40+ 个 `_test.go`，UI 逻辑大量可测（MyGo 的 post/invalidate 分离让 UI 逻辑可以无窗口跑）。

## 2. zplayer 已比它强的（不重复建设）

跨源搜索/换源兜底播放、跨源歌词 6 源降级、MusicFree 插件引擎、MV（B 站）、显式下载、WebDAV 同步、三端（mobile/desktop/tv）、播放请求 seq 守卫（对齐它的 gen 计数器思想）。

## 3. 它有而 zplayer 没有的（改进项）

### 3.1 eapi 伪装完整化 + device ID（P0）

`internal/netease/eapi.go:36` `eapiClient`（os=pc / appver=3.1.17.204416 / osver=Win10-build-19045 / channel=netease）+ `eapiPost` header（versioncode=140 / buildver=unix 秒 / resolution / requestId / `__csrf`）。

**device ID**（`eapi.go:52`）：52 位大写 hex，首装生成、存 userData 文件（注释明说：非机密不进 keychain；"NetEase trusts a device it has seen before"）。

zplayer 差距：`netease.ts` getEAPIDownloadUrl 的 header 是**硬编码 JSON 字符串**（`deviceId:"pyncm!"`、appver/osver 空），且作为字符串嵌入 payload 会被二次 JSON 转义——伪装实际未生效。zplayer 已在做 IP 伪装对抗风控（CN_IP_RANGES），device ID 是同一战场的另一半。

### 3.2 VIP 试听拦截（P0，现存隐性 bug）

`netease.go:436`：响应 `freeTrialInfo` 非 null → 判不可播（无 VIP 会话时网易给 VIP 歌下发 30s 试听 URL）。

zplayer 差距：`getEAPIDownloadUrl` 拿 `data.data[0].url` 即返回——**试听 URL 会被当正常歌播**，听 30s 断，用户与跨源兜底都误判"成功"。

### 3.3 取流元数据：gain/peak（音量均衡，P0）

eapi `song/enhance/player/url/v1` 响应自带 `gain`(dB) / `peak`(0-1)——ReplayGain 风格响度数据，**zplayer 目前拿到 URL 就把其余字段丢了**。

消费算法（`player.go:508-531`）：

```go
normPreamp = 4                                    // 网易归一后偏安静，整体抬 4dB
g = 10^((gain+4)/20); g = min(g, 1/peak)          // 峰值上限防削波
实际音量 = userVolume² × g                          // v² 感知曲线
```

### 3.4 淡入淡出 + seek 防爆音（P0）

`fade.go`：暂停 180ms 淡出再 pause、续播 260ms 淡入；cos easing（`0.5-0.5cos(πt)`）；8ms tick 独立 goroutine；被新 fade 超越时 gen 计数器中止。`player.go:463` seek：pause → 30ms gap → seek → play（防硬切咔哒声）。

uni 语境适配：H5 `<audio>.volume` / APP `InnerAudioContext.volume` 都支持赋值动画；APP 端 seek 本来就是 stop→play 重建，只需起播后短淡入；rAF 在 APP 逻辑层不可用，用 `setInterval(16ms)`。

### 3.5 逐字歌词 YRC（P0）

数据：`netease.go:460` Lyrics() — weapi `/api/song/lyric`（lrc+tlyric，zplayer 已有）+ **eapi `/api/song/lyric/v1`（yrc 字段，仅客户端 API 下发）**，参数 `{id, cp:false, tv:0, lv:0, rv:0, kv:0, yv:0, ytv:0, yrv:0}`。

解析（`lyrics.go`）：

- `parseYRC`：行 `[startMs,durMs]`，词 `(startMs,durMs,0)文本`；**词间空格并入前词**。
- `SpreadWords`（无 YRC 降级）：CJK 单字成词、拉丁串按空格；按"有效字数"比例分配行时长的 **85%**（留换气 15%）。
- 翻译挂载：按时间**就近匹配（容差 1.5s）**且只填空行——YRC 行时间与 LRC 有偏差，不能按行号对齐。

zplayer 差距：歌词体系（字号/偏移/3D 倾斜/翻译/跨源兜底）已完整，缺"字"级别。QQ 音乐有同能力的 qrc，后续可按同构接口扩。

### 3.6 搜索建议（P0）

`search_suggest.go`：GET `/api/search/suggest/web?s=`（明文 web API），返回 songs/artists/albums/playlists + `order`（网易给的类型权重序）。交互（`ui_suggest.go`）：220ms debounce；结果截 10 条按 order 排；第一项固定"搜索 'q'"；空 query 显示搜索历史 + 清空按钮；建议项可直达歌手/专辑/歌单页。

zplayer 差距：有搜索历史（music-search-history store + 搜索页默认态），无输入联想。

### 3.7 已播缓存（P1，Plan B 素材）

`player/cache.go`——"播放即缓存"（非显式下载）：

- 文件 `<id>-<level>.mp3|flac` + `<id>-<level>.json`（meta：url 之外全部字段**含 gain/peak/size**，命中时连音量均衡一起还原）。
- **LRU 用文件 mtime**：命中/播放时 `os.Chtimes` 刷新，零索引文件。
- 单文件 > limit/4 不缓存（避免挤掉太多）；`.part` 下载中文件退出残留 1h 后清理。
- **白名单校验**（0.1.19 安全修复）：level ∈ Levels 且 ext ∈ {mp3,flac} 才允许落盘——防接口异常字段把文件写到缓存目录外（路径穿越）。
- **lookup 音质升级命中**：请求 standard 时循环 `Levels[at:]` 向上找已缓存档，避免重复下低质。
- `download`（`stream.go:27`）：读写双方 cond 同步，读端等到字节到达才返回（真·边下边播）；磁盘写失败自动降级内存；users 引用计数支持第二解码器共享（转写复用）。

uni 语境适配：`InnerAudioContext` 只吃 URL，做不了 cond 型边下边播；可行形态是"起播成功后后台整曲入队下载（复用 zplayer 现成 cache-video/enqueue + music-download 磁盘结构）+ 下次播放离线优先"，zplayer 的离线优先分支（`useMusic.ts:116`）已经存在，等于只差"自动入队 + LRU 上限"。

### 3.8 扫码登录 + MUSIC_U 会话（P1，Plan C 素材）

`auth.go`：

- `QRKey`：eapi `/api/login/qrcode/unikey` `{type:3}` → unikey；登录 URL `https://music.163.com/login?codekey=<unikey>`。
- `QRCheck`：eapi `/api/login/qrcode/client/login` 轮询；状态码 **800 过期 / 801 等待 / 802 已扫待确认（带 nickname）/ 803 确认（cookie 落 MUSIC_U）**。
- 会话 = `MUSIC_U` + `__csrf` 两个 cookie，存系统 keychain（dev 构建存文件，避免每次重签名触发 keychain 弹窗——细节值得抄）。
- eapi 请求把 jar 里的 MUSIC_U/NMTID/__csrf **同时注入 header 与 Cookie**（`eapi.go:94-117`）。

登录解锁面：日推（`/api/v3/discovery/recommend/songs`）、我喜欢（eapi `/api/song/like/get`）、私人 FM、心动模式、云盘歌单、评论、跨设备播放记录。

zplayer 落点：eapi 加密/注入点（setPlatformHttp）现成；设计难点在 H5（/__proxy/ 带 cookie）/APP（手动 header）双端一致 + 本地收藏（music-favorite）与云端喜欢的关系。

### 3.9 私人 FM + 心动模式（P1，Plan C 素材，依赖 3.8）

API（`radio.go`）：FM `/api/v1/radio/get` `{mode: DEFAULT|FAMILIAR|EXPLORE, limit:3}`；垃圾桶 `/api/radio/trash/add`；心动 `/api/playmode/intelligence/list` `{songId, startMusicId, playlistId, type:'fromPlayOne', count:1}`（心动以"我喜欢歌单 id"为种子，`SpecialType==5` 识别）。

**队列 feed 模式**（`player.go:176-285`，本期最值得整段借鉴的架构）：

- 剩余 **< 2 首**时预取 feed（`at < len(order)-2` 失败即触发 refill），衔接零空隙。
- `radioGen` 计数器丢弃过期 feed 结果；`appendTracks` 按歌 ID 去重；`EndRadio` 截断队列但当前歌播完；`awaiting` 状态处理 feed 断供（toast + 停）。
- feed 内 VIP 重试：`radioFeed` 拿到的批次全不可播时最多重拉 3 次（`ui_radio.go:82`）。
- Session 序列化带 `Radio` 名，重启可恢复 FM 上下文（`session.go:92` AttachRadio）。

### 3.10 播放体验杂项（P0/P1 顺手项）

- **Prev 语义**（`player.go:401`）：点上一首直接播上一首，**不**先回当前曲开头（"once a few seconds in, going back to its start only kept the listener pressing twice"）。
- **自动跳过不可播**（`player.go:573` loadSkipping）：错误分级（VIP 歌/付费节目不同文案）+ skipped 计数防死循环。zplayer 的跨源兜底是更强形态，但**队列内连播**时可以两者结合：原源失败 → 跨源兜底 → 仍失败跳下一首（现在 zplayer 停在原地）。
- **封面 CDN 缩放**：`Sized(pic, 600)` = `?param=600y600`——zplayer netease 已有 300y300，**其余源（kugou/kuwo/migu…）封面是否做了等效缩放未审计**，值得后续检查。
- **封面内存 LRU 64MB**（0.1.24）：CHANGELOG 明确"隔多久回来都不重新加载"。
- **每日 6:00（北京时间）刷新日推**（0.1.14）：跨天定时重拉。
- **系统 NowPlaying/媒体键**（`player.go:83`）：desktop 已有 Media Session；mobile APP 后台播放是另一个话题（setBackgroundAudioManager，单独立项）。

### 3.11 播客本机转写字幕（P2 观察）

`internal/speech/`：sherpa-onnx（Silero VAD 切段 + Qwen3-ASR 转写），音频不出本机；第二解码器共享同一 download（`OpenAudio`/`openShared` 引用计数）。zplayer audio 模块（听书/播客）的差异化方向，desktop Electron 可行、mobile 不现实。**本期不做**。

## 4. 不照搬清单

| mygo 实现 | 不搬原因 |
|---|---|
| MP3 CBR seek（preroll 4 帧 / findFrame 帧头双确认） | zplayer 不自实现解码器，引擎层不可达 |
| `cond.Wait` 阻塞式边下边播 | `InnerAudioContext` 只接受 URL；退化为"起播 + 后台预下载" |
| FLAC 流式解码 / 离线 FFT 频谱 | 同上；desktop 若做律动用 `AnalyserNode` 实时版更简单 |
| MyGo 原生 UI / 刘海播放器 / 选歌封面墙 | 平台特性 |
| 系统 keychain 存会话 | 双端各走各的（desktop Electron safeStorage / mobile uni storage + 可加密），Plan C 再定 |

## 5. 优先级结论（→ 计划映射）

| 批次 | 项 | 计划 |
|---|---|---|
| **P0（本期）** | 试听拦截 / eapi+device / gain·peak 音量均衡 / 淡入淡出 / YRC 逐字歌词 / 搜索建议 | `docs/superpowers/plans/2026-11-02-music-experience-mygo-parity.md`——**已完成（2026-11-03，T1-T13 全量落地）** |
| P1-a | 已播缓存（播放即缓存 + LRU） | Plan B（素材 §3.7） |
| P1-b | 扫码登录 → 私人 FM/心动模式 | Plan C（素材 §3.8/§3.9） |
| P2 | 播客转写 / 律动频谱 / 后台播放 | 观察 |
