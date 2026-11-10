# MarcoMovie 二轮深挖调研报告（全仓四路）

> 状态：调研完成，待用户拍板落地批次
> 日期：2026-11-11（仓库快照 commit `e435f461`，2026-11-10 23:08）
> 方法：clone 全仓（android 203 Java + flutter 162 dart + lite 15 + shared catpaw）后四路并行深挖（播放链路 / 引擎源体系 / UI·UX 全端 / 工程层），每路结论均经 zplayer 侧 grep 实证；关键正确性结论（Tauri URI 改写缺口 / update-service 现状 / tvbox 无 URL 去重 / Detail 无倒序）由主会话二次 grep 复核。
> 前作：`docs/TV-REMOTE-UX-SPEC.md`（第一批，TV 遥控交互三 Task 已定稿）——本轮已对其 Task A 打精度补丁（见 §2）。

---

## 1. 总判定

MarcoMovie 是 FongMi TV 生态基因的**原生 Android 多端播放器**（android TV/手机双包 + flutter Win/macOS/iOS + Android 4.0+ lite 版，GPL-3.0，单人高频发版——近 3 天 8 个版本）。核心结论：

1. **架构同构性极高**：zplayer 的「shared 纯 TS 逻辑 + 双壳共享渲染层」与 Marco 的「shared/catpaw 脚本语料 + 双原生宿主」是同一问题的同构解，zplayer 更类型化。无架构迁移理由。
2. **zplayer 架构性领先的确认**：直播 EPG+catchup+DVR+点播搜索兜底（Marco 全仓无 EPG）、`markHealthy` frag-buffered 健愈判定、跨源聚合搜索（逐源死线+健康停用阶梯+换源测速）、详情竞态守卫（detailSession）、云同步 18 域。这些 Marco 没有或更弱。
3. **Marco 值得拿走的是「小而硬」的件**：TV 遥控交互细节、TV 搜索体验、详情预取、发布侧证据链。大件（解码扩展、磁力流播、安卓插件宿主、lite fork、图片管线、TLS 桥）要么被 zplayer 的 WebView 架构天然覆盖，要么与红线冲突——全部排除。
4. **一处 zplayer 真实正确性缺口被发现**：Tauri 壳 m3u8 改写不处理 `URI="..."` 属性（§3.1 P0）。

## 2. 第一批 SPEC 核对结论（已落盘 SPEC）

二轮核对确认 SPEC Task A 对 SeekGesture 的转译**准确**（积分常量 HOLD_DELAY_MS=500 / TAP_STEP=15s / BASE=30 / ACCEL=30 / MAX=240 / RAMP=7s 全部与源码一致，数值表逐点正确），但漏了 4 条实现细节，已补进 SPEC：

| 补丁 | Marco 依据 | 内容 |
|---|---|---|
| ① 方向切换打断 + 任意非横向键先提交 | `PlaybackController.java:1614,1834-1838 / :1791-1792` | 反向 fresh keydown → 从当前 preview target 重启（加速度归零）；长按中按 ↑↓/Enter/Menu 先 `end(true)` 提交再走各自逻辑 |
| ③ HUD speed<1 显示「15 秒」 | `PlaybackController.java:1636-1639` | HUD 的「松开跳转」文案在 speed<1 时应显示「15 秒」（对齐 previewSeek，500ms 内积分位移为 0，显示「0 秒/秒」是错的） |
| ④ 可选：timeline 联动预览 | `:1627-1645` | 长按期间底部进度条实时预览 target（可选增强，TV progress-only 模式为可选优化） |
| ⑤ Escape 语义 | `:1791-1792`（Back=discard） | 初版按 Back=discard 映射 zplayer Esc → 改丢弃；**自审修正：zplayer Esc/GoBack 实际语义=唤出控制条（Player.vue:223），映射对象应为 Marco 的唤出条键（commit 类）——已回退为 `end(true)` 提交，语义待用户终审** |

