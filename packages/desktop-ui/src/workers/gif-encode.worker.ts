// GIF 编码 worker：主线程把抓帧缓冲整包转交（ArrayBuffer transfer，零拷贝），
// gifenc 逐帧量化+编码，进度按帧回传。编码不在主线程跑，避免 100+ 帧时卡 UI。
//
// 类型注意：tsconfig 带 DOM lib，worker 里不能直接用 DedicatedWorkerGlobalScope
// （webworker lib 与 DOM lib 同文件混用会撞重复标识），用最小形状断言。
import { GIFEncoder, quantize, applyPalette } from 'gifenc'

interface EncodeFrame {
  data: ArrayBuffer
  width: number
  height: number
}

interface EncodeRequest {
  frames: EncodeFrame[]
  fps: number
}

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<EncodeRequest>) => void) | null
  postMessage: (message: unknown, transfer?: Transferable[]) => void
}

ctx.onmessage = (e: MessageEvent<EncodeRequest>) => {
  const { frames, fps } = e.data
  try {
    const gif = GIFEncoder()
    const delay = Math.max(20, Math.round(1000 / Math.max(1, fps)))
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i]
      const rgba = new Uint8Array(frame.data)
      // 逐帧调色板：短视频内场景切换（如镜头切换）不串色
      const palette = quantize(rgba, 256)
      const index = applyPalette(rgba, palette)
      gif.writeFrame(index, frame.width, frame.height, { palette, delay })
      ctx.postMessage({ type: 'progress', value: (i + 1) / frames.length })
    }
    gif.finish()
    const bytes = gif.bytes()
    ctx.postMessage({ type: 'done', bytes }, [bytes.buffer])
  }
  catch (err) {
    ctx.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) })
  }
}
