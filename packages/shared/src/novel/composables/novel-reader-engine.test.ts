import { describe, it, expect } from 'vitest'
import { paginate } from './novel-reader-engine'

describe('paginate smoke', () => {
  it('标题 + 短内容生成单页，首行是标题', () => {
    const pages = paginate('第一章 风起\n　　大漠黄沙，一骑绝尘。', {
      width: 360,
      height: 640,
      fontSize: 16,
      title: '第一章 风起',
      titleSize: 18,
    })
    expect(pages.length).toBeGreaterThanOrEqual(1)
    expect(pages[0][0]?.isTitle).toBe(true)
  })

  it('空内容返回空页', () => {
    expect(paginate('', { width: 360, height: 640, fontSize: 16, title: '', titleSize: 16 })).toEqual([])
  })
})