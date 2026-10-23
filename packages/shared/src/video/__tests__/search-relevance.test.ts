// 跨源搜索相关性单测（批次 B）。口径对标 LibreTV cms-parser.test.ts 的行为集。
import { describe, expect, it } from 'vitest'
import { filterRelevantResults, isSearchRelevant, normalizeSearchTitle, parseSeasonSuffix, prepareSearchQuery, sortSearchResults } from '../utils/search-relevance'

describe('normalizeSearchTitle', () => {
  it('去空白/标点/符号 + 小写：全角半角标点差异归一', () => {
    expect(normalizeSearchTitle('摔跤吧！爸爸')).toBe('摔跤吧爸爸')
    expect(normalizeSearchTitle('Wrestling! Dad')).toBe('wrestlingdad')
    expect(normalizeSearchTitle('  A · B — C ')).toBe('abc')
  })
})

describe('parseSeasonSuffix 两侧不对称', () => {
  it('查询侧（bareNeedsSpace=false）：「庆余年2」无空格也认成第 2 季', () => {
    expect(parseSeasonSuffix('庆余年2', false, false)).toMatchObject({ base: '庆余年', season: 2, explicit: false })
  })

  it('标题侧（bareNeedsSpace=true 默认）：片名自带数字不算季', () => {
    expect(parseSeasonSuffix('电影2')).toBeUndefined()
    expect(parseSeasonSuffix('爱情公寓5')).toBeUndefined()
    expect(parseSeasonSuffix('庆余年 2')).toMatchObject({ season: 2 })
  })

  it('显式「第N季」两侧都认；标题侧允许后跟附注（粤语/【解说】）', () => {
    expect(parseSeasonSuffix('进击的巨人 第二季', true)).toMatchObject({ base: '进击的巨人', season: 2, explicit: true })
    expect(parseSeasonSuffix('进击的巨人 第二季粤语', true)).toMatchObject({ season: 2, explicit: true })
    // 查询侧（allowAnnotations=false）「第二季」必须收尾，后跟附注不算
    expect(parseSeasonSuffix('进击的巨人 第二季粤语', false)).toBeUndefined()
  })

  it('中文数字含「两」「十」组合', () => {
    expect(parseSeasonSuffix('斗罗大陆 两季番外', true)).toBeUndefined() // 「两季番外」非收尾附注形态，仍按显式季规则测季号
    expect(parseSeasonSuffix('斗罗大陆 第两季', true)).toMatchObject({ season: 2 })
    expect(parseSeasonSuffix('海贼王 第十二季', true)).toMatchObject({ season: 12 })
  })

  it('base 为空（纯季号标题）不产出季', () => {
    expect(parseSeasonSuffix('第二季')).toBeUndefined()
    expect(parseSeasonSuffix('2')).toBeUndefined()
  })
})

describe('isSearchRelevant / filterRelevantResults', () => {
  it('标点差异仍命中（源站存半角!用户输全角！）', () => {
    expect(isSearchRelevant('摔跤吧!爸爸', '摔跤吧！爸爸')).toBe(true)
  })

  it('数字完整命中：搜「庆余年2」不匹配「庆余年12」', () => {
    expect(isSearchRelevant('庆余年', '庆余年2')).toBe(false)
    expect(isSearchRelevant('庆余年12', '庆余年2')).toBe(false)
    expect(isSearchRelevant('庆余年 2', '庆余年2')).toBe(true)
  })

  it('多词 AND：每个词都要命中', () => {
    expect(isSearchRelevant('肖申克的救赎', '肖申克 救赎')).toBe(true)
    expect(isSearchRelevant('肖申克某纪录片', '肖申克 救赎')).toBe(false)
  })

  it('季一致性：搜第 2 季时第 1 季/基础作不命中，第 2 季命中', () => {
    expect(isSearchRelevant('庆余年 第一季', '庆余年2')).toBe(false)
    expect(isSearchRelevant('庆余年', '庆余年2')).toBe(false)
    expect(isSearchRelevant('庆余年 第二季', '庆余年2')).toBe(true)
  })

  it('显式季时 base 也要匹配（防 A 第二季匹配 B 第二季）', () => {
    expect(isSearchRelevant('斗罗大陆 第二季', '进击的巨人 第二季')).toBe(false)
    expect(isSearchRelevant('进击的巨人 第二季', '进击的巨人 第二季')).toBe(true)
  })

  it('片名内部数字/年份不作季数（「电影2」能被「电影」搜到）', () => {
    expect(isSearchRelevant('死神来了2', '死神来了')).toBe(true)
  })

  it('宁空勿错：全不相关返回空数组，绝不回退原始目录', () => {
    const items = [{ name: '爸爸去哪儿' }, { name: '我的爸爸' }, { name: '爸爸的假期' }]
    expect(filterRelevantResults(items, '摔跤吧！爸爸')).toEqual([])
  })

  it('空关键词保持原列表（调用方负责空态）', () => {
    const items = [{ name: '任意' }]
    expect(filterRelevantResults(items, '  ')).toBe(items)
    expect(isSearchRelevant('任意', '')).toBe(true)
  })

  it('无名字条目判不相关（脏数据不漏进结果）', () => {
    expect(isSearchRelevant('', 'kw')).toBe(false)
    expect(filterRelevantResults([{ name: '' } as any, { name: 'kw 片' }], 'kw')).toEqual([{ name: 'kw 片' }])
  })
})

describe('sortSearchResults 精确优先', () => {
  const hits = (names: string[], source = 's') =>
    names.map(n => ({ source, sourceId: source, video: { id: n, name: n } }))

  it('精确命中最前（名称同形按源名升序）；非精确条目全在后', () => {
    const list = [
      ...hits(['爸爸假期'], 'B源'),
      ...hits(['摔跤吧爸爸'], 'B源'),
      ...hits(['摔跤吧爸爸'], 'A源'),
      ...hits(['摔跤吧爸爸2005'], 'C源'),
    ]
    const sorted = sortSearchResults(list, '摔跤吧爸爸')
    // 两条精确命中（名称同形）按源名 A < B；其余两条在前两条之后（内部顺序只按名称/源名，不与精确组交错）
    expect(sorted.slice(0, 2).map(h => h.source)).toEqual(['A源', 'B源'])
    expect(sorted.slice(2).map(h => h.video!.name).sort()).toEqual(['摔跤吧爸爸2005', '爸爸假期'])
    // 全角标点差异也算精确（normalizeSearchTitle 口径）
    expect(sortSearchResults(hits(['摔跤吧！爸爸'], 'A源').concat(hits(['其他片'], 'B源')), '摔跤吧!爸爸')[0]!.video!.name).toBe('摔跤吧！爸爸')
  })

  it('不修改原数组', () => {
    const list = hits(['b', 'a'])
    sortSearchResults(list, 'a')
    expect(list.map(h => h.video!.name)).toEqual(['b', 'a'])
  })
})

describe('prepareSearchQuery', () => {
  it('关键词只解析一次的结构契约', () => {
    expect(prepareSearchQuery('')).toBeUndefined()
    expect(prepareSearchQuery('  ')).toBeUndefined()
    const q = prepareSearchQuery('庆余年 2')
    expect(q!.tokens).toEqual(['庆余年', '2'])
    expect(q!.normalized).toBe('庆余年2')
    expect(q!.season).toMatchObject({ season: 2 })
  })
})
