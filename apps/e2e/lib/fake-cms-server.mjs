// E2E 假 CMS + 假媒体服务（node:http，零依赖）。端点契约对齐 t1-json 适配器：
//   /vod?ac=class|videolist|detail + /v/*.m3u8（#EXT-X-ENDLIST VOD）+ /v/*.ts 分片
import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const FIXTURES = path.join(here, '..', 'fixtures')

export const FAKE_KEYWORD = 'ZplayerE2E测试影片'
export const FAKE_VIDEO_ID = 'fake_vod_1'
const SEG_COUNT = 6

function buildPlaylist(baseUrl) {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:1', '#EXT-X-PLAYLIST-TYPE:VOD']
  for (let i = 1; i <= SEG_COUNT; i++) {
    lines.push('#EXTINF:1.0,', `${baseUrl}/v/seg${i}.ts`)
  }
  lines.push('#EXT-X-ENDLIST')
  return lines.join('\n') + '\n'
}

export async function startFakeCmsServer() {
  const segPath = path.join(FIXTURES, 'seg1.ts')
  if (!existsSync(segPath)) {
    throw new Error('fixtures/seg1.ts 缺失：先跑 pnpm --filter @zplayer/e2e gen-fixture')
  }
  const segBytes = readFileSync(segPath)
  const video = {
    vod_id: FAKE_VIDEO_ID,
    vod_name: FAKE_KEYWORD,
    vod_pic: '',
    type_name: '测试',
    vod_year: '2026',
    vod_remarks: '更新至第2集',
    vod_content: 'E2E 用假影片',
    vod_time: '2026-11-07',
    vod_score: '8.0',
    vod_play_from: '线路一',
    vod_play_url: '',
  }

  const server = createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    const json = (body, status = 200) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      })
      res.end(JSON.stringify(body))
    }
    const seg = () => {
      res.writeHead(200, {
        'Content-Type': 'video/mp2t',
        'Content-Length': String(segBytes.length),
        'Access-Control-Allow-Origin': '*',
      })
      res.end(segBytes)
    }
    const playlist = () => {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Access-Control-Allow-Origin': '*' })
      res.end(buildPlaylist(base))
    }
    try {
      if (u.pathname === '/vod' && u.searchParams.get('ac') === 'class') {
        json({ class: [{ type_id: 1, type_name: '测试分类' }] })
        return
      }
      if (u.pathname === '/vod' && u.searchParams.get('ac') === 'videolist') {
        const wd = u.searchParams.get('wd')
        const list = wd ? (wd === FAKE_KEYWORD ? [video] : []) : [video]
        json({ page: 1, pagecount: 1, total: 1, list })
        return
      }
      if (u.pathname === '/vod' && u.searchParams.get('ac') === 'detail') {
        video.vod_play_url = `第1集$${base}/v/ep1.m3u8#第2集$${base}/v/ep2.m3u8`
        json({ list: [video] })
        return
      }
      if (/\.m3u8$/.test(u.pathname)) {
        playlist()
        return
      }
      if (/\/v\/seg\d+\.ts$/.test(u.pathname)) {
        seg()
        return
      }
      json({ code: 404, msg: 'not found' }, 404)
    }
    catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain' })
      res.end(String(err))
    }
  })

  server.listen(0, '127.0.0.1')
  await new Promise(r => server.once('listening', r))
  const base = `http://127.0.0.1:${server.address().port}`
  return { server, port: server.address().port, base, close: () => new Promise(r => server.close(r)) }
}
