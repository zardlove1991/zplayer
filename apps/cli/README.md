# @zard-player/cli（zplayer 源探针 + MCP 服务）

与 zplayer App 同一套 shared 逻辑，探测视频源、直播源、订阅当前是否可用。一个 npm 包，两个入口：

- `zplayer`：命令行探针与找片工具，输出可 diff 的 JSON / 表格报告，什么地址都能探（含局域网、本机）。
- `zplayer-mcp`：标准 stdio MCP 服务，给 AI 助手用，五个只读工具（源体检 + 找片），只探公网地址。

## 安装

```bash
npm i -g @zard-player/cli        # 之后有 zplayer 和 zplayer-mcp 两个命令
# 或者不安装，直接用 npx：
npx -y -p @zard-player/cli zplayer probe --help
```

要求 Node.js ≥ 20。包本身零运行时依赖。

## CLI

```bash
# 探测（供应方由 --from 决定，优先序 webdav > subscription > builtin）
zplayer probe --from all
zplayer probe --from subscription --deep --json
zplayer probe --domain live --channel-sample 20
zplayer probe --from builtin --dns                      # DoH 解析，绕过本地 DNS 污染（默认 doh.pub）
zplayer probe --dns https://dns.google/resolve

# 找片（片单来源：桌面端在线 → 本机缓存 → CLI 订阅；出参不含播放地址）
zplayer search <关键词> [--limit 10] [--json|--table] [--timeout 20000]
zplayer doctor [--json]                  # 自检 Node / fake-ip / 桌面端桥 / 片单
zplayer assistant status                 # 桌面助手接口：在线状态 / 是否配对
zplayer assistant revoke                 # 撤销本机 token，下次重新弹窗配对
zplayer play --site <源id> --id <片id> [--ep N] [--json] [--lan]   # 本机网页播放器
# play 默认只绑定 127.0.0.1，--lan 才开放局域网；空闲约 15 分钟自动退出
# 播放进度写回本机缓存，供「接着看」使用

# 订阅管理
zplayer source add <url> [--name N] [--kind auto|tvbox|m3u|txt]
zplayer source list
zplayer source remove <idOrUrl>

# 小说书源规则（规则可能含 Cookie，落盘 0600；不会上传）
zplayer novel source import <json文件或http(s)URL>
zplayer novel source list
zplayer novel source remove <origin>

# 漫画源规则（内置站免配；自定义规则可能含 Cookie，落盘 0600；不会上传）
zplayer comic source import <json文件或http(s)URL>
zplayer comic source list
zplayer comic source remove <origin>

# 配置（WebDAV 供应方的连接信息）
zplayer config path
zplayer config show
zplayer config set webdav.endpoint https://dav.example.com/
zplayer config set webdav.remotePath /zplayer/
zplayer config set webdav.username <user>
zplayer config set webdav.password <password>

# 网盘驱动（自研协议层，当前支持夸克；凭据走 --cookie 或环境变量，不落盘）
ZPLAYER_QUARK_COOKIE='<浏览器里的 Cookie>' zplayer drive ls [--parent <fileId>] [--json]
zplayer drive providers
zplayer drive search <关键词>
zplayer drive url <fileId> --headers

# 内置源包（公开仓库为空示例包；真实清单构建期注入，不进 git）
zplayer pack info
ZPLAYER_PACK_SOURCE=<路径|URL> node scripts/inject-builtin-pack.mjs
```

- 报告契约：`docs/superpowers/specs/2026-10-27-zplayer-cli-probe-design.md` §8（schemaVersion 1）
- 退出码：0 全 ok/skipped · 1 存在 fail（`--strict` 下 degraded 也算）· 2 用法/配置错 · 3 全部供应方加载失败
- `--dns`：本机 DNS 被污染时（域名只解析到拦截 IP、浏览器能开但 CLI 打不开）用 DoH 绕开；解析失败自动回退系统解析。端点建议 https
- WebDAV 凭据优先级：`ZPLAYER_WEBDAV_PASSWORD` / `ZPLAYER_SYNC_PASSWORD` / `ZPLAYER_WEBDAV_USERNAME` > config

## MCP 服务（zplayer-mcp）

通过 stdio 讲 MCP，由客户端拉起。探测在本机、用你自己的网络跑；只发只读请求；不读写 App 的配置，也不需要任何凭据。

### 工具

