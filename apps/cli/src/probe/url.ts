// apps/cli/src/probe/url.ts
// 探针共享的 URL 工具（video/live 两域共用——此前两文件各抄一份，
// 修一处漏一处会造成跨域行为漂移：cleartext 判定影响 --strict-mobile，hostOf 影响每主机限流键）。

export function hostOf(url: string): string {
  try {
    return new URL(url).host
  }
  catch {
    return url
  }
}

export function isCleartext(url: string): boolean {
  try {
    return new URL(url).protocol === 'http:'
  }
  catch {
    return false
  }
}
