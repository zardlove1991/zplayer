// @vitest-environment happy-dom
// 抽帧取时间点 + seeked 后立即绘制（隐藏且暂停的 <video> 永远不会触发 rVFC）。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clampSeekTime, extractVideoFrame } from './dav-frame'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('clampSeekTime', () => {
  it('取 15% 时长，夹在 3–30 秒', () => {
    expect(clampSeekTime(10)).toBe(3)
    expect(clampSeekTime(100)).toBe(15)
    expect(clampSeekTime(1000)).toBe(30)
    expect(clampSeekTime(0)).toBe(3)
    expect(clampSeekTime(Number.NaN)).toBe(3)
  })
})

describe('extractVideoFrame', () => {
  it('seeked 之后立即截图，不等 requestVideoFrameCallback', async () => {
    // 真实 Chromium 实测：卡片里的 <video> 是隐藏 + 暂停的，rDVFC 永远不回调
    // （72028f 前传 null 到超时）。这里让 rVFC 存在但永不回调，模拟该行为。
    const realCreate = document.createElement.bind(document)
    let fakeVideo: HTMLVideoElement | null = null
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      if (tag !== 'video') return realCreate(tag)
      const el = realCreate('video')
      let current = 0
      Object.defineProperty(el, 'duration', { get: () => 100 })
      Object.defineProperty(el, 'videoWidth', { get: () => 1920 })
      Object.defineProperty(el, 'videoHeight', { get: () => 1080 })
      Object.defineProperty(el, 'readyState', { get: () => 4 })
      Object.defineProperty(el, 'currentTime', {
        get: () => current,
        set: (v: number) => {
          current = v
          queueMicrotask(() => el.dispatchEvent(new Event('seeked')))
        },
      })
      Object.defineProperty(el, 'src', {
        get: () => '',
        set: () => {
          queueMicrotask(() => el.dispatchEvent(new Event('loadedmetadata')))
        },
      })
      ;(el as any).requestVideoFrameCallback = () => 1 // 存在但永不回调
      ;(el as any).load = () => {}
      fakeVideo = el
      return el
    }) as typeof document.createElement)

    const drawImage = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
      fillRect: vi.fn(),
      fillStyle: '',
    } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,framed')

    const started = Date.now()
    const url = await extractVideoFrame('http://127.0.0.1:1/dav?path=/movie.mp4', { timeoutMs: 3000 })
    const elapsed = Date.now() - started

    expect(url).toBe('data:image/jpeg;base64,framed')
    expect(drawImage).toHaveBeenCalled()
    expect(fakeVideo).not.toBeNull()
    // 必须是 seeked 后立即绘制，而不是等 3s 超时
    expect(elapsed).toBeLessThan(1000)
  })

  it('输出 2:3 海报比例，且前景画面完整不裁切', async () => {
    const realCreate = document.createElement.bind(document)
    const captured: { canvas?: HTMLCanvasElement } = {}
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      if (tag === 'canvas') {
        captured.canvas = realCreate('canvas')
        return captured.canvas
      }
      if (tag !== 'video') return realCreate(tag)
      const el = realCreate('video')
      let current = 0
      Object.defineProperty(el, 'duration', { get: () => 100 })
      Object.defineProperty(el, 'videoWidth', { get: () => 1920 })
      Object.defineProperty(el, 'videoHeight', { get: () => 1080 })
      Object.defineProperty(el, 'readyState', { get: () => 4 })
      Object.defineProperty(el, 'currentTime', {
        get: () => current,
        set: (v: number) => {
          current = v
          queueMicrotask(() => el.dispatchEvent(new Event('seeked')))
        },
      })
      Object.defineProperty(el, 'src', {
        get: () => '',
        set: () => {
          queueMicrotask(() => el.dispatchEvent(new Event('loadedmetadata')))
        },
      })
      ;(el as any).requestVideoFrameCallback = () => 1
      ;(el as any).load = () => {}
      return el
    }) as typeof document.createElement)

    const drawImage = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
      fillRect: vi.fn(),
      fillStyle: '',
      filter: '',
    } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,framed')

    await extractVideoFrame('http://127.0.0.1:1/dav?path=/movie.mp4', { timeoutMs: 3000 })

    // 画布必须是 2:3（与媒体墙卡片同比例）：16:9 会被 CSS cover 竖切掉约 60%
    expect(captured.canvas?.width).toBe(320)
    expect(captured.canvas?.height).toBe(480)
    // 前景（最后一次 drawImage）必须 contain：1920x1080 → 320x180 完整画面，不得裁切
    // drawImage(image, dx, dy, dWidth, dHeight)：宽高在 [3] / [4]
    const fg = drawImage.mock.calls[drawImage.mock.calls.length - 1] as unknown as number[]
    expect(fg[3]).toBe(320)
    expect(fg[4]).toBe(180)
    // 画面垂直居中（上下留白由模糊背景填充），不是被裁到只剩中间一条
    expect(fg[2]).toBe(150)
  })
})