// XMLTV EPG 解析兼容性回归(2026-09 审计 2.1)。
// 旧实现的三个坑:属性顺序硬编码(channel→start→stop)、tz 必填(无后缀不匹配)、
// '+08:00' 冒号格式算出 NaN —— 主流生成器(iptv-org/epg、WebGrab+Plus)的输出整单丢节目。
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { decodeEpgText, normalizeChannelName, parseEpg, parseEpgChannelNames, parseXmltv, parseXmltvChannelNameIndex, parseXmltvTime } from '../xmltvParser'

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000

// 51zmt 老张 EPG 的真实形态(2026-09-19 实测):数字 channel id + display-name 才是
// 频道名,m3u 的 tvg-id("CCTV-1")与 channel id("1")对不上,靠本索引次级匹配
const NUMERIC_ID_XML = `<tv>
  <channel id="1">
    <display-name lang="zh">CCTV1</display-name>
  </channel>
  <channel id="2">
    <display-name lang="zh">CCTV2</display-name>
    <display-name lang="zh">CCTV-2 综合</display-name>
  </channel>
  <programme start="20260919000000 +0800" stop="20260919010000 +0800" channel="1"><title>早安中国</title></programme>
</tv>`

describe('频道名索引(m3u tvg-id ↔ EPG channelId 次级匹配)', () => {
  it('extracts normalize(display-name) → channel id from numeric-id EPG data', () => {
    const index = parseXmltvChannelNameIndex(NUMERIC_ID_XML)
    expect(index.cctv1).toBe('1')
    expect(index.cctv2).toBe('2')
    // 同频道多个 display-name(别名)全部入索引
    expect(index.cctv2综合).toBe('2')
  })

  it('decodes entities and skips channels without id', () => {
    const xml = `<tv>
      <channel><display-name>无ID</display-name></channel>
      <channel id="5"><display-name>R&amp;D 频道</display-name></channel>
    </tv>`
    const index = parseXmltvChannelNameIndex(xml)
    expect(Object.keys(index)).toEqual(['r&d频道'])
  })

  it('normalizes separators and case (CCTV-1 / CCTV1 / cctv 1 same key)', () => {
    expect(normalizeChannelName('CCTV-1')).toBe(normalizeChannelName('CCTV1'))
    expect(normalizeChannelName('cctv 1')).toBe('cctv1')
    expect(normalizeChannelName('CCTV.1_综合')).toBe('cctv1综合')
  })

  it('parseEpgChannelNames sniffs: DIYP JSON gets empty index, XML goes to the index parser', () => {
    expect(parseEpgChannelNames('{"epg_data":[]}')).toEqual({})
    expect(parseEpgChannelNames(NUMERIC_ID_XML).cctv1).toBe('1')
  })
})

describe('parseXmltvTime 时区容错', () => {
  it('+0800 标准格式', () => {
    const ms = parseXmltvTime('20260627000000', '+0800')
    expect(ms).toBe(Date.UTC(2026, 5, 27, 0, 0, 0) - BEIJING_OFFSET_MS)
  })

  it('+08:00 冒号格式(旧实现算出 NaN)', () => {
    const ms = parseXmltvTime('20260627000000', '+08:00')
    expect(ms).toBe(Date.UTC(2026, 5, 27, 0, 0, 0) - BEIJING_OFFSET_MS)
  })

  it('-0530 负偏移', () => {
    const ms = parseXmltvTime('20260627000000', '-0530')
    expect(ms).toBe(Date.UTC(2026, 5, 27, 0, 0, 0) + 5 * 3600_000 + 30 * 60_000)
  })

  it('UTC 字面量', () => {
    const ms = parseXmltvTime('20260627000000', 'UTC')
    expect(ms).toBe(Date.UTC(2026, 5, 27, 0, 0, 0))
  })

  it('tz 缺省 → +0800 兜底(国内 IPTV 主流时区)', () => {
    const ms = parseXmltvTime('20260627000000', '')
    expect(ms).toBe(Date.UTC(2026, 5, 27, 0, 0, 0) - BEIJING_OFFSET_MS)
    expect(parseXmltvTime('20260627000000')).toBe(ms)
  })
})

