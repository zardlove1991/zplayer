// upgradeDoubanPosterUrl 单测（S10 收编自 HomeHeroCarousel 内联实现）。
import { describe, expect, it } from 'vitest'
import { upgradeDoubanPosterUrl } from '../poster-upgrade'

describe('upgradeDoubanPosterUrl', () => {
  const SMALL = 'https://img1.doubanio.com/view/photo/s_ratio_poster/public/p123.jpg'
  const LARGE = SMALL.replace('/s_ratio_poster/', '/l_ratio_poster/')

  it('s_ratio replaced with l_ratio', () => {
    expect(upgradeDoubanPosterUrl(SMALL)).toBe(LARGE)
  })

  it('non-s_ratio URL returned verbatim', () => {
    expect(upgradeDoubanPosterUrl('https://img1.doubanio.com/view/photo/m_ratio_poster/public/p123.jpg')).toBe(
      'https://img1.doubanio.com/view/photo/m_ratio_poster/public/p123.jpg',
    )
  })

  it('already-large URL returned verbatim', () => {
    expect(upgradeDoubanPosterUrl(LARGE)).toBe(LARGE)
  })

  it('empty URL returned verbatim', () => {
    expect(upgradeDoubanPosterUrl('')).toBe('')
  })
})
