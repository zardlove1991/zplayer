/**
 * Plugin sandbox execution engine.
 *
 * Compatible with MusicFree's plugin format: a .js file that exports an object
 * implementing IPluginDefine (search, getMediaSource, getLyric, etc.).
 *
 * Execution model: Function() constructor with a controlled `require` that only
 * exposes a whitelist of packages (cheerio, crypto-js, dayjs, qs, he, big-integer).
 * The `axios` require returns a shim that delegates to zplayer's HttpClient,
 * preserving the platform abstraction (H5 proxy / APP direct / desktop fetch).
 */

import { useHttpClient } from '@zplayer/shared/core'
import { createAxiosShim } from './axiosShim'

/** Packages available to plugins via require() — mirrors MusicFree's whitelist
 * NOTE: Currently only `axios` is fully implemented. Other packages are declared for
 * MusicFree compatibility but will throw "not yet implemented" errors.
 *
 * TODO: Implement missing packages if plugin ecosystem requires them:
 * - cheerio: HTML parsing (add `cheerio` dependency)
 * - crypto-js: encryption/hash (add `crypto-js` dependency)
 * - dayjs: date/time utilities (add `dayjs` dependency)
 * - qs: query string parsing (add `qs` dependency)
 * - he: HTML entity encoding/decoding (add `he` dependency)
 * - big-integer: arbitrary precision integers (add `big-integer` dependency)
 */
const ALLOWED_PACKAGES = [
  'axios',
  'cheerio',
  'crypto-js',
  'dayjs',
  'qs',
  'he',
  'big-integer',
] as const

export interface PluginSandboxOptions {
  /** Override the require function (for testing) */
  requireFn?: (name: string) => any
  /** Inject additional packages into the sandbox */
  extraPackages?: Record<string, any>
}

/**
 * Create a sandboxed require function for plugin execution.
 * Only whitelisted packages are accessible; everything else throws.
 */
function createRequire(options: PluginSandboxOptions = {}): (name: string) => any {
  const httpClient = useHttpClient()

  // Built-in package implementations
  const packages: Record<string, any> = {
    // Only axios is implemented; other packages will throw friendly errors
    axios: createAxiosShim(httpClient),
    ...options.extraPackages,
  }

  return function require(name: string): any {
    if (options.requireFn) {
      return options.requireFn(name)
    }

    const pkg = packages[name]
    if (pkg) {
      // Mirror MusicFree: pkg.default = pkg for interop. Official plugins are
      // compiled by tsc and call axios.default.get/post, so set .default on
      // function packages too, not just objects.
      if (pkg.default === undefined && (typeof pkg === 'object' || typeof pkg === 'function')) {
        pkg.default = pkg
      }
      return pkg
    }

    // Check if it's a whitelisted but unimplemented package
    if (ALLOWED_PACKAGES.includes(name as any)) {
      throw new Error(
        `Plugin require('${name}') is declared but not yet implemented in zplayer. ` +
        `Currently only 'axios' is supported. Please modify the plugin to avoid using '${name}' or request support for it.`
      )
    }

    throw new Error(
      `Plugin require('${name}') is not allowed. Whitelist: ${ALLOWED_PACKAGES.join(', ')}`
    )
  }
}

/**
 * Result of mounting a plugin.
 */
export interface MountedPlugin {
  /** Plugin platform name (unique identifier) */
  platform: string
  /** Plugin version */
  version?: string
  /** Plugin author */
  author?: string
  /** Plugin description */
  description?: string
  /** User-configurable variables */
  userVariables?: Array<{ key: string; name?: string; hint?: string }>
  /** Raw plugin instance (for direct method access) */
  raw: any
  /** SHA-256 hash of the source code (for dedup / cache) */
  hash: string
  /** Source file path / identifier */
  path: string
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure JS SHA-256 (FIPS 180-4), zero dependencies.
// Works in browser, uni-app H5/APP, and Node.js — no Web Crypto / TextEncoder needed.
// Keeps hash behavior identical across all platforms (32-bit fallback had collision risk).
// ─────────────────────────────────────────────────────────────────────────────

/** SHA-256 round constants */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

/** UTF-8 encode a JS string to a byte array (handles surrogate pairs) */
function utf8Encode(str: string): number[] {
  const out: number[] = []
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const low = str.charCodeAt(i + 1)
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00)
        i++
      }
    }
    if (code <= 0x7f) {
      out.push(code)
    } else if (code <= 0x7ff) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    } else if (code <= 0xffff) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      )
    }
  }
  return out
}

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n))
}

