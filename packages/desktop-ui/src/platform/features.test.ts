// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { getAppPlatformFeatures, setAppPlatform } from '@zplayer/app-core/platform/context'

afterEach(() => setAppPlatform({ features: undefined }))

describe('getAppPlatformFeatures', () => {
  it('缺省全部为 true', () => {
    expect(getAppPlatformFeatures()).toEqual({
      cache: true, torrent: true, cast: true, identify: true,
      localTvbox: true, aggregatePlugin: true, discover: true,
    })
  })

  it('显式 false 覆盖，未指定项保持 true', () => {
    setAppPlatform({ features: { cache: false, discover: false } })
    expect(getAppPlatformFeatures()).toMatchObject({ cache: false, discover: false, torrent: true })
  })
})