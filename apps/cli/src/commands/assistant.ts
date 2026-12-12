// apps/cli/src/commands/assistant.ts
// zplayer assistant status|revoke：查看 / 撤销桌面助手配对（设置页对应的 CLI 面）。
import type { Command } from 'commander'
import { clearAssistantToken, readAssistantToken } from '../config/store'
import { probeAssistant } from '../platform/assistant-client'
import type { CliIo } from './probe'

export function registerAssistantCommand(program: Command, io: CliIo): void {
  const group = program.command('assistant').description('桌面端助手接口配对')

  group.command('status').description('查看配对状态').action(async () => {
    const port = await probeAssistant()
    const token = readAssistantToken()
    io.stdout(`桌面端助手：${port === null ? '未在线' : `127.0.0.1:${port}`}\n`)
    io.stdout(`本机 token：${token ? '已配对' : '未配对'}\n`)
  })

  group.command('revoke').description('撤销配对（删除本机 token）').action(() => {
    clearAssistantToken()
    io.stdout('已撤销本机 token；下次 MCP 调用会重新在桌面端弹确认框\n')
  })
}
