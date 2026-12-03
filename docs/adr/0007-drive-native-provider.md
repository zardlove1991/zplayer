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
- 播放必须携带 `DriveStream.headers`（Cookie / UA / Referer / x-urlp）。桌面端需要把现有 `webdav-media-service` 泛化成「按账号注入任意头」的通用代理，沿用它「token + acc 注册表」的安全模型，凭据不得进 URL query。
- 协议变更风险自担：夸克等是国内网盘的非官方接口，失效时由 zplayer 自己跟。这也是选择「先 CLI 后 UI」的原因——协议坏了先在命令行暴露。
- 已落地：`drive` 领域 + 夸克 provider + 12 项单测 + `zplayer drive providers|ls|search|url` 命令组。
- 待办：Electron 域桥与设置页、通用流代理、115 / 123 / 阿里 / 百度 provider、目录树与播放进度。