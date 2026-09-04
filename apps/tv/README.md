# zPlayer TV（Android TV 端）

桌面端视觉的 Android TV 应用：渲染层从 `apps/desktop` 复制裁剪，业务层原样复用
`@zplayer/shared`，外壳为 Capacitor WebView 壳。当前范围 = 视频（首页/分类/搜索/详情/
播放/收藏/历史 + 源管理 + 播放/外观设置）、直播（频道/EPG）与音乐（跨源搜索/榜单/
歌单/歌手/B 站合集 + MV 库/MV 搜索/歌手 MV + 播放队列/音质/换源/歌单链接导入与
音乐偏好设置）。

## 局域网一键配对

TV 首次没有数据源时，在 desktop 打开「设置 → 数据同步 → TV 一键配对」。desktop 会在
120 秒内启动临时 HTTP 服务并向局域网广播地址；Android TV 端进入「设置 → 初始配对」
自动发现 desktop，输入 6 位 PIN 后导入 WebDAV 与聚合插件配置，并立即拉取
`zplayer-aggregate.js` 导入视频/直播等数据源。配对窗口结束、成功、停止或 desktop 退出时，
临时服务立即关闭。

浏览器调试没有 UDP 能力；在 TV 页面手动填 desktop 显示的 IP 和端口即可。真机同网段但
自动发现为空时，通常是路由器开了 AP 隔离或广播被丢弃，也走手动地址兜底。

## 三层开发/测试流（无电视也能开发）

1. **浏览器（零成本，主力开发层）**：`pnpm dev:tv` → 打开 http://localhost:2001，
   **键盘 = 遥控器**（方向键移动焦点 / Enter 确认 / Esc 返回）。所有请求走 vite
   `/__proxy/` 中间件（Node 侧转发，无 CORS，自动补 B站/豆瓣/夸克 Referer，m3u8 过广告）。
2. **Android TV 模拟器**：Android Studio → Device Manager → TV 分类 → Android TV (1080p)。
   装机调试见下。WebView 可用 `chrome://inspect` 远程调试（debug 构建已开启）。
3. **真机盒子验收**：模拟器 WebView 太新，老盒子（Android 8 以下 / 不可更新 WebView）
   的 hls.js/MSE 兼容性与性能只有真机能测。

## 命令

```bash
pnpm dev:tv          # 浏览器 dev（端口 2001，0.0.0.0 监听，可供模拟器 live-reload）
pnpm build:tv        # 生产构建 → dist/
cd apps/tv
npx cap sync android # dist → android 工程 assets（改完前端必须跑）
```

## Android 构建（需 Android Studio / JDK / Android SDK）

```bash
cd apps/tv
npx cap sync android
# 方式一：Android Studio 打开 apps/tv/android，选 TV 模拟器/设备 Run
# 方式二：命令行
cd android && .\gradlew.bat assembleDebug
# 产物 android/app/build/outputs/apk/debug/app-debug.apk
adb install -r app-debug.apk   # 装进 TV 模拟器或盒子
```

manifest 已含 LEANBACK_LAUNCHER intent-filter + leanback/touchscreen uses-feature
（required=false，手机也能装）+ 固定横屏。
同时声明 faketouch / microphone 非必需，避免 TV Launcher / 应用市场按手机能力过滤。

## 模拟器 live-reload（改代码即时生效）

`capacitor.config.ts` 里取消 `server` 注释，url 填 PC 局域网 IP（dev server 已监听
0.0.0.0），重新 `cap sync` 后装 APK；或用 `adb reverse tcp:2001 tcp:2001` +
`http://localhost:2001`。此时走浏览器 dev 网络路径（/__proxy/），与真机态（CapacitorHttp）
区分，见下。

## 网络双态（src/api/http.ts）

| 环境 | HttpClient 路径 | proxyUrl | 说明 |
|---|---|---|---|
| 浏览器 dev（含 live-reload） | fetch + `/__proxy/` | 包一层 | vite 中间件转发，无 CORS |
| Capacitor 原生态（APK） | `CapacitorHttp`（原生层） | 原样返回 | 无 CORS、可设 Referer/UA；替代 desktop 的 `zplayer:fetch` IPC |

不开 `CapacitorHttp.enabled` 全局 patch（会劫持 hls.js 的 XHR）。

## TV 交互（composables/useTvFocus.ts）

- `v-tv-focus` 指令标记可聚焦元素（Naive UI 组件透传到根 DOM）
- 方向键 = 几何最近邻移动焦点（主轴距离优先，副轴 2 倍惩罚）；Enter = click；Esc = router.back
  （真机 BACK 由 MainActivity 统一转成 synthetic Escape，同一逻辑生效）
- 真机遥控器的 D-pad / OK / BACK / MENU 由原生 `MainActivity.dispatchKeyEvent` 统一分发：
  JS callback 已安装时只走 `window.__zplayer_tv_remote`，未安装时才直接派发 synthetic keydown，
  避免同一次按键造成焦点双跳；`adb logcat -s ZPlayerTvKey` 可查看原始 keyCode
  JS 安装 callback 后会通知 `setRemoteReady(true)`；BACK 正常执行会回传 `remoteAck`，
  300ms 未确认时原生层用 `webView.goBack()` / 退到 launcher 兜底，避免 runtime 卡死时按键无响应
