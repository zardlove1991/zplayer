import { describe, expect, it } from 'vitest'
import type { Site } from '@zplayer/shared/video'
import {
  enabledSites,
  mapZplayerJsonSites,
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