describe('parseXmltv 属性顺序与 tz 兼容', () => {
  const BODY = '<title lang="zh">自然中国</title>'

  it('标准顺序 channel→start→stop(旧格式零回归)', () => {
    const xml = `<tv><programme channel="CCTV1综合" start="20260627000000 +0800" stop="20260627000500 +0800">${BODY}</programme></tv>`
    const list = parseXmltv(xml)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ channelId: 'CCTV1综合', title: '自然中国' })
    expect(list[0].end - list[0].start).toBe(5 * 60 * 1000)
  })

  it('属性乱序 start→stop→channel(iptv-org/WebGrab+Plus 常见,旧实现整单 0 条)', () => {
    const xml = `<tv><programme start="20260627000000 +0800" stop="20260627000500 +0800" channel="CCTV1综合">${BODY}</programme></tv>`
    const list = parseXmltv(xml)
    expect(list).toHaveLength(1)
    expect(list[0].channelId).toBe('CCTV1综合')
    expect(list[0].title).toBe('自然中国')
  })

  it('无时区后缀(XMLTV 标准允许,旧实现不匹配)', () => {
    const xml = `<tv><programme start="20260627000000" stop="20260627000500" channel="CCTV1">${BODY}</programme></tv>`
    const list = parseXmltv(xml)
    expect(list).toHaveLength(1)
    expect(list[0].start).toBe(Date.UTC(2026, 5, 27, 0, 0, 0) - BEIJING_OFFSET_MS)
  })

  it('+08:00 冒号格式(旧实现 NaN 丢节目)', () => {
    const xml = `<tv><programme channel="CCTV1" start="20260627000000 +08:00" stop="20260627000500 +08:00">${BODY}</programme></tv>`
    const list = parseXmltv(xml)
    expect(list).toHaveLength(1)
    expect(list[0].end - list[0].start).toBe(5 * 60 * 1000)
  })

  it("单引号属性", () => {
    const xml = `<tv><programme channel='CCTV1' start='20260627000000 +0800' stop='20260627000500 +0800'>${BODY}</programme></tv>`
    const list = parseXmltv(xml)
    expect(list).toHaveLength(1)
    expect(list[0].channelId).toBe('CCTV1')
  })

  it('多节目 + 实体转义', () => {
    const xml = `<tv>`
      + `<programme start="20260627000000 +0800" stop="20260627000500 +0800" channel="CCTV1"><title>新闻&lt;联播&gt;</title></programme>`
      + `<programme start="20260627000500 +0800" stop="20260627010000 +0800" channel="CCTV1"><title>天气</title></programme>`
      + `</tv>`
    const list = parseXmltv(xml)
    expect(list).toHaveLength(2)
    expect(list[0].title).toBe('新闻<联播>')
    expect(list[1].title).toBe('天气')
  })

  it('同一实体多次出现全部解码(审查 P2-1 回归)', () => {
    const xml = `<tv><programme start="20260627000000 +0800" stop="20260627000500 +0800" channel="CCTV1"><title>R&amp;D&amp;I 与 A&lt;B&lt;C</title></programme></tv>`
    const list = parseXmltv(xml)
    expect(list[0].title).toBe('R&D&I 与 A<B<C')
  })
})

describe('parseEpg 格式分发', () => {
  it('DIYP JSON 走 JSON 分支(零回归)', () => {
    const today = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const hhmm = `${pad(today.getHours())}:${pad(today.getMinutes())}`
    const json = JSON.stringify({ epg_data: [{ start: hhmm, end: '23:59', title: '节目', channel: 'CCTV1' }] })
    const list = parseEpg(json)
    expect(list).toHaveLength(1)
    expect(list[0].title).toBe('节目')
  })

  it('XMLTV 文本走修复版解析', () => {
    const xml = `<tv><programme start="20260627000000" stop="20260627000500" channel="CCTV1"><title>节目</title></programme></tv>`
    const list = parseEpg(xml)
    expect(list).toHaveLength(1)
  })
})

