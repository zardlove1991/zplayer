// 报告可 diff 性（spec：确定性输出）：sourceObs 必须按输入（订阅声明）顺序排列，
// 不按完成顺序。worker 内副作用 push 会丢弃 parallelWithLimit 的有序返回值，
// 同一批源两次运行的观测顺序随完成时序漂移 → diff 出虚假块移动。
import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { installNodePlatformHttp } from '../src/platform/node-fetch-client'
import { runCli, defaultIo } from '../src/commands/probe'

installNodePlatformHttp()

let server: Server
let base = ''
const lines: string[] = []
const io = { ...defaultIo, stdout: (s: string) => lines.push(s), stderr: () => {} }

const T1_VIDEO = { vod_id: 9, vod_name: '测试剧', vod_remarks: '全12集' }
const KEYS = ['aaa', 'mmm', 'zzz'] // 输入序；mmm 最慢，完成序必为 aaa → zzz → mmm

beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    const json = (b: any) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(b))
    }
    if (u.pathname === '/tvbox.json') {
      json({
        sites: KEYS.map(k => ({ key: k, name: `源${k}`, type: 1, api: `${base}/${k}` })),
      })
      return
    }
    const key = u.pathname.slice(1) // /aaa → aaa
    if (!KEYS.includes(key)) {
      res.writeHead(404)
      res.end()
      return
    }
    const respond = () => {
      if (u.searchParams.get('ac') === 'class') json({ class: [{ type_id: 1, type_name: '剧情' }] })
      else if (u.searchParams.get('ac') === 'detail') json({ list: [{ ...T1_VIDEO, vod_play_from: 'L1', vod_play_url: `第1集$${base}/1.m3u8` }] })
      else json({ page: 1, pagecount: 1, total: 1, list: [T1_VIDEO] })
    }
    // 中间的源慢 60ms：并发 8 下三个源同时起，完成序必乱（aaa/zzz 先落，mmm 最后）
    if (key === 'mmm') setTimeout(respond, 60)
    else respond()
  })
  await new Promise<void>(r => server.listen(0, () => r()))
  base = `http://127.0.0.1:${(server.address() as any).port}`
  process.env.ZPLAYER_CLI_CONFIG_DIR = `/tmp/zp-order-${Date.now()}`
  await runCli(['source', 'add', `${base}/tvbox.json`, '--name', 'order'], io)
})

afterAll(async () => {
  await new Promise<void>(r => server.close(() => r()))
  delete process.env.ZPLAYER_CLI_CONFIG_DIR
})

describe('报告确定性', () => {
  it('source 顺序 = 订阅输入序，不随完成顺序漂移', async () => {
    lines.length = 0
    const code = await runCli(['probe', '--from', 'subscription', '--json'], io)
    expect(code).toBe(0)
    const report = JSON.parse(lines.join(''))
    const ids = report.observations
      .filter((o: any) => o.entity === 'source' && o.domain === 'video')
      .map((o: any) => o.sourceId)
    expect(ids).toHaveLength(3)
    // 三个 sourceId 都含订阅 key；相对顺序必须与输入一致
    const ordered = KEYS.map(k => ids.find((id: string) => id.includes(k)))
    expect(ids).toEqual(ordered)
    expect(ordered[0]!.includes('aaa')).toBe(true)
    expect(ordered[2]!.includes('zzz')).toBe(true)
  })
})