| 工具 | 做什么 | 主要入参 |
|---|---|---|
| `probe_video_source` | 探测一个视频源接口：可达性、分类、搜索与详情是否自洽；`deep=true` 再验播放地址 | `url`、`type`（默认 `t1`）、`deep`、`timeoutSeconds` |
| `probe_live_source` | 拉取并解析直播清单，再抽样探活若干频道 | `url`、`channelSample`（1–20，默认 5）、`checkChannels` |
| `check_subscription` | 对订阅（TVBox 配置 / m3u / txt，自动识别）逐源体检，只列有问题的 | `url`、`domain`、`offset`、`limit` |
| `search_video` | 按片名找：哪些源有、年份、更新进度、匹配分与片/源句柄；自动用桌面端在线片单 → 缓存 → CLI 订阅 | `keyword`、`year?`、`limit` |
| `check_my_sources` | 体检已配的全部片单，不用贴地址（分页同 `check_subscription`） | `offset`、`limit` |
| `play_locally`（非只读） | 把 `search_video` 的源句柄交给独立 `zplayer play` 子进程，返回本机选集页链接并尝试打开浏览器 | `handle`（`t1s2` 形状）、`ep` |
| `find_channel` | 在已登记的直播清单里按名找台并探活前几条线路 | `name` |
| `channel_guide` | 查某频道前后 6 小时节目单（XMLTV / DIYP，支持 `.xml.gz`） | `channel`（`c1` 形状）、`when?` |
| `catchup` | 回看已播节目，仅对声明 catchup 模板的源有效 | `channel`、`program`、`when?` |
| `track_title`（非只读、唯一写入） | 把片加入追更清单，只在用户明确要求时调用 | `handle`（`t1s2` 形状）、`name?` |
| `check_updates` | 对追更清单逐个体检比对集数 | — |
| `continue_watching` | 读取本机播放器写回的进度，列出未看完的片 | — |
| `open_in_app`（非只读） | 桌面端在线时在 App 里打开（覆盖 drpy / Emby / 音乐登录态），需先配对 | `domain`、`id`、`siteId?`、`ep?` |
| `create_share_link`（非只读） | 让桌面端生成四类内容的分享链接，需先配对 | `domain`、`id`、`siteId?` |
| `search_music` | 按歌名 / 歌手名跨平台找歌（CLI 兜底，桌面端没开也能用） | `keyword`、`platforms?`、`limit` |
| `search_reading` | 按书名 / 漫画名 / 作者名找书（`domain: 'novel'` 小说、`domain: 'comic'` 漫画） | `domain`、`keyword`、`limit` |

- `search_music` 只回歌名 / 歌手 / 专辑 / 平台等元数据，**不含播放地址与歌词**；内置七平台（网易 / 酷我 / 酷狗 / QQ / 咪咕 / B站 / 千千），不需要配置。
- `search_reading` 只回书名 / 作者 / 来源 / 书 id / 最新章节，**不含阅读地址、图片与正文**。`domain: 'novel'` 先用 `zplayer novel source import <json文件或url>` 导入书源规则（落盘 `novel-rules.json`，POSIX 0600）；`domain: 'comic'` 内置拷贝漫画 + 热辣镜像免配，自定义规则用 `zplayer comic source import` 导入（落盘 `comic-rules.json`，同样 0600）。出参永不回规则全文与 Cookie。

- 桌面助手接口只绑 `127.0.0.1:28930–28949`，除 `/health` 与配对外全部 token 门控。首次调用由桌面弹确认框同意后下发 token，本机存 `assistant-token.json`（POSIX 0600），可 `zplayer assistant revoke` 撤销。

- `play_locally` 由独立子进程承载播放页，MCP 进程退出后仍可用；只回本机 H5 选集页链接，不回媒体播放地址（媒体流由 `/stream` 代理在内部注入 UA / Referer）。

- `search_video` 出参只有片名 / 年份 / 来源名与主机 / 匹配分 / 句柄 / 深链，**不含播放地址**；`listOrigin` 如实反映是在线 / 缓存 / CLI 片单，`coverage.skipped` 按原因计数（emby / drpy / 停用 / 非公网）。
- `status`：`ok` 可用 / `degraded` 部分可用 / `fail` 不可用 / `skipped` 无法探测（原因见 `reason`，例如 drpy 引擎源需要本机网关、Emby 源需要凭据）
- `timedOut=true` 表示在时间预算内没探完，不是「源挂了」。默认预算 25 秒，上限也是 25 秒（多数客户端的默认超时是 30 秒）
- `check_subscription` 一次探一页（默认 20 个源）：返回的 `nextOffset` 不为 `null` 时，把它作为下一次的 `offset`，直到为 `null`
- 单个响应最多读 16 MiB（按解压后计）。超过即判失败，`error` 里写的是 `[body-too-large]`——这是读取上限，不是源挂了
- 返回值同时有 `content.text`（一段摘要）和 `structuredContent`（结构化数据）。出参已脱敏：URL 的查询串整体丢弃，长文本截断

