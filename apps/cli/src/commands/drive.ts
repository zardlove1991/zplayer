// apps/cli/src/commands/drive.ts
// 网盘驱动命令组：用命令行验证 @zplayer/shared/drive 的协议层。
// 当前只有夸克；凭据走 --cookie 或环境变量，不落盘。
import type { Command } from 'commander'
import { DriveError, getDriveProvider, listDriveProviders } from '@zplayer/shared/drive'
import type { DriveAccount, DriveEntry, DriveProviderId } from '@zplayer/shared/drive'
import type { CliIo } from './probe'

const COOKIE_ENV = 'ZPLAYER_QUARK_COOKIE'

function resolveCookie(flag?: string): string {
  const cookie = String(flag || process.env[COOKIE_ENV] || '').trim()
  if (!cookie) {
    throw new Error(`缺少 --cookie（或设置环境变量 ${COOKIE_ENV}）。\n`
      + '获取方式：浏览器登录 pan.quark.cn → 开发者工具 → Network → 任意请求的 Cookie 请求头。')
  }
  return cookie
}

function makeAccount(cookie: string): DriveAccount {
  return { id: 'cli', provider: 'quark', name: 'CLI 夸克账号', credential: cookie }
}

function formatSize(bytes: number): string {
  if (!bytes) return '-'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let i = 0
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024
    i++
  }
  return `${value.toFixed(i === 0 ? 0 : 1)}${units[i]}`
}

function renderEntries(entries: DriveEntry[]): string {
  if (!entries.length) return '（空目录）\n'
  return entries
    .map(e => `${e.type === 'folder' ? 'DIR ' : 'FILE'}  ${formatSize(e.size).padStart(8)}  ${e.name}  ${e.fileId}`)
    .join('\n') + '\n'
}

/** Cookie 脱敏：保留键名，值替换为 ***。 */
function maskCookie(cookie: string): string {
  return cookie.split(';')
    .map(part => part.trim())
    .filter(Boolean)
    .map((part) => {
      const i = part.indexOf('=')
      return i > 0 ? `${part.slice(0, i)}=***` : part
    })
    .join('; ')
}

function maskHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [
      key,
      key.toLowerCase() === 'cookie' ? maskCookie(value) : value,
    ]),
  )
}

function reportError(io: CliIo, err: unknown): void {
  if (err instanceof DriveError) {
    io.stderr(`[${err.kind}] ${err.message}${err.providerCode !== undefined ? `（code=${err.providerCode}）` : ''}\n`)
  }
  else {
    io.stderr(`${err instanceof Error ? err.message : String(err)}\n`)
  }
  process.exitCode = 2
}

function providerOf(value: string): DriveProviderId {
  const providers = listDriveProviders().map(p => p.id)
  if (!providers.includes(value as DriveProviderId)) {
    throw new Error(`未知 provider：${value}（可用：${providers.join(', ')}）`)
  }
  return value as DriveProviderId
}

export function registerDriveCommand(program: Command, io: CliIo): void {
  const drive = program.command('drive').description('网盘驱动（自研协议层，当前支持夸克）')

  drive.command('providers')
    .description('列出已注册的网盘 provider')
    .option('--json', 'JSON 输出', false)
    .action((opts: { json: boolean }) => {
      const providers = listDriveProviders()
      io.stdout(opts.json
        ? `${JSON.stringify(providers, null, 2)}\n`
        : `${providers.map(p => `${p.id}\t${p.label}`).join('\n')}\n`)
    })

  drive.command('ls')
    .description('列出目录')
    .option('--provider <id>', 'provider id', 'quark')
    .option('--cookie <cookie>', `夸克 Cookie（或环境变量 ${COOKIE_ENV}）`)
    .option('--parent <fileId>', '父目录 fileId', '0')
    .option('--page <n>', '页码（从 1 开始）', '1')
    .option('--size <n>', '每页数量', '100')
    .option('--json', 'JSON 输出', false)
    .action(async (opts: { provider: string, cookie?: string, parent: string, page: string, size: string, json: boolean }) => {
      try {
        const provider = getDriveProvider(providerOf(opts.provider))
        const account = makeAccount(resolveCookie(opts.cookie))
        const result = await provider.list(account, opts.parent, {
          page: Number(opts.page),
          pageSize: Number(opts.size),
        })
        if (opts.json) {
          io.stdout(`${JSON.stringify({ ...result, provider: provider.id }, null, 2)}\n`)
          return
        }
        io.stdout(`目录 ${opts.parent}（${result.entries.length} 项${result.total !== undefined ? ` / 共 ${result.total}` : ''}）\n`)
        io.stdout(renderEntries(result.entries))
      }
      catch (err) {
        reportError(io, err)
      }
    })

  drive.command('search')
    .description('搜索文件')
    .argument('<keyword>', '关键词')
    .option('--provider <id>', 'provider id', 'quark')
    .option('--cookie <cookie>', `夸克 Cookie（或环境变量 ${COOKIE_ENV}）`)
    .option('--size <n>', '返回数量上限', '100')
    .option('--json', 'JSON 输出', false)
    .action(async (keyword: string, opts: { provider: string, cookie?: string, size: string, json: boolean }) => {
      try {
        const provider = getDriveProvider(providerOf(opts.provider))
        const account = makeAccount(resolveCookie(opts.cookie))
        const entries = await provider.search(account, keyword, { pageSize: Number(opts.size) })
        if (opts.json) {
          io.stdout(`${JSON.stringify({ entries, provider: provider.id }, null, 2)}\n`)
          return
        }
        io.stdout(`搜索「${keyword}」：${entries.length} 项\n`)
        io.stdout(renderEntries(entries))
      }
      catch (err) {
        reportError(io, err)
      }
    })

  drive.command('url')
    .description('取可播放直链（含必需请求头）')
    .argument('<fileId>', '文件 fileId')
    .option('--provider <id>', 'provider id', 'quark')
    .option('--cookie <cookie>', `夸克 Cookie（或环境变量 ${COOKIE_ENV}）`)
    .option('--headers', '输出播放请求头（Cookie 脱敏）', false)
    .option('--json', 'JSON 输出（Cookie 脱敏）', false)
    .action(async (fileId: string, opts: { provider: string, cookie?: string, headers: boolean, json: boolean }) => {
      try {
        const provider = getDriveProvider(providerOf(opts.provider))
        const account = makeAccount(resolveCookie(opts.cookie))
        const stream = await provider.resolveStream(account, fileId)
        if (opts.json) {
          io.stdout(`${JSON.stringify({ ...stream, headers: maskHeaders(stream.headers) }, null, 2)}\n`)
          return
        }
        io.stdout(`${stream.url}\n`)
        if (opts.headers) {
          io.stdout('\n播放请求头（Cookie 已脱敏）：\n')
          for (const [key, value] of Object.entries(maskHeaders(stream.headers))) {
            io.stdout(`  ${key}: ${value}\n`)
          }
        }
      }
      catch (err) {
        reportError(io, err)
      }
    })
}