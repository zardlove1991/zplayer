import { describe, expect, it } from 'vitest'
import { applyStrictMobile, judgeLiveSource, judgeVideo } from '../src/probe/judge'

const OK_VIDEO = {
  depth: 2 as const,
  capabilities: { categories: true, search: true, detail: true, playUrl: true },
  categories: { count: 12 },
  search: { hits: 3, selfHit: true },
  detail: { playUrlCount: 2, lineCount: 1 },
}

describe('judgeVideo', () => {
  it('L2 全过 = ok', () => {
    expect(judgeVideo(OK_VIDEO)).toEqual({ status: 'ok' })
  })

  it('网络错误（L0）= fail network-error；超时 = fail timeout', () => {
    expect(judgeVideo({ ...OK_VIDEO, l0Error: 'ECONNREFUSED' }).status).toBe('fail')
    expect(judgeVideo({ ...OK_VIDEO, l0Error: 'TimeoutError' }).reason).toBe('timeout')
  })

  it('L1 无分类 = fail no-categories；分类请求错 = fail http-error', () => {
    expect(judgeVideo({ ...OK_VIDEO, categories: { count: 0 } })).toEqual({ status: 'fail', reason: 'no-categories' })
    expect(judgeVideo({ ...OK_VIDEO, categories: { error: 'HTTP 403' } })).toEqual({ status: 'fail', reason: 'http-error' })
  })

  it('搜索不自洽 = degraded search-no-self-hit；搜索抛错 = degraded search-error', () => {
    expect(judgeVideo({ ...OK_VIDEO, search: { hits: 0, selfHit: false } })).toEqual({ status: 'degraded', reason: 'search-no-self-hit' })
    expect(judgeVideo({ ...OK_VIDEO, search: { error: '解析失败' } })).toEqual({ status: 'degraded', reason: 'search-error' })
    // 空目录（前 5 个分类全空）≠ 搜索接口坏了，单独报 no-anchor
    expect(judgeVideo({ ...OK_VIDEO, search: { error: 'no-anchor' } })).toEqual({ status: 'degraded', reason: 'no-anchor' })
  })

  it('详情空 = degraded detail-empty', () => {
    expect(judgeVideo({ ...OK_VIDEO, detail: { error: 'Video not found' } })).toEqual({ status: 'degraded', reason: 'detail-empty' })
  })

  it('L3 播放不可达 = degraded play-unreachable；403 = degraded http-403', () => {
    expect(judgeVideo({ ...OK_VIDEO, depth: 3, play: { ok: false, status: 502 } })).toEqual({ status: 'degraded', reason: 'play-unreachable' })
    expect(judgeVideo({ ...OK_VIDEO, depth: 3, play: { ok: false, status: 403 } })).toEqual({ status: 'degraded', reason: 'http-403' })
    expect(judgeVideo({ ...OK_VIDEO, depth: 3, play: { ok: true } }).status).toBe('ok')
  })

  it('能力未声明 = skipped capability-not-declared（不是 fail）', () => {
    expect(judgeVideo({ ...OK_VIDEO, capabilities: { categories: false } })).toEqual({ status: 'skipped', reason: 'capability-not-declared' })
    expect(judgeVideo({ ...OK_VIDEO, capabilities: { ...OK_VIDEO.capabilities, search: false } }).status).toBe('skipped')
  })

  it('L0 fail 优先于一切（网络不通 = fail，不是 degraded）', () => {
    expect(judgeVideo({ ...OK_VIDEO, l0Error: 'ECONNREFUSED', categories: { count: 0 } })).toEqual({ status: 'fail', reason: 'network-error' })
  })
})

describe('judgeLiveSource', () => {
  it('0 频道 = fail no-channels（不除零）', () => {
    expect(judgeLiveSource({ channelCount: 0, probed: 0, okCount: 0 })).toEqual({ status: 'fail', reason: 'no-channels' })
  })
  it('解析错误 = fail parse-error', () => {
    expect(judgeLiveSource({ parseError: 'x', channelCount: 0, probed: 0, okCount: 0 }).reason).toBe('parse-error')
  })
  it('≥70% ok / 30–70% degraded / <30% fail', () => {
    expect(judgeLiveSource({ channelCount: 10, probed: 10, okCount: 8 }).status).toBe('ok')
    expect(judgeLiveSource({ channelCount: 10, probed: 10, okCount: 7 }).status).toBe('ok')
    expect(judgeLiveSource({ channelCount: 10, probed: 10, okCount: 5 }).status).toBe('degraded')
    expect(judgeLiveSource({ channelCount: 10, probed: 10, okCount: 3 }).status).toBe('degraded')
    expect(judgeLiveSource({ channelCount: 10, probed: 10, okCount: 2 }).status).toBe('fail')
  })
  it('抽样时分母是 probed 不是 channelCount（200 频道抽 10 个全活 ≠ fail）', () => {
    // 修复前：okCount/channelCount = 10/200 = 5% → 恒 fail；抽得越少越像全挂
    expect(judgeLiveSource({ channelCount: 200, probed: 10, okCount: 10 }).status).toBe('ok')
    expect(judgeLiveSource({ channelCount: 200, probed: 10, okCount: 2 }).status).toBe('fail')
    // probed 缺省（0）时回退 channelCount，全量路径行为不变
    expect(judgeLiveSource({ channelCount: 10, probed: 0, okCount: 5 }).status).toBe('degraded')
  })
})

describe('applyStrictMobile', () => {
  it('cleartext + ok → degraded cleartext-blocked-on-mobile；非 ok 原样透传（reason 保留）', () => {
    expect(applyStrictMobile({ status: 'ok' }, true)).toEqual({ status: 'degraded', reason: 'cleartext-blocked-on-mobile' })
    expect(applyStrictMobile({ status: 'ok', reason: 'x' }, false)).toEqual({ status: 'ok', reason: 'x' })
    expect(applyStrictMobile({ status: 'fail', reason: 'network-error' }, true)).toEqual({ status: 'fail', reason: 'network-error' }) // 只降级 ok
    expect(applyStrictMobile({ status: 'degraded', reason: 'search-error' }, true)).toEqual({ status: 'degraded', reason: 'search-error' }) // degraded reason 不被抹
    expect(applyStrictMobile({ status: 'skipped' }, true)).toEqual({ status: 'skipped' })
  })
})