> 注：本表在汇总时压缩为四行（①②合并），SPEC 内为五处编辑（实现要点第 5/6 条 + 接线第 1 条 + 边界表三行 + HUD 模板）。

## 3. 借鉴点分级清单

### 3.1 P0 正确性修复（建议立即做，S 成本）

| # | 问题 | Marco/对拍证据 | 落地方案 | 成本 |
|---|---|---|---|---|
| P0 | **Tauri 壳 m3u8 `#EXT-X-KEY/#EXT-X-MAP` 的 `URI="..."` 相对地址不重写**（`stream_protocol.rs:133-135` 注释自认「本期不重写」），AES-128 加密 m3u8 + 相对 key URI 在 Tauri 壳会拿到 `zplayerstream.localhost` 域下的错误解析路径 → 加密源直接坏 | share-server.js `rewriteM3u8ToProxy`（:184-194）已有同款实现可对拍（注释行 `URI="([^"]*)"` → resolveHttpUrl 绝对化）；Marco LiteMediaProxy.java:380-398 同款。share-server 与 Tauri 构成三方不一致（share-server ✓ / Marco ✓ / Tauri ✗） | `absolutize_m3u8` 对 `#` 行加 `URI="([^"]*)"` 相对→绝对替换（对齐 absolutize_m3u8 现有语义：产出上游绝对 URL，非 share-server 的代理包装；绝对 URI 原样保留）；loader 三键链（bridgedFragment）自动包装受益，单测补 EXT-X-KEY 相对/绝对两例 | S |
| P0-补 | 代理逐跳重定向头重算 + https→http 降级拒绝（LiteMediaProxy.java:249-280/:412-421） | Tauri reqwest 内部跟随 5 跳一套头，防盗链源经重定向丢头 | `redirect::Policy::none()` + 手动循环逐跳 host-policy 判定 + 降级拒。需回归测试普通源 | M |

### 3.2 第一梯队：S 成本高价值小件（第二批候选，可独立 commit）

TV 交互小件（可进下一批 TV SPEC）：

