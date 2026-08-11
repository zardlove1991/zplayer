/**
 * Plugin runtime end-to-end tests.
 * Tests: mountPlugin → MusicFreeAdapter → search / getStreamUrl / getLyrics
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { mountPlugin, mountPluginSync, sha256, type MountedPlugin } from '../sandbox'
import { MusicFreeAdapter } from '../MusicFreeAdapter'
import { createAxiosShim } from '../axiosShim'
import { setPlatformHttp, type HttpClient, type HttpRequestOptions, type HttpResponse } from '@zplayer/shared/core'
import { createHash } from 'node:crypto'
import fs from 'fs'
import path from 'path'

// Read the demo plugin
const demoPluginCode = fs.readFileSync(
  path.resolve(__dirname, '../../plugins-samples/fake-demo.js'),
  'utf8',
)

// Mock HttpClient for testing (avoids needing PlatformHttp injection)
// 泛型方法需显式 <T> 泛型以满足 HttpClient 接口签名
const mockHttpClient: HttpClient = {
  get: async <T = any>(url: string, opts?: any): Promise<T> => ({ data: 'mock-get-response' as T, statusCode: 200 } as T),
  post: async <T = any>(url: string, data?: any, opts?: any): Promise<T> => ({ data: 'mock-post-response' as T, statusCode: 200 } as T),
  request: async <T = any>(opts: HttpRequestOptions): Promise<HttpResponse<T>> => {
    // 根据方法返回不同数据，匹配测试期望
    if (opts.method === 'GET') {
      return { data: 'mock-get-response' as T, statusCode: 200 }
    }
    if (opts.method === 'POST') {
      return { data: 'mock-post-response' as T, statusCode: 200 }
    }
    return { data: 'mock-response' as T, statusCode: 200 }
  },
}

// 在所有测试前注入 mock HttpClient
beforeAll(() => {
  setPlatformHttp({
    client: mockHttpClient,
    proxyUrl: (url: string) => url,
    proxyResourceUrl: (url: string) => url,
  })
})

describe('Plugin Runtime', () => {
  describe('mountPlugin', () => {
    it('should mount a valid plugin', async () => {
      const plugin = await mountPlugin(demoPluginCode, 'fake-demo.js')
      expect(plugin.platform).toBe('fakedemo')
      expect(plugin.version).toBe('0.0.1')
      expect(plugin.raw).toBeDefined()
      expect(typeof plugin.raw.search).toBe('function')
    })

    it('should throw for invalid plugin (no platform)', async () => {
      const badCode = `module.exports = { version: '1.0.0' }`
      await expect(mountPlugin(badCode, 'bad.js')).rejects.toThrow('缺少必需的 "platform" 字段')
    })

    it('should throw for syntax error', async () => {
      const badCode = `module.exports = { platform: 'x', syntax error }`
      await expect(mountPlugin(badCode, 'bad.js')).rejects.toThrow('插件解析失败')
    })

    it('should compute a hash', async () => {
      const plugin = await mountPlugin(demoPluginCode, 'fake-demo.js')
      expect(plugin.hash).toBeDefined()
      expect(plugin.hash.length).toBeGreaterThan(0)
      // SHA-256 is 64 hex chars
      expect(plugin.hash).toMatch(/^[a-f0-9]{64}$/)
      // 与 Node crypto 交叉验证（锁定纯 JS SHA-256 实现正确性，防止回归）
      const expected = createHash('sha256').update(demoPluginCode, 'utf8').digest('hex')
      expect(plugin.hash).toBe(expected)
    })

    it('导出的 sha256() 与 mountPlugin 算出的 hash 同源（aggregate-plugin 去重依赖此等价）', async () => {
      // aggregate-plugin/index.ts 用同步 sha256(code) 跟 existing.hash 比对去重，
      // existing.hash 来自 installPlugin 内部的 mountPlugin —— 两者必须相等，
      // 否则会退回 fcf5172 之前的「每次都卸载重装」回归 bug。
      const plugin = await mountPlugin(demoPluginCode, 'fake-demo.js')
      expect(sha256(demoPluginCode)).toBe(plugin.hash)
    })
  })

  describe('MusicFreeAdapter', () => {
    let adapter: MusicFreeAdapter

    beforeAll(async () => {
      const plugin = await mountPlugin(demoPluginCode, 'fake-demo.js')
      adapter = new MusicFreeAdapter(plugin)
    })

    it('should expose source and display name', () => {
      expect(adapter.source).toBe('fakedemo')
      expect(adapter.getDisplayName()).toBe('fakedemo')
    })

    it('should search and return MusicSong[]', async () => {
      const results = await adapter.search('hello')
      expect(results).toHaveLength(2)
      expect(results[0].id).toBe('demo-1')
      expect(results[0].title).toContain('hello')
      expect(results[0].artist).toBe('Demo Artist')
      expect(results[0].source).toBe('fakedemo')
    })

    it('should search with pagination', async () => {
      const result = await adapter.searchPage('world', 1)
      expect(result.songs).toHaveLength(2)
      expect(result.isEnd).toBe(true)
    })

    it('should get stream URL', async () => {
      const url = await adapter.getStreamUrl('demo-1', 'standard')
      expect(url).toContain('demo-1')
      expect(url).toContain('.mp3')
    })

    it('should get lyrics', async () => {
      const lyrics = await adapter.getLyrics('demo-1')
      expect(lyrics.rawLrc).toContain('Demo lyrics')
      expect(lyrics.translation).toContain('翻译歌词')
    })

    it('should get song by id', async () => {
      const song = await adapter.getSongById('demo-1')
      expect(song.id).toBe('demo-1')
      expect(song.title).toContain('demo-1')
    })

    it('should get top lists', async () => {
      const playlists = await adapter.getTopLists()
      expect(playlists.length).toBeGreaterThan(0)
      expect(playlists[0].name).toBe('Hot Songs')
    })

    it('should get album songs', async () => {
      const songs = await adapter.getAlbumSongs('album-1')
      expect(songs).toHaveLength(2)
      expect(songs[0].title).toContain('Album Track')
    })

    it('should get playlist songs', async () => {
      const songs = await adapter.getPlaylistSongs('sheet-1')
      expect(songs).toHaveLength(2)
      expect(songs[0].title).toContain('Playlist Track')
    })
  })

  describe('AxiosShim', () => {
    it('should create an axios-like instance', () => {
      const axios = createAxiosShim(mockHttpClient)
      expect(typeof axios.get).toBe('function')
      expect(typeof axios.post).toBe('function')
      expect(typeof axios).toBe('function') // callable
    })

    it('should handle GET requests', async () => {
      const axios = createAxiosShim(mockHttpClient)
      const response = await axios.get('https://example.com/api', {
        params: { q: 'test' },
      })
      expect(response.status).toBe(200)
      expect(response.data).toBe('mock-get-response')
    })

    it('should handle POST requests', async () => {
      const axios = createAxiosShim(mockHttpClient)
      const response = await axios.post('https://example.com/api', { key: 'value' })
      expect(response.status).toBe(200)
      expect(response.data).toBe('mock-post-response')
    })

    it('should build URL with params', async () => {
      const axios = createAxiosShim(mockHttpClient)
      await axios.get('https://example.com/api', {
        params: { q: 'hello', page: 1 },
      })
      // If no throw, URL building works
    })
  })

  describe('Axios .default interop (official tsc-compiled plugins)', () => {
    it('should make axios.default.get work inside a mounted plugin', async () => {
      // Official MusicFree plugins are compiled by tsc and call
      // `axios.default.get/post` instead of `axios.get/post`. The sandbox must
      // set `.default` on the axios shim (a function) or these calls throw
      // "Cannot read properties of undefined (reading 'get')".
      const code = `
        module.exports = {
          platform: 'axiosdefault',
          version: '1.0.0',
          async search() {
            const axios = require('axios')
            const res = await axios.default.get('https://example.com/api', { params: { q: 'hello' } })
            return [{ id: String(res.data), title: 't', artist: 'a', duration: 0, album: '' }]
          },
        }
      `
      const plugin = mountPluginSync(code, 'axios-default.js')
      expect(typeof plugin.raw.search).toBe('function')
      const results = await plugin.raw.search('hello')
      expect(Array.isArray(results)).toBe(true)
      expect(results[0].id).toBe('mock-get-response')
    })
  })
})
