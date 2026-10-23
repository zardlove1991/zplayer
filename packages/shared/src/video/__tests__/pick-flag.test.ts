// 线路智能默认单测（批次 A2）。对标 LibreTV src/lib/cms-parser.ts 的「优先 m3u8 直链」。
import { describe, expect, it } from 'vitest'
import { pickPreferredFlagIndex } from '../utils/pick-flag'

const ep = (name: string, url: string) => `${name}$${url}`

describe('pickPreferredFlagIndex', () => {
  it('第一条是网页中转、第二条是 m3u8 直链 → 选第二条', () => {
    const playUrls = [
      [ep('第01集', 'https://cdn.example.com/share/abc123')],
      [ep('第01集', 'https://cdn.example.com/hls/index.m3u8'), ep('第02集', 'https://cdn.example.com/hls/2.m3u8')],
    ]
    expect(pickPreferredFlagIndex(playUrls)).toBe(1)
  })

  it('多条线路都有 m3u8 → 取序号最小的', () => {
    const playUrls = [
      [ep('第01集', 'https://a.example.com/share/x')],
      [ep('第01集', 'https://b.example.com/x/index.m3u8')],
      [ep('第01集', 'https://c.example.com/x/index.m3u8')],
    ]
    expect(pickPreferredFlagIndex(playUrls)).toBe(1)
  })

  it('全部是中转页 → 回退 0', () => {
    const playUrls = [
      [ep('第01集', 'https://a.example.com/share/x')],
      [ep('第01集', 'https://b.example.com/play/123')],
    ]
    expect(pickPreferredFlagIndex(playUrls)).toBe(0)
  })

  it('大小写不敏感 + 带 query/hash 仍算直链', () => {
    expect(pickPreferredFlagIndex([[ep('第01集', 'https://a.example.com/X/INDEX.M3U8?sign=1')]])).toBe(0)
    expect(pickPreferredFlagIndex([
      [ep('第01集', 'https://a.example.com/share/x')],
      [ep('第01集', 'https://b.example.com/x/index.m3u8#t=1')],
    ])).toBe(1)
  })

  it('`.m3u8x` / 名字里出现 .m3u8 不算命中', () => {
    const playUrls = [
      [ep('index.m3u8 说明', 'https://a.example.com/share/x')],
      [ep('第01集', 'https://b.example.com/x/index.m3u8x')],
    ]
    expect(pickPreferredFlagIndex(playUrls)).toBe(0)
  })

  it('空列表 / 非法入参 → 0', () => {
    expect(pickPreferredFlagIndex([])).toBe(0)
    expect(pickPreferredFlagIndex([[]])).toBe(0)
    expect(pickPreferredFlagIndex(undefined)).toBe(0)
    expect(pickPreferredFlagIndex(null)).toBe(0)
  })

  it('畸形条目（行是 string 等非数组形态）不 throw、按回退 0 处理', () => {
    // 字符串有 .length，会绕过空值守卫——回归锁：非法入参必须落 0 而不是抛
    expect(pickPreferredFlagIndex(['第01集.m3u8$https://a.example.com/hls/1.m3u8'] as any)).toBe(0)
    expect(pickPreferredFlagIndex([42, 'x'] as any)).toBe(0)
  })
})
