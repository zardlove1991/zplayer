// apps/cli/src/mcp/args.ts
// zplayer-mcp 的启动参数解析（纯函数）。刻意不引 commander：MCP 进程里不需要它，
// 而且 commander 的 help/version 会写 stdout——stdout 是协议信道。
import { DEFAULT_DOH_ENDPOINT } from '../platform/doh'

export interface McpCliArgs {
  help: boolean
  version: boolean
  /** undefined = 不启用；字符串 = DoH 端点（裸 --dns = 默认端点） */
  dns?: string
  /** 无法识别的参数（只告警，不中止：宿主有时会附加自己的参数） */
  unknown: string[]
}

export function parseCliArgs(argv: string[]): McpCliArgs {
  const out: McpCliArgs = { help: false, version: false, unknown: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--help' || a === '-h') out.help = true
    else if (a === '--version') out.version = true
    else if (a === '--dns') {
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith('-')) {
        out.dns = next
        i++
      }
      else {
        out.dns = DEFAULT_DOH_ENDPOINT
      }
    }
    else if (a.startsWith('--dns=')) out.dns = a.slice('--dns='.length)
    else out.unknown.push(a)
  }
  return out
}

export const MCP_HELP = `zplayer-mcp —— zplayer 源体检的 stdio MCP 服务（与 App 同一套探测逻辑，只读）

用法：zplayer-mcp [--dns [url]]

  --dns [url]   用 DoH 解析真实地址。本机开了代理 TUN / fake-ip 时必加——那种网络下
                所有域名都被解析成 198.18.x.x，地址门禁会把它们当保留地址拒绝。
                省略 url 时用 ${DEFAULT_DOH_ENDPOINT}
  --version     打印版本
  --help        打印本说明

说明：
  - 通过 stdin / stdout 讲 MCP（stdio），需要由 MCP 客户端拉起，直接运行会一直等待输入。
  - 三个只读工具：probe_video_source / probe_live_source / check_subscription。
  - 只探测公网地址；本机 / 内网 / 保留地址一律拒绝，那类源请用 CLI：zplayer probe
  - 日志只写 stderr。
`
