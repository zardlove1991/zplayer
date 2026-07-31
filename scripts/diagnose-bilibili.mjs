#!/usr/bin/env node
/**
 * bilibili 适配器一键诊断脚本。
 *
 * 排查「B 站突然不能播 / 列表空 / 全挂」类问题，按网络层从上到下定位：
 *   1. WBI 签名  — /nav 拿 key + mixinKey 签名
 *   2. playurl   — 音乐端播放地址接口（code:0 = 签名+接口 OK）
 *   3. audio CDN — 流地址带/不带 Referer 多轮对比（定位 CDN 风控节点）
 *   4. region    — 视频端分区列表（老接口 dynamic/region vs 新 ranking/region）
 *   5. search    — 视频端搜索接口
 *
 * 用法：
 *   node scripts/diagnose-bilibili.mjs                # 默认示例视频
 *   node scripts/diagnose-bilibili.mjs BV1xxxx 12345   # 指定 bvid + cid
 *
 * 依赖：Node 18+（全局 fetch + AbortSignal.timeout），无第三方依赖。
 */
import crypto from 'node:crypto'

const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
]

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'
const REFERER = 'https://www.bilibili.com/'
const BILI_H = { 'User-Agent': UA, Referer: REFERER }
const G = s => `\x1b[32m${s}\x1b[0m`
const R = s => `\x1b[31m${s}\x1b[0m`
const Y = s => `\x1b[33m${s}\x1b[0m`
const D = s => `\x1b[2m${s}\x1b[0m`
const OK = G('✓')
const FAIL = R('✗')
const WARN = Y('!')

