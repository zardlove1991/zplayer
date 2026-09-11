import { describe, it, expect } from 'vitest'
import { fullCmsCapabilities } from '../adapters/types'
import { BilibiliAdapter } from '../adapters/bilibili'
import { T0XmlAdapter } from '../adapters/t0-xml'
import { T1JsonAdapter } from '../adapters/t1-json'
import { T3AlistAdapter } from '../adapters/t3-alist'
import { T3AppYsV2Adapter } from '../adapters/t3-appys-v2'
import { T4CatvodAdapter } from '../adapters/t4-catvod'
import { T4DrpyJs0Adapter } from '../adapters/t4-drpyjs0'
import { T4DrpysAdapter } from '../adapters/t4-drpys'

const ALL_ADAPTERS: Array<[string, () => unknown]> = [
  ['bilibili', () => new BilibiliAdapter()],
  ['t0-xml', () => new T0XmlAdapter('https://probe.invalid/api.php/provide/vod')],
  ['t1-json', () => new T1JsonAdapter('https://probe.invalid/api.php/provide/vod')],
  ['t3-alist', () => new T3AlistAdapter('https://probe.invalid', { ext: '{}' })], // ext='{}'：server 为空构造期即返回，不触碰 http 路径
  ['t3-appys-v2', () => new T3AppYsV2Adapter('https://probe.invalid', { ext: 'https://probe.invalid' })],
  ['t4-catvod', () => new T4CatvodAdapter('https://probe.invalid')],
  ['t4-drpyjs0', () => new T4DrpyJs0Adapter('https://probe.invalid')],
  ['t4-drpys', () => new T4DrpysAdapter('https://probe.invalid', { ext: '' })],
]

describe('CmsCapabilities（Step 1 纯增量）', () => {
  it('8 个实现类都带五必选全 true 的 capabilities（与当前五方法全实现的事实一致）', () => {
    for (const [name, make] of ALL_ADAPTERS) {
      const adapter = make() as { capabilities: Record<string, boolean> }
      expect(adapter.capabilities, name).toEqual({
        categories: true,
        list: true,
        detail: true,
        playUrl: true,
        search: true,
      })
    }
  })

  it('fullCmsCapabilities 每次返回全新对象（防 adapter 间共享可变引用）', () => {
    const a = fullCmsCapabilities()
    const b = fullCmsCapabilities()
    expect(a).toEqual(b)
    expect(a).not.toBe(b)
  })

  it('构造参数不影响 capabilities（探测流程可安全用假 URL 构造实例读能力）', () => {
    const one = new T1JsonAdapter('https://x.invalid/a', { playUrl: '', categories: [] })
    const two = new T1JsonAdapter('https://y.invalid/b')
    expect(one.capabilities).toEqual(two.capabilities)
  })
})
