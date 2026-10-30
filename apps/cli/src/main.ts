// apps/cli/src/main.ts
// 启动第一件事：注入 Node 传输层（未注入时任何 adapter 调用都会抛「PlatformHttp 未注入」）。
// 同时把 @zplayer/shared/cli-kit 全图拉进 bundle —— 门禁②（esbuild metafile 扫 vue/pinia）
// 从此刻起真正覆盖 shared 传递闭包。
import { installNodePlatformHttp } from './platform/node-fetch-client'

installNodePlatformHttp()

import { runCli, defaultIo } from './commands/probe'

const exitCode = await runCli(process.argv.slice(2), defaultIo)
// 管道下 stdout 写入是异步的：紧跟 write 的 process.exit 会丢弃仍在排队的最后一次写
// （--json 大报告超过 64KB 管道缓冲时被截尾，jq 解析失败）。空 write 的回调按 FIFO
// 在之前所有写排空后触发，再显式 exit（防 undici keep-alive socket 挂住进程）。
// exitCode 先落 process.exitCode 兜底：回调万一不触发，事件循环耗尽也能带码退出。
process.exitCode = exitCode
process.stdout.write('', () => process.exit(exitCode))
