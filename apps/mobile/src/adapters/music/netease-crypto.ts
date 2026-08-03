import CryptoJS from 'crypto-js'

const LINUX_API_KEY_HEX = '7246674226682325323F5E6544673A51'
const WE_API_NONCE = '0CoJUm6Qyw8W8jud'
const WE_API_IV = '0102030405060708'
const WE_API_PUB_MODULUS = '00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7'
const WE_API_PUB_KEY = '010001'
const EAPI_KEY = 'e82ckenh8dichen8'

function randomString(size: number): string {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  const result: string[] = []
  for (let i = 0; i < size; i++)
    result.push(chars[Math.floor(Math.random() * chars.length)])
  return result.join('')
}

function rsaEncrypt(text: string): string {
  const reversed = text.split('').reverse().join('')
  // 入参 secKey 是 randomString(16) 出的 ASCII 随机串，单字节 = charCodeAt，
  // 不需要 TextEncoder/UTF-8（APP-PLUS 老 webview 没 TextEncoder，H5 Chrome 有）。
  // ASCII 字符 UTF-8 编码后 byte 序列与 charCodeAt 完全一致。
  const hexText = Array.from(reversed)
    .map(c => c.charCodeAt(0).toString(16).padStart(2, '0'))
    .join('')
  const biText = BigInt(`0x${hexText}`)
  const biPub = BigInt(`0x${WE_API_PUB_KEY}`)
  const biMod = BigInt(`0x${WE_API_PUB_MODULUS}`)
  // 手写 modPow（square-and-multiply），避免 `biText ** biPub` 在 APP-PLUS webview（JSCore/老 V8）
  // 上因大中间结果（2048+ bit）报 "Maximum call stack" 或 "BigInt too large"。
  // 只做模乘，中间值始终 < biMod（256 bit），稳。
  const biRet = modPow(biText, biPub, biMod)
  return biRet.toString(16).padStart(256, '0')
}

/** 平方-乘模幂：base^exp mod mod，全程不构造大于 mod 的中间值。 */
function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n
  base = ((base % mod) + mod) % mod
  let e = exp
  while (e > 0n) {
    if (e & 1n) result = (result * base) % mod
    e >>= 1n
    if (e > 0n) base = (base * base) % mod
  }
  return result
}

function aesEncryptECB(data: string, key: CryptoJS.lib.WordArray): string {
  const encrypted = CryptoJS.AES.encrypt(
    CryptoJS.enc.Utf8.parse(data),
    key,
    { mode: CryptoJS.mode.ECB, padding: CryptoJS.pad.Pkcs7 },
  )
  return encrypted.ciphertext.toString(CryptoJS.enc.Hex).toUpperCase()
}

function aesEncryptCBC(text: string, keyStr: string, ivStr: string): string {
  const key = CryptoJS.enc.Utf8.parse(keyStr)
  const iv = CryptoJS.enc.Utf8.parse(ivStr)
  const encrypted = CryptoJS.AES.encrypt(
    CryptoJS.enc.Utf8.parse(text),
    key,
    { iv, mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.Pkcs7 },
  )
  return encrypted.ciphertext.toString(CryptoJS.enc.Base64)
}

export function encryptLinux(data: string): string {
  const key = CryptoJS.enc.Hex.parse(LINUX_API_KEY_HEX)
  return aesEncryptECB(data, key)
}

export function encryptWeApi(text: string): { params: string; encSecKey: string } {
  const secKey = randomString(16)
  const encText = aesEncryptCBC(text, WE_API_NONCE, WE_API_IV)
  const params = aesEncryptCBC(encText, secKey, WE_API_IV)
  const encSecKey = rsaEncrypt(secKey)
  return { params, encSecKey }
}

export function encryptEApi(urlPath: string, payload: string): string {
  // APP 老 webview 可能没 URL 全局。string 处理兜底（我们只用到 eapi 端点的 pathname，
  // 协议 + host 是固定的，从 urlPath 里第一个 '/' 之后切即可）
  try {
    urlPath = new URL(urlPath).pathname
  }
  catch {
    const schemeEnd = urlPath.indexOf('//')
    const pathStart = schemeEnd >= 0 ? urlPath.indexOf('/', schemeEnd + 2) : urlPath.indexOf('/')
    if (pathStart >= 0) urlPath = urlPath.substring(pathStart)
  }
  urlPath = urlPath.replace('/eapi/', '/api/')
  const text = `nobody${urlPath}use${payload}md5forencrypt`
  const digest = CryptoJS.MD5(text).toString()
  const data = `${urlPath}-36cd479b6b5-${payload}-36cd479b6b5-${digest}`
  const key = CryptoJS.enc.Utf8.parse(EAPI_KEY)
  return aesEncryptECB(data, key)
}
