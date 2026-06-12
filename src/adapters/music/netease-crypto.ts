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
  const hexText = Array.from(new TextEncoder().encode(reversed))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
  const biText = BigInt(`0x${hexText}`)
  const biPub = BigInt(`0x${WE_API_PUB_KEY}`)
  const biMod = BigInt(`0x${WE_API_PUB_MODULUS}`)
  const biRet = biText ** biPub % biMod
  return biRet.toString(16).padStart(256, '0')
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
  try {
    urlPath = new URL(urlPath).pathname
  }
  catch {}
  urlPath = urlPath.replace('/eapi/', '/api/')
  const text = `nobody${urlPath}use${payload}md5forencrypt`
  const digest = CryptoJS.MD5(text).toString()
  const data = `${urlPath}-36cd479b6b5-${payload}-36cd479b6b5-${digest}`
  const key = CryptoJS.enc.Utf8.parse(EAPI_KEY)
  return aesEncryptECB(data, key)
}
