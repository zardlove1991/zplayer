// @vitest-environment happy-dom
// 空目录探测：限深、限次、可取消，判定只允许「完整枚举无视频」为 none。
import { beforeEach, describe, expect, it } from 'vitest'
import { createVideoProbe, isProbeCacheFresh, readProbeCache, saveProbeCache } from './dav-content-probe'

const file = (name: string, isDir = false) => ({ href: `/${name}`, name, isDir })
const tree: Record<string, any[]> = {
  '/': [file('A', true), file('B', true)],
  '/A': [file('a.mkv')],
  '/B': [file('C', true)],
  '/B/C': [file('doc.pdf')],
}
const makeList = (calls: string[] = []) => async (path: string) => {
  calls.push(path)
  return tree[path] ?? []
}

beforeEach(() => localStorage.clear())

describe('createVideoProbe', () => {
  it('任意深度命中有视频 → has', async () => {
    const probe = createVideoProbe({ list: makeList() })
    const r = await probe.probe(['/A'])
    expect(r.get('/A')).toBe('has')
  })

  it('完整枚举无视频 → none', async () => {
    const probe = createVideoProbe({ list: makeList() })
    const r = await probe.probe(['/B'])
    expect(r.get('/B')).toBe('none')
  })

  it('目录里只有音乐也算有内容，不能藏', async () => {
    const musicTree: Record<string, any[]> = { '/M': [file('song.flac'), file('cover.jpg')] }
    const probe = createVideoProbe({ list: async p => musicTree[p] ?? [] })
    const r = await probe.probe(['/M'])
    expect(r.get('/M')).toBe('has')
  })

  it('回调内容类型：视频/音乐/混合/空（含递归子目录）', async () => {
    const kinds: Record<string, string> = {}
    const mixedTree: Record<string, any[]> = {
      '/V': [file('movie.mkv')],
      '/M': [file('song.flac')],
      '/X': [file('song.mp3'), file('movie.mp4')],
      '/E': [file('note.txt')],
      '/D': [file('sub', true)],
      '/D/sub': [file('deep.mkv')],
    }
    const probe = createVideoProbe({
      list: async p => mixedTree[p] ?? [],
      onKind: (root, kind) => { kinds[root] = kind },
    })
    await probe.probe(['/V', '/M', '/X', '/E', '/D'])
    expect(kinds).toEqual({ '/V': 'video', '/M': 'audio', '/X': 'mixed', '/E': 'none', '/D': 'video' })
  })

  it('触到深度上限 → unknown（不能误藏深目录）', async () => {
    const deep: Record<string, any[]> = {
      '/X': [file('Y', true)],
      '/X/Y': [file('Z', true)],
      '/X/Y/Z': [file('W', true)],
      '/X/Y/Z/W': [file('movie.mkv')],
    }
    const probe = createVideoProbe({ list: async p => deep[p] ?? [], maxDepth: 2 })
    expect((await probe.probe(['/X'])).get('/X')).toBe('unknown')
  })

  it('优先使用条目 href（displayname 与 URL 段不一致时仍能列对路径）', async () => {
    const calls: string[] = []
    const byHref: Record<string, any[]> = {
      '/X': [{ href: '/X/real-dir/', name: '显示名', isDir: true }],
      '/X/real-dir': [file('a.mkv')],
    }
    const probe = createVideoProbe({
      list: async (p) => {
        calls.push(p)
        return byHref[p] ?? []
      },
    })
    expect((await probe.probe(['/X'])).get('/X')).toBe('has')
    expect(calls).toContain('/X/real-dir')
  })

  it('单目录预算耗尽 → unknown', async () => {
    const wide: Record<string, any[]> = { '/W': Array.from({ length: 20 }, (_, i) => file(`D${i}`, true)) }
    wide['/W'].forEach((_, i) => { wide[`/W/D${i}`] = [file(`d${i}.pdf`)] })
    const probe = createVideoProbe({ list: async p => wide[p] ?? [], perDirBudget: 3 })
    expect((await probe.probe(['/W'])).get('/W')).toBe('unknown')
  })

  it('全局预算在多目录间共享', async () => {
    const calls: string[] = []
    const probe = createVideoProbe({ list: makeList(calls), totalBudget: 2 })
    const r = await probe.probe(['/A', '/B'])
    expect(calls.length).toBeLessThanOrEqual(2)
    expect(r.get('/B')).toBe('unknown')
  })

  it('取消后返回 unknown', async () => {
    const probe = createVideoProbe({ list: makeList(), isCancelled: () => true })
    expect((await probe.probe(['/A'])).get('/A')).toBe('unknown')
  })

  it('目录一级发现 cover.jpg：onCover 立刻回调、onKind 一并带回', async () => {
    const coverTree: Record<string, any[]> = {
      '/A': [file('a.mkv'), file('cover.jpg')],
      '/B': [file('sub', true)],
      '/B/sub': [file('b.mkv'), file('cover.jpg')],
    }
    const covers: Record<string, string> = {}
    const kinds: Record<string, string | undefined> = {}
    const probe = createVideoProbe({
      list: async p => coverTree[p] ?? [],
      onCover: (root, href) => { covers[root] = href },
      onKind: (root, _kind, href) => { kinds[root] = href },
    })
    await probe.probe(['/A', '/B'])
    // 输入目录一级的 cover.jpg 立即生效；子目录里的图不算（那是子目录自己的封面）
    expect(covers).toEqual({ '/A': '/cover.jpg' })
    expect(kinds).toEqual({ '/A': '/cover.jpg', '/B': undefined })
  })
})

describe('probe cache', () => {
  it('none 缓存 24h、unknown 缓存 10min', () => {
    const now = Date.now()
    expect(isProbeCacheFresh({ has: false, at: now }, now)).toBe(true)
    expect(isProbeCacheFresh({ has: false, at: now - 86_400_001 }, now)).toBe(false)
    expect(isProbeCacheFresh({ has: null, at: now - 599_000 }, now)).toBe(true)
    expect(isProbeCacheFresh({ has: null, at: now - 600_001 }, now)).toBe(false)
  })
  it('按账号持久化与读回', () => {
    saveProbeCache('acc1', { '/A': { has: false, at: 1 } })
    expect(readProbeCache('acc1')).toEqual({ '/A': { has: false, at: 1 } })
    expect(readProbeCache('acc2')).toEqual({})
  })
  it('内置封面（cover）随结论一起持久化', () => {
    saveProbeCache('acc1', { '/M': { has: true, kind: 'audio', cover: '/M/cover.jpg', at: 1 } })
    expect(readProbeCache('acc1')['/M']).toMatchObject({ kind: 'audio', cover: '/M/cover.jpg' })
  })
})