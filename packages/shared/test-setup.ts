// vitest setup：pinia persist（useMusicPluginStore）在模块加载期引用全局 localStorage，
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
