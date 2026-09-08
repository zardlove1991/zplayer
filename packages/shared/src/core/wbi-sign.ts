import md5 from 'md5'
import { http } from './http'

/**
 * B 站 WBI 反爬签名工具（共享）
 *
 * B 站新版风控要求所有 `/x/web-interface/...` 端点带 `w_rid`（md5 签名）+ `wts`（时间戳）。
 * 视频与音乐适配器都需要这套机制，避免重复实现。
 *
 * 使用示例：
 * ```ts
 * const data = await signedGet<any>('https://api.bilibili.com/x/web-interface/wbi/search/type', {
 *   keyword: '周杰伦',
 *   search_type: 'video',
 * })
 * ```
 */

const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
]

export const BILI_HEADERS: Record<string, string> = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
  'Referer': 'https://search.bilibili.com/',
  'Origin': 'https://search.bilibili.com',
}

// WBI key 拉取（/nav）不能带 Origin（GET 请求上非标准，触发 WAF），Referer 用主站
const BILI_NAV_HEADERS: Record<string, string> = {
  'User-Agent': BILI_HEADERS['User-Agent'],
  'Referer': 'https://www.bilibili.com/',
}

let cachedImgKey = ''
let cachedSubKey = ''
let keyTimestamp = 0
const KEY_TTL_MS = 3600 * 1000 // 1 hour

// in-flight 去重(2026-09 审计 5.3):冷启动并发调用只发一次 /nav
let wbiKeysInflight: Promise<{ imgKey: string; subKey: string }> | null = null

/** 清空 WBI key 缓存（签名被风控拒绝时重取用）。 */
export function invalidateWbiKeys(): void {
  cachedImgKey = ''
  cachedSubKey = ''
  keyTimestamp = 0
}

function getMixinKey(imgKey: string, subKey: string): string {
  const raw = imgKey + subKey
  return MIXIN_KEY_ENC_TAB.slice(0, 32).map(i => raw[i]).join('')
}

function safeEncode(val: string | number): string {
  return encodeURIComponent(String(val).replace(/[!'()*]/g, ''))
}

/**
 * 对参数表做 WBI 签名，返回带 wts + w_rid 的新对象
 */
export function wbiSign(
  params: Record<string, string | number>,
  imgKey: string,
  subKey: string,
): Record<string, string | number> {
  const mixinKey = getMixinKey(imgKey, subKey)
  const wts = Math.floor(Date.now() / 1000)
  const newParams: Record<string, string | number> = { ...params, wts }
  const sortedKeys = Object.keys(newParams).sort()
  const query = sortedKeys
    .map(k => `${safeEncode(k)}=${safeEncode(newParams[k])}`)
    .join('&')
  const w_rid = md5(query + mixinKey)
  return { ...newParams, w_rid }
}

/**
 * 从 B 站 /nav 接口拉取 wbi_img 并缓存 imgKey/subKey（1 小时）
 */
export async function getWbiKeys(): Promise<{ imgKey: string; subKey: string }> {
  if (cachedImgKey && cachedSubKey && (Date.now() - keyTimestamp < KEY_TTL_MS)) {
    return { imgKey: cachedImgKey, subKey: cachedSubKey }
  }
  if (wbiKeysInflight) return wbiKeysInflight

  wbiKeysInflight = (async () => {
    const { data } = await http<any>({
      url: 'https://api.bilibili.com/x/web-interface/nav',
      headers: BILI_NAV_HEADERS,
    })

    const wbiImg = data?.data?.wbi_img
    if (!wbiImg) throw new Error('WBI Key Fetch Failed')

    const imgUrl: string = wbiImg.img_url
    const subUrl: string = wbiImg.sub_url

    cachedImgKey = imgUrl.substring(imgUrl.lastIndexOf('/') + 1, imgUrl.lastIndexOf('.'))
    cachedSubKey = subUrl.substring(subUrl.lastIndexOf('/') + 1, subUrl.lastIndexOf('.'))
    keyTimestamp = Date.now()

    return { imgKey: cachedImgKey, subKey: cachedSubKey }
  })()
  try {
    return await wbiKeysInflight
  } finally {
    wbiKeysInflight = null
  }
}

// B 站风控拒绝码:w_rid 校验不过或触发风控,说明缓存 key 已失效
const WBI_RISK_CODES = new Set([-403, -412])

/**
 * 便捷 GET：自动应用 WBI 签名 + 通用 headers
 */
export async function signedGet<T = any>(
  baseUrl: string,
  params: Record<string, string | number>,
): Promise<{ data: T; statusCode: number }> {
  const attempt = async (): Promise<{ data: T; statusCode: number }> => {
    const { imgKey, subKey } = await getWbiKeys()
    const signed = wbiSign(params, imgKey, subKey)
    // URL 编码必须与 wbiSign 内 safeEncode 一致，否则 w_rid 校验不通过
    const qs = Object.entries(signed)
      .map(([k, v]) => `${safeEncode(k)}=${safeEncode(v)}`)
      .join('&')
    return http<T>({
      url: `${baseUrl}?${qs}`,
      headers: BILI_HEADERS,
    })
  }
  const first = await attempt()
  const code = (first.data as any)?.code
  if (!WBI_RISK_CODES.has(code)) return first
  // 风控拒绝(2026-09 审计 5.3):缓存 key 已失效,清掉重取后重签一次
  invalidateWbiKeys()
  return attempt()
}