- 原生层注入 `window.__zplayerTv`（TV 检测 / 型号 / SDK），页面加 `html.tv-mode` 隐藏鼠标与文本选择
- `v-tv-focus` 会自动补 `tabindex="-1"`，并把焦点落到真实 DOM；
  Naive UI Input 根元素会转发到内部 `input` / `textarea`，编辑态因此能被 `focusin/focusout` 准确同步
- **弹窗约束**：n-modal 打开时候选限定在弹窗子树内，且 Naive 内部的 `.n-button`
  （preset="dialog" 的保存/取消）一并纳入候选；Escape 在弹窗内交给 Naive 的 close-on-esc，
  不会误触路由返回
- **输入框解困**：输入态下 Escape/GoBack = blur 退出输入框回到导航态（方向键留给编辑）
- 输入态通过 `ZPlayerTvNative.setEditing` 同步原生层；此时 D-pad / OK 交给 WebView 原生编辑行为
- 播放页接管方向键（seek ±10s / 音量），菜单键（ContextMenu）呼出选集面板；
  无菜单键的遥控器可先按返回键进入快捷操作层（上一集/选集/下一集/返回播放），再按返回退出页面
- 快捷操作层内含播放/暂停与倍速切换，并可显示当前进度和缓冲状态；播放失败时提供遥控器可聚焦的重试/回详情换线路
- 播放页携带全量线路表：OSD 可手动切线路；解析/播放失败会自动尝试仍有当前集的其他线路，
  全部失败后才显示错误层
- 音乐播放页可用侧边面板管理队列、切换音源与默认音质；MV 弹窗打开时自动暂停音乐，
  关闭后恢复播放
- 焦点视觉 = `.tv-focused`（style.css 焦点环）；hover 交互均已加 `.tv-focused` 等价态
- `body { zoom: 1.15 }` 做 10-foot 整体放大（改 style.css 里该值可调；当前 Chromium 实测
  zoom 会同步缩小 vh 解析基准，`#app 100vh` 不溢出——老 WebView 真机验收时留意）
- 路由切换自动重置 `.content-area` 滚动（router/index.js afterEach）；进页焦点优先落在
  主内容区而非侧栏
- 根路由 BACK 采用 TV 常见语义：第一次提示「再按一次返回键退出」，2.2 秒内第二次回到 launcher

## 真机态媒体 Referer 注入（android/.../TVWebViewClient.java）

B 站等 Referer 强校验 CDN 在真机态由 `TVWebViewClient.shouldInterceptRequest` 处理：
命中 bilivideo/akamaized/upgcxcode 的请求用 HttpURLConnection 自行转发并补
Referer/UA（与 vite `/__proxy/` 注入规则对齐），Range 头透传（拖动进度依赖），
  gzip 交给 HttpURLConnection 透明解压后回传（deflate 不处理——主流 CDN 不用，遇到再加）。
  `MainActivity.onCreate` 里替换 Capacitor 默认 WebViewClient，其余行为全部走
  `BridgeWebViewClient` 原逻辑。**注意：Java 侧无法在本仓库环境编译验证，首次 Android
  Studio 构建时确认通过。**

## 视频源测速

设置 → 源管理提供「全部测速 / 单源测速 / 用最快源」。检测走 shared adapter 的真实
`getCategories + getVideoList + search` 能力，而不是只探测 API URL 是否返回 HTTP；
结果和延迟持久化在 TV 本地。切换到最快源仍是显式用户操作，避免后台自动换源改变当前片库。

## 从 desktop 裁剪掉的能力（MVP 明确不做）

视频缓存（`zplayer-cache:*`）、迷你播放器、观影室同步、弹幕、TVBox 本地脚本、
壁纸、桌面宠物、全局快捷键、自动更新、音乐下载、小说/漫画模块。TV 会读取 WebDAV 上的
聚合插件，但不做完整数据同步 UI；本地历史/收藏仍保存在 TV WebView localStorage。
渲染层对 Electron 的依赖全部收敛在 `window.electronAPI` 且有空值守卫，TV 下自然禁用。

## 已知限制

- 普通 CMS 源（ffzy 系等）的 m3u8 段请求在真机态依赖 CDN 的 CORS 头（多数带
  `Access-Control-Allow-Origin: *`）；B 站媒体请求由 `TVWebViewClient` 原生代发并补 CORS
  响应头。视频海报在真机态经 `CapacitorHttp` 转 data URL 兜底。广告过滤 pLoader
  与 desktop 同款，入口在「设置 → 播放设置」。
- `CapacitorHttp` 对 **GBK 编码** CMS 源的解码行为未验证（mobile 的 uni.request
  原生处理 GBK）——真机验收时优先用 GBK 源验一条，乱码则需在原生层转码。
- WebView localStorage 持久化：清数据即丢（与桌面端一致）。
- dev server 默认监听 `0.0.0.0`（live-reload 需要）= 同网段设备可用你的代理；
  介意可 `TV_DEV_HOST=127.0.0.1 pnpm dev:tv` + adb reverse。
- 发布前：`TV_RELEASE=1 npx cap sync android` 关闭 WebView 调试；替换 320x180
  banner（见 AndroidManifest 注释）。
