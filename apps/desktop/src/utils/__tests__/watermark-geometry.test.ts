// 去水印几何单测：letterbox 三形态 / 拖拽点钳位 / 区域规整 / 区域↔像素往返 / 模糊半径 / canvas 补丁参数。
import { describe, it, expect } from 'vitest'
import {
  contentRect,
  pointToNormalized,
  regionFromPoints,
  regionToBoxPx,
  blurRadiusPx,
  applyWatermarkPatch,
  inpaintFill,
  regionToIntrinsic,
} from '../watermark-geometry'

describe('contentRect（contain 黑边数学）', () => {
  it('视频比例 = 盒比例：满盒无黑边', () => {
    expect(contentRect(1920, 1080, 960, 540)).toEqual({ x: 0, y: 0, width: 960, height: 540 })
  })

  it('横视频进竖盒：左右满贴，上下居中出黑边', () => {
    // 16:9 视频进 800×800 方盒：scale = min(800/1920, 800/1080) = 800/1920
    const r = contentRect(1920, 1080, 800, 800)
    expect(r.width).toBeCloseTo(800)
    expect(r.height).toBeCloseTo(450)
    expect(r.x).toBeCloseTo(0)
    expect(r.y).toBeCloseTo(175)
  })

  it('竖视频进横盒：上下满贴，左右居中出黑边', () => {
    const r = contentRect(1080, 1920, 800, 450)
    expect(r.height).toBeCloseTo(450)
    expect(r.width).toBeCloseTo(450 * 1080 / 1920)
    expect(r.y).toBeCloseTo(0)
    expect(r.x).toBeCloseTo((800 - 450 * 1080 / 1920) / 2)
  })

  it('非法入参回零矩形', () => {
    expect(contentRect(0, 1080, 800, 450)).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  })
})

describe('pointToNormalized（拖拽点 → 归一化画面坐标）', () => {
  const rect = contentRect(1920, 1080, 800, 800) // 画面在 y:175~625

  it('画面中心 → (0.5, 0.5)', () => {
    const p = pointToNormalized(rect, 400, 400)
    expect(p.x).toBeCloseTo(0.5)
    expect(p.y).toBeCloseTo(0.5)
  })

  it('黑边上的点钳到画面边缘', () => {
    expect(pointToNormalized(rect, 400, 50)).toEqual({ x: 0.5, y: 0 }) // 顶部黑边
    expect(pointToNormalized(rect, 400, 780)).toEqual({ x: 0.5, y: 1 }) // 底部黑边
    expect(pointToNormalized(rect, -20, 400)).toEqual({ x: 0, y: 0.5 }) // 盒外左
  })
})

describe('regionFromPoints / regionToBoxPx', () => {
  it('反向拖拽翻正为规整矩形', () => {
    expect(regionFromPoints({ x: 0.8, y: 0.7 }, { x: 0.2, y: 0.1 }))
      .toEqual({ x: 0.2, y: 0.1, w: expect.closeTo(0.6), h: expect.closeTo(0.6) })
  })

  it('区域 → 像素盒落在实际画面内（不进黑边）', () => {
    const rect = contentRect(1080, 1920, 800, 450) // 左右黑边
    const box = regionToBoxPx(rect, { x: 0, y: 0, w: 1, h: 1 })
    expect(box).toEqual({ x: rect.x, y: 0, width: rect.width, height: 450 })
    const corner = regionToBoxPx(rect, { x: 0.9, y: 0.9, w: 0.1, h: 0.1 })
    expect(corner.x + corner.width).toBeCloseTo(rect.x + rect.width) // 右下角贴画面右缘
  })
})

describe('blurRadiusPx', () => {
  it('画面高度固定比例', () => {
    expect(blurRadiusPx(1080)).toBeCloseTo(1080 * 0.03)
  })

  it('小画面兜底下限', () => {
    expect(blurRadiusPx(100)).toBe(4)
  })
})

