// apps/cli/src/commands/pack.ts
import type { Command } from 'commander'
import { createBuiltinProvider } from '../providers/builtin'
import type { CliIo } from './probe'

export function registerPackCommand(program: Command, io: CliIo): void {
  const pack = program.command('pack').description('内置源包')

  pack.command('info').description('显示内置包元信息与 checksum')
    .action(async () => {
      const { pack: p, notes } = await createBuiltinProvider().load({ refresh: false, timeoutMs: 0, credentials: {} })
      io.stdout(`packVersion : ${p.packVersion}\n`)
      io.stdout(`generatedAt : ${p.generatedAt}\n`)
      io.stdout(`maintainer  : ${p.maintainer ?? '—'}\n`)
      io.stdout(`checksum    : ${p.checksum ?? '—'}\n`)
      io.stdout(`video 条目  : ${p.domains.video?.length ?? 0}\n`)
      io.stdout(`live  条目  : ${p.domains.live?.length ?? 0}\n`)
      for (const n of notes) io.stderr(`[note] ${n}\n`)
    })
}
