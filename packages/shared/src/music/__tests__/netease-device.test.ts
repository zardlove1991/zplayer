import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useNeteaseDeviceStore } from '../stores/netease-device'

beforeEach(() => setActivePinia(createPinia()))

describe('useNeteaseDeviceStore', () => {
  it('首次 ensure 生成 52 位大写 hex', () => {
    const s = useNeteaseDeviceStore()
    const id = s.ensure()
    expect(id).toMatch(/^[0-9A-F]{52}$/)
    expect(s.deviceId).toBe(id)
  })

  it('会话内二次 ensure 返回相同值（稳定）', () => {
    const s = useNeteaseDeviceStore()
    expect(s.ensure()).toBe(s.ensure())
  })

  it('已有值时 ensure 沿用不重生成（模拟 persist 恢复后的行为）', () => {
    // 覆盖边界：本测试用裸 createPinia()（无 persist 插件），hydrate 不会发生——
    // 这里只验证「非空 deviceId 不被 ensure 覆盖」。跨会话稳定（persist 落盘/恢复）
    // 由两端 persist 插件集成保证，不在 shared 单测范围；若 persist 配置被误删，
    // deviceId 退化为每会话重生成（落风控池），需依赖真机冒烟发现。
    const s = useNeteaseDeviceStore()
    const fixed = `A${'0'.repeat(51)}`
    s.deviceId = fixed
    expect(s.ensure()).toBe(fixed)
  })
})
