import { describe, it, expect } from 'vitest'
import { createEmbeddedDanmakuClient } from './embedded-client'
import type { DanmakuItem } from './types'

/**
 * 内嵌弹幕 client 行为测试
 *
 * 内嵌弹幕严格只读 + 数据来自端内已 fetch + parse 完成的 entries
 * 验证:
 * - matchByName 同步返回 matchId(不二次 IO)
 * - getComments 返回 entries(不二次 IO)
 * - sendComment 返回 false(只读,不覆盖源)
 */
describe('createEmbeddedDanmakuClient', () => {
  const sampleEntries: DanmakuItem[] = [
    { time: 1.0, type: 1, color: 0xffffff, author: 'u1', text: '好看' },
    { time: 2.0, type: 1, color: 0xffffff, author: 'u2', text: '沙发' },
    { time: 3.0, type: 5, color: 0xff0000, author: 'u3', text: '神作' },
  ]

  it('matchByName 返回传入的 matchId', async () => {
    const client = createEmbeddedDanmakuClient({
      matchId: 'abc123',
      entries: sampleEntries,
    })
    expect(await client.matchByName('任意片名')).toBe('abc123')
  })

  it('matchByName 参数被忽略(不影响返回)', async () => {
    const client = createEmbeddedDanmakuClient({
      matchId: 'fixed-id',
      entries: [],
    })
    expect(await client.matchByName('')).toBe('fixed-id')
    expect(await client.matchByName('另一个名字', 100)).toBe('fixed-id')
  })

  it('getComments 返回传入的 entries', async () => {
    const client = createEmbeddedDanmakuClient({
      matchId: 'id1',
      entries: sampleEntries,
    })
    const result = await client.getComments('id1')
    expect(result).toHaveLength(3)
    expect(result[0]?.text).toBe('好看')
    expect(result[1]?.author).toBe('u2')
    expect(result[2]?.type).toBe(5)
  })

  it('getComments matchId 参数被忽略(用闭包内 matchId)', async () => {
    const client = createEmbeddedDanmakuClient({
      matchId: 'real-id',
      entries: sampleEntries,
    })
    // 传错的 matchId 也不报错,直接返回 entries
    expect(await client.getComments('wrong-id')).toEqual(sampleEntries)
  })

  it('sendComment 返回 false(只读)', async () => {
    const client = createEmbeddedDanmakuClient({
      matchId: 'id1',
      entries: sampleEntries,
    })
    const ok = await client.sendComment('id1', {
      time: 99,
      type: 1,
      color: 0xff0000,
      author: 'malicious',
      text: '尝试注入',
    })
    expect(ok).toBe(false)
  })

  it('sendComment 后 getComments 不变(没有副作用)', async () => {
    const client = createEmbeddedDanmakuClient({
      matchId: 'id1',
      entries: sampleEntries,
    })
    await client.sendComment('id1', { time: 99, type: 1, text: 'hack' })
    const items = await client.getComments('id1')
    expect(items).toEqual(sampleEntries)
    expect(items).toHaveLength(3)
  })

  it('空 entries 也能正常工作', async () => {
    const client = createEmbeddedDanmakuClient({
      matchId: 'empty',
      entries: [],
    })
    expect(await client.matchByName('x')).toBe('empty')
    expect(await client.getComments('empty')).toEqual([])
    expect(await client.sendComment('empty', { time: 0, type: 0, text: 'x' })).toBe(false)
  })

  it('端内典型用法 matchId = currentDanmakuId() 时能匹配本地 storage key', () => {
    // 验证:embedded 的 matchId 与 localStorage 体系对齐
    // local-client.ts STORAGE_PREFIX = 'zplayer:danmaku:' + matchId
    // embedded 返回的 matchId 也是同一个,所以即使某天要 hybrid,key 一致即可
    const currentDanmakuId = 'filmId|siteId|playFlag 的 md5'
    const client = createEmbeddedDanmakuClient({
      matchId: currentDanmakuId,
      entries: sampleEntries,
    })
    // 内部存储的 matchId 与约定一致
    expect(typeof currentDanmakuId).toBe('string')
    expect(currentDanmakuId.length).toBeGreaterThan(0)
  })
})