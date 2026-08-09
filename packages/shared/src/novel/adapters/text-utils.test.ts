import { describe, it, expect } from 'vitest'
import {
  base64DecodeUtf8,
  decodeQsbsBase64,
  applyFilterTxt,
  normalizeParagraphHtml,
  stripScriptStyle,
} from './text-utils'

describe('base64DecodeUtf8', () => {
  it('解码中文 base64', () => {
    expect(base64DecodeUtf8('5L2g5aW9')).toBe('你好')
  })

  it('忽略非法字符与 padding', () => {
    expect(base64DecodeUtf8('5L2g5aW9\n==')).toBe('你好')
  })
})

describe('decodeQsbsBase64', () => {
  const b64 = '5L2g5aW9' // 你好

  it('替换 document.writeln(qsbs.bb(...)) 脚本块为解码文本', () => {
    const html = `<p>开头</p><script>document.writeln(qsbs.bb('${b64}'));</script><p>结尾</p>`
    const out = decodeQsbsBase64(html)
    expect(out).toContain('你好')
    expect(out).not.toContain('document.writeln')
    expect(out).not.toContain('qsbs')
  })

  it('剥离其余 script 块（qsbs 定义等 JS 不混入正文）', () => {
    const html = `<script>var qsbs={bb:function(){}}</script><script>document.writeln(qsbs.bb('${b64}'));</script>`
    const out = decodeQsbsBase64(html)
    expect(out).toBe('你好')
    expect(out).not.toContain('var qsbs')
  })

  it('兜底处理裸 writeln 调用（未包 script）', () => {
    const html = `正文document.writeln(qsbs.bb('${b64}'))尾巴`
    const out = decodeQsbsBase64(html)
    expect(out).toContain('你好')
    expect(out).not.toContain('writeln')
  })

  it('无 qsbs 时原样返回', () => {
    const html = '<p>普通正文</p>'
    expect(decodeQsbsBase64(html)).toBe(html)
  })
})

describe('applyFilterTxt', () => {
  it('按正则删除广告尾巴（作用于含标签的原始 HTML）', () => {
    const html = '第一章内容<广告>请收藏本站(本章完)</广告>'
    expect(applyFilterTxt(html, '\\(本章完\\)')).toBe('第一章内容<广告>请收藏本站</广告>')
  })

  it('非法正则不抛错，原样返回', () => {
    const html = '<p>正文</p>'
    expect(applyFilterTxt(html, '(')).toBe(html)
  })

  it('空 filterTxt 原样返回', () => {
    expect(applyFilterTxt('<p>正文</p>', '')).toBe('<p>正文</p>')
  })
})

describe('stripScriptStyle', () => {
  it('剥掉 script/style 块及其内容', () => {
    const html = '<p>正文</p><script>var a=1;document.write("广告")</script><style>.x{}</style><p>结尾</p>'
    expect(stripScriptStyle(html)).toBe('<p>正文</p><p>结尾</p>')
  })

  it('大小写不敏感 + 无 script 原样返回', () => {
    expect(stripScriptStyle('<SCRIPT>js</SCRIPT><P>文</P>')).toBe('<P>文</P>')
    expect(stripScriptStyle('<p>普通</p>')).toBe('<p>普通</p>')
  })
})
describe('normalizeParagraphHtml', () => {
  it('paragraphTag 正则优先（<br>+）', () => {
    const html = '段落一<br><br>段落二'
    // <br>+ 逐个匹配 br：连续 br 产生空行，适配器后续 filter(Boolean) 会折叠
    expect(normalizeParagraphHtml(html, { paragraphTag: '<br>+' })).toBe('段落一\n\n段落二')
  })

  it('paragraphTagClosed 把非 <p> 闭合标签当段落分隔', () => {
    const html = '<p>第一段</p><span>第二段</span>'
    // 注意：只把闭合标签归一为换行，开始标签由适配器后续 stripTags 处理
    expect(normalizeParagraphHtml(html, { paragraphTagClosed: true })).toBe(
      '<p>第一段\n<span>第二段\n',
    )
  })

  it('lineBreak: br 兼容旧 schema', () => {
    expect(normalizeParagraphHtml('a<br/>b<br>c', { lineBreak: 'br' })).toBe('a\nb\nc')
  })
})