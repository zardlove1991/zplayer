import { describe, expect, it } from 'vitest'
import { mergePacks, normalizeUrl } from '../src/providers/merge'
import type { ProviderId, SourcePack } from '../src/providers/types'

function packWith(id: ProviderId, video: any[], live: any[] = []): { id: ProviderId, pack: SourcePack } {
  return { id, pack: { schemaVersion: 1, packVersion: '1', generatedAt: '', domains: { video, live } } }
}

describe('normalizeUrl', () => {
  it('小写 scheme/host、去默认端口、去尾斜杠、保留 query', () => {
    expect(normalizeUrl('HTTPS://Api.Example.com:443/vod/?ac=1')).toBe('https://api.example.com/vod?ac=1')
    expect(normalizeUrl('http://a.com:80/')).toBe('http://a.com')
    expect(normalizeUrl('http://a.com:8080/x')).toBe('http://a.com:8080/x')
  })
})

describe('mergePacks', () => {
  const base = { id: 'v1', name: 'V1', url: 'https://a.com/vod', type: 't1' }

  it('同键（type+url）高优先级胜出，name 冲突记录 dropped 方', () => {
    const { video, conflicts } = mergePacks([
      packWith('webdav', [{ ...base, name: '快照名' }]),
      packWith('builtin', [{ ...base, name: '内置名' }]),
    ])
    expect(video).toHaveLength(1)
    expect(video[0].name).toBe('快照名')
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]).toMatchObject({ kept: 'webdav', dropped: 'builtin' })
  })

  it('url 相同但 type 不同 = 不同键，两条都留', () => {
    const { video } = mergePacks([
      packWith('builtin', [base]),
      packWith('subscription', [{ ...base, type: 't0' }]),
    ])
    expect(video).toHaveLength(2)
  })

  it('id 撞但 url 不同：两条都留，低优先级 id 加 @provider 后缀', () => {
    const { video } = mergePacks([
      packWith('webdav', [{ ...base, url: 'https://a.com/vod' }]),
      packWith('builtin', [{ ...base, id: 'v1', url: 'https://b.com/vod' }]),
    ])
    expect(video).toHaveLength(2)
    expect(video.map(v => v.id).sort()).toEqual(['v1', 'v1@builtin'])
  })

  it('live 按 normalizeUrl 去重（不看 id）', () => {
    const { live, conflicts } = mergePacks([
      packWith('subscription', [], [{ id: 'x1', name: 'X', url: 'https://l.com/ch.m3u', type: 'remote' }]),
      packWith('builtin', [], [{ id: 'x2', name: 'X2', url: 'https://l.com/ch.m3u/', type: 'remote' }]),
    ])
    expect(live).toHaveLength(1)
    expect(live[0].id).toBe('x1')
    expect(conflicts).toHaveLength(1)
  })

  it('live id 撞但 url 不同：两条都留，低优先级 id 加 @provider 后缀（与 video 同守卫）', () => {
    const { live } = mergePacks([
      packWith('subscription', [], [{ id: 'sub_x', name: 'A', url: 'https://l1.com/ch.m3u', type: 'remote' }]),
      packWith('builtin', [], [{ id: 'sub_x', name: 'B', url: 'https://l2.com/ch.m3u', type: 'remote' }]),
    ])
    expect(live).toHaveLength(2)
    expect(live.map(l => l.id).sort()).toEqual(['sub_x', 'sub_x@builtin'])
  })

  it('enabled 透传（webdav 停用源保持 enabled:false 给引擎过滤）', () => {
    const { video } = mergePacks([packWith('webdav', [{ ...base, enabled: false }])])
    expect(video[0].enabled).toBe(false)
  })

  it('epgUrl 透传 live 条目', () => {
    const { live } = mergePacks([packWith('builtin', [], [{ id: 'x1', name: 'X', url: 'https://l.com/ch.m3u', type: 'remote', epgUrl: 'https://e/x.xml' }])])
    expect(live[0].epgUrl).toBe('https://e/x.xml')
  })
})