| # | 借鉴点 | Marco 依据 | zplayer 现状（已验证） | 落地方案 | 成本 | 价值 |
|---|---|---|---|---|---|---|
| S1 | **TV 分类/线路焦点跟随切换**（120ms dwell + removeCallbacks 取消 + 双重守卫；加强版=线路胶囊加「350ms 横向意图门」） | HomeScreen.java:859-882 / DetailScreen.java:685-725 | Home.vue 分类 tab 纯 Enter 切换；useTvFocus 无 dwell | `useFocusDwell` composable（watch 焦点 + 120ms 延时 + 仍聚焦才 click）；先只接 Home 分类栏 | S | **强**（TV 遥控核心手感缺口） |
| S2 | **三击 ↑ 回顶**（1s 窗 3 击离散 DOWN、repeat 归零、非 UP 键 reset、仅首页） | HomeKeyTracker.java（29 行）+ MainActivity.java:1663-1678 | useTvFocus 无多击逻辑 | useTvFocus keydown 分发处加 ~12 行计数器，仅首页路由生效 | S | 中 |
| S3 | 直播**数字选台**（0-9 累积 + 按频道总数位数自动重置 + 1200ms 无输入提交 + 屏上频道号 overlay「P12」） | LiveController.java:356-415 + LiveSession.java:26-45 | LivePlayer 共享内核无数字选台（grep digit 0 命中）；OSD/换台基建已有 | app-core LivePlayer 增数字输入模块，复用 osdText 显示「P12」 | S-M | 中 |
| S4 | 直播 **CHANNEL_UP/DOWN 硬件键** | LiveController.java:397-402 | TV LivePlayer onTvKey 仅菜单键 | TV onTvKey 增 ChannelUp/ChannelDown case → step（不建议绑 ↑↓——与 EPG 焦点导航冲突） | S | 中 |
| S5 | **HTTP 状态特判错误文案**（401/403/404/410 → 人话） | PlaybackFailure.java:16-17 | describeHlsError 不看 HTTP 状态；hls.js networkError data.response.code 可得 | usePlaybackRecovery 补 HTTP 状态文案分支 HTTP 状态文案分支（hls.js networkError data.response.code 可得，401/403=「访问被拒，链接可能失效或需登录」/404/410=「播放链接已失效」） | S | 中 |
| S6 | **seek 后进度回跳补偿**（3.5s 内实际位置离目标 >2.5s 就显示目标） | PlaybackControls.java:40-53 recordUserSeek + displayPosition | desktop 时钟直接读 video.currentTime，手动 seek 后进度条会肉眼回跳 | desktop Player.vue seek 处记录 lastSeekTarget，时钟渲染套用补偿（换集清状态） | S | 中 |
| S7 | **详情预取 + 短 TTL 缓存**（历史卡 focus-dwell 500ms 触发；DetailCache 5min/24 条/1MB 双上限 LRU；single-flight 合并；epoch 进缓存键；只存原始响应不存播放 URL） | SourceController.java:247-301 + DetailCache.java + HomeScreen.java:644-666 | Detail.vue 有 detailSession 守卫但无预取无缓存 | shared video 层 `detailCache.ts`（TTL 5min + 上限 20 + engine 版本进 key）+ 历史卡 dwell 500ms 触发；emby/t4-drpys 等动态源跳过（投机请求绝不触发引擎冷启动） | M | **强**（进详情体感 -0.5~2s） |
| S7b | （顺手）选集**正倒序切换**（倒序感知区间标签）+ 浏览位置独立于播放位置 | DetailScreen.java:742-753 + EpisodeSelection.java | Detail.vue 已有 50 集区间 chips/步进器，无倒序（grep 验证） | Detail.vue 加 order pill + displayedEpisodes 翻转；activeRangeIndex 按 videoId+flag 弱缓存 | S | 中 |
| S8 | **订阅同 URL 幂等更新** | ConfigLibrary.remember（同 id 原位替换） | tvbox.ts addSubscription 无 URL 查重（grep 验证） | addSubscription 按 URL 查重 → 已存在走 updateSubscription + resync | S | 中 |
| S9 | mobile **剪贴板一键导入**（读剪贴板 + ZIP/JSON/M3U 自动分型，M3U 嗅探转 live 导入） | MobileShell.java:349-423 | source-edit 有粘贴面板，无自动读剪贴板（uni.getClipboardData 全仓零命中） | source-edit 加「读取剪贴板导入」按钮 + 分型导入 | S | 中 |
| S10 | **海报 URL 尺寸升级**（doubanio s_ratio→m_ratio、tmdb w185→w500、bili 剥 @） | ImageLoader.java:313-372 | DiscoverRail/hero 用小图发虚 | shared 纯函数 upgradePosterUrl，hero/DiscoverRail 接入，失败走既有 @error 回退 | S | 弱/中 |
| S11 | share H5 观看页**长按 2× 倍速**（600ms → 2× + HUD，touchend 还原） | TouchPlayerGesture.java:135-149 | share watch 页有双击 ±10s 无长按倍速；mobile 主页 yb-video iframe 黑盒不可注入 | share-server watch 页模板加长按倍速 | S | 中 |

### 3.3 第二梯队：M 成本立项候选

