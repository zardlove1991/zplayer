import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('music-metadata', () => ({ parseBuffer: vi.fn() }))

import { parseBuffer } from 'music-metadata'
import { useDavAudioMeta } from './useDavAudioMeta'
import type { DavAudioDeps } from './useDavAudioMeta'

const parseBufferMock = vi.mocked(parseBuffer)

const audio = (name = '曾沛慈 - 多年后.flac', size = 1024) => ({
  href: `/${name}`, name, isDir: false, size,
}) as any
const lrc = (name = '曾沛慈 - 多年后.lrc') => ({ href: `/${name}`, name, isDir: false }) as any
const image = (name = '曾沛慈 - 多年后.jpg') => ({ href: `/${name}`, name, isDir: false }) as any

function makeDeps(overrides: Partial<DavAudioDeps> = {}) {
  const network = vi.fn(async ({ url }: { url: string }) => ({
    statusCode: url.endsWith('.lrc') ? 200 : 206,
    data: url.endsWith('.lrc') ? '[00:00.00]侧车歌词' : new Uint8Array([1, 2, 3]),
  }))
  return {
    proxyUrl: (p: string) => `http://proxy${p}`,
    network,
    search: vi.fn(async () => []),
    fetchLyrics: vi.fn(async () => ({ rawLrc: '' })),
    imageUrl: (u: string) => `proxied:${u}`,
    cacheKeyOf: (href: string) => `acc${href}`,
    ...overrides,
  }
}

