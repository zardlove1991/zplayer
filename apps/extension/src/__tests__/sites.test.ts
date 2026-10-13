import { describe, expect, it } from 'vitest'
import type { Site } from '@zplayer/shared/video'
import {
  enabledSites,
  removeSites,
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