| # | 借鉴点 | Marco 依据 | zplayer 现状 | 落地方案 | 成本 | 价值 |
|---|---|---|---|---|---|---|
| M1 | **TV 拼音搜索**（屏上网格键盘 + 全拼/首拼/Viterbi 切词 + 运行时学习片名变体 + ≤3 路并行搜索） | PhoneticSearchIndex.java + PinyinKeyboardModel.java + assets/search 1.36MB 词典（Unihan/rime，license 干净） | TV Search.vue 是 NInput 系统输入法（`apps/tv/src/views/Search.vue:202`），遥控器中文输入体验差 | 词典入 tv assets + 算法移植 pinyin-index.ts（纯算法 TS 化 ~250 行）+ 网格键盘接 useTvFocus 网格导航 + prefer() 频次 localStorage；`searchTerms()` 接 crossSourceSearch siteFilter 缝 | M | **强**（TV 搜索是高频主路径） |
| M1-注 | Agent 3 曾判「系统 IME 已工作」→ 不做；但二轮核对（主会话）：TV WebView 系统输入法体验是 zplayer TV 最痛交互缺口之一，词典 license 干净、纯算法移植成本 M，**维持「强」判定，立项待拍板** | — | — | — | — | — |
| M2 | **TV 扫码收配置**（TV 起局域网 HTTP 服务 + 二维码，手机浏览器推配置 URL，TV 自拉；六道门：LAN 对端/Host 头防 rebinding/Origin/随机路径/一次性/5min TTL） | ConfigTransferServer.java | TV 已有 DesktopPairingPanel（依赖桌面端）——纯 TV 无推送通道 | TV Capacitor 自写原生 HTTP 插件 + QR 组件下沉 app-core；照 Marco 传 URL 不传内容 | M-L | **强**（补齐纯 TV 安装场景） |
| M2-注 | 原生插件是主要成本；若无 Capacitor 插件能力预算，可先做「TV 显示局域网地址 + 手机访问」的轻量形态（仍需原生服务，不可省） | — | — | — | — | — |
| M3 | 搜索**按源 chips 过滤 + 单源重试 + 结局分型空态** | GlobalSearchScreen.java:915-920/:810-856/:1080+ | use-cross-search-session 有状态条 + 整轮重试，无按源过滤/单源重试 | 会话层加 activeSourceFilter + per-source retry（走既有 ↻ 通道单源化）；空态按 timedOut/failed/disabled 分文案 | M | 中 |
| M3-注 | 过滤视图不进共享轮次（不动 flight key 语义）；同词结果短时复用（2h）可选 | — | — | — | — | — |
| M4 | **长按快进 progress-only 模式**（长按期间 TV 控制条整体隐藏只留进度条行 + 另右上 seekHint） | PlayerChrome.setProgressOnlyMode | TV 控制条遮挡 | Task A 可选增强，随 Task A 一起评估 | S-M | 弱/中 |
| M5 | 播放**诊断面板**（视频/音频 mime + codec + buffer + 首帧耗时） | MoviePlayer.java:927-985 | 无播放信息面板 | 设置或右键菜单「播放信息」；Web 端拿不到解码器名但有 mime/level/buffer | S-M | 弱 |
| M6 | 桌面「导出诊断」环形缓冲（IPC 错误/服务启动失败/脱敏原则注释） | AppLog.java | 仅 console | 设置页加导出诊断 | S-M | 中 |
| M7 | 更新**双源回退** + 状态持久化 + 启动恢复文案 | UpdatePolicy.java:14-36 + UpdateManager.java:57-91 | update-service.js 已是 electron-updater 全链（AGENTS「只检查提醒」描述已过时，需顺手更新 AGENTS.md）；单 feed 无兜底 | checkForUpdates catch 后切备用 feed 重试一次；状态落 userData；借「上次安装未完成，当前版本仍可使用」句式 | S-M | 中-强（国内 GitHub 不稳定高频痛点） |
| M7-注 | AGENTS.md 播放历史进度段落顺手更新 electron-updater 描述 | — | — | — | — | — |

### 3.4 发布侧三件套（S 成本，信任与可追溯）

