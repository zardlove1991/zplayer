/**
 * novel 跨页参数解码。
 *
 * 规则书源的 bookId 是完整 URL（如 https://www.xxx.cc/biquge/0_186/），各入口页
 * 跳转时都经 encodeURIComponent 编进 query；uni-app APP 端 onLoad 不自动解码，
 * 编码态 URL 原样喂给原生网络层会报
 * 「request:fail Expected URL scheme 'http' or 'https' but was 'file'」。
 * H5 端因 /__proxy/ 中间件会解码一次而侥幸可用，APP 直连无此兜底。
 *
 * 只解「编码态 URL」（https%3A 开头），最多 3 层——旧书架/历史数据可能在编码态
 * 基础上又编码过一次；已解码值与纯路径 bookId 原样返回。
 */
export function safeDecodeNovelId(v: string | undefined | null): string {
  let out = String(v ?? '')
  for (let i = 0; i < 3 && /^https?%3A/i.test(out); i++) {
    try {
      out = decodeURIComponent(out)
    }
    catch {
      break
    }
  }
  return out
}
