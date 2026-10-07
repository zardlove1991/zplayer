import { beforeEach, describe, expect, it, vi } from 'vitest'

// 必须在 import enqueueEpisode 之前 hoist — vi.mock 在 module 初始化时替换 downloadQueue
// （mobile 版迁移 + desktop 基座适配：fake enqueue 返回 boolean、无 clearCancellation 调用）
const { fakeJobs, fakeQueue } = vi.hoisted(() => {
  interface Job {
    episodeKey: string
    url: string
    destPath: string
    onDone: (b: number) => void
    onError: (e: Error) => void
    status: 'pending' | 'running' | 'cancelled'
  }
  const fakeJobs: Job[] = []
  return {
    fakeJobs,
    fakeQueue: {
      enqueue: (job: Omit<Job, 'status'>): boolean => {
        fakeJobs.push({ ...job, status: 'pending' })
        return true
      },
      cancel: (key: string) => {
        // 模拟真实 queue 行为:标记 cancelled 但保留在数组中,
        // 让测试可以模拟"cancel 后到达的回调"并验证被 enqueueEpisode 忽略。
        for (const j of fakeJobs) {
          if (j.episodeKey === key) j.status = 'cancelled'
        }
      },
    },
  }
})

vi.mock('../queue', () => ({ downloadQueue: fakeQueue }))

// 在 mock 之后导入,这样 enqueueEpisode 内部拿到的就是 fakeQueue
const { enqueueEpisode } = await import('../enqueue')

beforeEach(() => {
  fakeJobs.length = 0
})

describe('video-cache/enqueue::enqueueEpisode', () => {
  it('empty items resolves with zeros immediately', async () => {
    const result = await enqueueEpisode({ episodeKey: 'e', items: [] })
    expect(result).toEqual({ cachedBytes: 0, done: 0, total: 0 })
    expect(fakeJobs).toHaveLength(0)
  })

  it('enqueues one job per item', () => {
    void enqueueEpisode({
      episodeKey: 'ep1',
      items: [
        { url: 'a.ts', destPath: 'p/a.ts' },
        { url: 'b.ts', destPath: 'p/b.ts' },
        { url: 'c.ts', destPath: 'p/c.ts' },
      ],
    })
    expect(fakeJobs).toHaveLength(3)
    expect(fakeJobs.every(j => j.episodeKey === 'ep1')).toBe(true)
  })

  it('resolves with cumulative bytes when all done', async () => {
    const promise = enqueueEpisode({
      episodeKey: 'ep1',
      items: [
        { url: 'a', destPath: 'p/a' },
        { url: 'b', destPath: 'p/b' },
      ],
    })
    fakeJobs[0].onDone(100)
    fakeJobs[1].onDone(250)
    await expect(promise).resolves.toEqual({ cachedBytes: 350, done: 2, total: 2 })
  })

  it('onProgress fires on each done with cumulative count', async () => {
    const seen: Array<{ done: number, total: number, bytes: number }> = []
    const promise = enqueueEpisode({
      episodeKey: 'ep1',
      items: [
        { url: 'a', destPath: 'p/a' },
        { url: 'b', destPath: 'p/b' },
      ],
      onProgress: (done, total, bytes) => seen.push({ done, total, bytes }),
    })
    fakeJobs[0].onDone(100)
    fakeJobs[1].onDone(250)
    await promise
    expect(seen).toEqual([
      { done: 1, total: 2, bytes: 100 },
      { done: 2, total: 2, bytes: 350 },
    ])
  })

  it('rejects on first error', async () => {
    const promise = enqueueEpisode({
      episodeKey: 'ep1',
      items: [
        { url: 'a', destPath: 'p/a' },
        { url: 'b', destPath: 'p/b' },
      ],
    })
    fakeJobs[0].onError(new Error('boom'))
    await expect(promise).rejects.toThrow('boom')
  })

  it('first error cancels rest of episode', async () => {
    const cancelSpy = vi.spyOn(fakeQueue, 'cancel')
    const promise = enqueueEpisode({
      episodeKey: 'ep1',
      items: [
        { url: 'a', destPath: 'p/a' },
        { url: 'b', destPath: 'p/b' },
        { url: 'c', destPath: 'p/c' },
      ],
    })
    fakeJobs[0].onError(new Error('boom'))
    await expect(promise).rejects.toThrow('boom')
    expect(cancelSpy).toHaveBeenCalledWith('ep1')
  })

  it('subsequent onDone after rejection is ignored (no double-resolve)', async () => {
    const promise = enqueueEpisode({
      episodeKey: 'ep1',
      items: [
        { url: 'a', destPath: 'p/a' },
        { url: 'b', destPath: 'p/b' },
      ],
    })
    fakeJobs[0].onError(new Error('first'))
    // 模拟后续 onDone 在 cancel 之后到达(原本在飞的请求回调)
    fakeJobs[1].onDone(999)
    // 关键断言:onDone 没有把 promise flip 成 resolved(若 flip 成 resolved,rejects 会失败)
    let caught: Error | null = null
    try {
      await promise
    }
    catch (e) {
      caught = e as Error
    }
    expect(caught?.message).toBe('first')
  })

  it('second onError after first error is ignored (no double-reject)', async () => {
    let rejectCount = 0
    const promise = enqueueEpisode({
      episodeKey: 'ep1',
      items: [
        { url: 'a', destPath: 'p/a' },
        { url: 'b', destPath: 'p/b' },
      ],
    })
    promise.catch(() => { rejectCount++ })
    fakeJobs[0].onError(new Error('first'))
    fakeJobs[1].onError(new Error('second'))
    await expect(promise).rejects.toThrow('first')
    // 等 catch handler 跑完
    await new Promise(r => setTimeout(r, 0))
    expect(rejectCount).toBe(1)
  })

  it('队列拒收（探测窗口已被取消）→ 整集按取消失败收场（desktop 基座行为）', async () => {
    const enqueueSpy = vi.spyOn(fakeQueue, 'enqueue').mockReturnValueOnce(false)
    await expect(enqueueEpisode({
      episodeKey: 'ep-reject',
      items: [{ url: 'a', destPath: 'p/a' }],
    })).rejects.toThrow('cancelled')
    expect(enqueueSpy).toHaveBeenCalledTimes(1)
    enqueueSpy.mockRestore()
  })
})
