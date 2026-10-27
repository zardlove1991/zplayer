// apps/cli/src/commands/probe.ts
// runCli：可测入口（e2e 直接 import）。命令内部错误走 process.exitCode = 2，
// runCli 收口返回 process.exitCode；commander 的 help/version 退出码 0、用法错误 2。
import { Command } from 'commander'
import { registerConfigCommand } from './config'
import { registerSourceCommand } from './source'

export interface CliIo {
  stdout: (s: string) => void
  stderr: (s: string) => void
}

export const defaultIo: CliIo = {
  stdout: s => process.stdout.write(s),
  stderr: s => process.stderr.write(s),
}

export function createProgram(io: CliIo): Command {
  const program = new Command()
  program.name('zplayer').description('zplayer 源探针 CLI').version('0.1.0').exitOverride()
  program.configureOutput({ writeOut: io.stdout, writeErr: io.stderr })
  registerConfigCommand(program, io)
  registerSourceCommand(program, io)
  return program
}

export async function runCli(argv: string[], io: CliIo = defaultIo): Promise<number> {
  process.exitCode = 0
  const program = createProgram(io)
  try {
    await program.parseAsync(argv, { from: 'user' })
    return process.exitCode ?? 0
  }
  catch (err: any) {
    if (err?.name === 'CommanderError') return err.exitCode === 0 ? 0 : 2
    io.stderr(`${err instanceof Error ? err.message : err}\n`)
    return 2
  }
}
