// apps/cli/src/report/schema.ts
// ProbeReport 契约（spec §8.1）+ 表格渲染（spec §8.2）。
// summary 只统计 entity:'source'（频道数不进 total——一个 200 频道订阅会让汇总爆炸）；
// schemaVersion 是契约版本、toolVersion 是工具版本，两者分离。
import stringWidth from 'string-width'
import { redactText } from '../redact'

export interface ReportOptions {
  depth: number
  samples: number
  channelSample: number | null
  retries: number
  timeoutMs: number
  deadlineMs: number
  concurrency: number
  includeDisabled: boolean
  channels: boolean
  strictMobile: boolean
  redact: boolean
}

export interface ReportProvider {
  id: string
  packVersion: string
  sourceCount: number
  error: string | null
  notes: string[]
}

export interface ReportConflict {
  domain: string
  key: string
  kept: string
  dropped: string
  detail?: string
}

export interface ReportInput {
  generatedAt: string
  toolVersion: string
  options: ReportOptions
  providers: ReportProvider[]
  conflicts: ReportConflict[]
  sourceObservations: any[]
  channelObservations: any[]
  cleartextCount?: number
}

export interface ProbeReport {
  schemaVersion: 1
  generatedAt: string
  toolVersion: string
  options: ReportOptions
  providers: ReportProvider[]
  conflicts: ReportConflict[]
  summary: { total: number, ok: number, degraded: number, fail: number, skipped: number }
  observations: any[]
}

export function buildReport(input: ReportInput): ProbeReport {
  const summary = { total: 0, ok: 0, degraded: 0, fail: 0, skipped: 0 }
  for (const o of input.sourceObservations) {
    if (o.entity !== 'source') continue
    summary.total++
    if (o.status in summary) (summary as any)[o.status]++
  }
  return {
    schemaVersion: 1,
    generatedAt: input.generatedAt,
    toolVersion: input.toolVersion,
    options: input.options,
    providers: input.providers,
    conflicts: input.conflicts,
    summary,
    observations: [...input.sourceObservations, ...(input.options.channels ? input.channelObservations : [])],
  }
}

export function renderJson(report: ProbeReport, redact: boolean): string {
  const text = JSON.stringify(report, null, 2)
  return redact ? redactText(text) : text
}

const STATUS_PAD = 9
const NAME_WIDTH = 18
const TYPE_PAD = 10
const LATENCY_PAD = 9

export function renderTable(report: ProbeReport & { cleartextCount?: number }): string {
  const lines: string[] = []
  const redact = report.options.redact
  lines.push(`STATUS   NAME               TYPE      LATENCY  CHECKS            ERROR`)
  for (const o of report.observations) {
    if (o.entity !== 'source') continue
    const status = o.status.padEnd(STATUS_PAD)
    const name = padEndWidth(o.disabled ? `[disabled] ${o.name}` : o.name, NAME_WIDTH)
    // type 只有 video 观测有（site.type）；live 观测没有该字段，回退 domain（显示 'live'）
    const type = (o.type ?? o.domain ?? '').padEnd(TYPE_PAD)
    const latency = o.status === 'skipped' ? '—'.padEnd(LATENCY_PAD) : `${o.latencyMs}ms`.padEnd(LATENCY_PAD)
    const checks = summarizeChecks(o).padEnd(18)
    const rawError = o.reason ?? o.error ?? ''
    // 表格是 TTY 默认输出：error/reason 可能含 adapter 抛出的完整 URL（HttpError message），
    // 与 renderJson 同样受 options.redact 管辖
    const error = redact ? redactText(rawError) : rawError
    lines.push(`${status}${name}${type}${latency}${checks}${error}`)
  }
  lines.push('')
  if (report.cleartextCount) {
    lines.push(`⚠ ${report.cleartextCount} 个源是明文 http，移动端可能无法播放`)
  }
  const s = report.summary
  lines.push(`${s.total} sources · ${s.ok} ok · ${s.degraded} degraded · ${s.fail} fail · ${s.skipped} skipped`)
  return lines.join('\n')
}

function padEndWidth(s: string, width: number): string {
  const w = stringWidth(s)
  if (w >= width) return `${s.slice(0, Math.max(0, width - 1))}…`
  return s + ' '.repeat(width - w)
}

function summarizeChecks(o: any): string {
  const parts: string[] = []
  if (o.domain === 'live') {
    const st = o.channelStats
    if (st?.ok != null) parts.push(`ch:${st.ok}/${st.total}`)
    else if (st) parts.push(`ch:-/${st.total}`)
  }
  else {
    if (o.checks?.categories) parts.push(`cat:${o.checks.categories.count ?? '—'}`)
    if (o.checks?.search) {
      parts.push(o.checks.search.selfHit ? 'search:self ok' : o.checks.search.hits != null ? 'search:0 hits' : '')
    }
    if (o.checks?.play?.ok) parts.push('play ok')
  }
  return parts.filter(Boolean).join(' ')
}