// 批次 A1：`.xml.gz` EPG 源（真实 gzip 字节 fixture，node zlib 生成）。
// fetch/uni.request 不会自动解压「作为文件下载的 gz」，旧实现按文本解析 → 整单为空。
describe('EPG gzip 载荷（批次 A1）', () => {
  const GZ_BYTES = new Uint8Array(readFileSync(new URL('./fixtures/epg-sample.xml.gz', import.meta.url)))

  it('fixture 确实是 gzip 魔数', () => {
    expect(GZ_BYTES[0]).toBe(0x1f)
    expect(GZ_BYTES[1]).toBe(0x8b)
  })

  it('Uint8Array 输入自动 gunzip，节目与频道索引都解出', () => {
    const list = parseXmltv(GZ_BYTES)
    expect(list).toHaveLength(3)
    expect(list.map(p => p.channelId)).toEqual(['1', '2', '1'])
    // 数字实体 + CDATA 标题（生成器扩展形态）
    expect(list[0].title).toBe('早安中国 早安')
    expect(list[1].title).toBe('第一时间 & 财经')
    expect(parseEpgChannelNames(GZ_BYTES).cctv2综合).toBe('2')
  })

  it('ArrayBuffer 输入同一路径', () => {
    const ab = GZ_BYTES.buffer.slice(GZ_BYTES.byteOffset, GZ_BYTES.byteOffset + GZ_BYTES.byteLength)
    expect(parseXmltv(ab)).toHaveLength(3)
  })

  it('decodeEpgText：非 gz 字节按 UTF-8 解码；坏 gz 不抛', () => {
    const plain = new TextEncoder().encode('<tv><programme channel="1" start="20260627000000" stop="20260627000500"><title>节目</title></programme></tv>')
    expect(decodeEpgText(plain)).toContain('节目')
    // 魔数对但内容坏：兜底成明文（解析结果为空），绝不抛
    const broken = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xff])
    expect(() => decodeEpgText(broken)).not.toThrow()
    expect(parseXmltv(broken)).toEqual([])
  })

  it('decodeEpgText：GBK 声明字节按声明解码（XML 声明在 ASCII 区可读）', () => {
    // '<?xml version="1.0" encoding="gbk"?><tv>中文</tv>' 的 GBK 字节：
    // ASCII 区逐字节 + 中文两字手放 GBK 双字节（中=D6D0 文=CEC4），避免测试依赖 iconv-lite
    const gbk = new Uint8Array([
      ...new TextEncoder().encode('<?xml version="1.0" encoding="gbk"?><tv>'),
      0xd6, 0xd0, 0xce, 0xc4,
      ...new TextEncoder().encode('</tv>'),
    ])
    expect(decodeEpgText(gbk)).toContain('中文')
    // TextDecoder 不支持的环境（老 webview）按 UTF-8 兜底不抛——node 全 ICU 下走声明路径
    expect(() => decodeEpgText(gbk)).not.toThrow()
  })

  it('decodeEpgText：UTF-8 声明 / 无声明维持 UTF-8 路径（不被声明嗅探误伤）', () => {
    const utf8Declared = new TextEncoder().encode('<?xml version="1.0" encoding="UTF-8"?><tv>节目</tv>')
    expect(decodeEpgText(utf8Declared)).toContain('节目')
  })
})

describe('畸形数字实体（批次 A1，安全解码）', () => {
  it('越界码点 / 代理区丢弃，不抛 RangeError；合法十进制与十六进制正常解码', () => {
    const xml = `<tv><programme start="20260627000000 +0800" stop="20260627000500 +0800" channel="1">`
      + `<title>A&#x110000;B&#55296;C&#x4E2D;D&#25991;E&#abc;F</title></programme></tv>`
    const list = parseXmltv(xml)
    expect(list).toHaveLength(1)
    // 非法实体 = 空串；合法实体 = 对应字符
    expect(list[0].title).toBe('ABC中D文EF')
  })
})
