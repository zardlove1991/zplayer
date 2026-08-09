// packages/shared/src/weather/composables/locate.ts
// IP 自动定位（mobile + desktop 共享）。
// 定位为近似值（各库可能不一致），调用方自行决定是直接应用还是弹窗确认。
import { CITY_LIST, matchCity } from '../data/city-list'
import type { WeatherCity } from '../types'

/** 定位城市：先 myip.ipip.net（HTTPS 文本接口），失败再降级 ip-api.com。
 *  - myip.ipip.net：https，如 "当前 IP：x 来自于：中国 江苏 扬州 联通"
 *  - ip-api.com：免费版仅 HTTP；桌面端走主进程 IPC（无混合内容/Origin 限制），
 *    其他平台（H5/APP）用普通 fetch 兜底，失败静默返回 null。
 */
export async function locateCity(): Promise<WeatherCity | null> {
  // 1) myip.ipip.net
  try {
    const resp = await fetch('https://myip.ipip.net', { signal: AbortSignal.timeout(6000) })
    if (resp.ok) {
      const text = await resp.text()
      const m = text.match(/来自于：中国\s+(\S+)\s+(\S+)/)
      if (m) {
        const hit = matchCity(m[1], m[2]) || matchCity(m[1], m[1])
        if (hit) return hit
      }
    }
  }
  catch { /* 继续降级 */ }

  // 2) ip-api.com（HTTP，免费版 HTTPS 返回 403）
  try {
    const url = 'http://ip-api.com/json/?lang=zh-CN&fields=status,regionName,city'
    let statusCode = 0
    let body: any = null
    const ipc = typeof window !== 'undefined' && (window as any).electronAPI?.invoke
    if (ipc) {
      const res = await (window as any).electronAPI.invoke('zplayer:fetch', { url, method: 'GET', timeout: 6000 })
      statusCode = res?.statusCode ?? 0
      body = typeof res?.data === 'string' ? JSON.parse(res.data) : res?.data
    }
    else {
      const resp = await fetch(url, { signal: AbortSignal.timeout(6000) })
      statusCode = resp.status
      body = await resp.json()
    }
    if (statusCode !== 200 || body?.status !== 'success') return null
    const region = String(body.regionName || '')
    const cityName = String(body.city || '')
    let hit = matchCity(region, cityName)
    if (!hit) hit = matchCity(region, region)
    if (!hit) {
      const province = CITY_LIST.find((p) => region.includes(p.name) || p.name.includes(region.replace(/省|市/, '')))
      if (province && province.cities.length) hit = { province: province.name, city: province.cities[0] }
    }
    if (hit) return hit
  }
  catch { /* 定位失败 */ }

  return null
}
