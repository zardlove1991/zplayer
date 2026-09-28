# 本地播放 + 网盘直连播放 — 设计文档

日期：2026-09-29
范围：`apps/desktop`（A 已实施）+ `packages/shared`（B 待实施）
状态：A 已实施（本回合）；B 方向定稿待实施
关联：第一档三空白之一（功能对比结论），Emby 客户端（2026-09-29-emby-client-design.md）的姊妹篇

---

## A. 本地文件/文件夹播放（已实施，2026-09-29）

- **主进程 `local-media-service.js`**：把用户显式选择的视频文件暴露为 `http://127.0.0.1:<port>/media?token=&path=` 流（渲染层 `<video>` 无法播 file://）。**Range 206 分片流**（视频拖动必需）；端口窗口 29010-29029；token 每次拉起随机（内存态，随应用退出清空）。
- **安全模型**：路径白名单 = 用户经系统对话框显式选择的文件（选择动作即授权）；白名单外任何路径 404——即使 token 泄露也无法枚举文件系统。
- **IPC**：`zplayer:local:pick`——dialog 选文件/文件夹 → 目录层扫描视频扩展名 → 白名单注册 → 返回 `{ port, token, files[] }`。
- **UI**：侧栏「本地播放」→ `/local` 视图（列表 + 内联 `<video>` 播放，单文件选了即播）。v1 最小闭环；与大播放器（跳集/字幕/历史进度）的集成排 v2。

## B. 网盘直连播放（方向定稿，待实施）

分两期，**WebDAV 先行**（基建现成、无逆向风险），夸克/115/阿里直连排 v2（需逆向 API + cookie 托管 + 风控对抗，投入产出比另评）：

### B1. WebDAV 媒体库播放（先行）

- 用户配置 WebDAV 账号（坚果云/InfiniCloud/自建 Alist 的 WebDAV 形态——**Alist 挂载网盘的 WebDAV 即可覆盖夸克/115/阿里的文件**，无需逐家逆向）
- `PROPFIND Depth:1` 列目录 → 视频/音频文件 → 经主进程代理流式播放（**代理转发需附加 Authorization Basic 头**——`<video>` 无法携带；Range 透传）
- 复用 `packages/shared/src/core` 的 WebDAV 客户端（sync 模块已验证）
- UI：设置页「WebDAV 媒体库」或并入本地播放视图（「本地 / WebDAV」两 tab）

### B2. 夸克/115/阿里官方 API 直连（v2，另评）

- 需账号 cookie/refresh token 托管 + 各家风控对抗（签名/频控），维护成本高
- 替代路径已存在：用户自建 Alist → t3-alist 源（已支持）或 Alist 的 WebDAV（B1 覆盖）
- 触发条件：用户强需求 + 生态 API 稳定期

## 验收标准（B1 实施时）

1. 配置 WebDAV → 浏览目录 → 播放 mp4/mkv（Range 拖动正常）
2. 凭据仅存本机（不进 useSync，防回归断言）
3. 中文文件名/特殊字符路径编解码正确
