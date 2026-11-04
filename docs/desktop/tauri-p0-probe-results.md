# Tauri P0 探针结果（Windows）

- 日期：2026-11-05
- 设备：i7-13700KF / 15.8 GB RAM / Windows 11 build 26300，WebView2 156.0.4314.58
- 被测：`apps/desktop-tauri` 探针壳（cargo 1.92 / Tauri 2.12.5 / tauri.conf 内嵌 CSP 与协议注册）
- 方法：WebView2 `additionalBrowserArgs --remote-debugging-port=9333` + Node 22 内建 WebSocket 手写 CDP 客户端，
  全程无人值守驱动探针页面（媒体样本为 ffmpeg 本地生成的 30s 720p H.264/AAC MP4 与 10s FLV，
  HLS 用公共 mux 测试流；无用户源、无凭据参与）。
- macOS 列：**未测（无设备）**——按 spec「平台现状」欠账登记，拿到设备或 CI macOS runner 后同口径补测。

## 探针矩阵

| 项目 | Windows WebView2 实测 | 结论 |
| --- | --- | --- |
| Rust HTTP + 自定义头 | httpbin.org/get 回显 `X-Probe-Token: p0-secret` 原样到达（200） | 请求头注入能力完整，防盗链头可走 Rust |
| WebView 直连 fetch 头对比 | UA=Chromium 原生（不可伪造）、Referer=`http://tauri.localhost/`（自动附加）；自定义业务头可带 | **WebView 无法伪造 UA/Referer（forbidden headers）** |
| 浏览器 HLS（hls.js） | ✅ 634.6s mux 流播放走秒、9 个 .ts 分片拉取；**前提=CSP media-src 含 `blob:`**（缺失时 err=4 假死） | 直连可行，CSP 是关键开关 |
| 浏览器 FLV（flv.js） | ✅ 10.1s 本地 FLV 播放走秒；**前提=服务器答 CORS 预检**（http-server 缺 OPTIONS → NetworkError） | 直连可行，需源带 CORS；无 CORS 源走资源桥 |
| 浏览器 MP4 | ✅ 30s 720p 播放走秒；`<video>` 媒体请求不受 CORS 管（无 ACAO 也能播） | 直连可行 |
| 自定义协议 MP4（Range） | ✅ 200（5,777,739 字节全量）/206（0-1023）/HEAD（200+Content-Length）/416（越界）语义全对；播放 30s + seek 22→23.3s | 本地/缓存媒体协议语义集验证通过 |
| localStorage 重启持久化 | ✅ 3/3 轮杀进程重启后读回写入值 | 存储稳定 |
| 多窗口同源存储 | ✅ secondary 窗口读到 main 窗口写入值 | 宠物/歌词窗可复用同源存储 |
| 双端并存隔离 | Electron dev 2000 / Tauri 探针 2011 无重叠；数据目录 `%APPDATA%` vs `%LOCALAPPDATA%\com.zplayer.tauri` 物理隔离（用户 Electron 实例运行中，未做 GUI 同时跑干扰测试） | 端口/目录隔离成立 |
| Rust HTTP POST | 未单独驱动（命令实现支持，UI 只接了 GET 按钮） | P2 契约测试补 |

## 过程发现（比矩阵更值钱）

- **F1 CSP media-src 必须含 `blob:`**——缺失时 hls.js 拉到清单+variant 后死亡（video err=4），perf 条目只有 m3u8 无 .ts。
  正式壳（P2）的 CSP 必须带 `media-src blob:`，这条不踩不知道。
- **F2 WebView2 additionalBrowserArgs 必须全窗口一致**——main 带 `--remote-debugging-port`、secondary 用默认参数时
  同一 user-data-folder 直接 0x8007139F 拒启（ERROR_INVALID_STATE）。多窗口产品化时的坑，探针已全窗口统一。
- **F3 WebView 禁改 UA/Referer**——httpbin 回显实测 Chromium UA 自动附加、Referer 不可移除。Electron 的
  `session.webRequest` 全局改写能力在 Tauri 没有等价物：**需 UA/Referer 的源必须走 DesktopHttpTransport（Rust HTTP）或资源桥**。
- **F4 hls.js/flv.js 受完整 CORS 管辖**（ACAO + OPTIONS 预检），`<video>` 直链不受——与 Electron 渲染层 fetch 无 CORS 的
  行为差异实测确认，资源桥必须处理预检 + Range 语义（206/Content-Range/416/HEAD，探针协议已示范全语义集）。
- **F5 直连 `cargo build --release` 必须带 `--features tauri/custom-protocol`**，否则二进制跑 dev 模式连 devUrl 白窗
  （tauri CLI 会自动加，手搓构建脚本时必踩）。
- F6 tauri-build 在 Windows 即使 `--no-bundle` 也强制 `icons/icon.ico`（生成命令已记录在 P0 计划兜底注）。

## 性能（同口径对比，口径=进程 spawn→CDP 调试端点就绪，窗口可交互的近似下界）

| 指标 | Tauri 探针 | Electron（沙箱实例） |
| --- | --- | --- |
| 冷启动 ×3 | 871 / **728** / 714 ms | 281 / **266** / 263 ms |
| 播放 5 分钟 RSS | 见「性能补测」 | 未测（沙箱无源，需人工点播） |
| 空闲 5 分钟 RSS | 见「性能补测」 | 见「性能补测」 |

冷启动口径与计划「双击到主窗可交互」有偏差（CDP 就绪早于人工可交互），只用于同口径相对对比；安装版真机双击口径留待人工补测。

## 性能补测（回填）

- **Tauri 播放内存**：HLS（634s mux 流）播放 ~5 分钟（t≈228s/297s 两个采样点），全进程 RSS
  **762 → 754 MB（9 进程：host ~26MB + 8 个 WebView2 子进程）**——稳定无增长，无泄漏迹象。
- **Electron 空闲内存**：沙箱实例（dist 产物 + 独立 user-data-dir）全进程 RSS **≈690 MB（6 进程）**。
- 口径注意：两格场景不同（Tauri=播放中、Electron=空闲），**不是同场景对齐比较**；同场景四格对齐留待
  P2/P6 性能报告（Electron 播放需人工点播，沙箱无源）。
- 初步结论（谨慎）：Tauri（播放中）与 Electron（空闲）同量级，无「WebView2 更吃内存」的爆炸迹象；
  最终结论以 P6 同场景对比报告为准。
