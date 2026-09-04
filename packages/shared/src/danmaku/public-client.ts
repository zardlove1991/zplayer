import type { DanmakuClient, DanmakuItem, MatchRequest, MatchResponse } from './types'

/** 弹弹play 协议 v2 公共 API 客户端(huanxd-/danmu_api / fc.lyz05.cn / dmku.hls.one 等) */
export function createPublicDanmakuClient(options: {
  baseUrl: string
  token?: string
  fetchImpl?: typeof fetch
}): DanmakuClient {
  const base = options.baseUrl.replace(/\/+$/, '')
  const token = options.token ?? '87654321'
  const fetchImpl = options.fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : undefined)

  if (!fetchImpl) {
    throw new Error('createPublicDanmakuClient: 需要 fetch 实现(端内传入)')
  }
  const f: typeof fetch = fetchImpl

  function endpoint(path: string): string {
    // huangxd-/danmu_api 约定鉴权 token 在路径首段:/{token}/api/...
    // 没设 token 时省略(部分公共端点不强制)
    return token ? `${base}/${token}${path}` : `${base}${path}`
  }

  async function match(req: MatchRequest): Promise<MatchResponse> {
    try {
      const res = await f(endpoint('/api/v2/match'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: req.fileName,
          fileHash: req.fileHash ?? '',
          fileSize: req.fileSize ?? 0,
          videoDuration: Math.floor(req.videoDuration ?? 0),
          matchMode: req.matchMode ?? 'onlyName',
        }),
      })
      if (!res.ok) return { isMatched: false, errorMessage: `HTTP ${res.status}` }
      return await res.json() as MatchResponse
    }
    catch (e) {
      return { isMatched: false, errorMessage: e instanceof Error ? e.message : String(e) }
    }
  }

  async function fetchComments(matchId: string): Promise<DanmakuItem[]> {
    try {
      // ?format=dplayer 返回 DPlayer 兼容格式({code, data: [{time, type, color, author, text}]})
      const res = await f(`${endpoint('/api/v2/comment')}/${encodeURIComponent(matchId)}?format=dplayer&duration=0`)
      if (!res.ok) return []
      const json = await res.json() as { code?: number, data?: Array<{
        time: number, type?: number, color?: number, author?: string, text: string
      }> }
      if (json.code !== 0 || !Array.isArray(json.data)) return []
      return json.data.map(d => ({
        time: Number(d.time) || 0,
        type: Number(d.type) || 0,
        color: Number(d.color) || 0xffffff,
        author: String(d.author || ''),
        text: String(d.text || ''),
      }))
    }
    catch {
      return []
    }
  }

  return {
    async matchByName(name, durationSec) {
      const resp = await match({
        fileName: name,
        videoDuration: durationSec,
        matchMode: 'onlyName',
      })
      if (!resp.isMatched || !resp.matchId) return null
      return String(resp.matchId)
    },

    async getComments(matchId) {
      return fetchComments(matchId)
    },

    async sendComment() {
      // 公共 API 通常不支持发送(只读),返回 false 让端决定是否 fallback 到本地
      return false
    },
  }
}
