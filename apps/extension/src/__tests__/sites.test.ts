import { describe, expect, it } from 'vitest'
import type { Site } from '@zplayer/shared/video'
import {
  enabledSites,
  mapDesktopSitesPayload,
  mapZplayerJsonSites,
  mergeSites,
  parsePastedJson,
  removeSites,
  subscriptionIdFromJson,
  subscriptionIdFromUrl,
  toggleSite,
  upsertSites,
  validateManualSiteInput,
} from '../shared/sites'

const s = (id: string, over: Partial<Site> = {}): Site => ({
  id,
  name: id,
  url: `https://${id}.example.com/api`,
  type: 't1',
  enabled: true,
  ...over,
})

describe('upsertSites', () => {
  it('新增源插到队首、保持 existing 顺序', () => {
    const existing = [s('a'), s('b')]
    const out = upsertSites(existing, [s('c'), s('d')])
    expect(out.map(x => x.id)).toEqual(['c', 'd', 'a', 'b'])
  })

  it('同 id 重复导入幂等：不产生副本，映射字段更新', () => {
    const existing = [s('a'), s('b')]
    const out = upsertSites(existing, [s('a', { name: '改名', url: 'https://new.example.com' })])
    expect(out).toHaveLength(2)
    expect(out.find(x => x.id === 'a')?.name).toBe('改名')
    expect(out.find(x => x.id === 'a')?.url).toBe('https://new.example.com')
  })

  it('更新时保持用户手动设置的 enabled（不被导入默认值覆盖）', () => {
    const existing = [s('a', { enabled: false })]
    const out = upsertSites(existing, [s('a', { enabled: true })])
    expect(out[0].enabled).toBe(false)
  })
})

describe('toggleSite / removeSites / enabledSites', () => {
  it('toggle 只动目标源', () => {
    const out = toggleSite([s('a'), s('b')], 'a', false)
    expect(out[0].enabled).toBe(false)
    expect(out[1].enabled).toBe(true)
  })

  it('remove 按 id 集合过滤', () => {
    const out = removeSites([s('a'), s('b'), s('c')], ['a', 'c'])
    expect(out.map(x => x.id)).toEqual(['b'])
  })

  it('enabled 过滤 enabled !== false', () => {
    expect(enabledSites([s('a'), s('b', { enabled: false })])).toHaveLength(1)
  })
})

describe('subscriptionIdFromUrl', () => {
  it('同 URL 稳定、不同 URL 区分、base36 字符安全（可进 tvbox_<id>_<key>）', () => {
    const url = 'https://example.com/config.json'
    expect(subscriptionIdFromUrl(url)).toBe(subscriptionIdFromUrl(url))
    expect(subscriptionIdFromUrl(url)).not.toBe(subscriptionIdFromUrl('https://example.com/other.json'))
    expect(subscriptionIdFromUrl(url)).toMatch(/^[0-9a-z]+$/)
    // 首尾空白容错
    expect(subscriptionIdFromUrl(`  ${url}  `)).toBe(subscriptionIdFromUrl(url))
  })
})

describe('validateManualSiteInput', () => {
  it('名称空 / 非 http(s) / 缺类型 分别报错', () => {
    expect(validateManualSiteInput({ name: '', url: 'https://x.com', type: 't1' })).toContain('名称')
    expect(validateManualSiteInput({ name: 'x', url: 'ftp://x.com', type: 't1' })).toContain('http')
    expect(validateManualSiteInput({ name: 'x', url: 'https://x.com', type: '' })).toContain('类型')
  })

  it('合法输入返回 null', () => {
    expect(validateManualSiteInput({ name: '量子', url: 'https://cj.example.com/api.php', type: 't1' })).toBeNull()
  })
})

describe('subscriptionIdFromJson', () => {
  it('同内容稳定；缩进/空白差异不影响（parse→stringify 压平）；不同内容区分', () => {
    const obj = '{"sites":[{"key":"a","api":"https://x.com"}]}'
    expect(subscriptionIdFromJson(obj)).toBe(subscriptionIdFromJson(obj))
    // 换行 + 空格的等价 JSON → 同 id（幂等导入不累积副本）
    const pretty = '{\n  "sites": [\n    { "key": "a", "api": "https://x.com" }\n  ]\n}'
    expect(subscriptionIdFromJson(pretty)).toBe(subscriptionIdFromJson(obj))
    expect(subscriptionIdFromJson(obj)).not.toBe(subscriptionIdFromJson('{"sites":[{"key":"b"}]}'))
    expect(subscriptionIdFromJson(obj)).toMatch(/^[0-9a-z]+$/)
  })
})

describe('parsePastedJson', () => {
  it('TVBox 单仓对象 → tvbox 文本（包回 sites）', () => {
    const raw = '{"sites":[{"key":"a","name":"A","type":1,"api":"https://x.com"}]}'
    const out = parsePastedJson(raw)
    expect(out.kind).toBe('tvbox')
    if (out.kind === 'tvbox') expect(JSON.parse(out.text).sites).toHaveLength(1)
  })

  it('TVBox 裸数组 → tvbox 文本（包回 sites）', () => {
    const out = parsePastedJson('[{"key":"a","type":0,"api":"https://x.com"}]')
    expect(out.kind).toBe('tvbox')
  })

  it('zplayer 源数组（type 字符串 + url）→ zplayer', () => {
    const out = parsePastedJson('[{"name":"量子","url":"https://cj.example.com/vod","type":"t1"}]')
    expect(out.kind).toBe('zplayer')
    if (out.kind === 'zplayer') expect(out.sites).toHaveLength(1)
  })

  it('zplayer 数组包在 {"sites":[…]} 里也能识别', () => {
    const out = parsePastedJson('{"sites":[{"name":"量子","url":"https://x.com","type":"t0"}]}')
    expect(out.kind).toBe('zplayer')
  })

  it('非法 JSON / 无 sites / 空数组分别报错', () => {
    expect(parsePastedJson('not json').kind).toBe('error')
    expect(parsePastedJson('{"foo":1}').kind).toBe('error')
    expect(parsePastedJson('[]').kind).toBe('error')
    expect(parsePastedJson('{"sites":[]}').kind).toBe('error')
  })
})

