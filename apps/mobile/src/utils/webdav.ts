// apps/mobile/src/utils/webdav.ts
// mobile 端 WebDAV 客户端（数据同步用）。H5 走 /__proxy/ 代理绕 CORS，APP 直连 uni.request。
// 跟 feature/video-cache-resume 分支的 webdav.ts（plus.android HttpURLConnection，视频缓存上传专用）不同，
// 本文件面向数据同步：传的是 KB 级 JSON，用 uni.request 即可，不需要原生流式上传。

import type { WebDAVConfig } from '@zplayer/shared/core'
import type {SyncBackendConfig, SyncTransport} from '@zplayer/shared/sync';
import { createGistTransport, scheduleSync,   utf8ToBase64 } from '@zplayer/shared/sync'
import { useSettingStore } from '@zplayer/shared/video'
import { proxyUrl } from '@/api/http'

/** Basic Auth header：`Basic <base64(user:pass)>`。 */
export function basicAuth(config: WebDAVConfig): string {
  return `Basic ${utf8ToBase64(`${config.username}:${config.password}`)}`
}

/** 拼完整请求 URL：base + remotePath（中文不编码）+ encodeURIComponent(filename)。 */
export function buildWebDAVUrl(config: WebDAVConfig, filename: string): string {
  return `${config.url}${config.remotePath}/${encodeURIComponent(filename)}`
}

/**
 * 测试 WebDAV 连接（OPTIONS）。成功 true，失败抛 Error 带 message。
 * H5 走 proxyUrl → /__proxy/ 代理绕 CORS；APP 端 uni.request 直连（无 CORS）。
 */
export async function testWebDAV(config: WebDAVConfig): Promise<boolean> {
  if (!config.url) throw new Error('请填写 WebDAV 地址')

  const target = `${config.url}${config.remotePath}`
  const result = await uniRequestRaw({
    url: proxyUrl(target),
    method: 'OPTIONS',
    headers: { Authorization: basicAuth(config) },
    timeout: 10000,
  })

  if (result.statusCode >= 200 && result.statusCode < 300) return true
  if (result.statusCode === 401) throw new Error('账号或密码错误')
  if (result.statusCode === 403) throw new Error('无访问权限')
  throw new Error(`连接失败 HTTP ${result.statusCode}`)
}

/** PUT 上传文本（JSON 快照）。成功 true，失败抛 Error。 */
export async function putWebDAVText(
  config: WebDAVConfig,
  filename: string,
  content: string,
): Promise<boolean> {
  const result = await uniRequestRaw({
    url: proxyUrl(buildWebDAVUrl(config, filename)),
    method: 'PUT',
    headers: {
      Authorization: basicAuth(config),
      'Content-Type': 'application/json; charset=utf-8',
    },
    data: content,
    timeout: 15000,
  })

  if (result.statusCode === 200 || result.statusCode === 201 || result.statusCode === 204) return true
  if (result.statusCode === 401) throw new Error('账号或密码错误')
  if (result.statusCode === 403) throw new Error('无写入权限')
  throw new Error(`上传失败 HTTP ${result.statusCode}`)
}

/** GET 下载文本（JSON 快照）。返回文件内容字符串，文件不存在时返回 null。 */
export async function getWebDAVText(
  config: WebDAVConfig,
  filename: string,
): Promise<string | null> {
  const fullUrl = buildWebDAVUrl(config, filename)
  // 只打 filename 不打完整 URL:fullUrl 含内网服务地址与路径,真机日志外发时泄露拓扑
  // (2026-09 审计 4.12)
  console.log('[webdav] getWebDAVText', { filename, hasAuth: !!config.username })
  let result
  try {
    result = await uniRequestRaw({
      url: proxyUrl(fullUrl),
      method: 'GET',
      headers: { Authorization: basicAuth(config) },
      timeout: 15000,
    })
  } catch (err) {
    // 网络/超时/DNS 错误不能当成"远程没有文件"，否则双向同步会用本地快照覆盖远程。
    throw new Error(`下载请求失败：${(err as Error).message}`)
  }

  console.log('[webdav] response', { statusCode: result.statusCode, filename })
  if (result.statusCode === 200) return typeof result.data === 'string' ? result.data : JSON.stringify(result.data)
  if (result.statusCode === 404) return null
  if (result.statusCode === 401) throw new Error('账号或密码错误')
  throw new Error(`下载失败 HTTP ${result.statusCode}`)
}

/** MKCOL 创建远程目录（幂等：已存在时 405 视作成功）。 */
export async function ensureWebDAVDir(config: WebDAVConfig): Promise<void> {
  const target = `${config.url}${config.remotePath}`
  let result
  try {
    result = await uniRequestRaw({
      url: proxyUrl(target),
      method: 'MKCOL',
      headers: { Authorization: basicAuth(config) },
      timeout: 10000,
    })
  } catch (err) {
    throw new Error(`创建远程目录失败：${(err as Error).message}`)
  }
  if (result.statusCode === 201 || result.statusCode === 405) return
  if (result.statusCode === 401) throw new Error('账号或密码错误')
  // 其他非致命错误不抛出，让后续 PUT 自己报错
}

/**
 * 创建 mobile 端 WebDAV SyncTransport 实现，适配 shared/sync 的 useSync。
 * 基于 webdav.ts 已有的 putWebDAVText / getWebDAVText / ensureWebDAVDir / testWebDAV。
 */
export function createWebDAVTransport(): SyncTransport {
  // SyncTransport 接口已放宽为 SyncBackendConfig 联合；本工厂只产 WebDAV 后端，入口收窄安全
  const narrow = (config: SyncBackendConfig): WebDAVConfig => config as WebDAVConfig
  return {
    testConnection: (config) => testWebDAV(narrow(config)),
    upload: async (config, filename, content) => {
      await putWebDAVText(narrow(config), filename, content)
    },
    download: (config, filename) => getWebDAVText(narrow(config), filename),
    ensureDir: (config) => ensureWebDAVDir(narrow(config)),
  }
}

/**
 * 按当前同步后端设置取 transport。mobile 全部同步触发点（scheduleDataSync 的调用方、
 * App.vue 启动/回前台自动同步）都经此分发；gist transport 在 shared 单实现三端通用。
 */
export function createSyncTransport(): SyncTransport {
  const settingStore = useSettingStore()
  return settingStore.syncBackend === 'gist' ? createGistTransport() : createWebDAVTransport()
}

/** 关键操作后的延迟同步入口：防抖合并 + 串行双向同步（见 shared useSync.scheduleSync）。 */
export function scheduleDataSync(): void {
  scheduleSync(createSyncTransport())
}

interface RawResponse {
  statusCode: number
  data: any
}

/**
 * uni.request 的 method 类型补全。uni-app 类型定义里 method 是枚举字符串，
 * 但运行时支持 OPTIONS/PUT/MKCOL/PROPFIND 等全部标准 HTTP method。
 */
function uniRequestRaw(opts: {
  url: string
  method: string
  headers: Record<string, string>
  data?: any
  timeout?: number
}): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    uni.request({
      url: opts.url,
      method: opts.method as any,
      header: opts.headers,
      data: opts.data,
      timeout: opts.timeout || 15000,
      success: (res) => {
        resolve({ statusCode: res.statusCode, data: res.data })
      },
      fail: (err) => {
        reject(new Error(err.errMsg || 'WebDAV request failed'))
      },
    })
  })
}
