// gifenc（mattdesl）无自带类型，按 dist/gifenc.esm.js 实际导出手写。
// 只声明本项目用到的面：GIFEncoder / quantize / applyPalette。
declare module 'gifenc' {
  export interface GifFrameOptions {
    /** 该帧调色板（quantize 产物，[r,g,b][]）；逐帧 palette 支持画面色彩突变 */
    palette?: number[][]
    /** 帧延时（毫秒） */
    delay?: number
    transparent?: boolean
    transparentIndex?: number
    dispose?: number
    first?: boolean
    /** 循环次数：0 = 无限循环（默认） */
    repeat?: number
  }

  export interface GifEncoderInstance {
    writeFrame(index: Uint8Array, width: number, height: number, opts?: GifFrameOptions): void
    finish(): void
    bytes(): Uint8Array
    bytesView(): Uint8Array
    reset(): void
  }

  export function GIFEncoder(opts?: { auto?: boolean, initialCapacity?: number }): GifEncoderInstance

  /** RGBA 像素 → 调色板（最多 maxColors 色） */
  export function quantize(
    rgba: Uint8Array | Uint8ClampedArray,
    maxColors: number,
    opts?: { format?: 'rgb565' | 'rgb444' | 'rgba4444', oneBitAlpha?: boolean, clearAlpha?: boolean },
  ): number[][]

  /** RGBA 像素 → 按调色板映射后的索引像素 */
  export function applyPalette(
    rgba: Uint8Array | Uint8ClampedArray,
    palette: number[][],
    format?: 'rgb565' | 'rgb444' | 'rgba4444',
  ): Uint8Array
}
