// apps/cli/src/commands/source.ts
import type { Command } from 'commander'
import { addSubscription, loadConfig, removeSubscription } from '../config/store'
import { redactUrl } from '../redact'
import type { CliIo } from './probe'

const KINDS = ['auto', 'tvbox', 'm3u', 'txt'] as const

export function registerSourceCommand(program: Command, io: CliIo): void {
  const source = program.command('source').description('订阅清单管理')

  source.command('list').description('列出已登记订阅')
    .action(() => {
      const subs = loadConfig().subscriptions
      if (!subs.length) {
        io.stdout('（无订阅）\n')
        return
      }
      for (const s of subs) io.stdout(`${s.id}  ${s.kind.padEnd(5)}  ${s.name}  ${s.url}\n`)
    })

  source.command('add <url>').description('登记订阅（kind: auto|tvbox|m3u|txt，默认 auto）')
    .option('--name <name>', '显示名')
    .option('--kind <kind>', '清单类型', 'auto')
    .action((url: string, opts: { name?: string, kind: string }) => {
      if (!(KINDS as readonly string[]).includes(opts.kind)) {
        io.stderr(`kind 必须是 ${KINDS.join('/')}\n`)
        process.exitCode = 2
        return
      }
      const e = addSubscription(url, { name: opts.name, kind: opts.kind as (typeof KINDS)[number] })
      io.stdout(`已登记：${e.id}  ${e.name}  ${redactUrl(e.url)}\n`)
    })

  source.command('remove <idOrUrl>').description('移除订阅')
    .action((idOrUrl: string) => {
      if (!removeSubscription(idOrUrl)) {
        io.stderr(`未找到订阅：${idOrUrl}\n`)
        process.exitCode = 2
        return
      }
      io.stdout('已移除\n')
    })
}
