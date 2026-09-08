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
import { ensureDir, showCoverPath } from '@/utils/cache-video'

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

  // 占位 promise 必须与上面的 get 检查处在同一个同步段 —— 中间不能插 await。
  // 否则同剧并发的首波调用全部穿过 get 检查,去重失效(2026-09 审计:占位曾放在
  // await ensureDir 之后,5 集并发会下 5 次)。ensureDir 挪进 promise 体内:
  // 目录建失败只放弃本次下载,占位照常生效、照常清理。
  const p = (async () => {
    // 必须先确保父目录 <showDir>/ 存在,确保后下面 5+ quirk 防护才有意义。
    // ensureDir 内部走 getDirectory create:true, 已修过 quirk。
    try {
      await ensureDir(destParent)
    }
    catch (dirErr) {
      // 父目录建不成功,继续写盘会触发 5+ runtime quirk —— resolveLocalFileSystemURL
      // 拿不到 destParent entry 时会返回"最近存在父目录"(祖父) entry,moveTo 把 _cover.jpg 写到
      // 错的目录(<剧目录> 的父级,即 _doc/zplayer/下载/_cover.jpg)。fail hard 避免错误写盘。
      console.warn(`[cache-cover] ${key} ensureDir(${destParent}) 失败,放弃封面下载: ${(dirErr as Error).message}`)
      return
    }

    // 自己实现写盘,不用 downloadBinary —— downloadBinary 走 resolveLocalFileSystemURL(destParent)
    // + moveTo(destDir, destName),destDir 是 resolve 拿到的,5+ runtime quirk 时会拿祖父。
    // 改用 queue.ts 修过的"祖父+getDirectory"模式:已知 _doc/ 根存在,getDirectory 一路拿下来,
    // 不依赖 resolveLocalFileSystemURL 的存在性语义。
    //
    // H5/小程序构建下 writeCoverToShowDir 整个被 #ifdef APP-PLUS 裁掉 —— 用 hasPlusIo()
    // 运行时短路,不触达被裁掉的引用(与 checkShowCoverExists 的 H5 兜底语义一致:不落盘)。
    await (hasPlusIo() ? writeCoverToShowDir(picUrl, destPath, key) : Promise.resolve())
      .then(() => console.log(`[cache-cover] ${key} 封面下载成功 → ${destPath}`))
      .catch((e) => {
        console.warn(`[cache-cover] ${key} 封面下载失败(不影响整集): ${(e as Error).message}`)
      })
  })()
    .finally(() => { coverDownloadInFlight.delete(key) })
  coverDownloadInFlight.set(key, p)
  return p
}

// #ifdef APP-PLUS
/**
 * 整剧封面写盘 —— 绕开 downloadBinary 的 resolveLocalFileSystemURL quirk。
 *
 * 流程:
 *  1. uni.downloadFile 拿到 tmpFilePath
 *  2. 已知根 _doc/ 存在,直接 resolveLocalFileSystemURL(_doc/) 拿根 entry
 *  3. 把 destPath 拆成 [<剧名> (hash), _cover.jpg](剧级相对路径),getDirectory 一路拿
 *     到剧级 entry(已 ensureDir 建好,getDirectory 不会 quirk)
 *  4. tmpFile moveTo 到剧级 entry,_cover.jpg 名
 *  5. [诊断] 打印 destDir.fullPath 对比 destParent 期望值,验证没 quirk
 */
function writeCoverToShowDir(picUrl: string, destPath: string, key: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('writeCoverToShowDir timeout 15s')), 15000)
    const rel = destPath.replace(/^_doc\//, '')                   // 去掉 _doc/ 前缀
    const segs = rel.split('/').filter(Boolean)                    // [<剧名> (hash), _cover.jpg]
    const destName = segs.pop() || '_cover.jpg'                    // _cover.jpg
    const dirSegs = segs                                            // [<剧名> (hash)]
    if (dirSegs.length === 0) {
      clearTimeout(timer)
      reject(new Error(`destPath 缺少剧级目录: ${destPath}`))
      return
    }
    const dl = uni.downloadFile({
      url: picUrl,
      success: (res: any) => {
        if (res.statusCode !== 200) {
          clearTimeout(timer)
          reject(new Error(`HTTP ${res.statusCode}`))
          return
        }
        const tmpPath = res.tempFilePath as string
        plus.io.resolveLocalFileSystemURL(
          tmpPath,
          (tmpEntry: any) => {
            // 拿 _doc/ 根(_doc/ 必然存在,5+ quirk 不会针对已知根)
            plus.io.resolveLocalFileSystemURL(
              '_doc/',
              (root: any) => {
                // 一路 getDirectory(create:false) 拿剧级 entry —— 已 ensureDir 建好,不会 quirk
                let cur = root
                const next = (i: number) => {
                  if (i >= dirSegs.length) {
                    // [诊断] 实际 destDir vs 期望 destParent
                    const expected = destPath.replace(/\/[^/]+$/, '')
                    console.log(`[cache-cover] writeCoverToShowDir 期望 destParent="${expected}" 实际 destDir.fullPath="${cur?.fullPath}"`)
                    tmpEntry.moveTo(
                      cur,
                      destName,
                      () => { clearTimeout(timer); resolve() },
                      (err: any) => { clearTimeout(timer); reject(new Error(`moveTo ${destName} failed: ${err.message || err}`)) },
                    )
                    return
                  }
                  cur.getDirectory(
                    dirSegs[i],
                    { create: false, exclusive: false },
                    (dir: any) => { cur = dir; next(i + 1) },
                    (err: any) => { clearTimeout(timer); reject(new Error(`getDirectory ${dirSegs[i]} failed: ${err.message || err}`)) },
                  )
                }
                next(0)
              },
              (err: any) => { clearTimeout(timer); reject(new Error(`resolve _doc/ failed: ${err.message || err}`)) },
            )
          },
          (err: any) => { clearTimeout(timer); reject(new Error(`resolve tmp ${tmpPath} failed: ${err.message || err}`)) },
        )
      },
      fail: (err: any) => { clearTimeout(timer); reject(new Error(`download ${picUrl} failed: ${err.errMsg || 'downloadFile failed'}`)) },
    })
  })
}
// #endif

// #ifdef APP-PLUS
declare const plus: any
// #endif

/**
 * 运行时判定 plus.io 是否可用(APP 运行时才有)。H5/小程序构建下 writeCoverToShowDir
 * 整个被 #ifdef APP-PLUS 裁掉,调用点靠本函数短路,不触达被裁掉的引用;
 * checkShowCoverExists 同款守卫(vitest 无条件编译,plus 由测试桩提供,走 APP 分支)。
 */
function hasPlusIo(): boolean {
  return typeof plus !== 'undefined' && !!plus?.io?.resolveLocalFileSystemURL
}

/**
 * 检查剧级封面是否存在。APP 端用 plus.io.resolveLocalFileSystemURL 探,non-APP 端
 * (H5/小程序封面不落盘)直接当不存在。
 *
 * ⚠️ 不能仅靠 failure 回调判断"不存在" —— 某些 5+ runtime 对不存在的路径不调 failure,
 * 而是返回"最近的存在的父目录" entry(见 fs.ts::ensureDir 注释的 quirk)。必须二次验证:
 * entry.isFile === true 且 entry.name === 期望文件名,才算目标文件存在。
 *
 * 导出给 UI 组件(ShowCard / CacheItem)复用,做"本地封面优先"渲染探测。
 */
export function checkShowCoverExists(destPath: string): Promise<boolean> {
  if (!hasPlusIo()) {
    return Promise.resolve(false)
  }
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