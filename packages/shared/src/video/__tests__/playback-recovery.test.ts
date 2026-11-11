// 播放错误恢复决策器单测（批次 D）。口径对标 LibreTV playback-recovery.test.ts 行为集。
import { describe, expect, it, vi, afterEach } from 'vitest'
import { DEFAULT_RECOVERY_POLICY, PlaybackRecovery, describeHlsError } from '../playback-recovery'

afterEach(() => {
  vi.useRealTimers()
})

describe('PlaybackRecovery 网络错误退避', () => {
  it('指数退避 800ms → 1.6s → 3.2s（上限 8s），超过 maxNetworkRetries 换源', () => {
    const r = new PlaybackRecovery()
    expect(r.onFatal('networkError', 'fragLoadError')).toMatchObject({ action: 'retry', delayMs: 800, attempt: 1 })
    expect(r.onFatal('networkError', 'fragLoadError')).toMatchObject({ action: 'retry', delayMs: 1600, attempt: 2 })
    expect(r.onFatal('networkError', 'fragLoadError')).toMatchObject({ action: 'retry', delayMs: 3200, attempt: 3 })
    expect(r.onFatal('networkError', 'fragLoadError')).toMatchObject({ action: 'switch-source' })
  })

  it('退避上限钳制（policy 调小 baseDelay 放大次数验证 maxDelayMs）', () => {
    const r = new PlaybackRecovery({ baseDelayMs: 4000, maxDelayMs: 8000 })
    expect(r.onFatal('networkError', 'fragLoadError')).toMatchObject({ delayMs: 4000 })
    expect(r.onFatal('networkError', 'fragLoadError')).toMatchObject({ delayMs: 8000 }) // 8000 钳 8000
  })

  it('manifestLoadError 走退避不直换（网络抖动值得重试）', () => {
    const r = new PlaybackRecovery()
    expect(r.onFatal('networkError', 'manifestLoadError')).toMatchObject({ action: 'retry' })
    expect(r.onFatal('networkError', 'manifestLoadTimeOut')).toMatchObject({ action: 'retry' })
  })
})

describe('PlaybackRecovery 媒体错误恢复链', () => {
  it('第 1 次仅 recover，第 2 次追加 swapAudio，第 3 次换源', () => {
    const r = new PlaybackRecovery()
    expect(r.onFatal('mediaError', 'bufferStalledError')).toMatchObject({ action: 'recover-media', swapAudio: false, attempt: 1 })
    expect(r.onFatal('mediaError', 'bufferAppendError')).toMatchObject({ action: 'recover-media', swapAudio: true, attempt: 2 })
    expect(r.onFatal('mediaError', 'bufferAppendError')).toMatchObject({ action: 'switch-source' })
  })
})

describe('PlaybackRecovery 硬失败直换源', () => {
  it.each(['manifestParsingError', 'manifestIncompatibleCodecsError', 'levelEmptyError'])(
    '%s 重试无意义 → switch-source',
    (details) => {
      const r = new PlaybackRecovery()
      expect(r.onFatal('networkError', details)).toMatchObject({ action: 'switch-source' })
      // 首次即换（不消耗 retry 次数）
      expect(r.onFatal('networkError', 'fragLoadError')).toMatchObject({ action: 'retry', attempt: 1 })
    },
  )

  it('未知致命类型兜底换源', () => {
    const r = new PlaybackRecovery()
    expect(r.onFatal('otherError', 'whatever')).toMatchObject({ action: 'switch-source' })
  })
})