describe('applyWatermarkPatch（canvas 补丁参数锁定）', () => {
  function makeCtx() {
    const calls: { op: string, args: unknown[] }[] = []
    const ctx = {
      save: () => calls.push({ op: 'save', args: [] }),
      restore: () => calls.push({ op: 'restore', args: [] }),
      beginPath: () => calls.push({ op: 'beginPath', args: [] }),
      rect: (...args: unknown[]) => calls.push({ op: 'rect', args }),
      clip: () => calls.push({ op: 'clip', args: [] }),
      drawImage: (...args: unknown[]) => calls.push({ op: 'drawImage', args }),
      filter: '',
    }
    return { ctx: ctx as unknown as CanvasRenderingContext2D, calls }
  }

  const video = { videoWidth: 1000, videoHeight: 500 }

  it('空区域零操作', () => {
    const { ctx, calls } = makeCtx()
    applyWatermarkPatch(ctx, video, [], 500, 250)
    expect(calls).toHaveLength(0)
  })

  it('区域映射：clip 在目标空间、filter 按目标高换算、drawImage 源/目标同向外扩模糊半径', () => {
    const { ctx, calls } = makeCtx()
    applyWatermarkPatch(ctx, video, [{ x: 0, y: 0, w: 0.2, h: 0.1 }], 500, 250, 'blur')
    // blurRadiusPx(250) = 7.5 → pad = ceil = 8；源侧 pad 按内在/目标比换算 = 8 × 2 = 16
    expect(calls).toEqual([
      { op: 'save', args: [] },
      { op: 'beginPath', args: [] },
      { op: 'rect', args: [0, 0, 100, 25] },
      { op: 'clip', args: [] },
      { op: 'drawImage', args: [video, -16, -16, 232, 82, -8, -8, 116, 41] },
      { op: 'restore', args: [] },
    ])
    expect((ctx as any).filter).toBe('blur(7.5px)')
  })

  it('多区域逐个 save/restore 配对', () => {
    const { ctx, calls } = makeCtx()
    applyWatermarkPatch(ctx, video, [
      { x: 0, y: 0, w: 0.2, h: 0.1 },
      { x: 0.8, y: 0.9, w: 0.2, h: 0.1 },
    ], 1000, 500, 'blur')
    expect(calls.filter(c => c.op === 'save')).toHaveLength(2)
    expect(calls.filter(c => c.op === 'restore')).toHaveLength(2)
    expect(calls[0].op).toBe('save')
    expect(calls[calls.length - 1].op).toBe('restore')
  })

  it('非法入参零操作', () => {
    const { ctx, calls } = makeCtx()
    applyWatermarkPatch(ctx, { videoWidth: 0, videoHeight: 0 }, [{ x: 0, y: 0, w: 0.2, h: 0.1 }], 500, 250)
    expect(calls).toHaveLength(0)
  })
})

describe('regionToIntrinsic（归一化 → 内在像素区，floor/ceil + 钳位）', () => {
  it('常规映射', () => {
    expect(regionToIntrinsic({ x: 0.2, y: 0.2, w: 0.2, h: 0.2 }, 1000, 500))
      .toEqual({ sx: 200, sy: 100, sw: 200, sh: 100 })
  })

  it('出界区域钳到帧内', () => {
    expect(regionToIntrinsic({ x: 0.99, y: 0, w: 0.1, h: 1 }, 1000, 500))
      .toEqual({ sx: 990, sy: 0, sw: 10, sh: 500 })
  })

  it('非数值字段返回空区（NaN 不穿透到 canvas 调用）', () => {
    expect(regionToIntrinsic({ x: NaN, y: 0.2, w: 0.2, h: 0.2 }, 1000, 500))
      .toEqual({ sx: 0, sy: 0, sw: 0, sh: 0 })
    expect(regionToIntrinsic({ x: 0.2, y: 0.2, w: undefined as unknown as number, h: 0.2 }, 1000, 500))
      .toEqual({ sx: 0, sy: 0, sw: 0, sh: 0 })
  })
})