describe('mapZplayerJsonSites', () => {
  it('合法项映射为 Site；缺 id 生成 json_<subId>_<i>；缺 name/url/未知 type 逐条 skip', () => {
    const { sites, skipped } = mapZplayerJsonSites([
      { name: '量子', url: 'https://cj.example.com/vod', type: 't1' },
      { id: 'kept_id', name: '保留', url: 'https://b.example.com', type: 't0' },
      { url: 'https://noname.example.com', type: 't1' },
      { name: '坏url', url: 'ftp://x', type: 't1' },
      { name: '怪类型', url: 'https://x.com', type: 'csp_XYZ' },
    ], 'ab12')
    expect(sites.map(s => s.id)).toEqual(['json_ab12_0', 'kept_id'])
    expect(sites[0]).toMatchObject({ name: '量子', url: 'https://cj.example.com/vod', type: 't1', enabled: true })
    expect(skipped.map(s => s.name)).toEqual(['源3', '坏url', '怪类型'])
  })

  it('enabled:false 透传；ext object 合法透传、数组 ext 丢弃', () => {
    const { sites } = mapZplayerJsonSites([
      { name: 'a', url: 'https://a.com', type: 't1', enabled: false, ext: { playUrl: 'https://p' } },
      { name: 'b', url: 'https://b.com', type: 't1', ext: ['bad'] },
    ], 'x')
    expect(sites[0].enabled).toBe(false)
    expect(sites[0].ext).toEqual({ playUrl: 'https://p' })
    expect(sites[1].ext).toBeUndefined()
  })
})

describe('mergeSites（两层合并口径）', () => {
  it('id 去重、本地层优先、本地在前桌面在后', () => {
    const local = [s('a'), s('b')]
    const desktop = [s('b', { name: '桌面同名b' }), s('c'), s('d')]
    const out = mergeSites(local, desktop)
    expect(out.map(x => x.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(out.find(x => x.id === 'b')?.name).toBe('b') // 本地副本赢
  })

  it('两层都空 → 空数组；单层空 → 另一层原样', () => {
    expect(mergeSites([], [])).toEqual([])
    expect(mergeSites([], [s('x')]).map(x => x.id)).toEqual(['x'])
    expect(mergeSites([s('y')], []).map(x => x.id)).toEqual(['y'])
  })

  it('url|type 端点去重：不同 id 同一端点只搜一次（本地层优先）', () => {
    // 粘贴导入（json_ id）/ 桌面同步（uuid id）三路来源会把同一端点带成多份
    const local = [s('json_a', { url: 'https://cj.example.com/vod' })]
    const desktop = [s('uuid-1', { url: 'https://CJ.example.com/vod/' }), s('uuid-2', { url: 'https://other.example.com/api' })]
    const out = mergeSites(local, desktop)
    expect(out.map(x => x.id)).toEqual(['json_a', 'uuid-2']) // 同端点（含大小写/尾斜杠差异）的 uuid-1 被去重
  })
})

describe('mapDesktopSitesPayload（桌面载荷过滤面）', () => {
  it('emby / 桌面停用 / 非 http(s) / 未知 type 跳过并给原因，合法条目收', () => {
    const { sites, skipped } = mapDesktopSitesPayload([
      { id: 'ok1', name: '量子', url: 'https://cj.example.com/vod', type: 't1', enabled: true, ext: { playUrl: 'p' } },
      { id: 'ok2', name: '无enabled字段', url: 'https://ok2.example.com', type: 't0' },
      { id: 'emb', name: 'Emby', url: 'https://e.example.com', type: 'emby', enabled: true },
      { id: 'off', name: '停用', url: 'https://o.example.com', type: 't1', enabled: false },
      { id: 'bad', name: '坏url', url: 'notaurl', type: 't1', enabled: true },
      { id: 'unk', name: '怪type', url: 'https://u.example.com', type: 't9', enabled: true },
    ])
    expect(sites.map(x => x.id)).toEqual(['ok1', 'ok2'])
    expect(sites[0].ext).toEqual({ playUrl: 'p' })
    expect(sites[0].enabled).toBe(true)
    expect(skipped.map(x => x.name)).toEqual(['Emby', '停用', '坏url', '怪type'])
    expect(skipped[0].reason).toContain('Emby 凭据只在桌面端')
    expect(skipped[1].reason).toContain('桌面端已停用')
  })

  it('层内 id 重复静默去重；缺 id 跳过；非数组载荷给 skipped 原因', () => {
    const dup = mapDesktopSitesPayload([
      { id: 'x', name: 'a', url: 'https://x.example.com', type: 't1', enabled: true },
      { id: 'x', name: 'b', url: 'https://x.example.com', type: 't1', enabled: true },
      { name: '无id', url: 'https://n.example.com', type: 't1', enabled: true },
    ])
    expect(dup.sites).toHaveLength(1)
    expect(dup.skipped.map(x => x.name)).toEqual(['无id'])

    const bad = mapDesktopSitesPayload({ nope: true })
    expect(bad.sites).toHaveLength(0)
    expect(bad.skipped[0].reason).toContain('不是数组')
  })
})
