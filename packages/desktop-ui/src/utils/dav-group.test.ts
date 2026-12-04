// @vitest-environment happy-dom
// 目录自然排序 + 剧集聚合：NAS 上「剑来01~12」必须归成一张剧卡。
import { describe, expect, it } from 'vitest'
import { groupDavVideos, naturalCompare, sortDavEntries } from './dav-group'

const file = (name: string) => ({ href: `/${name}`, name, isDir: false, size: 100 }) as any
const dir = (name: string) => ({ href: `/${name}/`, name, isDir: true }) as any

describe('naturalCompare', () => {
  it('数字段按数值比：剑来02 在 剑来10 前面', () => {
    expect(naturalCompare('剑来02', '剑来10')).toBeLessThan(0)
    expect(naturalCompare('剑来10', '剑来02')).toBeGreaterThan(0)
    expect(naturalCompare('第08集', '第09集')).toBeLessThan(0)
  })
  it('相等返回 0', () => {
    expect(naturalCompare('剑来', '剑来')).toBe(0)
  })
})

describe('sortDavEntries', () => {
  it('文件夹在前，文件按自然序', () => {
    const sorted = sortDavEntries([file('剑来10.mp4'), dir('影视'), file('剑来02.mp4'), dir('动漫')])
    expect(sorted.map(e => e.name)).toEqual(['动漫', '影视', '剑来02.mp4', '剑来10.mp4'])
  })
})

describe('groupDavVideos', () => {
  it('同片名的不同写法合并成一张剧卡', () => {
    const groups = groupDavVideos([
      file('剑来01.mp4'),
      file('剑来02.mp4'),
      file('剑来第08集.mp4'),
      file('[H265]剑来_09_1080P.mp4'),
      file('剑来.国语.1080P.mp4'),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0].title).toBe('剑来')
    expect(groups[0].isSeries).toBe(true)
    expect(groups[0].episodeCount).toBe(5)
  })

  it('组内按集号升序', () => {
    const groups = groupDavVideos([file('剑来10.mp4'), file('剑来02.mp4'), file('剑来01.mp4')])
    expect(groups[0].files.map(f => f.name)).toEqual(['剑来01.mp4', '剑来02.mp4', '剑来10.mp4'])
  })

  it('跨季按季优先：S01E10 排在 S02E01 前面', () => {
    const groups = groupDavVideos([
      file('Show.S02E01.mkv'),
      file('Show.S01E10.mkv'),
      file('Show.S01E02.mkv'),
    ])
    expect(groups[0].files.map(f => f.name)).toEqual([
      'Show.S01E02.mkv',
      'Show.S01E10.mkv',
      'Show.S02E01.mkv',
    ])
  })

  it('不同片各成一组，单文件不算剧集', () => {
    const groups = groupDavVideos([file('剑来01.mp4'), file('庆余年.S01E01.mp4')])
    expect(groups).toHaveLength(2)
    expect(groups.find(g => g.title === '剑来')?.isSeries).toBe(false)
    expect(groups.find(g => g.title === '庆余年')?.files).toHaveLength(1)
  })

  it('电影名里的数字不当集号：Movie 2 / 1917 各自成组', () => {
    const groups = groupDavVideos([file('Movie 2.mp4'), file('1917.mp4')])
    expect(groups).toHaveLength(2)
    expect(groups.map(g => g.title).sort()).toEqual(['1917', 'Movie 2'])
  })
})