describe('PlaybackRecovery 健康清零与静默窗', () => {
  it('FRAG_LOADED 清零计数（静默窗外的成功才清零——连续失败归零重来）', () => {
    vi.useFakeTimers()
    const r = new PlaybackRecovery()
    r.onFatal('networkError', 'fragLoadError')
    r.onFatal('networkError', 'fragLoadError')
    // 紧邻动作的成功（< 3s）不清零——退避 800ms 重试成功的快速恢复可能是噪声
    r.markHealthy()
    expect(r.onFatal('networkError', 'fragLoadError')).toMatchObject({ attempt: 3 })
    // 窗外（> 3s）的成功清零
    vi.advanceTimersByTime(3100)
    r.markHealthy()
    expect(r.onFatal('networkError', 'fragLoadError')).toMatchObject({ action: 'retry', attempt: 1 })
  })

  it('静默窗：动作后 3s 内的成功不清零（防重试成功瞬间噪声）；窗外清零', () => {
    vi.useFakeTimers()
    const r = new PlaybackRecovery()
    r.onFatal('networkError', 'fragLoadError') // lastActionAt = now
    vi.advanceTimersByTime(1000)
    r.markHealthy() // 窗内，不清零
    expect(r.onFatal('networkError', 'fragLoadError')).toMatchObject({ attempt: 2 })

    vi.advanceTimersByTime(3100) // 距上次动作 > 3s
    r.markHealthy()
    expect(r.onFatal('networkError', 'fragLoadError')).toMatchObject({ attempt: 1 })
  })
})

describe('PlaybackRecovery schedule / dispose', () => {
  it('schedule 延时执行；dispose 取消全部在途定时器并停摆', async () => {
    vi.useFakeTimers()
    const r = new PlaybackRecovery()
    const done: string[] = []
    r.schedule(500, () => done.push('a'))
    r.schedule(900, () => done.push('b'))
    r.dispose()
    await vi.advanceTimersByTimeAsync(2000)
    expect(done).toEqual([])
    expect(r.onFatal('networkError', 'fragLoadError')).toMatchObject({ action: 'ignore' })
    expect(r.markHealthy()).toBeUndefined()
  })

  it('schedule 的任务在到期时被 dispose 拦下', async () => {
    vi.useFakeTimers()
    const r = new PlaybackRecovery()
    let ran = false
    r.schedule(500, () => { ran = true })
    await vi.advanceTimersByTimeAsync(400)
    r.dispose()
    await vi.advanceTimersByTimeAsync(200)
    expect(ran).toBe(false)
  })
})

describe('describeHlsError 文案表', () => {
  it('人话文案', () => {
    expect(describeHlsError('networkError', 'manifestLoadError')).toBe('播放列表加载失败')
    expect(describeHlsError('networkError', 'manifestLoadTimeOut')).toBe('播放列表加载失败')
    expect(describeHlsError('networkError', 'fragLoadError')).toBe('视频分片加载失败')
    expect(describeHlsError('networkError', 'keyLoadError')).toBe('解密密钥加载失败')
    expect(describeHlsError('networkError', 'bufferStalledError')).toBe('缓冲不足')
    expect(describeHlsError('networkError', 'manifestParsingError')).toBe('播放列表格式无法解析')
    expect(describeHlsError('mediaError', 'whatever')).toBe('媒体解码错误')
    expect(describeHlsError('networkError', 'someNewDetail')).toBe('播放错误（someNewDetail）')
  })

  it('HTTP 状态特判（MarcoMovie 借鉴 S5：401/403 防盗链、404/410 链接已死；不命中走原表）', () => {
    expect(describeHlsError('networkError', 'manifestLoadError', 403)).toBe('访问被拒，链接可能已失效或需要授权')
    expect(describeHlsError('networkError', 'fragLoadError', 401)).toBe('访问被拒，链接可能已失效或需要授权')
    expect(describeHlsError('networkError', 'manifestLoadError', 404)).toBe('播放链接已失效')
    expect(describeHlsError('networkError', 'fragLoadError', 410)).toBe('播放链接已失效')
    // 不命中/未携带状态的行为零变化
    expect(describeHlsError('networkError', 'manifestLoadError', 500)).toBe('播放列表加载失败')
    expect(describeHlsError('networkError', 'manifestLoadError', undefined)).toBe('播放列表加载失败')
  })
})

describe('DEFAULT_RECOVERY_POLICY', () => {
  it('默认值锁死（LibreTV 同款：3/2/800ms/8s）', () => {
    expect(DEFAULT_RECOVERY_POLICY).toEqual({
      maxNetworkRetries: 3,
      maxMediaRecoveries: 2,
      baseDelayMs: 800,
      maxDelayMs: 8000,
    })
  })
})
