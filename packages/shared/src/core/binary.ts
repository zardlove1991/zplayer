// 二进制传输层工具：IPC / CapacitorHttp 原生层的二进制响应以 base64 字符串回传，
// 各端 http 实现统一从这里取还原函数（此前 desktop/tv 各自复制了一份同实现）。

/**
 * base64 → Uint8Array。atob 各端（Chromium 渲染层 / node）都有；
 * ArrayBuffer 的字节数组逐位拷贝（base64 输出无高位代理问题，charCodeAt 安全）。
 */
export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/**
 * Uint8Array → base64。分块拼接：一次 String.fromCharCode(...bytes) 的 spread
 * 参数上限 ~65k，段级字节数组会栈溢出。
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(bin)
}

/**
 * 响应体大小（打日志用）。TypedArray 按 byteLength —— 对 Uint8Array 用
 * JSON.stringify(...).length 量大小，几十 MB 的字节会构建 ~4.7 倍大的瞬态字符串，
 * 仅仅为了打一行日志（EPG .xml.gz 加载必现渲染层卡顿/内存激增）。
 */
export function logSizeOf(data: unknown): number {
  if (typeof data === 'string') return data.length
  if (data instanceof Uint8Array || data instanceof ArrayBuffer) return data.byteLength
  return JSON.stringify(data).length
}
