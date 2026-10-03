/**
 * 回归测试:download() 续下 partial entry 时,cachedBytes / downloadedSegments
 * 不应被 store.upsert 的覆盖式赋值清零 —— 否则卡片"视频大小"从 0 重算。
 *
 * 2026-07-27 用户反馈:断断续续把视频下完时,卡片大小从最后一次下载开始从 0 算。
 * 根因:download() 顶部 upsert({ cachedBytes: 0 }) 是覆盖式 entries.value[k] = entry,
 * 把 partial 状态下的累计字节清零。修复:upsert 时从 existing entry 拷贝累计字段。
 */

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'
import { setVideoCachePlatform } from '@zplayer/shared/video-cache'

// 项目用 unplugin-auto-import 把 Vue API 注入到全局,但 vitest 不开 auto-import。
// store 里裸用 ref()/computed() 会 ReferenceError —— 这里手动 patch globalThis。
// (2026-09:eslint sort-imports 自动修复曾把 pinia import 插进语句中间造成语法损伤,
// 这里重排为:import 全部置顶 + 语句前置分号,语义不变。)
;(globalThis as any).ref = ref
;(globalThis as any).computed = computed

// C11：store 的 refreshDiskInfo 走平台注入。本文件的动态 import 经过 vitest mocker
// 的独立模块图（test-setup 的注册到不了），必须在同域注册 mobile 契约桩。
setVideoCachePlatform({
  fsIo: {
    cacheRoot: () => '_doc/zplayer/下载',
    readDiskInfo: async () => ({ total: 0, free: 0 }),
  },
})

// useVideoCache.ts 内部 helper(fetchPlayText / fetchMediaPlaylist)用裸 uni.request,
// downloadHtml 也用 —— vitest 环境没 uni 全局,这里 stub 一个最小 mock 让函数能走到我们 mock 的 fs。
const stubUni = {
  request: vi.fn((opts: any) => {
    // fetchPlayText 期望 statusCode 200 + data:string
    // downloadHtml 同样,但我们只测 m3u8,这里给 m3u8 文本不会用到
    opts.success?.({ statusCode: 200, data: '#EXTM3U\n#EXT-X-ENDLIST\n' })
  }),
  downloadFile: vi.fn((opts: any) => opts.success?.({ statusCode: 200, tempFilePath: '/tmp/x' })),
  getFileSystemManager: vi.fn(),
  // scope A: getCurrentNetworkType 调用 —— 返回 wifi 绕过弹窗（本测试不验证流量保护逻辑）
  getNetworkType: vi.fn((opts: any) => opts.success?.({ networkType: 'wifi' })),
  hideTabBar: vi.fn(),
  showModal: vi.fn(),
  showToast: vi.fn(),
  navigateTo: vi.fn(),
  navigateBack: vi.fn(),
}
;(globalThis as any).uni = stubUni
// plus.io.resolveLocalFileSystemURL 必须调 fail callback —— useVideoCache 内部的
// scanDownloadedSegments（iOS fallback 分支）会调它；空 vi.fn 不触发 callback 会让
// Promise hang 10s（其内部 timeout 兜底），超过 vitest 默认 5s → 测试假性 timeout。
// 调 fail 走"目录不存在"分支立即 resolve([])。
;(globalThis as any).plus = {
  io: {
    resolveLocalFileSystemURL: vi.fn((_path: string, _success: any, fail: any) => fail?.(new Error('not found'))),
    convertLocalFileSystemURL: vi.fn((p: string) => p),
  },
}

const fakeFs = {
  detectCacheType: vi.fn(),
  fetchMediaPlaylist: vi.fn(),
  parseM3U8: vi.fn(),
  rewriteM3U8: vi.fn(),
  ensureDir: vi.fn(),
  writeTextFile: vi.fn(),
  readEpisodeMeta: vi.fn(),
  writeEpisodeMeta: vi.fn(),
  scanDownloadedSegments: vi.fn(),
  enqueueEpisode: vi.fn(),
  removeDirRecursively: vi.fn(),
  filterAdsFromM3u8: vi.fn((t: string) => t),
  downloadShowCover: vi.fn(),
  readDiskInfo: vi.fn(),
  patchEpisodeMeta: vi.fn(),
}

