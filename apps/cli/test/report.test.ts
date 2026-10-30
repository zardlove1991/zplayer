import { describe, expect, it } from 'vitest'
import { buildReport, renderTable } from '../src/report/schema'
import type { ReportOptions } from '../src/report/schema'

const OPTS: ReportOptions = {
  depth: 2, samples: 1, channelSample: null, retries: 0, timeoutMs: 10000, deadlineMs: 300000,
  concurrency: 8, includeDisabled: false, channels: true, strictMobile: false, redact: true,
}

const videoObs = (status: string) => ({
  entity: 'source', domain: 'video', sourceId: status, name: status, type: 't1',
  status, cleartext: false, latencyMs: 1, checkedAt: '2026-10-27T00:00:00.000Z', depth: 2, samples: 1, checks: {}, error: null,
})
const channelObs = (status: string) => ({
  entity: 'channel', domain: 'live', sourceId: 'l1', parentSourceId: 'l1', channelName: status, routeIndex: 0,
  status, cleartext: false, latencyMs: 1, checkedAt: '2026-10-27T00:00:00.000Z', error: null,
})
// 与 probeLiveSource 的 LiveSourceObservation 真实形态一致：没有 type 字段
// （曾手动塞过 type:'remote'，掩盖了 renderTable 对 live 观测崩溃的 bug）
const liveSourceObs = (status: string) => ({
  entity: 'source', domain: 'live', sourceId: `live-${status}`, name: `live-${status}`, status,
  cleartext: false, latencyMs: 5, checkedAt: '2026-10-27T00:00:00.000Z',
  channelStats: { total: 3, ok: 2, fail: 1 }, channels: [],
})

describe('buildReport', () => {
  it('summary 只统计 source 实体（频道不混入 total），video+live 都算', () => {
    const report = buildReport({
      generatedAt: '2026-10-27T00:00:00.000Z',
      toolVersion: '0.1.0',
      options: OPTS,
      providers: [{ id: 'builtin', packVersion: '1', sourceCount: 2, error: null, notes: [] }],
      conflicts: [],
      sourceObservations: [videoObs('ok'), videoObs('fail'), videoObs('skipped'), videoObs('degraded'), liveSourceObs('ok')],
      channelObservations: [channelObs('ok'), channelObs('fail'), channelObs('ok')],
    })
    expect(report.summary).toEqual({ total: 5, ok: 2, degraded: 1, fail: 1, skipped: 1 })
    expect(report.observations).toHaveLength(8) // 5 source + 3 channel
    expect(report.schemaVersion).toBe(1)
  })
})

describe('renderTable', () => {
  it('含 cleartext 警示行与 summary 行，中文对齐不炸列，disabled 前缀', () => {
    const table = renderTable({
      generatedAt: '', toolVersion: '0.1.0', options: OPTS,
      providers: [], conflicts: [],
      summary: { total: 2, ok: 1, degraded: 0, fail: 1, skipped: 0 },
      observations: [
        { ...videoObs('ok'), name: '非凡资源' },
        { ...videoObs('fail'), name: '坏了的源', reason: 'http-403' },
        { ...videoObs('ok'), name: '停用源', disabled: true },
      ],
      cleartextCount: 1,
    } as any)
    expect(table).toContain('非凡资源')
    expect(table).toContain('明文 http')
    expect(table).toContain('2 sources')
    expect(table).toContain('[disabled]')
  })

  it('live 源行显示频道统计', () => {
    const table = renderTable({
      generatedAt: '', toolVersion: '0.1.0', options: OPTS,
      providers: [], conflicts: [],
      summary: { total: 1, ok: 1, degraded: 0, fail: 0, skipped: 0 },
      observations: [liveSourceObs('ok')],
    } as any)
    expect(table).toContain('2/3')
  })

  it('error 列尊重 options.redact（表格默认输出也要脱敏）', () => {
    const table = renderTable({
      generatedAt: '', toolVersion: '0.1.0', options: OPTS,
      providers: [], conflicts: [],
      summary: { total: 1, ok: 0, degraded: 0, fail: 1, skipped: 0 },
      observations: [
        { ...videoObs('fail'), reason: undefined, error: '[network] https://a/x?token=SECRET 连接失败' },
      ],
    } as any)
    expect(table).not.toContain('SECRET')
    expect(table).toContain('token=***')
  })
})
