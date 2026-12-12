// apps/cli/src/redact.ts
// URL 凭据脱敏（spec §10.3）。表格输出默认只显示 host 由 render-table 另行处理。
const SECRET_QUERY_RE = /([?&](?:token|key|sign|auth|password|secret|drpy_token|SecurityKey|apikey|api_key)=)[^&#]*/gi

/** 内嵌凭据（scheme://user:password@host）：整段 userinfo 打码。WebDAV / 采集站地址常见。 */
const USERINFO_RE = /(https?:\/\/)[^\s/@"']+@/gi

export function redactUrl(url: string): string {
  return url.replace(SECRET_QUERY_RE, '$1***').replace(USERINFO_RE, '$1***@')
}

const URL_RE = /https?:\/\/[^\s<>"')\]]+/g

export function redactText(text: string): string {
  return text.replace(URL_RE, m => redactUrl(m))
}
