import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useDavImageThumbs } from './useDavImageThumbs'

const bytes = new Uint8Array([1, 2, 3])
const makeDeps = (overrides: any = {}) => ({
  proxyUrl: (p: string) => `http://proxy${p}`,
  network: vi.fn(async () => ({ statusCode: 200, data: bytes })),
  resize: vi.fn(async () => new Blob([bytes], { type: 'image/jpeg' })),
  ...overrides,
})

beforeEach(() => {
  vi.stubGlobal('URL', Object.assign(URL, {
    createObjectURL: vi.fn(() => `blob:thumb-${Math.random()}`),
    revokeObjectURL: vi.fn(),
  }))
})

describe('useDavImageThumbs', () => {
  it('拉字节 → 降采样 → 缓存 objectURL', async () => {
    const deps = makeDeps()
    const thumbs = useDavImageThumbs(deps)
    thumbs.request('/a.jpg', 1024)
    expect(thumbs.thumbs.get('/a.jpg')?.state).toBe('pending')
    await vi.waitFor(() => expect(thumbs.thumbs.get('/a.jpg')?.state).toBe('ready'))

    expect(deps.network).toHaveBeenCalledWith(expect.objectContaining({ url: 'http://proxy/a.jpg', responseType: 'arraybuffer' }))
    expect(deps.resize).toHaveBeenCalledWith(expect.any(Blob), 320)
    expect(thumbs.thumbs.get('/a.jpg')?.url).toMatch(/^blob:thumb-/)
  })

  it('并发不超过上限：4 个在飞，第 5 个排队', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((r) => { release = r })
    const network = vi.fn(async () => { await gate; return { statusCode: 200, data: bytes } })
    const thumbs = useDavImageThumbs(makeDeps({ network }))
    for (let i = 0; i < 5; i++) thumbs.request(`/${i}.jpg`, 10)
    expect(network).toHaveBeenCalledTimes(4)
    release!()
    await vi.waitFor(() => expect(network).toHaveBeenCalledTimes(5))
  })

  it('切目录回来命中缓存，不再拉字节', async () => {
    const deps = makeDeps()
    const thumbs = useDavImageThumbs(deps)
    thumbs.request('/a.jpg', 1024)
    await vi.waitFor(() => expect(thumbs.thumbs.get('/a.jpg')?.state).toBe('ready'))
    const first = thumbs.thumbs.get('/a.jpg')?.url

    thumbs.reset()
    thumbs.request('/a.jpg', 1024)
    expect(thumbs.thumbs.get('/a.jpg')).toEqual({ state: 'ready', url: first })
    expect(deps.network).toHaveBeenCalledTimes(1)
  })

  it('文件体积变化（size 变）→ 缓存失效重拉', async () => {
    const deps = makeDeps()
    const thumbs = useDavImageThumbs(deps)
    thumbs.request('/a.jpg', 1024)
    await vi.waitFor(() => expect(thumbs.thumbs.get('/a.jpg')?.state).toBe('ready'))
    thumbs.reset()
    thumbs.request('/a.jpg', 2048)
    await vi.waitFor(() => expect(deps.network).toHaveBeenCalledTimes(2))
  })

  it('超大图不走管线（判失败，调用方回退原图）', async () => {
    const deps = makeDeps({ maxBytes: 1024 })
    const thumbs = useDavImageThumbs(deps)
    thumbs.request('/big.jpg', 4096)
    expect(thumbs.thumbs.get('/big.jpg')?.state).toBe('failed')
    expect(deps.network).not.toHaveBeenCalled()
  })

  it('网络失败 / 降采样失败 → failed', async () => {
    const netFail = useDavImageThumbs(makeDeps({ network: vi.fn(async () => ({ statusCode: 404, data: null })) }))
    netFail.request('/a.jpg', 10)
    await vi.waitFor(() => expect(netFail.thumbs.get('/a.jpg')?.state).toBe('failed'))

    const resizeFail = useDavImageThumbs(makeDeps({ resize: vi.fn(async () => null) }))
    resizeFail.request('/b.jpg', 10)
    await vi.waitFor(() => expect(resizeFail.thumbs.get('/b.jpg')?.state).toBe('failed'))
  })

  it('reset 丢弃迟到结果', async () => {
    let resolveNet: ((v: any) => void) | undefined
    const network = vi.fn(() => new Promise<any>((r) => { resolveNet = r }))
    const thumbs = useDavImageThumbs(makeDeps({ network }))
    thumbs.request('/a.jpg', 10)
    await vi.waitFor(() => expect(network).toHaveBeenCalled())
    thumbs.reset()
    resolveNet!({ statusCode: 200, data: bytes })
    await new Promise(r => setTimeout(r, 0))
    expect(thumbs.thumbs.has('/a.jpg')).toBe(false)
  })

  it('clearCache 回收 objectURL', async () => {
    const thumbs = useDavImageThumbs(makeDeps())
    thumbs.request('/a.jpg', 10)
    await vi.waitFor(() => expect(thumbs.thumbs.get('/a.jpg')?.state).toBe('ready'))
    thumbs.clearCache()
    expect(URL.revokeObjectURL).toHaveBeenCalled()
  })
})
