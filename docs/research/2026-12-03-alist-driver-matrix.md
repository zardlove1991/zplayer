# AList/OpenList 能否作为唯一网盘适配层：驱动矩阵核查

日期：2026-12-03。来源：`OpenListTeam/OpenList` `main` 分支各驱动 `meta.go` / `driver.go` / `util.go` 源码。`AlistGo/alist` 为同源 fork，驱动基本同构。

## 结论

五大国内盘（夸克 / 115 / 阿里 / 百度 / 123）**全部有驱动，且都能用网页凭据（Cookie / RefreshToken / 账号密码）接入，不必为每家注册开发者应用**。天翼 189 与移动 139 也覆盖。唯一的第三方依赖是部分驱动默认开启的 `UseOnlineAPI`。

## 驱动矩阵

| 网盘 | 驱动 | 必填凭据 | 需注册应用 | 第三方依赖 | 备注 |
|---|---|---|---|---|---|
| 夸克 / UC | `quark_uc` | Cookie | 否 | 无 | 网页端非官方 API；Cookie 失效需重取 |
| 115 | `115` | Cookie 或 `QRCodeToken` | 否 | 无 | `QRCodeSource` 可选 web/android/ios/tv 等 |
| 123 | `123` | 用户名 + 密码 | 否 | 无 | 网页登录换 token |
| 123（开放） | `123_open` | ClientID/Secret 或 AccessToken | 可选 | 默认 `api.oplist.org` | refresh token 对个人开发者未开放 |
| 阿里（网页） | `aliyundrive` | RefreshToken | 否 | 无 | 网页 API |
| 阿里（开放） | `aliyundrive_open` | RefreshToken | 可选（留空走在线 API） | 默认 `api.oplist.org/alicloud/renewapi` | `UseOnlineAPI` 默认 true |
| 百度 | `baidu_netdisk` | RefreshToken | 可选 | 默认 `api.oplist.org/baiduyun/renewapi` | `download_api` 有 official / crack / crack_video |
| 天翼 189 | `189` | 用户名 + 密码（可选 Cookie） | 否 | 无 | 触发验证码时补 Cookie |
| 移动 139 | `139` | Authorization 或 用户名 + 密码 | 否 | 无 | 首次登录可能触发短信验证码 |
| 夸克（开放） | `quark_open` | AppID + SignKey + RefreshToken | 是 | 默认 `api.oplist.org` | 官方开放平台 |

## 关键事实

1. **在线刷新服务是真实依赖。** `aliyundrive_open` / `baidu_netdisk` / `123_open` 在 `UseOnlineAPI=true` 时把 refresh token 发往 `api.oplist.org` 换取新 token；关闭后必须自填 ClientID/Secret。自用可接受，产品化不可默认。
2. **播放地址有两种。** `/api/fs/get` 返回 `raw_url`（上游直链）与 `/d/` 签名代理地址。直链可能过期或需要上游 Referer；代理稳定但流量经过 AList。
3. **驱动社区维护，但风险同源。** 这些驱动同样封装非官方 API，失效频率与自写 provider 相当；差别是修复由 OpenList 社区承担，zplayer 不需要逐个跟。
4. **两套上游都活着。** `AlistGo/alist`（约 5.0 万星）与 `OpenListTeam/OpenList`（约 2.6 万星）均在 2026-12 持续提交，API v3 兼容；zplayer 现有 `t3-alist` 适配器消费的正是 v3 接口。
5. **WebDAV / SMB / FTP / SFTP 驱动也在 OpenList 内**，NAS 可以直接挂进 AList，不必在客户端实现 SMB。

## 对决策的含义

- AList 作为唯一适配层在能力上成立：五家盘不需要写原生 provider。
- 但「能接管」不等于「该只靠它」：AList 需要用户自建服务，且部分驱动默认把 refresh token 交给 `api.oplist.org`。
- 最终决定（ADR-0007）：zplayer 保持 Apache-2.0，自研 provider，先做夸克；AList/WebDAV 退为兜底。本文档的价值是把「每家盘要什么凭据」固化成事实，供自研 provider 对照，避免重复试错。