| # | 借鉴点 | 落地方案 | 成本 | 价值 |
|---|---|---|---|---|
| F.1 | 合规文档 | 补 SECURITY.md（私有漏洞报告入口）/ DISCLAIMER.md（内容责任声明）/ PRIVACY.md（数据清单式：sync 域清单/登录凭据仅本机/分享服务的 LAN 边界） | S | 强 |
| F.2 | 发布审计 | 建 docs/releases/ 模板（重要版本写：修复/验证范围/边界声明/构建提交 SHA/CI run 链接/测试计数） | S/版 | 强 |
| F.3 | pansou provenance | build-pansou.mjs 构建后写 provenance.json（repo/commit/toolchain/per-target sha256）入 git（二进制仍不入）+ release 附 sha256 清单 | S | 中-强 |
| F.4 | 公开内容守卫 | 轻量 guard 脚本进 CI：扫 tracked 文件真实源 URL/凭据模式（zplayer 源清单不入仓，风险面比 Marco 小） | M | 中 |

### 3.5 绑定大决策：csp JS 源支持（一起立项或一起不做）

Agent 2 核心论证：zplayer 若未来支持 csp JS 源（TVBox 生态占比最大的源类型），则 **proxy:// 本地代理 ABI 是硬前置**——csp 爬虫的播放地址相当比例是 `proxy://do=xx&url=...` 形态（防盗链转发/解密流/合成 m3u8），渲染层直喂 DPlayer/hls.js 忞然失败；zplayer 现有传输缝（session.webRequest / Tauri 流桥）都是纯转发不执行源逻辑。零件齐：LOCAL_SERVICE_PORTS + local-service-kit + drpy-gateway 会话表。WebResolver 式网页嗅探（Electron webRequest 拦截 + 30s 死线）与 proxy:// 属同一决策——**建议一起立项或一起不做，单做嗅探不解 proxy:// 反而制造半可用状态**。

### 3.6 明确不做总清单（理由已在各路报告，此处汇总）

- **引擎层**：DexClassLoader 安卓插件宿主（无 DEX 环境）；磁力流播 jlibtorrent（WebView 无 BT 栈、法律风险、红线已排除非 http 集）；嵌入式 Node/libnode（zplayer utilityProcess 沙箱更优）；quickjs_engine 引入（不引入第三 JS 引擎）；Skulpt Python-in-QuickJS；GuardEngine 插件移植适配器体系（等于自建源库，与「不执行未审查代码」红线冲突）
- **播放层**：FFmpeg/libgav1/libvpx 软解扩展 + DV 降级 renderer（WebView 无注入缝）；SystemPlayer 第二引擎；SurfaceView/TextureView 双输出；外挂音轨/DRM 配置链；TV 外挂字幕（真缺口但无数据源，待「同步包/缓存带 srt」形态）；弹幕全端铺开（TV 刻意砍掉）；mobile 主播放页手势改造（yb-video iframe 黑盒）；↑↓ 键位语义改造（SPEC 已定稿）
- **UI 层**：ImageLoader 全套图片管线（四端 WebView 自管缓存/解码/内存）；NetworkTls TLS 1.2 workaround（zplayer 无此缺陷）；lite/ 整个 fork（API 14 零重合，且 LiteStore 落盘签名 URL 违反 zplayer 红线）；TvLayoutPolicy 逻辑画布（第一批 ❌）；MiniDetails 沉浸播放背景页；HomeAmbient（第一批 ⏸ 第三批）；焦点放大（第一批 ❌）；PrivacyPin/PrivacySpace 应用锁（桌面无惯例、与 sync 模型冲突）；屏上拼音键盘以外的 HomeDock rail 形态
- **工程层**：UpdateApkProvider/自研 HTTP 下载器（electron-updater 已闭环）；Edition 隔离双版并行发布流；dependencies.json 替代 lockfile（降级）；47 个 per-release 全量规模（只借模板）；VideoFilters；StartupIntro 品牌开屏（boot.html 已有）；JVM check 类替换 vitest

### 3.7 登记备查（2026-11-11 自审补：汇总时掉落的 6 个子项，均 S-M 成本弱/中价值）

