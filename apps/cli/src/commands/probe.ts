// apps/cli/src/commands/probe.ts（Task 4 骨架：Task 5/6/14 逐步挂载 config/source/pack/probe 命令）
export interface CliIo {
  stdout: (s: string) => void
  stderr: (s: string) => void
}

export const defaultIo: CliIo = {
  stdout: s => process.stdout.write(s),
  stderr: s => process.stderr.write(s),
}

export async function runCli(argv: string[], io: CliIo = defaultIo): Promise<number> {
  io.stderr('zplayer cli: 尚未实现命令（骨架）\n')
  return 2
}
