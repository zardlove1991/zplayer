// apps/cli/src/commands/doctor.ts
// zplayer doctor：自检 MCP 接入环境（Node 版本 / fake-ip / 桌面端在线 / 片单）。
import { lookup } from 'node:dns/promises'
import type { Command } from 'commander'
import { classifyAddress } from '../platform/host-gate'
import { probeDesktopBridge, resolveSiteList } from '../core/site-list'
import type { CliIo } from './probe'

export function registerDoctorCommand(program: Command, io: CliIo): void {
  program.command('doctor')
    .description('自检 zplayer-mcp 接入环境')
    .option('--json', 'JSON 输出', false)
    .action(async (opts: { json: boolean }) => {
      const node = process.version
      // fake-ip 检测：解析一个公网域名，若落在基准测试段（198.18.0.0/15）即为代理 TUN 的 fake-ip
      let dns: { host: string, address: string, verdict: string } | null = null
      try {
        const probeHost = 'example.com'
        const found = await lookup(probeHost)
        dns = { host: probeHost, address: found.address, verdict: classifyAddress(found.address) }
      }
      catch {
        dns = null
      }
      const bridgePort = await probeDesktopBridge()
      const list = await resolveSiteList({ timeoutMs: 8000 })

      const payload = {
        node,
        nodeOk: Number(node.slice(1).split('.')[0]) >= 20,
        dns,
        fakeIp: dns?.verdict === 'fake-ip',
        desktopBridge: bridgePort === null ? null : { host: '127.0.0.1', port: bridgePort },
        siteList: { origin: list.origin, total: list.total, searchable: list.sites.length, skipped: list.skipped },
        configHint: list.origin === 'none' ? '用 zplayer source add <url> 登记订阅' : null,
      }
      if (opts.json) {
        io.stdout(`${JSON.stringify(payload, null, 2)}\n`)
        return
      }
      io.stdout(`zplayer doctor\n`)
      io.stdout(`Node: ${node} ${payload.nodeOk ? '✓' : '✗ 需要 ≥20'}\n`)
      io.stdout(`DNS: ${dns ? `${dns.host} → ${dns.address}（${dns.verdict}）` : '解析失败'}${payload.fakeIp ? '  ← fake-ip，给 zplayer-mcp 加 --dns' : ''}\n`)
      io.stdout(`桌面端桥: ${bridgePort === null ? '未在线' : `127.0.0.1:${bridgePort}`}\n`)
      io.stdout(`片单: ${list.origin}（共 ${list.total}，可搜 ${list.sites.length}）\n`)
      if (payload.configHint) io.stdout(`${payload.configHint}\n`)
    })
}
