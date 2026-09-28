import type { Site } from '@zplayer/shared/video'
import type { ICmsAdapter } from './types'
import { T0XmlAdapter } from './t0-xml'
import { T1JsonAdapter } from './t1-json'
import { T3AlistAdapter } from './t3-alist'
import { T3AppYsV2Adapter } from './t3-appys-v2'
import { T4CatvodAdapter } from './t4-catvod'
import { T4DrpyJs0Adapter } from './t4-drpyjs0'
import { T4DrpysAdapter } from './t4-drpys'
import { BilibiliAdapter } from './bilibili'
import { EmbyAdapter } from './emby'

export function createAdapter(site: Site): ICmsAdapter {
  const ext = typeof site.ext === 'string' ? site.ext : site.ext ? JSON.stringify(site.ext) : ''
  const extConfig = typeof site.ext === 'object' && site.ext !== null ? site.ext : {}
  switch (site.type) {
    case 't0':
      return new T0XmlAdapter(site.url)
    case 't1':
      return new T1JsonAdapter(site.url, { playUrl: extConfig.playUrl || '', categories: extConfig.categories })
    case 't3-alist':
      return new T3AlistAdapter(site.url, { ext })
    case 't3-appys-v2':
      return new T3AppYsV2Adapter(site.url, { ext })
    case 't4-catvod':
      return new T4CatvodAdapter(site.url)
    case 't4-drpyjs0':
      return new T4DrpyJs0Adapter(site.url)
    case 't4-drpys':
      return new T4DrpysAdapter(site.url, { ext })
    case 'bilibili':
      return new BilibiliAdapter({ rid: extConfig.rid })
    case 'emby':
      return new EmbyAdapter(site.url, { ext: site.ext })
    default:
      throw new Error(`Unsupported adapter type: ${site.type}`)
  }
}
