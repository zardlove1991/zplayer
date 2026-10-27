import { beforeEach, describe, expect, it } from 'vitest'
import { bindEmbyServerLookup, lookupEmbyServer } from '../server-lookup'

describe('emby server-lookup 缝', () => {
  beforeEach(() => bindEmbyServerLookup(() => undefined))

  it('未绑定/绑定为空时返回 undefined（CLI 形态）', () => {
    bindEmbyServerLookup(() => undefined)
    expect(lookupEmbyServer('nope')).toBeUndefined()
  })

  it('绑定后按 serverId 解析', () => {
    bindEmbyServerLookup(id => (id === 's1' ? ({ id: 's1', accessToken: 't', userId: 'u' } as any) : undefined))
    expect(lookupEmbyServer('s1')?.id).toBe('s1')
    expect(lookupEmbyServer('s2')).toBeUndefined()
  })
})