describe('inpaintFill（delogo 擦除核）', () => {
  const W = 100
  const H = 40
  /** 合成帧：背景 bg(x,y) 给 [r,g,b]，text 矩形内涂白（模拟烧录在帧里的字幕/台标文字） */
  function makeFrame(bg: (x: number, y: number) => [number, number, number], text: { x: number, y: number, w: number, h: number }) {
    const data = new Uint8ClampedArray(W * H * 4)
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const p = (y * W + x) * 4
        const inText = x >= text.x && x < text.x + text.w && y >= text.y && y < text.y + text.h
        const [r, g, b] = inText ? [255, 255, 255] : bg(x, y)
        data[p] = r
        data[p + 1] = g
        data[p + 2] = b
        data[p + 3] = 255
      }
    }
    return data
  }

  it('纯色背景上的文字块被擦成背景色', () => {
    const bg = (): [number, number, number] => [100, 150, 200]
    const text = { x: 30, y: 10, w: 40, h: 20 }
    const data = makeFrame(bg, text)
    inpaintFill(data, W, H, text.x, text.y, text.w, text.h)
    for (let y = text.y; y < text.y + text.h; y++) {
      for (let x = text.x; x < text.x + text.w; x++) {
        const p = (y * W + x) * 4
        expect(Math.abs(data[p] - 100)).toBeLessThanOrEqual(2)
        expect(Math.abs(data[p + 1] - 150)).toBeLessThanOrEqual(2)
        expect(Math.abs(data[p + 2] - 200)).toBeLessThanOrEqual(2)
      }
    }
  })

  it('渐变背景：擦除结果落在边界夹值内且沿渐变方向单调，区域外零改动', () => {
    const bg = (x: number): [number, number, number] => [x * 2, 40, 80]
    const text = { x: 30, y: 10, w: 40, h: 20 }
    const data = makeFrame(bg, text)
    const before = data.slice()
    inpaintFill(data, W, H, text.x, text.y, text.w, text.h)
    const lR = (text.x - 1) * 2
    const rR = (text.x + text.w) * 2
    let prev = -1
    for (let x = text.x; x < text.x + text.w; x++) {
      const p = (text.y + 10) * W * 4 + x * 4 // 中间行
      const r = data[p]
      // 调和解 + 纹理噪点（环亮度 std≈9 → 幅度 ≈2.7）：单调/夹值都留噪点余量
      expect(r).toBeGreaterThanOrEqual(lR - 10)
      expect(r).toBeLessThanOrEqual(rR + 10)
      expect(r).toBeGreaterThanOrEqual(prev - 7)
      prev = r
    }
    // 区域内/边界环之外零改动
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const inside = x >= text.x && x < text.x + text.w && y >= text.y && y < text.y + text.h
        if (inside) continue
        const p = (y * W + x) * 4
        expect(data[p]).toBe(before[p])
        expect(data[p + 1]).toBe(before[p + 1])
        expect(data[p + 2]).toBe(before[p + 2])
      }
    }
  })

  it('大区域降采样求解：结果仍单调有界，文字消失', () => {
    // nx=580 > SOLVE_MAX_EDGE=320 触发降采样网格 + 双线性回填路径
    const W2 = 700
    const H2 = 60
    const data = new Uint8ClampedArray(W2 * H2 * 4)
    for (let y = 0; y < H2; y++) {
      for (let x = 0; x < W2; x++) {
        const p = (y * W2 + x) * 4
        const inText = x >= 200 && x < 500 && y >= 15 && y < 45
        data[p] = inText ? 255 : Math.round((x * 255) / 699)
        data[p + 1] = inText ? 255 : 50
        data[p + 2] = inText ? 255 : 90
        data[p + 3] = 255
      }
    }
    inpaintFill(data, W2, H2, 60, 10, 580, 40)
    const lR = Math.round((59 * 255) / 699)
    const rR = Math.round((640 * 255) / 699)
    let prev = -1
    for (let x = 60; x < 640; x++) {
      const r = data[(30 * W2 + x) * 4] // 中间行（原文字区）
      expect(r).toBeGreaterThanOrEqual(lR - 20)
      expect(r).toBeLessThanOrEqual(rR + 20)
      expect(r).toBeGreaterThanOrEqual(prev - 13)
      prev = r
    }
    // 原文字中心像素不再是白色（渐变背景处插值 ≈ 127）
    const c = (30 * W2 + 350) * 4
    expect(data[c]).toBeLessThan(210)
  })

  it('warm-start：边界变化后从上一帧解重收敛，与冷解一致', () => {
    const text = { x: 30, y: 10, w: 40, h: 20 }
    const mk = (off: number) => {
      const d = new Uint8ClampedArray(W * H * 4)
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const p = (y * W + x) * 4
          const inText = x >= text.x && x < text.x + text.w && y >= text.y && y < text.y + text.h
          d[p] = inText ? 255 : x * 2 + off
          d[p + 1] = inText ? 255 : 40
          d[p + 2] = inText ? 255 : 80
          d[p + 3] = 255
        }
      }
      return d
    }
    const warm = new Uint8ClampedArray(40 * 20 * 4) // 全 0：alpha 哨兵未置位 → 首帧冷启动
    const d1 = mk(0)
    inpaintFill(d1, W, H, text.x, text.y, text.w, text.h, { warm })
    expect(warm[3]).toBe(255) // 首帧后 warm 已填充
    const d2 = mk(12)
    const cold = mk(12)
    inpaintFill(cold, W, H, text.x, text.y, text.w, text.h)
    const wd = mk(12)
    inpaintFill(wd, W, H, text.x, text.y, text.w, text.h, { warm, iterations: 12 })
    for (let j = 0; j < 20; j++) {
      for (let i = 0; i < 40; i++) {
        const p = ((text.y + j) * W + text.x + i) * 4
        expect(Math.abs(wd[p] - cold[p])).toBeLessThanOrEqual(12)
        expect(Math.abs(wd[p + 1] - cold[p + 1])).toBeLessThanOrEqual(12)
        expect(Math.abs(wd[p + 2] - cold[p + 2])).toBeLessThanOrEqual(12)
      }
    }
  })

  it('缓冲某维不足 3px：放弃擦除，不越界不出 NaN', () => {
    // w=2 或 h=2 时连「1px 内区+双侧边界」都放不下，必须整段放弃（旧实现会越界读出 NaN→夹 0 变黑）
    const tiny = new Uint8ClampedArray(2 * 2 * 4).fill(128)
    inpaintFill(tiny, 2, 2, 0, 0, 2, 2)
    for (let i = 0; i < tiny.length; i++) expect(tiny[i]).toBe(128)
    const flat = new Uint8ClampedArray(3 * 2 * 4).fill(90)
    inpaintFill(flat, 3, 2, 1, 0, 1, 2)
    for (let i = 0; i < flat.length; i++) expect(flat[i]).toBe(90)
  })

  it('最小 3×3 缓冲仍可擦除中心像素', () => {
    const data = new Uint8ClampedArray(3 * 3 * 4)
    for (let i = 0; i < 9; i++) {
      const p = i * 4
      data[p] = 0
      data[p + 1] = 0
      data[p + 2] = 0
      data[p + 3] = 255
    }
    const c = (1 * 3 + 1) * 4
    data[c] = 255
    data[c + 1] = 255
    data[c + 2] = 255
    inpaintFill(data, 3, 3, 1, 1, 1, 1)
    expect(data[c]).toBe(0)
    expect(data[c + 1]).toBe(0)
    expect(data[c + 2]).toBe(0)
  })
})