describe('useDavAudioMeta', () => {
  beforeEach(() => {
    parseBufferMock.mockReset()
    parseBufferMock.mockResolvedValue({ common: {}, format: {} } as any)
  })

  it('内嵌标签优先：标题/歌手/时长/封面/USLT 全部来自文件', async () => {
    parseBufferMock.mockResolvedValue({
      common: {
        title: '多年后', artist: '曾沛慈', album: '专辑',
        picture: [{ data: new Uint8Array([9, 9]), format: 'image/jpeg' }],
        lyrics: [{ text: '[00:01.00]内嵌歌词' }],
      },
      format: { duration: 245.6 },
    } as any)
    const deps = makeDeps()
    const meta = useDavAudioMeta(deps)
    const entry = audio()
    meta.requestAll([entry], [entry, lrc(), image()], { folderName: '普通话', accountName: 'NAS' })
    const info = await meta.ready(entry, 200)

    expect(info?.title).toBe('多年后')
    expect(info?.artist).toBe('曾沛慈')
    expect(info?.album).toBe('专辑')
    expect(info?.duration).toBe(246)
    expect(info?.coverKind).toBe('embedded')
    expect(info?.lyricText).toBe('[00:01.00]内嵌歌词')
    expect(deps.search).not.toHaveBeenCalled()
    expect(deps.fetchLyrics).not.toHaveBeenCalled()
  })

  it('标签为空时用同名图片与 .lrc 兜底，不发起联网', async () => {
    const deps = makeDeps()
    const meta = useDavAudioMeta(deps)
    const entry = audio()
    meta.requestAll([entry], [entry, lrc(), image()], { folderName: '普通话', accountName: 'NAS' })
    const info = await meta.ready(entry, 200)

    expect(info?.title).toBe('多年后')
    expect(info?.artist).toBe('曾沛慈')
    expect(info?.coverKind).toBe('sidecar')
    expect(info?.coverUrl).toBe('http://proxy/曾沛慈 - 多年后.jpg')
    expect(info?.lyricText).toBe('[00:00.00]侧车歌词')
    expect(deps.search).not.toHaveBeenCalled()
  })

  it('本地都没有时走在线适配器，封面经 imageUrl 处理防盗链', async () => {
    parseBufferMock.mockResolvedValue({ common: {}, format: {} } as any)
    const deps = makeDeps({
      search: vi.fn(async () => [{
        id: 'n1', title: '多年后', artist: '曾沛慈', album: '专辑',
        cover: 'https://music.example/cover.jpg', duration: 244, source: 'netease',
      }]),
      fetchLyrics: vi.fn(async () => ({ rawLrc: '[00:00.00]在线歌词', translation: '翻译' })),
    })
    const meta = useDavAudioMeta(deps)
    const entry = audio()
    meta.requestAll([entry], [entry], { folderName: '普通话', accountName: 'NAS' })
    await meta.ready(entry, 300)
    // 在线补全是第二级异步：ready 只保证标签/sidecar 阶段结束，等在线队列回填
    await vi.waitFor(() => expect(meta.infos.get(entry.href)?.coverKind).toBe('online'))
    const info = meta.infos.get(entry.href)

    expect(deps.search).toHaveBeenCalledWith('多年后 曾沛慈')
    expect(info?.coverUrl).toBe('proxied:https://music.example/cover.jpg')
    expect(info?.lyricText).toBe('[00:00.00]在线歌词')
    expect(info?.lyricTranslation).toBe('翻译')
  })

  it('reset 后迟到结果被丢弃；缓存按 href + size 命中', async () => {
    let resolveParse: ((value: any) => void) | undefined
    parseBufferMock.mockImplementation(() => new Promise((resolve) => { resolveParse = resolve }))
    const deps = makeDeps()
    const meta = useDavAudioMeta(deps)
    const entry = audio()
    meta.requestAll([entry], [entry], { folderName: '', accountName: '' })
    await vi.waitFor(() => expect(parseBufferMock).toHaveBeenCalled())
    const lateResolve = resolveParse!
    meta.reset()
    lateResolve({ common: { title: '迟到' }, format: {} })
    await vi.waitFor(() => expect(meta.infos.has(entry.href)).toBe(false))
    await new Promise(resolve => setTimeout(resolve, 0))

    // 新的一次请求：写进缓存
    parseBufferMock.mockResolvedValue({ common: { title: '命中' }, format: {} } as any)
    meta.requestAll([entry], [entry], { folderName: '', accountName: '' })
    await meta.ready(entry, 200)
    expect(meta.infos.get(entry.href)?.title).toBe('命中')

    meta.reset()
    meta.requestAll([entry], [entry], { folderName: '', accountName: '' })
    await meta.ready(entry, 50)
    expect(meta.infos.get(entry.href)?.title).toBe('命中')
    expect(parseBufferMock).toHaveBeenCalledTimes(2) // 第二次命中缓存未解析

    // 文件体积变化 → 缓存 key 失效（换目录/刷新会先 reset，与 browseDav 一致）
    meta.reset()
    const changed = audio('曾沛慈 - 多年后.flac', 2048)
    parseBufferMock.mockResolvedValue({ common: { title: '新版本' }, format: {} } as any)
    meta.requestAll([changed], [changed], { folderName: '', accountName: '' })
    await meta.ready(changed, 200)
    expect(meta.infos.get(changed.href)?.title).toBe('新版本')
  })

  it('封面加载失败时改走在线补图', async () => {
    parseBufferMock.mockResolvedValue({ common: {}, format: {} } as any)
    const deps = makeDeps({
      search: vi.fn(async () => [{
        id: 'n1', title: '多年后', artist: '曾沛慈', album: '',
        cover: 'https://music.example/cover.jpg', duration: 0, source: 'netease',
      }]),
      fetchLyrics: vi.fn(async () => ({ rawLrc: '[00:00.00]在线歌词' })),
    })
    const meta = useDavAudioMeta(deps)
    const entry = audio()
    meta.requestAll([entry], [entry, lrc(), image()], { folderName: '普通话', accountName: '' })
    await meta.ready(entry, 200)
    expect(meta.infos.get(entry.href)?.coverKind).toBe('sidecar')
    meta.markImageFailed(entry.href)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(meta.infos.get(entry.href)?.coverKind).toBe('online')
  })
})
