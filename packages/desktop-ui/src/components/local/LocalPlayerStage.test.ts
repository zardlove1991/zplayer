// @vitest-environment happy-dom
// LocalPlayerStage：只验证与 createDPlayerLoader 的接线（URL/类型/续播/错误转发/销毁），
// DPlayer + hls.js 全部打桩，不真的解码。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const { createDPlayerLoader, instances } = vi.hoisted(() => {
  const instances: any[] = []
  return {
    instances,
    createDPlayerLoader: vi.fn(async (opts: any) => {
      const video = document.createElement('video')
      const inst = {
        opts,
        video,
        player: { play: vi.fn(), destroy: vi.fn() },
        destroy: vi.fn(),
      }
      instances.push(inst)
      return inst
    }),
  }
})

vi.mock('@zplayer/app-core/utils/createDPlayerLoader', () => ({ createDPlayerLoader }))

const { default: LocalPlayerStage } = await import('./LocalPlayerStage.vue')

function mountStage(props: Record<string, unknown> = {}) {
  return mount(LocalPlayerStage, {
    props: { url: 'http://127.0.0.1:1234/dav?token=t&path=%2Fa.mkv', kind: 'direct', seek: 0, ...props },
  })
}

describe('LocalPlayerStage', () => {
  beforeEach(() => {
    instances.length = 0
    createDPlayerLoader.mockClear()
  })

  it('按父组件给的 url / kind / seek 创建 DPlayer，并立即起播', async () => {
    const wrapper = mountStage({ seek: 42 })
    await flushPromises()

    expect(createDPlayerLoader).toHaveBeenCalledTimes(1)
    const opts = createDPlayerLoader.mock.calls[0]![0] as any
    expect(opts.url).toBe('http://127.0.0.1:1234/dav?token=t&path=%2Fa.mkv')
    expect(opts.kind).toBe('direct')
    expect(opts.seek).toBe(42)
    expect(opts.proxyUrl(opts.url)).toBe(opts.url) // desktop 直连，不再套代理
    expect(opts.container).toBe(wrapper.element)
    expect(instances[0].player.play).toHaveBeenCalledTimes(1)
  })

  it('metadata 时把 video 元素回传父级，并 seek 到续播点', async () => {
    const wrapper = mountStage({ seek: 90 })
    await flushPromises()

    const inst = instances[0]
    inst.opts.onMetadata({ video: inst.video })

    expect(inst.video.currentTime).toBe(90)
    expect(wrapper.emitted('metadata')?.[0]?.[0]).toBe(inst.video)
  })

  it('timeupdate / ended 转发给父级', async () => {
    const wrapper = mountStage()
    await flushPromises()

    const inst = instances[0]
    inst.opts.onTimeUpdate({ video: inst.video })
    inst.opts.onEnded?.()

    expect(wrapper.emitted('timeupdate')?.[0]?.[0]).toBe(inst.video)
    expect(wrapper.emitted('ended')).toHaveLength(1)
  })

  it('HLS 网络错误带 HTTP 状态码上报（403 → 父级提示地址过期）', async () => {
    const wrapper = mountStage({ kind: 'hls', url: 'http://x/stream' })
    await flushPromises()

    instances[0].opts.onHlsError({ type: 'networkError', details: 'manifestLoadError', httpStatus: 403, message: '' }, {
      startLoad: vi.fn(),
      recoverMedia: vi.fn(),
    })

    expect(wrapper.emitted('error')?.[0]?.[0]).toEqual({ httpStatus: 403 })
  })

  it('媒体错误最多恢复 2 次，第 3 次上报解码失败', async () => {
    const wrapper = mountStage({ kind: 'hls' })
    await flushPromises()

    const recoverMedia = vi.fn()
    const actions = { startLoad: vi.fn(), recoverMedia }
    const opts = instances[0].opts

    opts.onHlsError({ type: 'mediaError', details: 'bufferAppendError' }, actions)
    opts.onHlsError({ type: 'mediaError', details: 'bufferAppendError' }, actions)
    expect(recoverMedia).toHaveBeenCalledTimes(2)
    expect(wrapper.emitted('error')).toBeUndefined()

    opts.onHlsError({ type: 'mediaError', details: 'bufferAppendError' }, actions)
    expect(wrapper.emitted('error')?.[0]?.[0]).toEqual({ decode: true })
  })

  it('换片销毁旧实例并重建；卸载时也销毁', async () => {
    const wrapper = mountStage()
    await flushPromises()
    const first = instances[0]

    await wrapper.setProps({ url: 'http://127.0.0.1:1234/dav?path=%2Fb.mp4' })
    await flushPromises()

    expect(first.destroy).toHaveBeenCalledTimes(1)
    expect(createDPlayerLoader).toHaveBeenCalledTimes(2)
    expect(instances[1].opts.url).toContain('%2Fb.mp4')

    wrapper.unmount()
    expect(instances[1].destroy).toHaveBeenCalledTimes(1)
  })
})