import { describe, it, expect } from 'vitest'
import { parseBilibiliDanmakuXml } from './bilibili-xml'

/**
 * B 站弹幕 XML 解析测试
 *
 * `<d p="time,type,size,color,unixtime,pool,user,id">text</d>`
 * 字段索引:
 * - 0: time     出现时间(秒)
 * - 1: type     1=滚动 4=底部 5=顶部
 * - 3: color    颜色(十进制整数,如 16777215)
 * - 7: user     发送者
 */
describe('parseBilibiliDanmakuXml', () => {
  it('解析标准 B 站弹幕', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<i>
  <d p="1.5,1,25,16777215,1234567890,0,abc123,1">好看!</d>
  <d p="2.3,4,25,16711680,1234567891,0,def456,2">神作</d>
  <d p="3.1,5,25,65280,1234567892,0,ghi789,3">666</d>
</i>`
    const items = parseBilibiliDanmakuXml(xml)
    expect(items).toHaveLength(3)
    expect(items[0]).toEqual({
      time: 1.5,
      type: 1,
      color: 16777215,
      author: 'abc123',
      text: '好看!',
    })
    expect(items[1]!.text).toBe('神作')
    expect(items[2]!.type).toBe(5) // 顶部
  })

  it('单元素 <i><d>...</d></i>(无多个 <d>)也能解析', () => {
    const xml = `<i><d p="1.0,1,25,16777215,0,0,u1,1">单条</d></i>`
    expect(parseBilibiliDanmakuXml(xml)).toEqual([
      { time: 1.0, type: 1, color: 16777215, author: 'u1', text: '单条' },
    ])
  })

  it('跳过 <d p="..."> 字段缺失的项', () => {
    const xml = `<i>
      <d p="1.0,1,25,16777215,0,0,u1,1">完整</d>
      <d>无 p 字段</d>
      <d p="2.0">p 字段太短</d>
      <d p="3.0,1,25,16777215,0,0,u2,3">完整2</d>
    </i>`
    const items = parseBilibiliDanmakuXml(xml)
    expect(items).toHaveLength(2)
    expect(items.map(i => i.text)).toEqual(['完整', '完整2'])
  })

  it('解析失败返回空数组(不抛)', () => {
    expect(parseBilibiliDanmakuXml('not xml at all')).toEqual([])
    expect(parseBilibiliDanmakuXml('<i></i>')).toEqual([])
    expect(parseBilibiliDanmakuXml('')).toEqual([])
    // @ts-expect-error 测试 runtime 防御
    expect(parseBilibiliDanmakuXml(null)).toEqual([])
  })

  it('时间字段非数字 → 用 0 fallback', () => {
    const xml = `<i><d p="abc,1,25,16777215,0,0,u1,1">坏数据</d></i>`
    const items = parseBilibiliDanmakuXml(xml)
    expect(items[0]?.time).toBe(0)
  })

  it('限制 5000 条上限(防止超大 XML 拖慢渲染)', () => {
    const lines: string[] = ['<i>']
    for (let i = 0; i < 6000; i++) {
      lines.push(`<d p="${i},1,25,16777215,0,0,u,${i}">msg${i}</d>`)
    }
    lines.push('</i>')
    const xml = lines.join('\n')
    expect(parseBilibiliDanmakuXml(xml)).toHaveLength(5000)
  })

  it('真实 ffzy 风格 XML(混合用户/系统弹幕)', () => {
    // 模拟真实数据:不同 type(滚动 / 底部 / 顶部),不同 user,不同 text
    const xml = `<i>
      <d p="0.5,1,25,16777215,1700000000,0,user001,1">前排</d>
      <d p="1.2,1,25,16777215,1700000001,0,user002,2">沙发</d>
      <d p="2.0,4,25,16711680,1700000002,0,user003,3">神作打卡</d>
      <d p="3.5,5,25,65280,1700000003,0,user004,4">催更催更</d>
      <d p="10.0,1,25,16777215,1700000010,0,user005,10">看完再来</d>
    </i>`
    const items = parseBilibiliDanmakuXml(xml)
    expect(items).toHaveLength(5)
    // 颜色解码正确(都是十进制整数)
    expect(items[2]!.color).toBe(16711680) // 红色
    expect(items[3]!.color).toBe(65280) // 绿色
    // 类型区分正确
    const types = items.map(i => i.type)
    expect(types).toEqual([1, 1, 4, 5, 1]) // 滚动×3, 底部×1, 顶部×1
  })
})