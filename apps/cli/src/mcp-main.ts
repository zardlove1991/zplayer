// apps/cli/src/mcp-main.ts
// zplayer-mcp 入口：标准 stdio MCP 服务（只读源探测）。
// 与 CLI 入口（main.ts）结构性隔离：这里没有 commander、没有任何写 stdout 的代码——stdout 是协议信道，
// 混进一个字符就破坏 JSON-RPC 帧。日志一律 stderr。
// 启动顺序红线：先装传输层 → 再装地址门禁 → 最后连 stdio。顺序反了，门禁装好之前发出的请求不受保护。
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { MCP_HELP, parseCliArgs } from './mcp/args'
import { createMcpServer, SERVER_NAME } from './mcp/server'
import { createDohLookup } from './platform/doh'
import { installHostGate } from './platform/host-gate'
import { installNodePlatformHttp, MCP_MAX_BODY_BYTES, setMaxBodyBytes } from './platform/node-fetch-client'
import { toolVersion } from './tool-version'

const log = (msg: string) => console.error(`[zplayer-mcp] ${msg}`)

export async function runMcp(argv: string[] = process.argv.slice(2)): Promise<void> {
  const args = parseCliArgs(argv)
  // --help / --version 是用户显式请求，才允许写 stdout
  if (args.help) {
    process.stdout.write(MCP_HELP)
    return
  }
  if (args.version) {
    process.stdout.write(`${toolVersion()}\n`)
    return
  }
  if (args.unknown.length) log(`忽略无法识别的参数：${args.unknown.join(' ')}（只支持 --dns [url] / --help / --version）`)

  installNodePlatformHttp()
  // 响应体上限（解压后 16 MiB）：URL 由模型给出，清单 / 订阅整包读进内存，必须有界
  setMaxBodyBytes(MCP_MAX_BODY_BYTES)
  if (args.dns !== undefined) {
    let endpoint: URL
    try {
      endpoint = new URL(args.dns)
      if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') throw new Error('protocol')
    }
    catch {
      // 配置错误要响：静默回退会让用户以为 --dns 生效了，然后在 fake-ip 网络下全量被拒
      log(`--dns 需要合法的 http(s) URL，收到：${args.dns}`)
      process.exitCode = 2
      return
    }
    // DoH 端点自身豁免地址校验：fake-ip 网络下它的系统解析结果必然落在保留段，不豁免则 --dns 永远起不来
    installHostGate({
      lookup: createDohLookup(args.dns, { timeoutMs: 5000 }),
      exemptHosts: [endpoint.hostname],
      dnsEnabled: true,
    })
    log(`DoH 解析：${args.dns}`)
  }
  else {
    installHostGate()
  }

  const server = createMcpServer()
  const transport = new StdioServerTransport()
  await server.connect(transport)
  log(`${SERVER_NAME} MCP 服务已启动（v${toolVersion()}，只读源体检，stdio）`)

  // stdin 关闭即退出（MCP stdio 绑定要求）。SDK 文档说「没有其他 keep-alive 句柄会自然退出」，
  // 但连接池里的空闲 socket 会拖住事件循环，所以显式收口：先跑 SDK 自己的 onclose，再退出。
  const protocolOnClose = transport.onclose
  transport.onclose = () => {
    try {
      protocolOnClose?.()
    }
    finally {
      log('stdio 已关闭，退出')
      process.exit(0)
    }
  }
  // 兜底：传输层因任何原因没有触发 close，也不留僵尸进程
  process.stdin.on('end', () => {
    const timer = setTimeout(() => {
      log('stdin 关闭后仍未退出，强制退出')
      process.exit(0)
    }, 1500)
    timer.unref()
  })
}

runMcp().catch((err) => {
  log(`启动失败：${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
