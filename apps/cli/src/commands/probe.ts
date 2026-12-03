// apps/cli/src/commands/probe.ts
// runCli：可测入口（e2e 直接 import）。命令内部错误走 process.exitCode = 2，
// runCli 收口返回 process.exitCode；commander 的 help/version 退出码 0、用法错误 2。
// 注意：esbuild 打包会把 commander 类改名（CommanderError→CommanderError2），err.name 不可靠。
import { Command, InvalidArgumentError } from 'commander'
import { createRequire } from 'node:module'
import { loadConfig, resolveCredentials } from '../config/store'
import { DEFAULT_DOH_ENDPOINT, installDohResolver } from '../platform/doh'
import { setVerboseLogging } from '../platform/node-fetch-client'
import { applyStrictMobile } from '../probe/judge'
import { probeLiveSource } from '../probe/live'
import { probeVideoSource } from '../probe/video'
import { ProbeScheduler } from '../probe/scheduler'
import { createBuiltinProvider } from '../providers/builtin'
import { mergePacks } from '../providers/merge'
import { createSubscriptionProvider } from '../providers/subscription'
import { createWebdavProvider } from '../providers/webdav'
import { buildReport, renderJson, renderTable } from '../report/schema'
import type { ReportOptions } from '../report/schema'
import { registerConfigCommand } from './config'
import { registerDriveCommand } from './drive'
import { registerPackCommand } from './pack'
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
  registerPackCommand(program, io)
  registerDriveCommand(program, io)
  registerProbeCommand(program, io)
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
    // 按 code 前缀鸭子类型判（esbuild 类改名后 err.name 不可靠）：help/version 0、其余用法错 2
    if (err && typeof err.code === 'string' && err.code.startsWith('commander.')) {
      return err.exitCode === 0 ? 0 : 2
    }
    io.stderr(`${err instanceof Error ? err.message : err}\n`)
    return 2
  }
}

interface ProbeArgs {
  from: string
  domain: string
  deep: boolean
  samples: number
  channelSample: number | null
  retries: number
  concurrency: number
  timeout: number
  deadline: number
  refresh: boolean
  includeDisabled: boolean
  channels: boolean
  json: boolean
  table: boolean
  redact: boolean
  strict: boolean
  strictMobile: boolean
  verbose: boolean
  /** --dns [url]：true = 用默认 DoH 端点；string = 自定义端点；undefined = 不启用 */
  dns?: boolean | string
}

// 数字/时长类 flag 统一严格解析（parseArg 抛 InvalidArgumentError → runCli 退出码 2）：
// 不做「非法输入静默回退默认值」——用户 --deadline 5min 拼错单位却按 5m 跑，比报错更危险
function intArg(min: number): (v: string) => number {
  return (v) => {
    const n = Number(v)
    if (!Number.isInteger(n) || n < min) throw new InvalidArgumentError(`必须是 ≥${min} 的整数，收到：${v}`)
    return n
  }
}

/** 数字 + 可选单位 ms/s/m（无单位 = ms）；非法格式直接报错 */
function durationArg(v: string): number {
  const m = v.match(/^(\d+)(ms|s|m)?$/)
  if (!m) throw new InvalidArgumentError(`格式：数字 + 可选单位 ms/s/m（如 10s、5m），收到：${v}`)
  const n = Number(m[1])
  return m[2] === 'm' ? n * 60_000 : m[2] === 's' ? n * 1000 : n
}

export function registerProbeCommand(program: Command, io: CliIo): void {
  program.command('probe').description('探测源（供应方由 --from 决定）')
    .option('--from <provider>', 'builtin|subscription|webdav|all', 'all')
    .option('--domain <domain>', 'video|live|all', 'all')
    .option('--deep', 'L3 深度', false)
    .option('--samples <n>', '延迟采样次数', intArg(1), 1)
    .option('--channel-sample <n>', 'live 频道抽样数（默认全部探）', intArg(1), null)
    .option('--retries <n>', '网络错误重试次数（4xx/5xx 永不重试）', intArg(0), 0)
    .option('--concurrency <n>', '全局并发（上限 64）', intArg(1), 8)
    .option('--timeout <dur>', '单请求超时（如 10s）', durationArg, 10_000)
    .option('--deadline <dur>', '全局截止（如 5m）', durationArg, 300_000)
    .option('--refresh', '忽略订阅缓存', false)
    .option('--include-disabled', '连停用源一起探测（Observation 标记 disabled）', false)
    // commander v14 不认 '--x / --no-x' 联合写法（实测 args 变 {'/': true}，x 恒 undefined，
    // 曾导致：默认脱敏失效 + 频道 obs 永不进报告 + options 字段缺失）。只能单独声明 --no-x（默认 true）。
    .option('--no-channels', '关闭频道级探活与输出（默认开）')
    .option('--json', 'JSON 输出（非 TTY 默认）', false)
    .option('--table', '表格输出（TTY 默认）', false)
    .option('--no-redact', '关闭 URL 凭据脱敏（默认开）')
    .option('--strict', 'degraded 也返回非 0', false)
    .option('--strict-mobile', '明文 http 源降级 degraded（模拟移动端限制）', false)
    .option('--dns [url]', `用 DoH 解析绕过本地 DNS 污染（默认 ${DEFAULT_DOH_ENDPOINT}）`)
    .option('--verbose', '打印每个请求', false)
    .action(async (args: ProbeArgs) => {
      process.exitCode = await runProbe(args, io)
    })
}

