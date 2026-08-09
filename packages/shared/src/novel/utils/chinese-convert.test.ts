import { describe, it, expect } from 'vitest'
import {
  toTraditional,
  toSimplified,
  convertChinese,
  getTraditionalConverter,
  getSimplifiedConverter,
  type ChineseCharSet,
} from './chinese-convert'

describe('chinese-convert（opencc-js 词典）', () => {
  it('简体 → 繁体：单字与常见词', () => {
    expect(toTraditional('头发')).toBe('頭髮')
    expect(toTraditional('干净')).toBe('乾淨')
    expect(toTraditional('关系')).toBe('關係')
    expect(toTraditional('系统')).toBe('系統')
    expect(toTraditional('面条')).toBe('麵條')
    expect(toTraditional('干杯')).toBe('乾杯')
    expect(toTraditional('老板')).toBe('老闆')
    expect(toTraditional('后面')).toBe('後面')
  })

  it('简体 → 繁体：字形繁体，不强行改写台湾词汇', () => {
    expect(toTraditional('软件、鼠标、服务器')).toBe('軟件、鼠標、服務器')
  })

  it('繁体 → 简体：单字与常见词', () => {
    expect(toSimplified('頭髮')).toBe('头发')
    expect(toSimplified('乾淨')).toBe('干净')
    expect(toSimplified('關係')).toBe('关系')
    expect(toSimplified('麵條')).toBe('面条')
    expect(toSimplified('乾杯')).toBe('干杯')
    expect(toSimplified('老闆')).toBe('老板')
    expect(toSimplified('後面')).toBe('后面')
  })

  it('繁体 → 简体：带两岸词汇对照', () => {
    expect(toSimplified('軟體、滑鼠、伺服器、資訊')).toBe('软件、鼠标、服务器、信息')
  })

  it('整句转换正确', () => {
    const s = '那一天，人类终于回想起了曾经一度被他们所支配的恐怖。'
    expect(toTraditional(s)).toBe('那一天，人類終於回想起了曾經一度被他們所支配的恐怖。')
    expect(toSimplified(toTraditional(s))).toBe(s)
  })

  it('convertChinese 按字符集分发', () => {
    expect(convertChinese('头发', 'trad' satisfies ChineseCharSet)).toBe('頭髮')
    expect(convertChinese('頭髮', 'simp' satisfies ChineseCharSet)).toBe('头发')
  })

  it('空字符串原样返回', () => {
    expect(toTraditional('')).toBe('')
    expect(toSimplified('')).toBe('')
    expect(convertChinese('', 'trad')).toBe('')
  })

  it('转换函数懒构建且单例缓存', () => {
    const a = getTraditionalConverter()
    const b = getTraditionalConverter()
    expect(a).toBe(b)
    const c = getSimplifiedConverter()
    const d = getSimplifiedConverter()
    expect(c).toBe(d)
    expect(a).not.toBe(c)
  })
})