| # | 子项 | Marco 依据 | 一句话方案 | 成本 | 价值 |
|---|---|---|---|---|---|
| R1 | 音频编码偏好/快速失败（hls config `audioPreference:{codec:'mp4a.40.2'}`） | MoviePlayer.java:214-217（PREFER_AAC 选轨） | AC3/EAC3 音轨源走 recover-media×2→换源弯路；先实测源出现率再立项，验证不破坏默认选轨 | S | 弱/中 |
| R2 | 弹幕自绘渲染四件套（smoothNow 时钟插值+宽度缓存+二分跳窗+56 条上限） | DanmakuView.java:215-235 | 未来做 TV/跨端自绘弹幕时整段参考；现阶段仅登记 | M（若立项） | 弱 |
| R3 | drpy 源级请求死线声明（manifest `requestTimeoutMs`）+ wedged 限流标记 | DrpyEngine.java:156 + SourceGate.java:39-58 | drpy-gateway 支持 per-source timeout 覆盖 + wedged 标记防死循环占会话 | S | 中 |
| R4 | drpy/csp 错误码→人话文案表（12 条映射模式） | CatPawHost.java:27-39 | 与 describeHlsError 同模式；若做 csp/drpy 深度支持一起建立 | S | 中 |
| R5 | 详情页季识别 + 集名规格徽标（`parseSeasonMeta` 中文数字季/`parseEpisodeDisplay` 剥 5.17GB/4K） | MobileDetailScreen.java:1684-1740/:134-197 | shared 纯函数（formatRemarks 同级）+ mobile 详情头部季选择 + 集卡徽标 | M | 中 |
| R6 | 「看完」判定统一三端（`isWatchedComplete(pos,dur)` = 片尾 5s 或 5% 以内） | WatchHistory.java:19-25 | shared 纯函数统一 desktop/share/TV 各自的阈值常量 + 续播「看完回 0」语义 | S | 弱/中 |

## 4. 建议落地批次

1. **立即（S，1-2 commit）**：P0 Tauri URI 绝对化补齐（含 EXT-X-KEY 相对/绝对两例单测；P0-补 逐跳头重算为独立件——改 reqwest redirect 语义牵动 P3「base=最终 URL」链，需全流回归后单独排）
2. **纯逻辑小件包（S，可打包一批）**：S5/S6/S8/S10 + R3/R6（shared 纯函数/恢复链/订阅 store 级改动，无交互风险）
3. **交互小件进 TV SPEC 流程**：S1（先设计「切换后焦点归属」——Home.vue choose 后列表重渲染，需 Marco 式保焦点对等设计）/S2/S3/S4/S11，带真机清单；S7b（选集倒序）随 S7 一起
4. **S7 详情预取**（M）——前置设计：epoch 替代源（zplayer 无 engineEpoch，用 site.url+配置哈希）+ 双端触发缝（TV dwell 走 useTvFocus / desktop hover），设计后再排
5. **M1 拼音搜索**（M）——前置：词典懒加载设计（1.27MB yaml 首次解析低端 TV 1-2s，lazy + 解析产物缓存）
6. **M2 TV 扫码收配置**（M-L）——前置：确认 Capacitor 壳下起本地 ServerSocket 的权限与生命周期（前台服务/应用前台约束）
7. **发布侧三件套**（S×3，独立 commit）随时可做；**M7 更新双源回退**前置决策：镜像托管方（electron-updater generic provider 需镜像端部署 latest.yml——无基建则降级为「GitHub 失败重试一次」）
8. **csp JS 源支持（proxy:// + WebResolver）**：独立大决策，单独评审
9. **AGENTS.md 补充**：update-service 手动 download/install 链描述（自审修正：「只检查提醒不自动下载」严格读仍成立，是补充非纠错）

## 报告生成说明

本报告由四路并行深挖 agent（每路均经 zplayer 侧 grep 实证）汇总而成；主会话二次复核了 P0 与四个关键现状结论。Marco 仓库为只读调研副本（/tmp/marco-deep/MarcoMovie，commit e435f461）。
