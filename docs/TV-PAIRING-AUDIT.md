# TV 局域网配对功能审核报告

> 审核范围：desktop `electron/tv-pairing-server.js` + `main.js` IPC + `preload.cjs` + `src/composables/useTvPairing.ts` + `src/components/TvPairingPanel.vue`；TV 侧 `android/.../TvPairingPlugin.java` + `src/native/tv-pairing.ts` + `src/composables/useDesktopPairing.ts` + `src/components/DesktopPairingPanel.vue` + `src/api/http.ts`；shared `sync/config-transfer.ts`。
>
> 审核日期：2026-09-01
>
> **修复状态（2026-09-01）：P0 与全部 P1/P2 代码问题已修复，见文末「四、修复实施记录」。**

## 一、流程完整性总评

整体链路 **完整且设计合理**：

```
desktop 开启配对 → 生成 6 位随机 PIN（120s TTL 窗口）
  → HTTP 服务（随机端口, 0.0.0.0） + UDP 广播（50123, 每秒 1 次, 计算定向广播 + 255.255.255.255）
TV 侧：Android 原生 UDP 监听（MulticastLock + 1s 轮询, 1–30s 扫描窗口, instanceId 去重, service/version/expiresAt 校验）
  → 选择端点（或手动 IP:端口兜底）→ 输入 PIN 自动提交
  → POST /zplayer-tv/pair（401/429/2xx 分支齐全）
  → decodeConfigTransfer（zpcfg2 AES-GCM）→ normalize WebDAV → 落库 → WebDAV 拉聚合插件（失败保留配对完成态）
desktop：成功/超时/锁定后立即 stop，事件回调通知渲染层；onUnmounted 与 app quit 均清理
```

做对了的点：`crypto.randomInt` 生成 PIN、`timingSafeEqual` 常量时间比较、5 次锁定、TTL clamp（30–300s）、单实例互斥（`activeServer.stop('restarted')`）、原生层 `AtomicBoolean` 防并发扫描、请求体 64KB 限制、TV 端 dev/真机双态 HTTP（dev 走 `/__proxy/`，真机 CapacitorHttp，未开全局 patch）。

## 二、发现的问题（按严重度排序）

### P0-1 payload 用内置静态密钥加密，无法抵抗局域网 MITM
- `config-transfer.ts` 的 `CONFIG_TRANSFER_KEY = 'zplayer-config-transfer-v1'` 随两端安装包分发，任何人可从二进制提取。
- 传输的是 WebDAV 明文凭证（url/username/password/syncPassword）。ARP 欺骗、恶意 Wi-Fi 热点可直接解密抓包内容。
- 更实际的攻击链：UDP 广播未签名，攻击者可伪造更高优先级端点 → TV 把 PIN 发给假服务器 → 攻击者拿 PIN 代理请求真实 desktop → 取回 payload 用静态密钥解密 → 窃取 WebDAV 凭证，并可向 TV 注入指向攻击者 WebDAV 的假配置（`decodeConfigTransfer` 还兼容 `zpcfg1:` 明文前缀，注入零成本）。
- **建议**：改为 PIN 派生会话密钥 —— desktop 端 `HKDF(PIN, salt=instanceId)` 加密 payload；PIN 由人工跨屏输入，天然带外认证。TV 用用户输入的 PIN 解密，解密失败即 PIN/中间人错误。此改动同时消灭"静态密钥"与"明文 zpcfg1 接受"两个问题。

### P1-2 配对成功后 TV 侧失败被错误地归类为 PIN 失败
- `useDesktopPairing.pair()` 中，`decodeConfigTransfer` 抛错 → `fail(..., 'pin')`；webdav 无效 → `'idle'`。但此时 desktop 已 `stop('completed')`，服务不复存在。
- 用户若重试 PIN，只会得到"连接失败"，且 UI 无"重新扫描"引导（phase 已不是 discovering）。**建议**：payload 收到后进入 `importing` 独立阶段，失败提示"配置已在桌面端失效，请重新发起配对"，并提供一键重扫。

### P1-3 跨设备时钟偏移导致过期判断不可靠
- `expiresAt` 是 desktop 绝对时间戳；`TvPairingPlugin.parsePacket` 与 TV `discover/selectEndpoint/pair` 都用本机时钟比较。Android TV 时钟漂移或未同步很常见：时钟慢 → 用已停服务仍显示可配对；时钟快 → 服务活着却判定过期。
- **建议**：广播包改带 `startedAt`/`ttlMs`（相对时长），TV 用"收到包的时刻"推算剩余窗口；HTTP 响应同理。

### P1-4 CORS `*` 放大了攻击面
- `Access-Control-Allow-Origin: *` 使任意网页可跨源读取 `/info` 与 `/pair` 响应：恶意网页可扫描局域网实例指纹，也可在配对窗口内恶意消耗 5 次 PIN 尝试（锁定配对 = DoS）。
- **建议**：真机 TV 走 CapacitorHttp 无 CORS 需求；仅当请求来自 dev 代理（如带约定 header `X-ZPlayer-Dev`，由 `/__proxy/` 中间件注入）时才回 CORS 头，其余一律不带 ACAO。

