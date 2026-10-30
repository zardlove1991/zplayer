import { createServer, type Server } from 'node:http'
import { encryptSnapshot, encryptSnapshotGzip } from '@zplayer/shared/cli-kit'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { installNodePlatformHttp } from '../src/platform/node-fetch-client'
import { createWebdavProvider, type WebdavProviderConfig } from '../src/providers/webdav'

installNodePlatformHttp()

let server: Server
let base = ''

const plainSnapshot = {
  version: 2,
  deviceId: 'test',
  exportedAt: Date.now(),
  stores: {
    site: {
      sites: [
        { id: 's1', name: '快照源', url: 'https://snap.example/vod', type: 't1', enabled: true },
        { id: 's2', name: '停用源', url: 'https://snap2.example/vod', type: 't0', enabled: false },
        { id: 'bad', name: '脏', url: '', type: 't1' },
      ],
    },
  },
}

// 非 http(s) url（ftp:）必须被拒——与 builtin/注入脚本同走 sanitizeSiteEntries 的 ^https?:// 口径
const dirtyUrlSnapshot = {
  version: 2,
  deviceId: 'test',
  exportedAt: Date.now(),
  stores: {
    site: {
      sites: [
        { id: 'ftp1', name: 'FTP源', url: 'ftp://ftp.example/vod', type: 't1' },
        { id: 'ok1', name: '正常源', url: 'https://ok.example/vod', type: 't1' },
      ],
    },
  },
}

beforeAll(async () => {
  const cipherV1 = await encryptSnapshot('pass123', JSON.stringify(plainSnapshot))
  const cipherV2 = await encryptSnapshotGzip('pass123', JSON.stringify(plainSnapshot))
  server = createServer((req, res) => {
    const auth = req.headers.authorization ?? ''
    if (req.url?.includes('/locked/') && auth !== `Basic ${Buffer.from('u:p').toString('base64')}`) {
      res.writeHead(401)
      res.end()
      return
    }
    const send = (body: string) => {
      res.writeHead(200, { 'content-type': 'application/octet-stream' })
      res.end(body)
    }
    if (req.url?.includes('/plain/zplayer-sync.json')) send(JSON.stringify(plainSnapshot))
    else if (req.url?.includes('/dirty2/zplayer-sync.json')) send(JSON.stringify(dirtyUrlSnapshot))
    else if (req.url?.includes('/v1/zplayer-sync.json')) send(cipherV1)
    else if (req.url?.includes('/v2/zplayer-sync.json')) send(cipherV2)
    else if (req.url?.includes('/locked/zplayer-sync.json')) send(JSON.stringify(plainSnapshot))
    else { res.writeHead(404); res.end() }
  })
  await new Promise<void>(r => server.listen(0, () => r()))
  base = `http://127.0.0.1:${(server.address() as any).port}`
})

afterAll(async () => {
  await new Promise<void>(r => server.close(() => r()))
})

function p(subPath: string, creds: { username?: string, password?: string, syncPassword?: string } = {}) {
  const cfg: WebdavProviderConfig = { endpoint: `${base}/${subPath}/`, remotePath: '/', ...creds }
  return createWebdavProvider(cfg)
}

const loadOpts = { refresh: true, timeoutMs: 5000, credentials: {} }

describe('webdav provider', () => {
  it('明文快照直读；脏条目丢弃；enabled 透传；live 恒空 + note', async () => {
    const { pack, notes } = await p('plain').load(loadOpts)
    const video = pack.domains.video ?? []
    expect(video).toHaveLength(2)
    expect(video.find(v => v.id === 's2')?.enabled).toBe(false)
    expect(notes.join(' ')).toMatch(/直播源不在同步快照内/)
    expect(pack.domains.live ?? []).toEqual([])
  })

  it('非 http(s) url（ftp:）条目拒绝——与 builtin 同一 sanitize 口径，不接受任意字符串 url', async () => {
    const { pack, notes } = await p('dirty2').load(loadOpts)
    const video = pack.domains.video ?? []
    expect(video).toHaveLength(1)
    expect(video[0]?.id).toBe('ok1')
    expect(notes.join(' ')).toMatch(/脏条目 1 个丢弃/)
  })

  it('v1/v2 加密快照带密码解密成功', async () => {
    const v1 = await p('v1', { syncPassword: 'pass123' }).load(loadOpts)
    const v2 = await p('v2', { syncPassword: 'pass123' }).load(loadOpts)
    expect((v1.pack.domains.video ?? []).length).toBe(2)
    expect((v2.pack.domains.video ?? []).length).toBe(2)
  })

  it('加密快照缺密码 → ProviderError（文案含同步密码）', async () => {
    await expect(p('v1').load(loadOpts)).rejects.toThrow(/同步密码/)
  })

  it('401 无凭据 → ProviderError；带 Basic 凭据成功', async () => {
    await expect(p('locked').load(loadOpts)).rejects.toThrow(/401/)
    const ok = await p('locked', { username: 'u', password: 'p' }).load(loadOpts)
    expect(ok.pack.domains.video).toBeDefined()
  })

  it('404 → ProviderError', async () => {
    await expect(p('404').load(loadOpts)).rejects.toThrow(/404/)
  })
})
