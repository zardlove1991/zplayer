import { describe, expect, it } from 'vitest'
import { buildLocalTvboxSites } from '../local-tvbox'
import { createAdapter } from '../adapters/factory'

const BASE = 'http://127.0.0.1:43210'

describe('buildLocalTvboxSites', () => {
  it('把 .js 脚本注册为 drpy2 远程 API + 本地 ext', () => {
    const [site] = buildLocalTvboxSites(
      [{ name: 'douban', relativePath: 'drpys/douban.js', ext: '.js' }],
      { baseUrl: `${BASE}/` },
    )
    expect(site.type).toBe('t4-drpys')
    expect(site.url).toContain('drpy-webpack')
    expect(site.ext).toBe(`${BASE}/tvbox/drpys/douban.js`)
    expect(site.id).toBe('local_tvbox_drpys/douban.js')
  })

  it('把 .py 脚本注册为本地文件 API', () => {
    const [site] = buildLocalTvboxSites(
      [{ name: 'bili', relativePath: 'drpys/bili.py', ext: '.py' }],
      { baseUrl: BASE },
    )
    expect(site.url).toBe(`${BASE}/tvbox/drpys/bili.py`)
    expect(site.ext).toBe('')
  })

  it('同名脚本自动追加序号且 id 保持稳定', () => {
    const sites = buildLocalTvboxSites([
      { name: 'a', relativePath: 'x/a.js', ext: '.js' },
      { name: 'a', relativePath: 'y/a.js', ext: '.js' },
    ], { baseUrl: BASE })
    expect(sites.map(s => s.name)).toEqual(['a', 'a@2'])
    expect(sites[0].id).not.toBe(sites[1].id)
    expect(buildLocalTvboxSites([{ name: 'a', relativePath: 'x/a.js', ext: '.js' }], { baseUrl: BASE })[0].id).toBe(sites[0].id)
  })
})

describe('createAdapter ext 透传', () => {
  it('字符串 ext 不再被 JSON.stringify 包成引号', () => {
    const adapter = createAdapter({
      id: 'local',
      name: 'local',
      url: 'https://drpy.example/drpy2.min.js',
      type: 't4-drpys',
      enabled: true,
      ext: `${BASE}/tvbox/drpys/douban.js`,
    })
    expect((adapter as any).ext).toBe(`${BASE}/tvbox/drpys/douban.js`)
  })
})
