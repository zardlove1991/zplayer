import { describe, expect, it, vi, beforeEach } from 'vitest'

vi.mock('electron', () => ({
  app: {
    getPath: () => '/tmp/zplayer-shortcuts-test',
  },
  globalShortcut: {
    register: vi.fn(() => true),
    isRegistered: vi.fn(() => true),
    unregister: vi.fn(),
  },
}))

vi.mock('fs/promises', () => ({
  default: {
    readFile: vi.fn(async () => {
      throw new Error('not found')
    }),
    writeFile: vi.fn(async () => {}),
  },
}))

describe('initGlobalShortcuts', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it('returns the initialization promise for callers to await', async () => {
    const { initGlobalShortcuts } = await import('./shortcuts-service.js')
    const init = initGlobalShortcuts(() => null)

    expect(init).toBeInstanceOf(Promise)
    await expect(init).resolves.toMatchObject({
      enabled: true,
      playPause: 'MediaPlayPause',
    })
  })
})
