/**
 * 本地 drpy/TVBox 脚本目录 → CMS Site 构建器。
 *
 * 扫描结果来自 Desktop 主进程（tvbox:scan-scripts），本文件纯函数地把
 * .js/.py 脚本映射成 t4-drpys 站点：
 *   - .js：api 用远程 drpy2，ext 指向本地 HTTP 服务的脚本文件
 *   - .py：api 直接指向本地 HTTP 服务的脚本文件，ext 留空
 * 移动端无法访问 127.0.0.1，此能力是 Desktop 专属。
 */
import type { Site } from './stores/site'

export interface LocalTvboxScript {
  name: string
  relativePath: string
  ext: string
}

export interface LocalTvboxOptions {
  /** 主进程本地服务的 baseUrl，例如 http://127.0.0.1:4102 */
  baseUrl: string
  /** 远程 drpy2 API；默认 hjdhnx/drpy-webpack 的 drpy2.min.js */
  drpyApiUrl?: string
  /** Site.id 前缀，默认 local_tvbox */
  idPrefix?: string
}

const DEFAULT_DRPY_API_URL = 'https://raw.githubusercontent.com/hjdhnx/drpy-webpack/refs/heads/main/src/drpy2.min.js'

function buildSiteId(prefix: string | undefined, relativePath: string): string {
  const key = relativePath.replace(/[^a-zA-Z0-9._/-]/g, '_')
  return `${prefix || 'local_tvbox'}_${key}`
}

export function buildLocalTvboxSites(scripts: LocalTvboxScript[], options: LocalTvboxOptions): Site[] {
  const baseUrl = (options.baseUrl || '').replace(/\/+$/, '')
  if (!baseUrl) return []
  const drpyApiUrl = options.drpyApiUrl || DEFAULT_DRPY_API_URL
  const seenNames = new Map<string, number>()

  return scripts
    .filter((s) => s && typeof s.relativePath === 'string' && s.relativePath)
    .map((s) => {
      const ext = s.ext?.toLowerCase() === '.py' ? '.py' : '.js'
      const relativePath = s.relativePath.replace(/^\/+/, '')
      const fileUrl = `${baseUrl}/tvbox/${relativePath}`
      const baseName = s.name?.trim() || relativePath.split('/').pop()?.replace(/\.[^.]+$/, '') || relativePath
      const count = seenNames.get(baseName) || 0
      seenNames.set(baseName, count + 1)
      const name = count === 0 ? baseName : `${baseName}@${count + 1}`

      return {
        id: buildSiteId(options.idPrefix, relativePath),
        name,
        url: ext === '.py' ? fileUrl : drpyApiUrl,
        type: 't4-drpys' as const,
        enabled: true,
        ext: ext === '.py' ? '' : fileUrl,
      }
    })
}
