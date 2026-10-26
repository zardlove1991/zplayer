// 画质工具单测（批次 C）：档位容差 / 码率推断 / master 短边解析 / 缓存合并三规则 / TTL / LRU / 徽标四态。
import { describe, expect, it } from 'vitest'
import {
  QUALITY_FAIL_TTL_MS,
  QUALITY_MAX_ENTRIES,
  QUALITY_TTL_MS,
  describeQualityBadge,
  failureReasonLabel,
  inferHeightFromBitrate,
  isQualityEntryFresh,
  isRetryableTimeout,
  mergeQualityEntries,
  parseBestHeight,
  qualityKey,
  qualityLabel,
  type QualityEntry,
} from '../quality'

const T0 = 1_700_000_000_000

function entry(overrides: Partial<QualityEntry> = {}): QualityEntry {
  return { from: 'probe', timestamp: T0, ...overrides }
}

describe('qualityLabel 档位容差', () => {
  it('标准档位', () => {
    expect(qualityLabel(2160)).toBe('4K')
    expect(qualityLabel(1440)).toBe('2K')
    expect(qualityLabel(1080)).toBe('1080P')
    expect(qualityLabel(720)).toBe('720P')
    expect(qualityLabel(480)).toBe('480P')
  })

  it('采集站裁切（1040/960 仍算 1080P；偏差 >15% 按原样）', () => {
    expect(qualityLabel(1040)).toBe('1080P')
    expect(qualityLabel(960)).toBe('1080P')
    expect(qualityLabel(240)).toBe('240P')
    expect(qualityLabel(144)).toBe('144P')
    // 144 距 360 超容差，不得被抬成 360P
    expect(qualityLabel(144)).not.toBe('360P')
  })

  it('无高度返回 undefined', () => {
    expect(qualityLabel(undefined)).toBeUndefined()
    expect(qualityLabel(0)).toBeUndefined()
    expect(qualityLabel(-5)).toBeUndefined()
  })
})

describe('inferHeightFromBitrate 码率分层', () => {
  it('分层边界', () => {
    expect(inferHeightFromBitrate(20_000_000)).toBe(4320)
    expect(inferHeightFromBitrate(10_000_000)).toBe(2160)
    expect(inferHeightFromBitrate(5_000_000)).toBe(1080)
    expect(inferHeightFromBitrate(3_000_000)).toBe(720)
    expect(inferHeightFromBitrate(1_500_000)).toBe(540)
    expect(inferHeightFromBitrate(800_000)).toBe(480)
    expect(inferHeightFromBitrate(400_000)).toBe(360)
    expect(inferHeightFromBitrate(100_000)).toBe(240)
  })
})

describe('parseBestHeight master 短边解析', () => {
  const master = (lines: string[]) => `#EXTM3U\n${lines.join('\n')}\n`

  it('多档位取最高短边', () => {
    const text = master([
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
      '360.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080',
      '1080.m3u8',
    ])
    expect(parseBestHeight(text)).toBe(1080)
  })

  it('宽高写反按短边取（720x1280 → 720，不是 1280）', () => {
    const text = master(['#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=720x1280', 'v.m3u8'])
    expect(parseBestHeight(text)).toBe(720)
  })

  it('只有 BANDWIDTH 时按码率反推', () => {
    const text = master(['#EXT-X-STREAM-INF:BANDWIDTH=5000000', 'v.m3u8'])
    expect(parseBestHeight(text)).toBe(1080)
  })

  it('非 master（无 STREAM-INF）返回 undefined；媒体列表同理', () => {
    expect(parseBestHeight('#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:5,\n1.ts\n')).toBeUndefined()
    expect(parseBestHeight('')).toBeUndefined()
  })

  it('STREAM-INF 后没有 URI 行不产出档位（未闭合标签）', () => {
    expect(parseBestHeight('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000\n')).toBeUndefined()
  })
})

