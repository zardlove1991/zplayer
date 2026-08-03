import { describe, it, expect } from 'vitest'
import { parallelWithLimit } from './concurrency'

describe('parallelWithLimit', () => {
  it('保持输入顺序', async () => {
    const r = await parallelWithLimit([1, 2, 3, 4, 5], 2, async (x) => {
      await new Promise(res => setTimeout(res, (6 - x) * 5))
      return x * 10
    })
    expect(r).toEqual([10, 20, 30, 40, 50])
  })

  it('并发数不超过 limit', async () => {
    let active = 0
    let maxActive = 0
    await parallelWithLimit([1, 2, 3, 4, 5, 6], 2, async () => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise(res => setTimeout(res, 10))
      active--
    })
    expect(maxActive).toBeLessThanOrEqual(2)
  })

  it('空数组返回空', async () => {
    expect(await parallelWithLimit([], 3, async x => x)).toEqual([])
  })

  it('limit<=0 抛错（避免静默返回稀疏数组）', async () => {
    await expect(parallelWithLimit([1, 2], 0, async x => x)).rejects.toThrow()
  })
})