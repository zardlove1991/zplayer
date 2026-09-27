// packages/shared/src/core/url.ts
// 用户手输服务地址的规范化（pan / torrent-search 共用）。
// 自建服务常见 host:port 明文写法：缺协议补 http://；仅放行 http/https（Mimosa 安全约束 +
// 防止 javascript:/file: 等被 HttpClient 发出）。不设私网黑名单——用户自建服务常见
// 127.0.0.1 / 局域网地址（pansou、bitmagnet、Prowlarr 都是这个形态）。

export interface NormalizeHttpBaseOptions {
  /** 地址为空时抛错的文案（调用方带业务语境，如「未配置网盘搜索服务地址」） */
  emptyMessage?: string
}

/**
 * 规范化服务地址：去空白与尾部 /、缺协议时补 http://、仅放行 http/https。
 * @throws Error 地址为空（文案取 emptyMessage）或协议非法
 */
export function normalizeHttpBaseUrl(input: string, opts: NormalizeHttpBaseOptions = {}): string {
  let url = input.trim().replace(/\/+$/, '')
  if (!url) throw new Error(opts.emptyMessage || '服务地址不能为空')
  if (!/^https?:\/\//i.test(url)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(url)) {
      throw new Error('服务地址仅支持 http/https 协议')
    }
    url = `http://${url}`
  }
  return url
}
