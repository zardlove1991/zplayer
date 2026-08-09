import { describe, expect, it } from 'vitest'
import { splitParagraphs } from './text'

describe('splitParagraphs', () => {
  it('按空行切分并去首尾空白', () => {
    const text = '第一段\n\n  第二段  \n第三段\n\n'
    expect(splitParagraphs(text)).toEqual(['第一段', '第二段', '第三段'])
  })

  it('过滤空行与全空白', () => {
    expect(splitParagraphs('\n\n')).toEqual([])
    expect(splitParagraphs('只有一段')).toEqual(['只有一段'])
    expect(splitParagraphs('\n   \n')).toEqual([])
  })

  it('兼容 CRLF', () => {
    expect(splitParagraphs('甲\r\n\r\n乙')).toEqual(['甲', '乙'])
  })
})
