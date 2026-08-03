import { describe, it, expect } from 'vitest'
import { isMetered, isNonMetered } from '../network'

describe('cache-video/network', () => {
  describe('isNonMetered', () => {
    it('wifi 和 ethernet 算非计费', () => {
      expect(isNonMetered('wifi')).toBe(true)
      expect(isNonMetered('ethernet')).toBe(true)
    })

    it('移动网络 / unknown / none 不算非计费', () => {
      for (const t of ['2g', '3g', '4g', '5g', 'unknown', 'none']) {
        expect(isNonMetered(t)).toBe(false)
      }
    })
  })

  describe('isMetered', () => {
    it('移动网络 + unknown 算计费（保守）', () => {
      for (const t of ['2g', '3g', '4g', '5g', 'unknown']) {
        expect(isMetered(t)).toBe(true)
      }
    })

    it('wifi / ethernet / none 不算计费', () => {
      // none 不算计费：无网络时下载本就失败，不必 pause 制造混乱
      expect(isMetered('wifi')).toBe(false)
      expect(isMetered('ethernet')).toBe(false)
      expect(isMetered('none')).toBe(false)
    })

    it('isMetered 与 isNonMetered 互斥（除 none）', () => {
      for (const t of ['wifi', 'ethernet', '2g', '3g', '4g', '5g', 'unknown']) {
        expect(isMetered(t)).toBe(!isNonMetered(t))
      }
    })
  })
})