### P1-5 被动监听 + 定向广播在常见网络环境下会失败
- AP 隔离（访客网络、酒店）、有线 desktop ↔ 无线 TV 跨 VLAN、AP 过滤定向广播（x.x.x.255）都会让发现失败，只能手动填 IP。
- **建议**：TV 主动广播一个"发现请求"，desktop 收到后向请求源 IP 单播应答 —— 绕过定向广播过滤，天然适配多网卡；可再补 mDNS（`_zplayer-pair._tcp`）作为第二通道。

### P2-6 并发与生命周期边角
- `handlePair` 的尝试数检查（`>= MAX`）与自增之间隔了 `await readBody`，并发请求可令实际尝试次数超过 5。建议检查+自增改为同步完成（先同步预检 `failedAttempts`，读取 body 后再原子递增）。
- `handleRequest/handlePair` 不检查 `this.stopped`：`stop('completed')` 后已建立的 keep-alive 连接仍可能再收到一次 payload（双 TV 并发配对都拿到 200）。建议 handler 入口判断 `stopped` 并返回 503，`stop()` 里调 `server.closeAllConnections()`。
- `readBody` 无读取超时，慢速请求可占住连接至 TTL（Node 默认 requestTimeout=300s > TTL 120s），影响有限但建议 `req.setTimeout(10_000)`。
- `stop()` 后 `activeServer` 未置 null，`getTvPairingServerInfo()` 返回 stale 状态（running:false，影响小）。

### P2-7 契约不一致：payload 上限 256KB vs 请求体上限 64KB
- `startTvPairingServer` 校验 `payload.length > 256*1024` 才拒绝，但 `readBody` 超过 64KB 即毁连。payload 一旦落在 64KB–256KB 区间，配对必然失败且报错晦涩。两处应统一（建议都收到 64KB，当前 WebDAV+插件配置远小于此）。

### P2-8 Android 侧发现健壮性
- `MulticastLock` 主要保 multicast；broadcast 接收在 doze/锁屏下仍可能被丢。建议扫描期间加 `WifiLock(WIFI_MODE_FULL_HIGH_PERF)`，UI 提示保持屏幕常亮。
- 50123 端口被其他应用占用时 `bind` 抛错，`call.reject` 信息会带出原始异常，建议给出"端口被占用，请重试或改手动配对"的可读文案。

### P3-9 其他
- `useManualEndpoint` 的 host 校验宽松（只去 scheme/斜杠），`http://${host}:${port}` 拼接可被注入路径；建议 IPv4/主机名白名单正则。
- 服务绑定 `0.0.0.0`，VPN/虚拟网卡（Docker 172.17 等）也暴露且会出现在 `addresses` 列表里；建议按私有网段过滤展示，或按接口分别 bind。
- desktop 侧 `lanAddresses()` 只展示前 2 个地址（`TvPairingPanel` `slice(0,2)`），多网卡机器可能展示到不可达地址，建议与 UDP 应答的源接口对齐。

## 三、验证步骤

1. **正常链路（真机）**：desktop 开配对 → TV 扫描发现 → 正确 PIN → 确认 WebDAV 写入 + 插件拉取计数正确 + desktop 面板显示设备名与"已完成"。
2. **超时**：开启后不动，120s 后 TV 端点应消失、desktop 显示"配对超时"；TTL 中途发 pair 应得连接失败而非 200。
3. **PIN 错误/锁定**：连错 5 次 → 第 5 次后服务关闭，第 6 次请求连接失败；desktop 面板提示"次数过多"。
4. **并发双 TV**：两台 TV 同时输对 PIN —— 修复 P2-6 后应只有先到者成功。
5. **时钟偏移**：TV 时间手动 +10 分钟 / −10 分钟，验证 P1-3 修复后仍能正常发现与配对。
6. **网络差异矩阵**：AP 隔离开/关、desktop 有线+TV 无线、desktop 挂 VPN、WiFi 休眠（锁屏 30s 后重扫）——验证 P1-5 的主动发现改造。
7. **异常路径**：配对成功后立刻断网 → 插件拉取失败应保留"配对完成"态并允许重拉；desktop 端 WebDAV 未配置时开始按钮应禁用（`configured` 已生效）。
8. **安全抓包**：Wireshark 抓 pair 交互，确认 payload 解密前不可读；用另一台设备伪造 50123 广播，验证 P0-1 改造后假端点无法完成配对（TV 解密失败）。
9. **回归**：`pnpm test`（含 config-transfer 既有用例）、`pnpm type-check`；Android 壳 `npx cap sync android` 后重打包验证插件。

## 四、修复实施记录（2026-09-01）

