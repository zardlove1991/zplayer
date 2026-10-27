// apps/cli/src/commands/config.ts
import type { Command } from 'commander'
import { configDir, loadConfig, saveConfig } from '../config/store'
import type { CliIo } from './probe'

const ALLOWED_KEYS = ['webdav.endpoint', 'webdav.remotePath', 'webdav.username', 'webdav.password', 'webdav.syncPassword']

export function registerConfigCommand(program: Command, io: CliIo): void {
  const config = program.command('config').description('配置读写')

  config.command('path').description('显示配置文件路径')
    .action(() => {
      io.stdout(`${configDir()}\n`)
    })

  config.command('show').description('显示配置（凭据掩码）')
    .action(() => {
      const cfg = loadConfig()
      const masked = {
        ...cfg,
        webdav: cfg.webdav && {
          ...cfg.webdav,
          password: cfg.webdav.password ? '***' : undefined,
          syncPassword: cfg.webdav.syncPassword ? '***' : undefined,
        },
      }
      io.stdout(`${JSON.stringify(masked, null, 2)}\n`)
    })

  config.command('set <key> <value>').description(`设置 ${ALLOWED_KEYS.join(' / ')}`)
    .action((key: string, value: string) => {
      if (!ALLOWED_KEYS.includes(key)) {
        io.stderr(`不支持的配置键：${key}（可用：${ALLOWED_KEYS.join(' / ')}）\n`)
        process.exitCode = 2
        return
      }
      const cfg = loadConfig()
      const field = key.split('.')[1]
      cfg.webdav = { endpoint: '', remotePath: '/zplayer/', ...cfg.webdav, [field]: value }
      saveConfig(cfg)
    })
}