async function confirm(question: string): Promise<boolean> {
  const readline = await import('node:readline/promises')
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    return /^\s*(y|yes)\s*$/i.test(await rl.question(question))
  }
  finally {
    rl.close()
  }
}

async function runProbe(args: ProbeArgs, io: CliIo): Promise<number> {
  setVerboseLogging(args.verbose)

  // --dns：DoH 解析（必须在任何网络请求之前安装，provider / 探针共用全局 dispatcher）
  if (args.dns) {
    const endpoint = typeof args.dns === 'string' ? args.dns : DEFAULT_DOH_ENDPOINT
    try {
      const u = new URL(endpoint)
      if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('protocol')
    }
    catch {
      io.stderr(`--dns 需要合法的 http(s) URL，收到：${endpoint}\n`)
      return 2
    }
    installDohResolver(endpoint, { verbose: args.verbose })
    io.stderr(`[dns] 使用 DoH：${endpoint}\n`)
  }

  // --no-redact：TTY 二次确认（spec §10.3）
  if (!args.redact && process.stdout.isTTY) {
    const ok = await confirm('关闭脱敏会把凭据打进报告，确认？(y/N) ')
    if (!ok) {
      io.stderr('已取消\n')
      return 2
    }
  }

  const depth: 0 | 1 | 2 | 3 = args.deep ? 3 : 2
  const options: ReportOptions = {
    depth,
    samples: args.samples,
    channelSample: args.channelSample,
    retries: args.retries,
    timeoutMs: args.timeout,
    deadlineMs: args.deadline,
    concurrency: args.concurrency,
    includeDisabled: args.includeDisabled,
    channels: args.channels,
    strictMobile: args.strictMobile,
    redact: args.redact,
  }

  // 1. 供应方选择（优先序：webdav > subscription > builtin；--from 单选只跑一个）
  if (!['all', 'builtin', 'subscription', 'webdav'].includes(args.from)) {
    io.stderr(`--from 必须是 all|builtin|subscription|webdav，收到：${args.from}\n`)
    return 2
  }
  if (!['all', 'video', 'live'].includes(args.domain)) {
    io.stderr(`--domain 必须是 all|video|live，收到：${args.domain}\n`)
    return 2
  }
  const cfg = loadConfig()
  const credentials = resolveCredentials(cfg)
  const selected = args.from === 'all' ? ['webdav', 'subscription', 'builtin'] : [args.from]
  const providerDefs: Array<{ id: string, make: () => { id: string, load: (o: any) => Promise<any> } }> = []
  if (selected.includes('webdav') && cfg.webdav?.endpoint) {
    providerDefs.push({
      id: 'webdav',
      make: () => createWebdavProvider({
        endpoint: cfg.webdav!.endpoint,
        remotePath: cfg.webdav!.remotePath || '/',
        username: credentials.webdavUsername,
        password: credentials.webdavPassword,
        syncPassword: credentials.syncPassword,
      }),
    })
  }
  if (selected.includes('subscription') && cfg.subscriptions.length) {
    providerDefs.push({ id: 'subscription', make: () => createSubscriptionProvider(cfg.subscriptions, { refresh: args.refresh, timeoutMs: args.timeout }) })
  }
  if (selected.includes('builtin')) {
    providerDefs.push({ id: 'builtin', make: () => createBuiltinProvider() })
  }
  if (!providerDefs.length) {
    io.stderr('没有可用的供应方（检查 --from 与 config：webdav 需先 config set webdav.endpoint；subscription 需先 source add）\n')
    return 2
  }

  // 2. 加载 packs（单 provider 失败不连坐；全部失败 = 无法运行 → 3）
  const providers: any[] = []
  const packs: any[] = []
  let failedProviders = 0
  for (const def of providerDefs) {
    try {
      const { pack, notes } = await def.make().load({ refresh: args.refresh, timeoutMs: args.timeout })
      providers.push({
        id: def.id,
        packVersion: pack.packVersion,
        sourceCount: (pack.domains.video?.length ?? 0) + (pack.domains.live?.length ?? 0),
        error: null,
        notes,
      })
      packs.push({ id: def.id, pack })
    }
    catch (err) {
      failedProviders++
      providers.push({ id: def.id, packVersion: '—', sourceCount: 0, error: err instanceof Error ? err.message : String(err), notes: [] })
    }
  }
  if (failedProviders === providerDefs.length) {
    io.stderr('所有供应方加载失败，无法运行\n')
    return 3
  }

  // 3. 合并去重 → SourceSet（优先序已按 webdav > subscription > builtin 传入）
  const merged = mergePacks(packs)
  const scheduler = new ProbeScheduler({
    concurrency: options.concurrency,
    retries: options.retries,
    deadlineAt: Date.now() + args.deadline,
  })

  const sourceObs: any[] = []
  const channelObs: any[] = []
  let cleartextCount = 0

  const deadlineSkip = (domain: 'video' | 'live') => ({
    entity: 'source',
    domain,
    sourceId: 'deadline',
    name: '（截止前未开始）',
    type: domain === 'video' ? 'video' : 'live',
    status: 'skipped',
    reason: 'deadline',
    cleartext: false,
    latencyMs: 0,
    checkedAt: new Date().toISOString(),
    depth,
    samples: options.samples,
    checks: {},
    error: null,
  })

  // 4. video 域
  const videoSites = args.domain === 'live'
    ? []
    : merged.video.filter(s => args.includeDisabled || s.enabled !== false)
  // 用 mapSources 的有序返回值（输入序）而非 worker 内副作用 push（完成序）：
  // 报告宣称确定性可 diff，观测顺序必须不随完成时序漂移
  const videoResults = await scheduler.mapSources(videoSites, async (site): Promise<any> => {
    if (scheduler.isPastDeadline()) {
      return { ...deadlineSkip('video'), sourceId: site.id, name: site.name, type: site.type }
    }
    const obs = await probeVideoSource(site, {
      depth,
      samples: options.samples,
      strictMobile: options.strictMobile,
      includeDisabled: options.includeDisabled,
      timeoutMs: args.timeout,
    }, scheduler)
    if (obs.cleartext && obs.status !== 'skipped') cleartextCount++
    return obs
  })
  sourceObs.push(...videoResults)

  // 5. live 域（源级必做；频道探活受 --channels）
  const liveSources = args.domain === 'video' ? [] : merged.live
  const liveResults = await scheduler.mapSources(liveSources, async (src): Promise<any> => {
    if (scheduler.isPastDeadline()) {
      return { ...deadlineSkip('live'), sourceId: src.id, name: src.name }
    }
    const obs = await probeLiveSource(src, {
      channelSample: options.channelSample,
      timeoutMs: args.timeout,
      probeChannels: options.channels,
    }, scheduler)
    if (obs.cleartext && obs.status !== 'skipped') cleartextCount++
    if (options.strictMobile) {
      const sm = applyStrictMobile({ status: obs.status, reason: obs.reason }, obs.cleartext)
      obs.status = sm.status
      obs.reason = sm.reason
    }
    channelObs.push(...obs.channels)
    obs.channels = []
    return obs
  })
  sourceObs.push(...liveResults)

  // 6. 报告 + 输出 + 退出码
  const require0 = createRequire(import.meta.url)
  let toolVersion = '0.1.0'
  try {
    toolVersion = require0('../../package.json').version ?? toolVersion
  }
  catch { /* dist 内路径解析失败用默认 */ }
  const report = buildReport({
    generatedAt: new Date().toISOString(),
    toolVersion,
    options,
    providers,
    conflicts: merged.conflicts,
    sourceObservations: sourceObs,
    channelObservations: channelObs,
    cleartextCount,
  })

  const wantJson = args.json || (!args.table && !process.stdout.isTTY)
  io.stdout(wantJson
    ? `${renderJson(report, options.redact)}\n`
    : `${renderTable({ ...report, cleartextCount })}\n`)

  const { degraded, fail } = report.summary
  if (fail > 0) return 1
  if (args.strict && degraded > 0) return 1
  return 0
}