| 问题 | 修复 | 文件 |
|---|---|---|
| P0-1 静态密钥 | 新增 `zpcfg3` 格式：`encodeConfigTransferWithPin` / `decodeConfigTransferWithPin`，密钥 = PBKDF2(`zplayer-tv-pair:` + PIN)；配对通道**只收 zpcfg3**，拒绝降级到 zpcfg1/zpcfg2；PIN 由 desktop 渲染层生成（拒绝采样均匀 6 位），经 IPC 传给主进程校验 | `packages/shared/src/sync/config-transfer.ts`、`apps/desktop/src/composables/useTvPairing.ts`、`apps/desktop/electron/preload.cjs`、`apps/desktop/src/types/electron.d.ts` |
| P1-2 失败语义 | 新增 `importing` 阶段：payload 到手后进入导入态，解密失败/WebDAV 无效均提示"重新发起配对"，不再回落 pin 阶段误导用户重试已销毁的端点 | `apps/tv/src/composables/useDesktopPairing.ts`、`DesktopPairingPanel.vue` |
| P1-3 时钟偏移 | 广播/应答包新增 `ttlMs`（剩余窗口相对时长）；Android 插件优先 `ttlMs` 本地推算过期时刻，旧 desktop 回退 `expiresAt` | `tv-pairing-server.js`、`TvPairingPlugin.java` |
| P1-4 CORS `*` | 服务端不再返回任何 `Access-Control-Allow-*`（TV 原生态无 CORS、浏览器 dev 走 `/__proxy/` 同源转发，均不需要）；stop 后 in-flight 请求返回 503 | `tv-pairing-server.js` |
| P1-5 发现健壮性 | desktop 50123 增加监听：收到 `{type:"discover"}` 查询即**单播应答**（EADDRINUSE 自动降级纯广播）；TV Android 端每轮扫描先广播查询再监听，被动广播仍保留 | `tv-pairing-server.js`、`TvPairingPlugin.java` |
| P2-6 并发/生命周期 | 尝试数检查与自增移到 `await readBody` 之后同步执行（无并发窗口）；`stop()` 调 `closeAllConnections()`；`readBody` 增加 10s 限时 | `tv-pairing-server.js` |
| P2-7 契约不一致 | payload 上限统一为 64KB（= MAX_BODY_BYTES）且强制 `zpcfg3:` 前缀 | `tv-pairing-server.js` |
| P2-8 / P3-9 | Android 绑定失败给出"端口被占用"可读文案；手动地址校验为 IPv4/主机名白名单；`lanAddresses()` 过滤仅展示 RFC1918 私有网段（空则回退全部） | `TvPairingPlugin.java`、`useDesktopPairing.ts`、`tv-pairing-server.js` |

**验证结果**：
- `@zplayer/shared` vitest 559/559 通过（含新增 6 个 zpcfg3/PIN 用例：正确解密、错误 PIN 拒绝、篡改拒绝、**降级拒绝**、PIN 格式校验、zpcfg3 不落入二维码通道）
- `zplayer-desktop` vitest 63/63 通过；desktop 生产构建（渲染层 + electron 主进程 bundle）通过
- `@zplayer/tv` 生产构建通过
- Node 端到端冒烟（`/tmp/tv-pair-smoke.mjs`）：服务启动 → 主动发现单播应答（ttlMs 正确）→ 错误 PIN 401 → 正确 PIN 200 + zpcfg3 → PIN 派生解密成功 → 错误 PIN 解密被拒 → stop 后 ECONNREFUSED → 事件序列 `started→completed→stopped` ✓

**遗留（真机/后续）**：
1. ~~Android WifiLock 未加~~ → **已补齐**（2026-09-01 追加）：`TvPairingPlugin` 扫描期间持有 `WifiLock(WIFI_MODE_FULL_HIGH_PERF)` + `AndroidManifest` 增加 `WAKE_LOCK` 权限，TV 面板增加"扫描期间保持屏幕常亮"提示；`compileDebugJavaWithJavac` 通过。
2. ~~PIN 空间 10^6、PBKDF2 120k 抵抗有限~~ → **已加固**（2026-09-01 追加）：配对通道 KDF 迭代提升至 300k（`PAIRING_PBKDF2_ITERATIONS`），`encryptSnapshot` 支持自定义 iterations，iter 随密文声明、解密端自适应 —— 新旧两端双向兼容，APK 无需重打，仅 desktop 重建生效；shared sync 45/45 测试通过（含 300k 断言）。
3. mDNS（`_zplayer-pair._tcp`）第二发现通道未实现，视真机 AP 隔离测试结果决定。注：AP 隔离会阻断一切客户端互访（含 mDNS），「主动查询 + 单播应答」已覆盖"定向广播被过滤但单播可达"的主要场景，mDNS 仅在多播可达而广播被滤的少数固件下有增益，优先级低。

**补充冒烟（2026-09-01 第二轮，`/tmp/tv-pair-smoke.mjs`）**：
- 降级路径：TV 先占 50123 → desktop 自动降级为临时端口广播（日志 `discover port busy, passive broadcast only`）→ TV 仍收到被动广播（含 ttlMs）→ 配对成功
- 锁定路径：连错 5 次 PIN（全部 401）→ 服务停止（事件 `stopped:too-many-attempts`）→ 第 6 次请求 ECONNREFUSED
- 结论：尝试计数无法被连续/并发请求绕过，EADDRINUSE 降级不影响配对可用性