describe('mergeQualityEntries 三条优先级', () => {
  it('实测（play）压过探测（probe）', () => {
    const next = mergeQualityEntries(
      { k: entry({ from: 'probe', height: 1080 }) },
      { k: entry({ from: 'play', height: 720 }) },
      T0,
    )
    expect(next.k).toMatchObject({ from: 'play', height: 720 })
  })

  it('已有实测不被探测覆盖；实测之间取 max（ABR 起播低档不低估）', () => {
    const base = { k: entry({ from: 'play', height: 1080 }) }
    expect(mergeQualityEntries(base, { k: entry({ from: 'probe', height: 2160 }) }, T0).k)
      .toMatchObject({ from: 'play', height: 1080 })
    expect(mergeQualityEntries(base, { k: entry({ from: 'play', height: 720 }) }, T0).k)
      .toMatchObject({ from: 'play', height: 1080 })
    expect(mergeQualityEntries(base, { k: entry({ from: 'play', height: 2160 }) }, T0).k)
      .toMatchObject({ from: 'play', height: 2160 })
  })

  it('探测的明确档位不被「测不出/失败」抹掉；新成功结论可覆盖旧失败', () => {
    const base = { k: entry({ from: 'probe', height: 720 }) }
    expect(mergeQualityEntries(base, { k: entry({ from: 'probe' }) }, T0).k)
      .toMatchObject({ from: 'probe', height: 720 })
    // 偶发失败同样不抹掉已知档位（重试留给 TTL 过期后）
    expect(mergeQualityEntries(base, { k: entry({ from: 'probe', error: 'HTTP 403' }) }, T0).k)
      .toMatchObject({ from: 'probe', height: 720 })
    // 反向：失败结论被新成功覆盖
    const failed = { k: entry({ from: 'probe', error: '超时' }) }
    expect(mergeQualityEntries(failed, { k: entry({ from: 'probe', height: 1080 }) }, T0).k)
      .toMatchObject({ from: 'probe', height: 1080 })
  })

  it('过期条目顺带清理（成功 30 天 / 失败 2 分钟）', () => {
    const current = {
      ok: entry({ height: 1080, timestamp: T0 - QUALITY_TTL_MS - 1 }),
      fail: entry({ error: '超时', timestamp: T0 - QUALITY_FAIL_TTL_MS - 1 }),
      freshFail: entry({ error: '超时', timestamp: T0 - 1000 }),
    }
    const next = mergeQualityEntries(current, {}, T0)
    expect(next.ok).toBeUndefined()
    expect(next.fail).toBeUndefined()
    expect(next.freshFail).toBeDefined()
  })

  it('超上限按最旧淘汰（LRU）', () => {
    const current: Record<string, QualityEntry> = {}
    for (let i = 0; i < QUALITY_MAX_ENTRIES; i++) {
      current[`k${i}`] = entry({ height: 720, timestamp: T0 + i })
    }
    const next = mergeQualityEntries(current, { brandNew: entry({ height: 1080, timestamp: T0 + 99_999 }) }, T0 + 100_000)
    expect(Object.keys(next)).toHaveLength(QUALITY_MAX_ENTRIES)
    expect(next.k0).toBeUndefined() // 最旧的被淘汰
    expect(next.brandNew).toBeDefined()
  })
})

describe('isQualityEntryFresh / qualityKey', () => {
  it('双 TTL 判定', () => {
    expect(isQualityEntryFresh(entry({ height: 720, timestamp: Date.now() - 1000 }))).toBe(true)
    expect(isQualityEntryFresh(entry({ error: 'x', timestamp: Date.now() - QUALITY_FAIL_TTL_MS - 1 }))).toBe(false)
    expect(isQualityEntryFresh(entry({ timestamp: Date.now() - QUALITY_TTL_MS - 1 }))).toBe(false) // 未知结论长 TTL
  })

  it('缓存键按 源:影片', () => {
    expect(qualityKey('siteA', '123')).toBe('siteA:123')
  })
})

describe('describeQualityBadge 四态', () => {
  it('loading / value / failed / unknown / 未探测', () => {
    expect(describeQualityBadge(undefined, true)).toMatchObject({ kind: 'loading' })
    expect(describeQualityBadge(undefined)).toBeUndefined() // 未探测不渲染
    expect(describeQualityBadge(entry({ height: 1080 }))).toMatchObject({ kind: 'value', label: '1080P' })
    expect(describeQualityBadge(entry({ from: 'play', height: 2160 }))!.title).toContain('实测')
    expect(describeQualityBadge(entry({ error: 'HTTP 403' }))).toMatchObject({ kind: 'failed', reason: '防盗链', retryable: true })
    expect(describeQualityBadge(entry({}))).toMatchObject({ kind: 'unknown', retryable: false })
  })
})

describe('failureReasonLabel / isRetryableTimeout', () => {
  it('原因短标签归因顺序（连接中断先于超时）', () => {
    expect(failureReasonLabel('请求超时（>8s）')).toBe('超时')
    expect(failureReasonLabel('HTTP 403')).toBe('防盗链')
    expect(failureReasonLabel('HTTP 502')).toBe('网关异常')
    expect(failureReasonLabel('连接中断')).toBe('连接中断')
    expect(failureReasonLabel('未找到播放资源')).toBe('无资源')
    expect(failureReasonLabel('源无效')).toBe('源无效')
    expect(failureReasonLabel('随便的错')).toBeUndefined()
    expect(failureReasonLabel(undefined)).toBeUndefined()
  })

  it('只有超时值得自动重试', () => {
    expect(isRetryableTimeout('请求超时')).toBe(true)
    expect(isRetryableTimeout('HTTP 403')).toBe(false)
    expect(isRetryableTimeout(undefined)).toBe(false)
  })
})
