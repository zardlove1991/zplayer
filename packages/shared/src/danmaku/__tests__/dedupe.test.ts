import { describe, expect, it } from 'vitest'
import { mergeDuplicateDanmakus, normalizeDanmakuText } from '../dedupe'
import type { DanmakuItem } from '../types'

function item(text: string, time: number): DanmakuItem {
  return { time, text }
}

describe('normalizeDanmakuText（形态变体折叠）', () => {
  it('全角→半角 + 大小写折叠：同一句的全半角/大小写变体归一相等', () => {
    expect(normalizeDanmakuText('ＡＢＣ！')).toBe(normalizeDanmakuText('abc!'))
    expect(normalizeDanmakuText('abc!')).toBe('abc')
    expect(normalizeDanmakuText('全角　空　格')).toBe(normalizeDanmakuText('全角空格'))
  })

  it('叠字折叠：3+ 连续同字符压到 3', () => {
    expect(normalizeDanmakuText('哈哈哈哈哈哈')).toBe(normalizeDanmakuText('哈哈哈'))
    expect(normalizeDanmakuText('哈啊')).not.toBe(normalizeDanmakuText('哈哈哈'))
    // 恰好 3 个不折叠为 2
    expect(normalizeDanmakuText('vvv')).toBe('vvv')
  })

  it('空白与标点剔除；CJK/假名保留', () => {
    expect(normalizeDanmakuText('名侦探,柯南!')).toBe(normalizeDanmakuText('名侦探柯南'))
    expect(normalizeDanmakuText('すごい！')).toBe(normalizeDanmakuText('すごい'))
    // 不同文本不得误归一
    expect(normalizeDanmakuText('前排')).not.toBe(normalizeDanmakuText('后排'))
  })
})

describe('mergeDuplicateDanmakus', () => {
  it('少于 2 条原样返回（同引用）', () => {
    const items = [item('独一条', 1)]
    expect(mergeDuplicateDanmakus(items, { windowSeconds: 10 })).toBe(items)
    expect(mergeDuplicateDanmakus([], { windowSeconds: 10 })).toEqual([])
  })

  it('时间窗内同文本合并为「第一条 x N」，type=1 置顶，保留首条时间', () => {
    const out = mergeDuplicateDanmakus(
      [item('名场面', 10.2), item('名 场 面！！', 12), item('名场面', 13.5), item('别的', 11)],
      { windowSeconds: 10 },
    )
    expect(out).toHaveLength(2)
    const merged = out.find(i => i.text.includes('x'))
    expect(merged).toMatchObject({ text: '名场面 x3', time: 10.2, type: 1, color: 0xffffff })
    expect(out.find(i => i.text === '别的')).toBeTruthy()
  })

  it('相邻间隔判定（Kazumi 语义）：超出窗口的再刷各成各簇', () => {
    const out = mergeDuplicateDanmakus(
      [item('哈哈哈', 0), item('哈哈哈哈', 5), item('哈哈哈哈哈', 100), item('哈哈哈!', 105)],
      { windowSeconds: 10 },
    )
    // 0/5 一簇，100/105 一簇
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({ text: '哈哈哈 x2', time: 0 })
    expect(out[1]).toMatchObject({ text: '哈哈哈哈哈 x2', time: 100 })
  })

  it('窗口 0 = 同文本全局合并', () => {
    const out = mergeDuplicateDanmakus(
      [item('same', 1), item('same', 999)],
      { windowSeconds: 0 },
    )
    expect(out).toHaveLength(1)
    expect(out[0].text).toBe('same x2')
  })

  it('纯标点/表情弹幕原样透传、互不合并（与 Kazumi 的刻意分歧）', () => {
    const out = mergeDuplicateDanmakus(
      [item('。。。', 1), item('！！！', 2), item('。。。', 3)],
      { windowSeconds: 10 },
    )
    expect(out.map(i => i.text)).toEqual(['。。。', '！！！', '。。。'])
  })

  it('输出按时间稳定排序；输入数组不被改动', () => {
    const input = [item('b', 30), item('a', 5), item('b', 31), item('a', 6)]
    const snapshot = input.map(i => i.text)
    const out = mergeDuplicateDanmakus(input, { windowSeconds: 10 })
    expect(out.map(i => i.time)).toEqual([5, 30])
    expect(input.map(i => i.text)).toEqual(snapshot)
  })

  it('单条命中的组原样保留（条目引用复用，字段不丢）', () => {
    const solo = item('独此一条', 42)
    solo.type = 2
    solo.color = 0xff0000
    const out = mergeDuplicateDanmakus([solo, item('别句', 1)], { windowSeconds: 10 })
    expect(out).toContain(solo)
  })
})

describe('治理管道顺序（屏蔽 → 合并，被屏蔽内容不计入合并计数）', () => {
  it('屏蔽词命中后，刷屏条目不再膨胀合并计数', async () => {
    const { applyDanmakuShield } = await import('../shield')
    const items = [
      item('广告党刷屏', 1), item('广告党刷屏', 2), item('正常弹幕', 3),
    ]
    const shielded = applyDanmakuShield(items, [
      { id: 'r1', pattern: '广告', kind: 'text', enabled: true },
    ])
    expect(shielded).toHaveLength(1)
    // 合并层看到的只剩 1 条「正常弹幕」——不会出现「广告党刷屏 x2」
    const merged = mergeDuplicateDanmakus(shielded, { windowSeconds: 10 })
    expect(merged.map(i => i.text)).toEqual(['正常弹幕'])
  })
})
