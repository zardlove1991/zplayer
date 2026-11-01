# @zplayer/cli（zplayer 源探针）

与 App 同一套 shared 逻辑探测视频源与直播源，输出可 diff 的 JSON / 表格报告。

```bash
# 构建（esbuild bundle，内置门禁②：产物模块图断言无 vue/pinia）
pnpm --filter @zplayer/cli build
node dist/cli.js --help

# 探测（供应方由 --from 决定）
node dist/cli.js probe --from all            # webdav > subscription > builtin
node dist/cli.js probe --from subscription --deep --json
node dist/cli.js probe --domain live --channel-sample 20
node dist/cli.js probe --from builtin --dns          # DoH 解析，绕过本地 DNS 污染（默认 doh.pub）
node dist/cli.js probe --dns https://dns.google/resolve

# 订阅管理
node dist/cli.js source add <url> [--name N] [--kind auto|tvbox|m3u|txt]
node dist/cli.js source list

# 内置源包（公开仓库为空示例包；真实清单构建期注入，不进 git）
node dist/cli.js pack info
ZPLAYER_PACK_SOURCE=<路径|URL> node scripts/inject-builtin-pack.mjs
```

- 报告契约：`docs/superpowers/specs/2026-10-27-zplayer-cli-probe-design.md` §8（schemaVersion 1）
- shared 消费唯一入口：`@zplayer/shared/cli-kit`（纯净白名单子入口）
- 门禁：`pnpm --filter @zplayer/shared verify:cli-kit`（纯 Node import）+ build 期 esbuild metafile（无 vue/pinia/persist-migrations/abort-shim）
- 退出码：0 全 ok/skipped · 1 存在 fail（--strict 下 degraded 也算）· 2 用法/配置错 · 3 全部供应方加载失败
- `--dns`：本机 DNS 被污染时（域名只解析到拦截 IP、浏览器能开但 CLI 打不开）用 DoH 绕开；解析失败自动回退系统解析。端点建议 https（`http://` 端点的 DNS 查询明文传输，仅本地测试用）
- WebDAV 凭据优先级：`ZPLAYER_WEBDAV_PASSWORD` / `ZPLAYER_SYNC_PASSWORD` / `ZPLAYER_WEBDAV_USERNAME` > config
