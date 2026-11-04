/**
 * GIF 编码主线程侧封装：起 worker、转交帧缓冲、收进度/结果。
 * 调用方拿到的是完整 GIF 字节（Uint8Array）。
 *
 * worker 用 Vite 的 inline 形态（?worker&inline）：打包后渲染层经 loadFile 以
 * file:// 加载、opaque origin 下 new Worker(file://…) 会被 Chromium 拒绝，
 * inline worker 从 Blob URL 构造不受此限（dev http 下两者都可用）。
 */
import GifEncodeWorker from '../workers/gif-encode.worker?worker&inline'
import type { GifFrame } from './gif-recorder'

export function encodeGifInWorker(
  frames: GifFrame[],
  fps: number,
  onProgress?: (value: number) => void,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const worker = new GifEncodeWorker()
    worker.onmessage = (e: MessageEvent) => {
      const msg = e.data as { type: string, value?: number, bytes?: Uint8Array, message?: string }
      if (msg.type === 'progress') {
        onProgress?.(msg.value ?? 0)
      }
      else if (msg.type === 'done' && msg.bytes) {
        worker.terminate()
        resolve(msg.bytes)
      }
      else {
        worker.terminate()
        reject(new Error(msg.message || 'GIF 编码失败'))
      }
    }
    worker.onerror = (e) => {
      worker.terminate()
      reject(new Error(e.message || 'GIF 编码 worker 崩溃'))
    }
    // ArrayBuffer 全部 transfer，主线程侧不再持有（帧缓冲本来也只喂一次）
    worker.postMessage({ frames, fps }, frames.map(f => f.data))
  })
}
