// 二进制传输层工具：IPC/原生层二进制响应的 base64 还原 + 日志大小计算。
// 后者的坑：对 Uint8Array 用 JSON.stringify(...).length 量大小，30MB 字节会构建
// ~140MB 的瞬态字符串只为打一行日志（EPG .xml.gz 加载必现渲染层卡顿）。
import { describe, expect, it } from 'vitest'
import { base64ToBytes, logSizeOf } from '../binary'

describe('base64ToBytes', () => {
  it('roundtrip：IPC base64 响应还原成字节', () => {
    // 'hello' 的 base64；同时覆盖高位字节（中文 UTF-8 双字节）
    const bytes = new TextEncoder().encode('hello 中文')
    const b64 = btoa(String.fromCharCode(...bytes))
    expect(Array.from(base64ToBytes(b64))).toEqual(Array.from(bytes))
  })

  it('空串还原成空字节数组', () => {
    expect(base64ToBytes('')).toEqual(new Uint8Array(0))
  })
})

describe('logSizeOf', () => {
  it('string 按 length；Uint8Array 按 byteLength（不 stringify）', () => {
    expect(logSizeOf('abc')).toBe(3)
    // 10 字节数组：stringify 形态 "[1,2,3,4,5,6,7,8,9,10]" 长 22 —— 断言 byteLength 路径
    expect(logSizeOf(new Uint8Array(10))).toBe(10)
    // 高位字节串更可分辨：stringify 与 byteLength 数值差异大
    expect(logSizeOf(new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]))).toBe(4)
  })

  it('其他对象（JSON 响应）维持 JSON.stringify 口径', () => {
    expect(logSizeOf({ a: 1 })).toBe(JSON.stringify({ a: 1 }).length)
  })
})
