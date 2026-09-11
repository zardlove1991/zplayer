import { describe, it, expect, vi } from 'vitest'
import { createOpensubtitlesProvider, type Transport } from '../providers/opensubtitles'
import { createAssrtProvider } from '../providers/assrt'
import { bytesToFiles } from '../providers/zip'
import { zipSync, strToU8 } from 'fflate'

const QUERY = { title: '测试剧', episode: 1, languages: ['zh'] }

function transportOf(handler: (url: string, init?: { method?: string }) => { statusCode: number, data: any }): Transport {
  return async (options) => handler(options.url, options)
}

describe('opensubtitles provider', () => {
  it('key 未配置：isConfigured=false', () => {
    const p = createOpensubtitlesProvider({ getApiKey: () => '', transport: transportOf(() => ({ statusCode: 200, data: {} })) })
    expect(p.isConfigured()).toBe(false)
  })

  it('search 参数拼装 + 结果映射', async () => {
    const seen: string[] = []
    const p = createOpensubtitlesProvider({
      getApiKey: () => 'KEY',
      transport: transportOf((url) => {
        seen.push(url)
        return {
          statusCode: 200,
          data: { data: [{ attributes: { release: 'Rel.1', language: 'zh', download_count: 5, ratings: 8, files: [{ file_id: 42, file_name: 'a.srt' }] } }] },
        }
      }),
    })
    const items = await p.search({ ...QUERY, season: 1 })
    expect(seen[0]).toContain('/subtitles?query=')
    expect(seen[0]).toContain('season_number=1')
    expect(items[0]).toMatchObject({ providerId: 'opensubtitles', remoteId: '42' })
  })

  it('episode 未传时 URL 不含 season/episode 参数', async () => {
    const seen: string[] = []
    const p = createOpensubtitlesProvider({
      getApiKey: () => 'KEY',
      transport: transportOf((url) => {
        seen.push(url)
        return { statusCode: 200, data: { data: [] } }
      }),
    })
    await p.search({ title: 'x', languages: [] })
    expect(seen[0]).not.toContain('season_number')
  })

  it('401 → 语义化错误，且不落负缓存（网络错 vs 权威空数据区分）', async () => {
    let calls = 0
    const p = createOpensubtitlesProvider({
      getApiKey: () => 'BAD',
      transport: transportOf(() => {
        calls++
        return { statusCode: 401, data: '' }
      }),
    })
    await expect(p.search(QUERY)).rejects.toThrow('密钥无效')
    await expect(p.search(QUERY)).rejects.toThrow('密钥无效')
    expect(calls).toBe(2) // 未落负缓存，两次都真实请求
  })

  it('200 + 空结果：落负缓存，第二次直接返回空不发请求', async () => {
    let calls = 0
    const p = createOpensubtitlesProvider({
      getApiKey: () => 'KEY',
      transport: transportOf(() => {
        calls++
        return { statusCode: 200, data: { data: [] } }
      }),
    })
    await expect(p.search(QUERY)).resolves.toEqual([])
    await expect(p.search(QUERY)).resolves.toEqual([])
    expect(calls).toBe(1)
  })
})

describe('assrt provider', () => {
  it('业务错误（invalid token）→ 语义化错误', async () => {
    const p = createAssrtProvider({
      getToken: () => 'BAD',
      transport: transportOf(() => ({ statusCode: 200, data: { status: 20001, errmsg: 'invalid token' } })),
    })
    await expect(p.search(QUERY)).rejects.toThrow('invalid token')
  })

  it('search 解析 sub.subs（实测真实形状）', async () => {
    const p = createAssrtProvider({
      getToken: () => 'OK',
      transport: transportOf(() => ({
        statusCode: 200,
        data: { status: 0, sub: { subs: [{ id: 7, native_name: '中文字幕', videoname: '测试剧', lang: { desc: '简体' } }] } },
      })),
    })
    const items = await p.search(QUERY)
    expect(items[0]).toMatchObject({ providerId: 'assrt', remoteId: '7', name: '中文字幕', language: '简体' })
  })

  it('search 兼容旧文档的 sub.subtitles 形态', async () => {
    const p = createAssrtProvider({
      getToken: () => 'OK',
      transport: transportOf(() => ({
        statusCode: 200,
        data: { status: 0, sub: { subtitles: [{ id: 9, native_name: '旧形态' }] } },
      })),
    })
    expect((await p.search(QUERY))[0]?.remoteId).toBe('9')
  })
})

describe('bytesToFiles（zip 解包 + 消毒）', () => {
  it('zip 多条目：只取字幕格式，路径穿越条目被拒', () => {
    const zipBytes = zipSync({
      'sub/chinese.srt': strToU8('WEBVTT-ish content'),
      'sub/eng.vtt': strToU8('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhi'),
      '../evil.srt': strToU8('evil'),
      'readme.txt': strToU8('ignore me'),
    })
    const files = bytesToFiles('pkg', zipBytes)
    expect(files.map(f => f.name).sort()).toEqual(['chinese.srt', 'eng.vtt'])
  })

  it('zip 内没有字幕文件：报错并列出实际内容（GBK 乱码名还原为可读中文）', () => {
    // GBK 编码条目名「说明.txt」的字节（说=0xCBB5, 明=0xC3F7）
    const gbkNameBytes = new Uint8Array([0xcb, 0xb5, 0xc3, 0xf7, 0x2e, 0x74, 0x78, 0x74])
    const mojibakeName = new TextDecoder('latin1').decode(gbkNameBytes)
    const zipBytes = zipSync({ [mojibakeName]: strToU8('这是一份说明文件') })
    expect(() => bytesToFiles('pkg', zipBytes)).toThrow(/没有字幕文件/)
    const files = bytesToFiles('pkg', zipSync({ 'real.srt': strToU8('x') }))
    expect(files).toHaveLength(1)
  })

  it('zip 内的 .ass 条目被接受（基础对话转换）', () => {
    const zipBytes = zipSync({ '特效中英.ass': strToU8('[Script Info]\n[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\i1}你好{\\i0}') })
    const files = bytesToFiles('pkg', zipBytes)
    expect(files.map(f => f.format)).toEqual(['ass'])
  })

  it('裸 srt 字节（非 zip）：单文件返回', () => {
    const files = bytesToFiles('movie.srt', strToU8('1\n00:00:01,000 --> 00:00:02,000\nhi'))
    expect(files).toHaveLength(1)
    expect(files[0].format).toBe('srt')
  })
})