// mock 整个 @/utils/cache-video 桶 —— 把函数替成可控 spy,但保留 paths.ts 真实导出
// (paths.ts 是纯函数无副作用,测试期望的 destPath 字符串格式要真实)
vi.mock('@/utils/cache-video', async () => {
  // C11：paths 派生函数在共享包（'@/utils/cache-video/paths' 已删）
  const realPaths = await vi.importActual<any>('@zplayer/shared/video-cache')
  return {
    ...realPaths,
    detectCacheType: fakeFs.detectCacheType,
    parseM3U8: fakeFs.parseM3U8,
    rewriteM3U8: fakeFs.rewriteM3U8,
    ensureDir: fakeFs.ensureDir,
    writeTextFile: fakeFs.writeTextFile,
    readEpisodeMeta: fakeFs.readEpisodeMeta,
    writeEpisodeMeta: fakeFs.writeEpisodeMeta,
    scanDownloadedSegments: fakeFs.scanDownloadedSegments,
    enqueueEpisode: fakeFs.enqueueEpisode,
    removeDirRecursively: fakeFs.removeDirRecursively,
    filterAdsFromM3u8: fakeFs.filterAdsFromM3u8,
    downloadBinary: vi.fn(),
    readDiskInfo: fakeFs.readDiskInfo,
    patchEpisodeMeta: fakeFs.patchEpisodeMeta,
    downloadQueue: {
      enqueue: vi.fn(),
      cancel: vi.fn(),
      clearCancellation: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    },
  }
})

vi.mock('@/utils/cache-video/cover', () => ({
  ensureShowCover: fakeFs.downloadShowCover,
}))

// 动态 import —— 必须放在 vi.mock 之后,让模块初始化时拿到 mock
// （C11：store 定义在共享包；vitest mocker 对 '@/stores/video-cache' shim 的动态解析有问题，直连共享包）
const { useVideoCacheStore } = await import('@zplayer/shared/video-cache')
const { useVideoCache } = await import('../../../composables/useVideoCache')

beforeEach(() => {
  setActivePinia(createPinia())
  fakeFs.detectCacheType.mockReset().mockResolvedValue('m3u8')
  fakeFs.fetchMediaPlaylist.mockReset()
  fakeFs.parseM3U8.mockReset()
  fakeFs.rewriteM3U8.mockReset().mockReturnValue('#EXTM3U\n#EXT-X-ENDLIST\n')
  fakeFs.ensureDir.mockReset().mockResolvedValue(undefined)
  fakeFs.writeTextFile.mockReset().mockResolvedValue(undefined)
  fakeFs.readEpisodeMeta.mockReset().mockResolvedValue(null)
  fakeFs.writeEpisodeMeta.mockReset().mockResolvedValue(undefined)
  fakeFs.scanDownloadedSegments.mockReset().mockResolvedValue([])
  fakeFs.enqueueEpisode.mockReset().mockResolvedValue({ cachedBytes: 0, done: 0, total: 0 })
  fakeFs.removeDirRecursively.mockReset()
  fakeFs.downloadShowCover.mockReset().mockResolvedValue(undefined)
  fakeFs.readDiskInfo.mockReset().mockResolvedValue({ total: 0, free: 0 })
  fakeFs.patchEpisodeMeta.mockReset().mockResolvedValue(undefined)
})

function fakeM3u8(segCount: number) {
  return {
    isMaster: false,
    isVOD: true,
    variants: [],
    segments: Array.from({ length: segCount }, (_, i) => ({
      index: i,
      uri: `http://cdn.example.com/seg-${i}.ts`,
      hasKey: false,
    })),
  }
}

