// apps/cli/src/main.ts
// 启动第一件事：注入 Node 传输层（未注入时任何 adapter 调用都会抛「PlatformHttp 未注入」）。
// 同时把 @zplayer/shared/cli-kit 全图拉进 bundle —— 门禁②（esbuild metafile 扫 vue/pinia）
// 从此刻起真正覆盖 shared 传递闭包。
import { installNodePlatformHttp } from './platform/node-fetch-client'

installNodePlatformHttp()

import { runCli, defaultIo } from './commands/probe'

const exitCode = await runCli(process.argv.slice(2), defaultIo)
process.exit(exitCode)
