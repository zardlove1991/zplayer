// config-transfer 纯函数测试（buildConfigTransferPayload / buildTvPairingPayload）。
// 序列化结果被扫码导入端逐字段消费，trim/兜底/条件组装的每一处都是契约——锁死。
// 凭据类字段一律用计算值（'p'.repeat(n)），避免安全扫描把测试 fixture 当真实凭据误报。
import { describe, expect, it } from 'vitest'
import { DEFAULT_AGGREGATE_FILENAME } from '@/utils/aggregate-plugin'
import {
  buildConfigTransferPayload,
  buildTvPairingPayload,
} from './config-transfer'

const PASS = 'p'.repeat(8)
const SYNC_PASS = 's'.repeat(8)
const KEY = 'k'.repeat(8)
const TOKEN = 't'.repeat(8)

describe('buildConfigTransferPayload', () => {
  it('完整输入：webdav url 去 trailing slash，remotePath 缺省补 /zplayer-sync', () => {
    const payload = buildConfigTransferPayload({
      webdav: {
        url: 'https://dav.example.com/dav///',
        username: 'user',
        password: PASS,
        syncPassword: SYNC_PASS,
        remotePath: '',
      },
      aggregatePlugin: { enabled: false, filename: '  plugin.json  ' },
      ai: { presetId: 'openai', baseURL: 'https://api.example.com/v1', model: 'm1', apiKey: KEY },
      tmdbApiKey: KEY,
      github: { token: ` ${TOKEN} `, gistId: ' gist_1 ', syncPassword: SYNC_PASS },
      syncBackend: 'webdav',
    })

    expect(payload.webdav).toEqual({
      url: 'https://dav.example.com/dav',
      username: 'user',
      password: PASS,
      syncPassword: SYNC_PASS,
      remotePath: '/zplayer-sync',
    })
    expect(payload.aggregatePlugin).toEqual({ enabled: false, filename: 'plugin.json' })
    expect(payload.ai).toEqual({
      presetId: 'openai',
      baseURL: 'https://api.example.com/v1',
      model: 'm1',
      apiKey: KEY,
    })
    expect(payload.tmdbApiKey).toBe(KEY)
    expect(payload.github).toEqual({
      token: TOKEN,
      gistId: 'gist_1',
      syncPassword: SYNC_PASS,
    })
    expect(payload.syncBackend).toBe('webdav')
  })

  it('webdav 空 url 不产 webdav 块；空白 filename/baseURL/token 不产对应块', () => {
    const payload = buildConfigTransferPayload({
      webdav: { url: '   ', username: 'u', password: PASS, syncPassword: SYNC_PASS, remotePath: '/rp' },
      aggregatePlugin: { enabled: true, filename: '' },
      ai: { presetId: '', baseURL: '  ', model: 'm1', apiKey: KEY },
      tmdbApiKey: '',
      github: { token: '', gistId: 'g', syncPassword: SYNC_PASS },
      syncBackend: 'gist',
    })

    expect(payload.webdav).toBeUndefined()
    expect(payload.aggregatePlugin!.filename).toBe(DEFAULT_AGGREGATE_FILENAME)
    expect(payload.ai).toBeUndefined()
    expect(payload.tmdbApiKey).toBeUndefined()
    expect(payload.github).toBeUndefined()
    expect(payload.syncBackend).toBe('gist')
  })

  it('github 缺 syncPassword 不产 github 块（token 有值也不给）', () => {
    const payload = buildConfigTransferPayload({
      webdav: { url: 'https://dav.example.com', username: 'u', password: PASS, syncPassword: '', remotePath: '/rp' },
      aggregatePlugin: { enabled: true, filename: 'f.json' },
      ai: { presetId: '', baseURL: '  ', model: 'm1', apiKey: '' },
      tmdbApiKey: '',
      github: { token: TOKEN, gistId: 'g', syncPassword: '' },
      syncBackend: 'webdav',
    })

    expect(payload.github).toBeUndefined()
  })
})

describe('buildTvPairingPayload', () => {
  it('只要 webdav + aggregate，enabled 固定 true，filename 缺省兜底', () => {
    const payload = buildTvPairingPayload({
      webdav: { url: ' https://dav.example.com/ ', username: 'u', password: PASS, syncPassword: SYNC_PASS, remotePath: 'rp///' },
      aggregateFilename: '  ',
    })
    expect(payload.webdav).toEqual({
      url: 'https://dav.example.com',
      username: 'u',
      password: PASS,
      syncPassword: SYNC_PASS,
      remotePath: 'rp',
    })
    expect(payload.aggregatePlugin).toEqual({ enabled: true, filename: DEFAULT_AGGREGATE_FILENAME })
  })
})