/** SHA-256 hash of a byte array → lowercase hex string */
function sha256Hex(bytes: number[]): string {
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ])
  const W = new Uint32Array(64)

  const bitLen = bytes.length * 8
  const bitLenHi = Math.floor(bitLen / 0x100000000) & 0xffffffff
  const bitLenLo = bitLen >>> 0

  // Total padded length in bytes (multiple of 64, ≥ len+1+8)
  const totalLen = Math.ceil((bytes.length + 9) / 64) * 64
  const data = new Uint8Array(totalLen)
  data.set(bytes)
  data[bytes.length] = 0x80 // append 1 bit
  const view = new DataView(data.buffer)
  view.setUint32(totalLen - 8, bitLenHi, false) // 64-bit big-endian length
  view.setUint32(totalLen - 4, bitLenLo, false)

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      W[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3)
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10)
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0
    }

    let a = H[0], b = H[1], c = H[2], d = H[3]
    let e = H[4], f = H[5], g = H[6], h = H[7]

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i] + W[i]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0

      h = g; g = f; f = e
      e = (d + temp1) >>> 0
      d = c; c = b; b = a
      a = (temp1 + temp2) >>> 0
    }

    H[0] = (H[0] + a) >>> 0
    H[1] = (H[1] + b) >>> 0
    H[2] = (H[2] + c) >>> 0
    H[3] = (H[3] + d) >>> 0
    H[4] = (H[4] + e) >>> 0
    H[5] = (H[5] + f) >>> 0
    H[6] = (H[6] + g) >>> 0
    H[7] = (H[7] + h) >>> 0
  }

  let hex = ''
  for (let i = 0; i < 8; i++) {
    hex += H[i].toString(16).padStart(8, '0')
  }
  return hex
}

/**
 * Compute SHA-256 hash of a string.
 * Pure JS implementation — consistent across browser / uni-app / Node.js.
 *
 * 导出供外部同步算 hash（如 aggregate-plugin 比对已安装插件 hash 时使用，
 * 避免每次 mountPluginSync 都丢失去重能力）。
 */
export function sha256(message: string): string {
  return sha256Hex(utf8Encode(message))
}

/**
 * Mount a plugin from its JavaScript source code.
 *
 * @param funcCode - The .js file content as a string
 * @param pluginPath - Identifier for this plugin (file path or URL)
 * @param options - Sandbox options
 * @returns The mounted plugin instance (with async hash computation)
 * @throws If the plugin code cannot be parsed or doesn't export a valid object
 */
export function mountPluginSync(
  funcCode: string,
  pluginPath: string,
  options: PluginSandboxOptions = {},
): MountedPlugin {
  const require = createRequire(options)
  const _module: any = { exports: {} }

  // Console shim that prefixes plugin output
  const sandboxConsole = {
    log: (...args: any[]) => console.log(`[plugin:${pluginPath}]`, ...args),
    warn: (...args: any[]) => console.warn(`[plugin:${pluginPath}]`, ...args),
    info: (...args: any[]) => console.info(`[plugin:${pluginPath}]`, ...args),
    error: (...args: any[]) => console.error(`[plugin:${pluginPath}]`, ...args),
  }

  // Environment variables exposed to the plugin
  const env = {
    appVersion: '1.0.0',
    os: 'universal',
    lang: 'zh-CN',
  }

  const processShim = {
    platform: 'web',
    version: env.appVersion,
    env,
  }

  let instance: any

  try {
    // Execute the plugin code in a sandboxed Function()
    // eslint-disable-next-line no-new-func
    const factory = Function(`
      'use strict';
      return function(require, module, exports, console, env, process) {
        ${funcCode}
      }
    `)()

    factory(require, _module, _module.exports, sandboxConsole, env, processShim)

    // MusicFree compatibility: prefer module.exports.default, fall back to module.exports
    if (_module.exports.default) {
      instance = _module.exports.default
    } else {
      instance = _module.exports
    }
  } catch (e: any) {
    const errorMsg = e?.message ?? e
    throw new Error(
      `插件解析失败（${pluginPath}）：${errorMsg}\n` +
      `提示：请检查插件代码语法是否正确，是否使用了未实现的功能包。`
    )
  }

  if (!instance || typeof instance !== 'object') {
    throw new Error(`插件 ${pluginPath} 未导出有效对象（需要 module.exports = { platform: 'xxx', ... }）`)
  }

  if (!instance.platform) {
    throw new Error(`插件 ${pluginPath} 缺少必需的 "platform" 字段（平台名称）`)
  }

  return {
    platform: instance.platform,
    version: instance.version,
    author: instance.author,
    description: instance.description,
    userVariables: instance.userVariables,
    raw: instance,
    hash: '', // hash computed in async wrapper
    path: pluginPath,
  }
}

/**
 * Mount a plugin from its JavaScript source code (async version).
 * Computes SHA-256 hash of the source code for dedup / cache.
 */
export async function mountPlugin(
  funcCode: string,
  pluginPath: string,
  options: PluginSandboxOptions = {},
): Promise<MountedPlugin> {
  const mounted = mountPluginSync(funcCode, pluginPath, options)
  return {
    ...mounted,
    hash: sha256(funcCode),
  }
}

export { ALLOWED_PACKAGES }
