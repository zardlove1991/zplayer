import { expect, it } from 'vitest'
import { runDesktopBootstrap } from './runDesktopBootstrap'

it('平台注入早于应用 mount（顺序红线：platform → http → storage）', () => {
  const events: string[] = []
  runDesktopBootstrap({
    setPlatform: () => events.push('platform'),
    setHttp: () => events.push('http'),
    setStorage: () => events.push('storage'),
  })
  expect(events).toEqual(['platform', 'http', 'storage'])
})
