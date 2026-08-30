import { describe, expect, it } from 'vitest'
import { normalizeTitle } from '../utils/title-normalize'

describe('normalizeTitle 季提取（spec §4.2）', () => {
  it('阿拉伯数字季', () => {
    expect(normalizeTitle('进击的巨人 第2季')).toEqual({ title: '进击的巨人', season: 2, id: '进击的巨人|s2' })
  })

  it('中文数字季（含十位）', () => {
    expect(normalizeTitle('进击的巨人 第二季').season).toBe(2)
    expect(normalizeTitle('某番 第十二季').season).toBe(12)
    expect(normalizeTitle('某番 第二十三季').season).toBe(23)
  })

  it('英文 Season', () => {
    expect(normalizeTitle('One Piece Season 3').season).toBe(3)
    expect(normalizeTitle('One Piece Season 3').title).toBe('one piece')
  })

  it('无季号默认 s1', () => {
    expect(normalizeTitle('咒术回战')).toEqual({ title: '咒术回战', season: 1, id: '咒术回战|s1' })
  })

  it('独立标题续作提取不到季号 → s1（malId 保险丝兜底）', () => {
    expect(normalizeTitle('进击的巨人 Final Season').season).toBe(1)
  })

  it('集数噪声剥离不影响季', () => {
    const r = normalizeTitle('名侦探柯南 第1048集')
    expect(r.title).toBe('名侦探柯南')
    expect(r.season).toBe(1)
  })

  it('S01E01 剥离且不误提季', () => {
    const r = normalizeTitle('某剧 S01E01')
    expect(r.title).toBe('某剧')
    expect(r.season).toBe(1)
  })

  it('「国语」独立词 + 更新至N集 + 折叠小写', () => {
    expect(normalizeTitle('咒术回战 国语').id).toBe('咒术回战|s1')
    expect(normalizeTitle('斗罗大陆 更新至100集').title).toBe('斗罗大陆')
    expect(normalizeTitle('  某   剧  ').title).toBe('某 剧')
  })

  it('连写配音/画质后缀也剥掉（CMS 常态，无空格边界）', () => {
    // 名侦探柯南国语 连写剥不掉会导致 AniList 搜索不命中（2026-08-29 实测）
    expect(normalizeTitle('名侦探柯南国语')).toEqual({ title: '名侦探柯南', season: 1, id: '名侦探柯南|s1' })
    expect(normalizeTitle('某番高清').title).toBe('某番')
    expect(normalizeTitle('某番1080P国语').title).toBe('某番')
  })

  it('空输入', () => {
    expect(normalizeTitle('')).toEqual({ title: '', season: 1, id: '' })
  })
})
