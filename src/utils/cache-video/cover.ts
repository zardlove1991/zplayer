/**
 * 整剧封面下载 + 并发去重 —— 一剧共用一张 <showDir>/_cover.jpg,同 (siteId, videoId)
 * 并发只发一次 HTTP。
 *
 * 背景：entry.pic 是剧级字段(CMS 详情给的剧封面 URL),同一剧 N 集 pic 完全相同。
 * 旧实现把封面落到每集 EP##/_cover.jpg,一剧下 N 集 = 下 N 次同图 + 写 N 份相同文件。
 * 修到剧级 <showDir>/_cover.jpg 后,N 个 downloadM3U8 并发入口仍会触发 N 次下载 →
 * 用 in-flight Promise Map 去重,第一个 set,后续 await 同一 Promise。
 *
 * Promise resolve/reject 后从 Map 删除 —— 下次同剧再触发(续下/删除后重下)能重新发起。
 *
 * 错误吞掉：封面失败不阻塞整集完成状态(沿用旧 try/catch 行为)。
 */

// 走 @/utils/cache-video 而非相对路径 './fs' —— downloadBinary 在 fs.ts 里被
// `#ifdef APP-PLUS` 条件编译包住,uni-app vite 插件对相对路径 import 的条件编译
// export 解析跟别名路径行为不一致(走 index.ts re-export 才能正确取到 APP 端编译产物)。
// 跟 useVideoCache.ts 旧 import 一致,避免模块加载时 import 失败 → 函数体从未执行。
import { downloadBinary, ensureDir, showCoverPath } from '@/utils/cache-video'

/** in-flight Promise 缓存。key = `${siteId}::${videoId}`(剧级,不用 pic URL 同 pic URL 必然同源)。
 *
 *  Map 模块级 —— 单进程内所有 downloadShowCover 调用共享。SPA 多 tab 不隔离(同进程),
 *  但下载是幂等的且 UI 只读本地图,跨 tab 共用一张图恰好是想要的。 */
const coverDownloadInFlight = new Map<string, Promise<void>>()

/**
 * 下载整剧封面到 `<showDir>/_cover.jpg`,并发去重。
 *
 * @returns 永远 resolve(错误吞掉)。picUrl 为空时立即 resolve。
 */
export async function downloadShowCover(
  siteId: string,
  videoId: string,
  videoName: string,
  picUrl: string | undefined,
): Promise<void> {
  if (!picUrl) return
  const key = `${siteId}::${videoId}`
  const existing = coverDownloadInFlight.get(key)
  if (existing) {
    console.log(`[cache-cover] ${key} 并发复用 in-flight promise`)
    return existing
  }
  const destPath = showCoverPath(videoName, videoId)
  const destParent = destPath.replace(/\/[^/]+$/, '')  // _doc/zplayer/下载/<剧名> (hash)
  console.log(`[cache-cover] downloadShowCover ${key} 准备写入: videoName="${videoName}" videoId="${videoId}" → destPath="${destPath}"`)
  // 防御 race:确保父目录 <showDir>/ 存在。如果不显式建,downloadBinary 内部用
  // plus.io.resolveLocalFileSystemURL(destParent) 会被 5+ runtime quirk 坑 —— 文件
  // 不存在但父目录存在时,返回祖父目录 entry,moveTo 把 _cover.jpg 写到 `_doc/zplayer/下载/`
  // (剧目录同级) 而不是 `<剧名> (hash)/` 内部。fix: 先 ensureDir 父目录(用 getDirectory
  // create:true 的"祖父+getDirectory"模式,绕开 quirk)。
  try {
    await ensureDir(destParent)
  }
  catch (dirErr) {
    // ensureDir 失败不阻塞封面下载,只 warn —— 用户场景下父目录基本都已建好
    console.warn(`[cache-cover] ${key} ensureDir(${destParent}) 失败(继续尝试下载): ${(dirErr as Error).message}`)
  }
  const p = downloadBinary(picUrl, destPath)
    .then(() => console.log(`[cache-cover] ${key} 封面下载成功 → ${destPath}`))
    .catch((e) => {
      console.warn(`[cache-cover] ${key} 封面下载失败(不影响整集): ${(e as Error).message}`)
    })
    .finally(() => { coverDownloadInFlight.delete(key) })
  coverDownloadInFlight.set(key, p)
  return p
}

// #ifdef APP-PLUS
declare const plus: any
// #endif

/**
 * 检查剧级封面是否存在。APP 端用 plus.io.resolveLocalFileSystemURL 探,non-APP 端
 * (H5/小程序 downloadBinary 是 noop,封面永远"不存在"会无限触发下载,这里直接当不存在)。
 *
 * ⚠️ 不能仅靠 failure 回调判断"不存在" —— 某些 5+ runtime 对不存在的路径不调 failure,
 * 而是返回"最近的存在的父目录" entry(见 fs.ts::ensureDir 注释的 quirk)。必须二次验证:
 * entry.isFile === true 且 entry.name === 期望文件名,才算目标文件存在。
 */
function checkShowCoverExists(destPath: string): Promise<boolean> {
  // #ifdef APP-PLUS
  return new Promise<boolean>((resolve) => {
    const expectedName = destPath.split('/').pop() || ''
    plus.io.resolveLocalFileSystemURL(
      destPath,
      (entry: any) => {
        const isFile = entry?.isFile === true
        const nameMatches = entry?.name === expectedName
        const exists = isFile && nameMatches
        console.log(`[cache-cover] checkShowCoverExists ${destPath} → resolve success: isFile=${isFile} name="${entry?.name}" expected="${expectedName}" → exists=${exists}`)
        resolve(exists)
      },
      (err: any) => {
        console.log(`[cache-cover] checkShowCoverExists ${destPath} → resolve failure: ${err?.message || err}`)
        resolve(false)
      },
    )
  })
  // #endif
  // #ifndef APP-PLUS
  return Promise.resolve(false)
  // #endif
}

/**
 * 确保剧级封面存在 —— 检查 `<showDir>/_cover.jpg`,存在跳过,不存在触发下载。
 *
 * 跟 downloadShowCover 的区别:downloadShowCover 每次都重新下载(覆盖式),适合第一次
 * 下载场景;ensureShowCover 只在缺失时下载,适合续下/补齐场景(避免重复浪费带宽)。
 *
 * 用户诉求(2026-07-28):"一个电视剧至少下载一个,如果检查目录里面没有,你下载的时候要
 * 补齐啊" —— 即检查+补齐语义,不是每次都重下。
 *
 * @returns 永远 resolve。picUrl 为空时立即 resolve(没有封面 URL 不可能补齐)。
 */
export async function ensureShowCover(
  siteId: string,
  videoId: string,
  videoName: string,
  picUrl: string | undefined,
): Promise<void> {
  if (!picUrl) return
  const destPath = showCoverPath(videoName, videoId)
  console.log(`[cache-cover] ensureShowCover ${siteId}::${videoId} 检查封面 → ${destPath}`)
  const exists = await checkShowCoverExists(destPath)
  if (exists) {
    console.log(`[cache-cover] ${siteId}::${videoId} 封面已存在,跳过 → ${destPath}`)
    return
  }
  console.log(`[cache-cover] ${siteId}::${videoId} 封面不存在,补齐下载 → ${destPath}`)
  await downloadShowCover(siteId, videoId, videoName, picUrl)
}