describe('applyWatermarkPatch inpaint 分支（scratch 内在分辨率擦除 → 只 blit 内区）', () => {
  const video = { videoWidth: 1000, videoHeight: 500 }

  function makeScratch() {
    const calls: { op: string, args: unknown[] }[] = []
    const canvas = { width: 0, height: 0 }
    const ctx = {
      canvas,
      drawImage: (...args: unknown[]) => calls.push({ op: 'draw', args }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4), width: w, height: h,
      }),
      putImageData: (...args: unknown[]) => calls.push({ op: 'put', args }),
    }
    const provider = (bw: number, bh: number) => {
      canvas.width = bw
      canvas.height = bh
      return ctx as unknown as CanvasRenderingContext2D
    }
    return { calls, canvas, provider }
  }

  function makeTarget() {
    const calls: unknown[][] = []
    const ctx = { drawImage: (...args: unknown[]) => calls.push(args), filter: '' }
    return { calls, ctx: ctx as unknown as CanvasRenderingContext2D }
  }

  it('scratch 尺寸=内在 padded 区（含 1px 边界环），最终 drawImage 只 blit 内区', () => {
    const s = makeScratch()
    const t = makeTarget()
    applyWatermarkPatch(t.ctx, video, [{ x: 0.2, y: 0.2, w: 0.2, h: 0.2 }], 1000, 500, 'inpaint', s.provider)
    // sx=200,sy=100,sw=200,sh=100 → padded 202×102，内区在 scratch 内偏移 (1,1)
    expect(s.canvas.width).toBe(202)
    expect(s.canvas.height).toBe(102)
    expect(s.calls[0].op).toBe('draw')
    expect(s.calls[1].op).toBe('put')
    expect(t.calls[0]).toEqual([
      s.canvas, 1, 1, 200, 100,
      0.2 * 1000, 0.2 * 500, 0.2 * 1000, 0.2 * 500,
    ])
  })

  it('贴帧边区域：pad 环收缩不越界', () => {
    const s = makeScratch()
    const t = makeTarget()
    applyWatermarkPatch(t.ctx, video, [{ x: 0.99, y: 0, w: 0.02, h: 1 }], 1000, 500, 'inpaint', s.provider)
    // sx=990,sw=10（右缘钳位）→ px0=989，bw=min(1000-989, 10+1+1)=11；y 向贴满 500
    expect(s.canvas.width).toBe(11)
    expect(s.canvas.height).toBe(500)
  })
})
