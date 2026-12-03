# 网盘整合：自研 provider，保持 Apache-2.0

**Status**: accepted (2026-12-03)。取代同日早先的「AList 先保底」草案。

调研 BoxPlayer（`gaozhangmin/boxplayer`，GPL-3.0，v6 为 Tauri 2 + Rust）后确认：「把网盘资源整合到一起」可行，且其协议事实（接口路径、必需请求头、取链流程）可直接参考；但复制其源码会把 zplayer 整体拖入 GPL-3.0。本仓选择保持 Apache-2.0，自己重写协议层。

## 决定

1. **许可**：zplayer 保持 Apache-2.0。BoxPlayer / OpenList / clouddrive-cli 只作为协议事实来源，不复制源码。
2. **领域**：新建 `packages/shared/src/drive` 文件源领域，与视频域（站点 → 影片 → 线路 → 集）分离。核心接口 `DriveProvider`：`list` / `get` / `search` / `resolveStream`。
3. **首个 provider**：夸克（Cookie 凭据）。选它是因为登录不需要注册开发者应用，且播放同时校验 Cookie、UA、Referer 与 `x-urlp`，一条链路能覆盖全部难点。
4. **验证入口**：先落 CLI（`apps/cli/src/commands/drive.ts`），用真实账号验证协议；再接桌面 Electron（凭据走 `safeStorage`，平台能力走 `DesktopPlatform` 新域桥，禁止新增 legacy 通道）。
5. **兜底**：AList / WebDAV 保留为补充来源，不作为前置依赖。
6. **移动端**：暂不支持需要 Cookie / Referer 的直连播放（WebView 禁止头），后续走 AList 直链或先下载后播放。

## 考虑过的选项

- **A. 直接复制 BoxPlayer 代码**：工期最短，但整个 zplayer 必须转为 GPL-3.0，且核心在 Rust/Tauri 原生层，与 Electron/uni-app 架构不匹配。放弃。
- **B. 只做 AList 中转**：0 协议开发、覆盖最广，但需要用户自建服务，且把 refresh token 交给第三方在线刷新接口（`api.oplist.org`）。不作为主路线。
- **C. 自研 provider（本次）**：许可干净、零服务端、凭据自己保管；代价是每个 provider 自己维护。选 C。

## 后果

- `packages/shared/src/drive` 成为网盘协议的唯一实现；新增盘 = 新增一个 `providers/<id>.ts` 并在 registry 登记。
- 凭据持久化分层：CLI 走 `--cookie` / 环境变量，不落盘；桌面走 `safeStorage`；绝不进 localStorage（`LocalPlay` 现有的 `__webdav_media_accounts__` 明文 Basic 凭据是反面样板）。
- 播放必须携带 `DriveStream.headers`（Cookie / UA / Referer / x-urlp）。桌面端由独立的 `apps/desktop/electron/drive-media-service.js` 承担（与 `webdav-media-service` 同一安全模型：127.0.0.1 + 会话 token + 账号注册表，凭据不进 URL query），额外加了 HMAC 签名与 m3u8 子 URI 重写。签名密钥 `secret` 独立于 URL 里的 token 且只留主进程（拿到一条播放地址不能伪造别的 URL）；Cookie/Authorization 只发给与注册直链同注册域的主机，播放列表/302 指向第三方域时剥离。没有直接泛化 WebDAV 服务，是因为两者的上游约束不同（路径白名单 vs 任意签名直链），拆开更不容易互相污染。
- 协议变更风险自担：夸克等是国内网盘的非官方接口，失效时由 zplayer 自己跟。这也是选择「先 CLI 后 UI」的原因——协议坏了先在命令行暴露。
- 已落地（2026-12-03）：
  - `drive` 领域 + 夸克 provider + 12 项单测 + `zplayer drive providers|ls|search|url` 命令组。
  - Electron：`drive-media-service`（12 项代理测试：签名/跨域剥离 Cookie/302 后按最终 URL 解析分片/Range 透传）+ `drive-account-store`（safeStorage 加密落盘，5 项测试）+ `DesktopDriveBridge` 强类型桥 + 本地播放页「网盘文件」tab（浏览/搜索/播放，HLS 走 hls.js），播放失败（403/过期/编码不支持）有明确提示，切 tab 会销毁/重挂 hls 实例。
- 待办：真实账号端到端验证（浏览器 Cookie → 播放 mp4 / m3u8）、115 / 123 / 阿里 / 百度 provider、扫码登录、多账号切换 UI、Tauri 壳接线、移动端（AList 直链或先下载后播放）。