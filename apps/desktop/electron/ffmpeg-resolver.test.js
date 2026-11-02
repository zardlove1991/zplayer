// apps/desktop/electron/ffmpeg-resolver.test.js
// 纯函数层测试：资产名映射 / 下载源顺序 / 缓存路径。
// resolveFfmpegPath 依赖 electron app + 网络 + 子进程，不在单测范围
// （doh-service.test.js 同款取舍）；下载源可达性由发布前 curl 冒烟覆盖。

import { describe, it, expect } from 'vitest'
import path from 'path'
import { ffmpegAssetName, ffmpegCachePaths, ffmpegDownloadUrls } from './ffmpeg-resolver.js'

describe('ffmpegAssetName（ffmpeg-static release 资产名）', () => {
  it('ffmpeg-<platform>-<arch>.gz（gzip 压缩资产）', () => {
    expect(ffmpegAssetName('darwin', 'arm64')).toBe('ffmpeg-darwin-arm64.gz')
    expect(ffmpegAssetName('win32', 'x64')).toBe('ffmpeg-win32-x64.gz')
    expect(ffmpegAssetName('linux', 'x64')).toBe('ffmpeg-linux-x64.gz')
  })
})

describe('ffmpegDownloadUrls（镜像优先、github 兜底）', () => {
  it('npmmirror 在前，两者都指向 b6.1.1 资产', () => {
    const urls = ffmpegDownloadUrls('ffmpeg-darwin-arm64.gz')
    expect(urls).toHaveLength(2)
    expect(urls[0]).toBe('https://registry.npmmirror.com/-/binary/ffmpeg-static/b6.1.1/ffmpeg-darwin-arm64.gz')
    expect(urls[1]).toBe('https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-darwin-arm64.gz')
  })
})

describe('ffmpegCachePaths（userData 缓存路径）', () => {
  it('目录 + 二进制 + .ok 标记三件套', () => {
    const c = ffmpegCachePaths('/tmp/fake-userdata')
    expect(c.dir).toBe(path.join('/tmp/fake-userdata', 'ffmpeg'))
    expect(c.ok.startsWith(c.bin)).toBe(true)
    expect(c.ok.endsWith('.ok')).toBe(true)
  })

  it('win32 平台二进制带 .exe 后缀', () => {
    // ffmpegCachePaths 读 process.platform 定后缀；win 用例通过临时改 platform 验证
    const orig = process.platform
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' })
      const c = ffmpegCachePaths('/tmp/fake-userdata')
      expect(c.bin.endsWith('ffmpeg.exe')).toBe(true)
    }
    finally {
      Object.defineProperty(process, 'platform', { value: orig })
    }
  })
})
