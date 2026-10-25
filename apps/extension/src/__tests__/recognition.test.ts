import { describe, expect, it } from 'vitest'
import { extractEpisode, recognize, recognizeFromMeta } from '../recognition'

describe('四站内置规则（high 置信度）', () => {
  it.each([
    ['https://www.iqiyi.com/v_19rrok4nt0.html', '大江大河之岁月如歌第12集-高清完整版在线观看-爱奇艺', 'iqiyi', 12],
    ['https://www.iqiyi.com/a_19rra8u3zp.html', '某综艺2024第3期-爱奇艺', 'iqiyi', 3],
    ['https://v.qq.com/x/cover/mzc00200xpawl4s/q4100xyz12.html', '三体第8集_腾讯视频', 'qq', 8],
    ['https://v.youku.com/v_show/id_XNjQzNzY4Mjg0NA==.html', '繁花第20集-优酷', 'youku', 20],
    ['https://www.mgtv.com/b/436466/18372 Abby.html'.replace(' Abby', ''), '声生不息第5期-芒果TV', 'mgtv', 5],
  ] as [string, string, string, number][])('正片页 %s', (url, title, hint, ep) => {
    const rec = recognize(url, title)
    expect(rec).not.toBeNull()
    expect(rec!.confidence).toBe('high')
    expect(rec!.siteHint).toBe(hint)
    expect(rec!.episode).toBe(ep)
    expect(rec!.title.length).toBeGreaterThan(0)
  })

  it('站点非正片页（列表/首页）不识别', () => {
    expect(recognize('https://www.iqiyi.com/', '爱奇艺-在线视频网站')).toBeNull()
    expect(recognize('https://v.qq.com/x/search/?q=三体', '三体-腾讯视频搜索')).toBeNull()
  })

  it('爱奇艺标题剥站点后缀后剧名干净（无集数残留）', () => {
    const rec = recognize('https://www.iqiyi.com/v_abc.html', '庆余年第二季第6集-高清全集在线观看-爱奇艺')
    expect(rec!.title).toBe('庆余年') // normalizeTitle 剥集数+季号
    expect(rec!.season).toBe(2)
    expect(rec!.episode).toBe(6)
  })
})

describe('通用启发式（medium，需剧名+集数模式）', () => {
  it('采集站标题形态', () => {
    const rec = recognize('https://some-cms.example.com/play/123-1-2.html', '进击的巨人最终季 第12话 - 在线播放')
    expect(rec).not.toBeNull()
    expect(rec!.confidence).toBe('medium')
    expect(rec!.episode).toBe(12)
    expect(rec!.title).toContain('进击')
  })

  it('更新至N集取当前集', () => {
    const rec = recognize('https://x.example.com/v/456.html', '漫长的季节 更新至11集')
    expect(rec!.episode).toBe(11)
  })

  it('美剧 S01E05 形态', () => {
    const rec = recognize('https://x.example.com/w/1.html', 'Last of Us S01E05 1080P')
    expect(rec!.episode).toBe(5)
  })

  it('无集数模式不识别（防文章页误报）', () => {
    expect(recognize('https://news.example.com/a/1.html', '某明星出席活动的新闻标题')).toBeNull()
  })

  it('噪声词被剥（国语/画质后缀）', () => {
    const rec = recognize('https://x.example.com/v/9.html', '名侦探柯南国语版第1000集')
    expect(rec!.title).toBe('名侦探柯南')
    expect(rec!.episode).toBe(1000)
  })
})

describe('extractEpisode 单独形态', () => {
  it.each([
    ['第12集', 12],
    ['第 3 期', 3],
    ['第8话', 8],
    ['更新至45集', 45],
    ['EP07', 7],
    ['s02e10', 10],
    ['没有数字', undefined],
  ])('%s → %s', (text, expected) => {
    expect(extractEpisode(text)).toBe(expected)
  })
})

describe('recognizeFromMeta（结构化元数据兜底）', () => {
  it('JSON-LD VideoEpisode：partOfSeries.name 剧名 + episodeNumber 权威集数', () => {
    const ld = JSON.stringify({
      '@type': 'VideoEpisode',
      name: '第5集',
      episodeNumber: 5,
      partOfSeries: { '@type': 'TVSeries', name: '测试连续剧' },
    })
    const rec = recognizeFromMeta('https://x.example.com/v/9.html', { jsonLd: [ld] })
    expect(rec).toMatchObject({ title: '测试连续剧', episode: 5, confidence: 'medium' })
  })

  it('@graph 嵌套数组解析；TVSeries 无集数 → null（防文章页误报）', () => {
    const ld = JSON.stringify({ '@graph': [{ '@type': 'TVSeries', name: '测试连续剧' }] })
    expect(recognizeFromMeta('https://x.example.com/v/9.html', { jsonLd: [ld] })).toBeNull()
  })

  it('TVSeries + og:title 带集数：og 补集数', () => {
    const ld = JSON.stringify({ '@type': 'TVSeries', name: '测试连续剧' })
    const rec = recognizeFromMeta('https://x.example.com/v/9.html', { jsonLd: [ld], ogTitle: '测试连续剧 第3集 - 某站' })
    expect(rec).toMatchObject({ title: '测试连续剧', episode: 3 })
  })

  it('无 JSON-LD 时 og:title 兜底；四大 VIP 站不掺和（返回 null 让 high 规则管）', () => {
    const rec = recognizeFromMeta('https://x.example.com/v/9.html', { ogTitle: '孤注一掷 第2集' })
    expect(rec).toMatchObject({ title: '孤注一掷', episode: 2 })
    expect(recognizeFromMeta('https://www.iqiyi.com/v_abc.html', { ogTitle: '任意 第2集' })).toBeNull()
  })

  it('非法 JSON-LD 跳过不炸；运营位纯文案无集数 → null', () => {
    expect(recognizeFromMeta('https://x.example.com/v/9.html', { jsonLd: ['{broken'], ogTitle: '会员限时折扣' })).toBeNull()
  })
})