describe('cache-video/useVideoCache.download() resume 续下', () => {
  // useVideoCache.download() 链路包含多个 await,部分 mock 实现可能 hang(比如 uni.request
  // 没有 success/fail 回调时)。给 15s 余量,具体哪步卡住看 console 日志。
  it('partial entry 续下:cachedBytes 不被清零,基于 partial 累计字节累加', async () => {
    fakeFs.fetchMediaPlaylist.mockResolvedValue(fakeM3u8(10))
    fakeFs.parseM3U8.mockReturnValue(fakeM3u8(10))
    // 模拟磁盘已有 5 段
    fakeFs.scanDownloadedSegments.mockResolvedValue([0, 1, 2, 3, 4])
    // 本次新下 5 段 = 累计 100 字节
    fakeFs.enqueueEpisode.mockImplementation(async ({ onProgress }: any) => {
      onProgress?.(1, 5, 100)
      return { cachedBytes: 100, done: 5, total: 5 }
    })

    const store = useVideoCacheStore()
    // 预置 partial entry —— 已下 5 段 = 500 字节(模拟上次会话结束)
    store.upsert({
      key: 'ep1', siteId: 's1', videoId: 'v1', videoName: '天龙八部',
      epIndex: 0, epName: '第一集', playFlag: 'p1', playUrl: 'http://x',
      type: 'm3u8', status: 'partial',
      totalBytes: 1000, cachedBytes: 500,
      segmentCount: 10, downloadedSegments: 5,
      startedAt: 1000, updatedAt: 1000, lastAccessedAt: 1000,
      interruptReason: 'network',
    })

    const { download } = useVideoCache()
    const r = await download({
      siteId: 's1', videoId: 'v1', videoName: '天龙八部',
      epIndex: 0, epName: '第一集', epKey: 'ep1',
      playFlag: 'p1', playUrl: 'http://cdn.example.com/master.m3u8',
      pic: 'http://cdn.example.com/cover.jpg',
    })
    expect(r.ok).toBe(true)

    const entry = store.lookup('s1', 'v1', 'ep1')
    // 关键断言:cachedBytes 必须是 partial(500) + 本次新增(100) = 600,
    // 不能是 0 或 100(回归:旧 bug 触发后 cachedBytes 会从 0 重算)。
    expect(entry?.cachedBytes).toBe(600)
    expect(entry?.downloadedSegments).toBe(10)
    expect(entry?.segmentCount).toBe(10)
    expect(entry?.status).toBe('completed')
  })

  it('首次下载(无 partial entry):cachedBytes 从 0 正常累加', async () => {
    fakeFs.fetchMediaPlaylist.mockResolvedValue(fakeM3u8(3))
    fakeFs.parseM3U8.mockReturnValue(fakeM3u8(3))
    fakeFs.scanDownloadedSegments.mockResolvedValue([])
    fakeFs.enqueueEpisode.mockImplementation(async ({ onProgress }: any) => {
      onProgress?.(1, 3, 300)
      return { cachedBytes: 300, done: 3, total: 3 }
    })

    const store = useVideoCacheStore()
    // 注意:没预置 partial entry,这是首次下载
    const { download } = useVideoCache()
    await download({
      siteId: 's1', videoId: 'v1', videoName: '天龙八部',
      epIndex: 0, epName: '第一集', epKey: 'ep1',
      playFlag: 'p1', playUrl: 'http://cdn.example.com/master.m3u8',
      pic: 'http://cdn.example.com/cover.jpg',
    })

    const entry = store.lookup('s1', 'v1', 'ep1')
    expect(entry?.cachedBytes).toBe(300)
    expect(entry?.status).toBe('completed')
  })

  it('partial entry 续下:startedAt 保留原始时间(不被重置)', async () => {
    fakeFs.fetchMediaPlaylist.mockResolvedValue(fakeM3u8(2))
    fakeFs.parseM3U8.mockReturnValue(fakeM3u8(2))
    fakeFs.scanDownloadedSegments.mockResolvedValue([0])
    fakeFs.enqueueEpisode.mockResolvedValue({ cachedBytes: 100, done: 1, total: 1 })

    const store = useVideoCacheStore()
    const originalStart = 12345
    store.upsert({
      key: 'ep1', siteId: 's1', videoId: 'v1', videoName: '天龙八部',
      epIndex: 0, epName: '第一集', playFlag: 'p1', playUrl: 'http://x',
      type: 'm3u8', status: 'partial',
      totalBytes: 1000, cachedBytes: 500,
      segmentCount: 10, downloadedSegments: 5,
      startedAt: originalStart, updatedAt: originalStart, lastAccessedAt: originalStart,
    })

    const { download } = useVideoCache()
    await download({
      siteId: 's1', videoId: 'v1', videoName: '天龙八部',
      epIndex: 0, epName: '第一集', epKey: 'ep1',
      playFlag: 'p1', playUrl: 'http://cdn.example.com/master.m3u8',
    })

    const entry = store.lookup('s1', 'v1', 'ep1')
    // startedAt 必须保留为原始值,不能被 Date.now() 重置
    expect(entry?.startedAt).toBe(originalStart)
  })
})