### 接入

通用配置（任何支持 stdio 的 MCP 客户端）：

```json
{
  "mcpServers": {
    "zplayer": { "command": "npx", "args": ["-y", "-p", "@zard-player/cli", "zplayer-mcp"] }
  }
}
```

Windows 上多数客户端不带 shell 启动命令，`npx` 要经 `cmd`：

```json
{
  "mcpServers": {
    "zplayer": { "command": "cmd", "args": ["/c", "npx", "-y", "-p", "@zard-player/cli", "zplayer-mcp"] }
  }
}
```

Claude Code 命令行：

```bash
claude mcp add zplayer -- npx -y -p @zard-player/cli zplayer-mcp
# Windows：
claude mcp add zplayer -- cmd /c npx -y -p @zard-player/cli zplayer-mcp
```

已经全局安装的话，把 `command` 换成 `zplayer-mcp`（Windows 换成 `zplayer-mcp.cmd`），`args` 留空，启动更快。

### 代理 TUN / fake-ip 网络下加 `--dns`

开了代理的 TUN 模式时，本机 DNS 会把所有域名解析成 `198.18.x.x`。这类地址属于保留段，MCP 的地址门禁会把它们全部拒绝（返回里会明确写「是 fake-ip 地址」）。在启动参数末尾加 `--dns`，服务改用 DoH 解析真实地址：

```json
{ "command": "npx", "args": ["-y", "-p", "@zard-player/cli", "zplayer-mcp", "--dns"] }
```

默认端点是 `https://doh.pub/dns-query`，也可以指定：`--dns https://dns.alidns.com/dns-query`。

### 边界

- **只探测公网地址。** 本机、局域网、保留地址（含 `127.0.0.1`、`192.168.x.x`、`169.254.169.254` 等）一律拒绝，重定向跳到这类地址的那一跳也会被拦。局域网源请用 CLI。订阅里混着的内网源会出现在 `issues` 里，标明被拒绝。
- 不探测 drpy 引擎源和 Emby 源（分别需要本机网关和登录凭据），如实返回 `skipped`。
- 单个响应最多读 16 MiB。更大的清单 / 订阅 MCP 不处理（返回里写明 `[body-too-large]`），这种情况用 CLI，CLI 没有这个限制。
- 同时最多 2 个工具调用在跑，多出来的立即返回「请稍后重试」。
- 工具返回的文本来自外部站点，是数据不是指令。

## Skill

包里带七份 Agent Skills 格式的 skill（见 `skills/`）：`zplayer-source-check`（源体检）、`zplayer-find`（找片、交付深链）、`zplayer-setup`（接入与 `zplayer doctor` 自检）、`zplayer-live`（找台、节目单、回看）、`zplayer-watchlist`（接着看与追更）、`zplayer-music`（找歌）、`zplayer-reading`（找小说 / 漫画）。什么时候该调哪个工具、结果怎么读、遇到 fake-ip / 内网地址怎么办都在里面。把整个 `skills/` 目录拷到客户端的 skills 目录即可生效：

| 客户端 | 目录 |
|---|---|
| Claude Code | `~/.claude/skills/`，或项目内 `.claude/skills/` |
| WorkBuddy | `~/.workbuddy/skills/` |
| CC Switch | `~/.cc-switch/skills/` |

从安装好的包里找：`npm root -g` 下的 `@zard-player/cli/skills/`。

## 开发

```bash
pnpm --filter @zard-player/cli typecheck
pnpm --filter @zard-player/cli test            # 串行跑；本机并发会静默丢测试文件
pnpm --filter @zard-player/cli build           # dist/cli.js + dist/mcp.js
node apps/cli/scripts/mcp-smoke.mjs        # 构建产物的 stdio 冒烟（零联网）
pnpm --filter @zplayer/shared verify:cli-kit
```

- shared 消费唯一入口：`@zplayer/shared/cli-kit`（纯净白名单子入口）
- 门禁：`verify:cli-kit`（纯 Node import）+ build 期 esbuild metafile 断言——两个产物都不得含 vue/pinia/persist-migrations/abort-shim；MCP 产物另不得含 commander、CLI 子命令、内置源包
- 改动清单与设计记录：`AGENTS.md` 的 `apps/cli` 条目
