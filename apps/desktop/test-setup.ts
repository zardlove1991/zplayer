// vitest setup：pinia persist 在 store 创建时引用全局 localStorage，
// Node 测试环境没有，这里在测试运行前垫一个内存实现。
const mem = new Map<string, string>()
;(globalThis as any).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => mem.set(k, String(v)),
  removeItem: (k: string) => mem.delete(k),
  clear: () => mem.clear(),
  key: (i: number) => [...mem.keys()][i] ?? null,
  get length() { return mem.size },
}

// Node 没有 navigator / MediaMetadata —— useAudioPlayer 的 Media Session 调用要 stub。
if (typeof (globalThis as any).navigator === 'undefined') {
  class FakeMediaMetadata {
    title = ''
    artist = ''
    album = ''
    artwork: any[] = []
    constructor(init: any = {}) { Object.assign(this, init) }
  }
  ;(globalThis as any).MediaMetadata = FakeMediaMetadata
  ;(globalThis as any).navigator = {
    mediaSession: {
      metadata: null,
      playbackState: 'none',
      setActionHandler: () => {},
      setPositionState: () => {},
    },
  }
}
