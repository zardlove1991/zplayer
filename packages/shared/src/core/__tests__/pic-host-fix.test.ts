import { describe, it, expect } from 'vitest'
import { fixVodPicHost, FEIFEI_PIC_HOST } from '../pic-host-fix'

describe('fixVodPicHost', () => {
  it('死图床域改写为当前域，路径原样保留（2026-09 实测案例：img.feifeiimg.vip 已死，fffgood 同路径 200）', () => {
    expect(fixVodPicHost('https://img.feifeiimg.vip/upload/vod/20260722-1/406e4dd7405bbbf7c55ccd717882a2b1.jpg'))
      .toBe(`https://${FEIFEI_PIC_HOST}/upload/vod/20260722-1/406e4dd7405bbbf7c55ccd717882a2b1.jpg`)
  })

  it('更早的轮换旧域（ffzyimg 家族）同样改写', () => {
    expect(fixVodPicHost('https://img.ffzyimg.com/upload/vod/20230123-1/abc.jpg'))
      .toBe(`https://${FEIFEI_PIC_HOST}/upload/vod/20230123-1/abc.jpg`)
  })

  it('当前域 URL 原样返回（不重写自身）', () => {
    const url = `https://${FEIFEI_PIC_HOST}/upload/vod/20230123-1/abc.jpg`
    expect(fixVodPicHost(url)).toBe(url)
  })

  it('query/hash 原样保留', () => {
    expect(fixVodPicHost('https://img.feifeiimg.vip/p.jpg?sign=x&t=1#frag'))
      .toBe(`https://${FEIFEI_PIC_HOST}/p.jpg?sign=x&t=1#frag`)
  })

  it('非非凡系域原样返回（豆瓣/酷狗等不受影响）', () => {
    const a = 'https://img1.doubanio.com/view/photo/s.jpg'
    const b = 'http://imge.kugou.com/stdmusic/150/20200612/abc.jpg'
    expect(fixVodPicHost(a)).toBe(a)
    expect(fixVodPicHost(b)).toBe(b)
  })

  it('相对路径 / 空串 / 非 http 协议原样返回', () => {
    expect(fixVodPicHost('/upload/vod/a.jpg')).toBe('/upload/vod/a.jpg')
    expect(fixVodPicHost('')).toBe('')
    expect(fixVodPicHost('ftp://img.feifeiimg.vip/a.jpg')).toBe('ftp://img.feifeiimg.vip/a.jpg')
  })

  it('域名标签包含品牌字样也命中（防轮换出的变体域漏网）', () => {
    expect(fixVodPicHost('https://img.feifeiimg2.vip/a.jpg'))
      .toBe(`https://${FEIFEI_PIC_HOST}/a.jpg`)
  })
})