// ---- WBI 签名工具（复刻 src/utils/wbi-sign.ts）----
function getMixinKey(imgKey, subKey) {
  const raw = imgKey + subKey
  return MIXIN_KEY_ENC_TAB.slice(0, 32).map(i => raw[i]).join('')
}
function wbiSign(params, imgKey, subKey) {
  const mixinKey = getMixinKey(imgKey, subKey)
  const wts = Math.floor(Date.now() / 1000)
  const p = { ...params, wts }
  const enc = v => encodeURIComponent(String(v).replace(/[!'()*]/g, ''))
  const query = Object.keys(p).sort().map(k => `${enc(k)}=${enc(p[k])}`).join('&')
  return { ...p, w_rid: crypto.createHash('md5').update(query + mixinKey).digest('hex') }
}
async function getWbiKeys() {
  const j = await (await fetch('https://api.bilibili.com/x/web-interface/nav', { headers: BILI_H })).json()
  const wbi = j?.data?.wbi_img
  if (!wbi) throw new Error(`/nav 未返回 wbi_img（code=${j?.code} ${j?.message || ''}）`)
  const f = u => u.slice(u.lastIndexOf('/') + 1, u.lastIndexOf('.'))
  return { imgKey: f(wbi.img_url), subKey: f(wbi.sub_url) }
}
async function signedGet(baseUrl, params) {
  const { imgKey, subKey } = await getWbiKeys()
  const signed = wbiSign(params, imgKey, subKey)
  const qs = Object.entries(signed).map(([k, v]) => `${k}=${v}`).join('&')
  return (await fetch(`${baseUrl}?${qs}`, { headers: BILI_H })).json()
}
async function getAudioUrl(bvid, cid) {
  try {
    const j = await signedGet('https://api.bilibili.com/x/player/wbi/playurl', { bvid, cid, fnval: 16, fourk: 1 })
    return { code: j.code, message: j.message, url: j?.data?.dash?.audio?.[0]?.baseUrl }
  } catch (e) { return { code: -1, message: e.message, url: null } }
}

// ---- 诊断层 ----
async function diag1_Wbi() {
  console.log('\n[1/5] WBI 签名层（/nav + mixinKey）')
  try {
    const { imgKey, subKey } = await getWbiKeys()
    console.log(`  ${OK} 拿到 img_key/sub_key: ${imgKey.slice(0, 8)}…/${subKey.slice(0, 8)}…`)
    return true
  } catch (e) {
    console.log(`  ${FAIL} ${e.message}`)
    console.log(`  ${D('→ /nav 被风控或网络异常，所有 wbi 接口都会挂')}`)
    return false
  }
}

async function diag2_Playurl(bvid, cid) {
  console.log(`\n[2/5] playurl 接口层（音乐端，bvid=${bvid} cid=${cid}）`)
  const r = await getAudioUrl(bvid, cid)
  if (r.code !== 0) {
    console.log(`  ${FAIL} code=${r.code} message=${r.message}`)
    console.log(`  ${D('→ -403 签名错；-352 风控要 buvid3/Cookie；-404 视频不存在/接口废弃；-304 要登录')}`)
    return null
  }
  if (!r.url) {
    console.log(`  ${WARN} code:0 但 dash.audio 为空（版权限制 / 无音轨）`)
    return null
  }
  console.log(`  ${OK} code:0，audio 流域名: ${new URL(r.url).hostname}`)
  return r.url
}

async function diag3_AudioCdn(bvid, cid) {
  console.log('\n[3/5] audio CDN 风控层（5 轮重取 URL 覆盖不同 CDN 节点）')
  let refPass = 0, noRefPass = 0
  for (let i = 1; i <= 5; i++) {
    const r = await getAudioUrl(bvid, cid)
    if (!r.url) { console.log(`  [轮${i}] ${FAIL} 未拿到 audio URL`); continue }
    const host = new URL(r.url).hostname
    const a = await fetch(r.url, { headers: { 'User-Agent': UA, Referer: REFERER }, signal: AbortSignal.timeout(8000) }).catch(() => ({ status: 0 }))
    const b = await fetch(r.url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) }).catch(() => ({ status: 0 }))
    const wOk = a.status === 200 || a.status === 206
    const nOk = b.status === 200 || b.status === 206
    if (wOk) refPass++
    if (nOk) noRefPass++
    console.log(`  [轮${i}] ${host.padEnd(42)} 带=${a.status}${wOk ? OK : FAIL}  不带=${b.status}${nOk ? OK : FAIL}`)
  }
  console.log(`  ${OK} 带 Referer 通过: ${refPass}/5    ${noRefPass === 5 ? OK : FAIL} 不带 Referer 通过: ${noRefPass}/5`)
  if (refPass === 5 && noRefPass < 5)
    console.log(`  ${D('→ CDN 强校验 Referer。vite proxy 必须注入 Referer，匹配条件用 /upgcxcode/ 路径特征（域名白名单列不全）')}`)
  else if (refPass < 5)
    console.log(`  ${D('→ 带 Referer 也不全过：deadline 过期 / 节点下线 / 签名问题')}`)
  else
    console.log(`  ${D('→ CDN 节点都不校验 Referer，播放失败在别处')}`)
}

async function diag4_Region() {
  console.log('\n[4/5] 视频端分区列表接口')
  const oldJ = await (await fetch('https://api.bilibili.com/x/web-interface/dynamic/region?rid=3&pn=1&ps=5', { headers: BILI_H }).catch(() => ({ json: async () => ({}) }))).json()
  const newJ = await (await fetch('https://api.bilibili.com/x/web-interface/ranking/region?rid=3&day=7', { headers: BILI_H })).json().catch(() => ({}))
  const oldCount = oldJ?.data?.archives?.length ?? oldJ?.data?.length ?? 0
  const newCount = newJ?.data?.length ?? newJ?.data?.archives?.length ?? 0
  console.log(`  老接口 dynamic/region : code=${oldJ?.code}${oldJ?.code ? ` (${oldJ?.message})` : ''} 条数=${oldCount}  ${oldJ?.code === 0 && oldCount ? OK : FAIL}`)
  console.log(`  新接口 ranking/region  : code=${newJ?.code} 条数=${newCount}  ${newJ?.code === 0 && newCount ? OK : FAIL}`)
  if (oldJ?.code !== 0 && newJ?.code === 0)
    console.log(`  ${D('→ 老接口废弃（code≠0），代码应用 ranking/region（见 src/adapters/bilibili.ts::getVideoList）')}`)
}

async function diag5_Search() {
  console.log('\n[5/5] 视频端搜索接口（search/type）')
  try {
    const j = await signedGet('https://api.bilibili.com/x/web-interface/wbi/search/type', { search_type: 'video', keyword: '测试', page: 1 })
    console.log(`  code=${j.code} numResults=${j?.data?.numResults ?? 0}  ${j.code === 0 ? OK : FAIL}`)
    if (j.code === -352) console.log(`  ${D('→ 风控，要 buvid3/Cookie')}`)
    if (j.code === -403) console.log(`  ${D('→ 签名问题')}`)
  } catch (e) { console.log(`  ${FAIL} ${e.message}`) }
}

async function main() {
  const bvid = process.argv[2] || 'BV1FPjy6TEiE'
  const cid = process.argv[3] || '39252201332'
  console.log('bilibili 适配器诊断')
  console.log(D(`bvid=${bvid} cid=${cid}   ${new Date().toISOString()}`))
  if (!(await diag1_Wbi())) { console.log(`\n${R('WBI 层挂了，下游不用看了')}`); return }
  await diag2_Playurl(bvid, cid)
  await diag3_AudioCdn(bvid, cid)
  await diag4_Region()
  await diag5_Search()
  console.log(`\n${D('— 诊断完成 —')}`)
}

main().catch((e) => { console.error('脚本异常:', e.message); process.exit(1) })
