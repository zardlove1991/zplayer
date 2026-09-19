// pansou client 真机冒烟脚本（开发期诊断用，不进测试管线）：
//   npx tsx scripts/pan-smoke.mts [baseURL]
// 用 Node fetch 实现临时 PlatformHttp，直连本地 pansou 实例验证信封解析 / 健康检查 / 搜索链路。
import { setPlatformHttp } from '../src/core'
import { panHealth, panSearch } from '../src/pan/client'
import type { HttpRequestOptions, HttpResponse } from '../src/core'

const baseURL = process.argv[2] ?? 'http://localhost:18888'

const client = {
  async request<T>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    const res = await fetch(options.url, {
      method: options.method ?? 'GET',
      headers: options.headers,
      body: options.data !== undefined ? JSON.stringify(options.data) : undefined,
    })
    const text = await res.text()
    let data: any = text
    try { data = JSON.parse(text) }
    catch { /* HTML 错误页等保持 string，验证 parse 分支 */ }
    return { statusCode: res.status, data }
  },
  async get<T>(url: string, opts?: any) { return (await this.request({ url, method: 'GET', ...opts })).data as T },
  async post<T>(url: string, data?: any, opts?: any) { return (await this.request({ url, method: 'POST', data, ...opts })).data as T },
}

setPlatformHttp({
  client: client as any,
  proxyUrl: u => u,
  proxyResourceUrl: u => u,
})

const config = { baseURL, token: process.env.PANSOU_TOKEN ?? '' }

console.log('[1] health →', await panHealth(config))

try {
  const res = await panSearch(config, '测试', { src: 'plugin', timeout: 60_000 })
  console.log('[2] search OK → total:', res.total, '| results:', res.results.length, '| merged keys:', Object.keys(res.mergedByType ?? {}))
}
catch (err: any) {
  console.log('[2] search 失败（预期内也可能是鉴权/网络）→ kind:', err.kind, '| message:', err.message)
}
