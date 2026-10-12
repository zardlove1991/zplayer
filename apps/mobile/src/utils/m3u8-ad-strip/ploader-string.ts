/**
 * m3u8 广告过滤 pLoader 字符串生成器（H5 + APP 双端统一）。
 *
 * 产出一段 IIFE 字符串, 经 yb-video 的 parseHlsConfig 用 new Function 求值后, 作为
 * hls.js 的 custom pLoader。hls.js 请求 playlist (master/variant) 时实例化并调用 load(),
 * 内部即时跑 stripM3u8Ads + URI 重写, 零文件写入。
 *
 * === 双端差异仅在一个 proxyPrefix 参数 ===
 *   APP: proxyPrefix = ''            (webview 无 CORS, URL 原样直连 CDN)
 *   H5:  proxyPrefix = '/__proxy/'   (iframe 必须 vite proxy 绕 CORS)
 *
 * === 必须自包含, 不能 import 也不能读外部全局 ===
 * player page 的 <script setup> 跑在 uni-app 逻辑层 (JSCore/V8 isolate, 无 window);
 * pLoader 字符串被 renderjs / iframe 的 new Function 求值后在 webview 里跑, 它看不到
 * 父页 import 的任何模块。所以 stripM3u8Ads / resolveRelativeUrl 等工具全部内联,
 * 算法与 @zplayer/m3u8-strip 包 (packages/m3u8-strip/src/index.ts) 保持一致
 * (改那边记得同步改这里, verify-ploader-parity.mjs 兜底防漂移)。
 *
 * === 与 vite.config.ts::rewriteM3U8Text 的关系 (H5 dev 双重处理) ===
 * H5 dev 时, 所有 m3u8 经 /__proxy/ 转发, vite proxy 的 rewriteM3U8Text 已经做了
 * strip + URI 重写 (包 /__proxy/)。pLoader 拿到的是已处理文本, 必须幂等:
 *   - stripM3u8Ads 算法本身幂等 (已 strip 的再过一次只剩首个 disc, 不触发广告逻辑 = no-op)
 *   - defaultRewriteUri 加幂等守卫: URL 已是 PROXY_PREFIX 形式则原样返回, 避免双重前缀
 * H5 build (无 dev server) 和 APP 是首次处理, pLoader 发挥完整作用。
 *
 * === 回调签名按 hls.js 1.6.16 (与桌面端 ad-strip-loader.ts 对齐) ===
 * 项目内置 hls.js 已升级到 1.6.16 (mobile/desktop 同版本):
 *   - onSuccess(response, stats, context, networkDetails) —— stats 必须是完整
 *     LoadStats 结构 (见 makeLoadStats), PlaylistLoader 内部会写 stats.parsing.start,
 *     传 {} 会抛 "Cannot set properties of undefined (setting 'start')"。
 *   - onError(response, context, networkDetails, stats) —— 第二参是 context
 *   - onTimeout(stats, context, networkDetails) —— 第一参是 stats
 * playlist 的 responseType 是 "text", 段请求 (.ts/.jpeg, arraybuffer) 走默认
 * fragment loader, 不进 pLoader。data 传 xhr.responseText (string)。
 *
 * 完整设计见 docs/PLAYER-ADSTRIP-UNIFY-SPEC.md。
 */

export function buildPLoaderString(proxyPrefix: string, adStripEnabled = false, genericGroups = false): string {
  return `(function () {
  var PROXY_PREFIX = ${JSON.stringify(proxyPrefix)}
  // 广告过滤开关 (2026-08-24 加): 用户在 playerStore.adStripEnabled 控制。
  // false → 只做 URI 重写 (等价 stripM3u8Ads 非 ad-CDN fallback, 不 strip)
  // true  → 跑完整 strip + URI 重写 (白名单域匹配广告模式签名)
  var AD_STRIP_ENABLED = ${JSON.stringify(adStripEnabled)}
  // 批次 C 实验开关: 通用 DISC 分组层 (仅非白名单域)。默认 false 休眠——真机 gate
  // 通过前不进 pLoader 默认链 (调用方尚未传参)。与 index.ts::genericGroups 同步。
  var GENERIC_GROUPS_ENABLED = ${JSON.stringify(genericGroups)}

  // 开关关闭时的 fallback: 跳过 strip, 仅 URI 重写
  function rewriteOnly(text, baseUrl) {
    return text.split('\\n').map(function (l) { return defaultRewriteUri(l, baseUrl) }).join('\\n')
  }

  function extractHostname(url) {
    if (!url) return ''
    var m = url.match(/^[a-z][a-z0-9+.-]*:\\/\\/([^/?#]*)/i)
    if (!m) return ''
    var authority = m[1]
    var atIdx = authority.lastIndexOf('@')
    var hostPart = atIdx >= 0 ? authority.slice(atIdx + 1) : authority
    var colonIdx = hostPart.indexOf(':')
    return colonIdx >= 0 ? hostPart.slice(0, colonIdx) : hostPart
  }
  function isAdCdn(hostname) {
    // feifei / ffzy (5 段时长模式 4.87/3.33/6.37/1.73/3.33) + 量子资源系列
    // (cdnlzXX / lz-cdnN 多个域, 共享动态 run-length 检测), 见 stripM3u8Ads :: AD_PATTERNS[1]。
    return /feifei|ffzy|cdnlz|lz-cdn/.test(hostname)
  }
  // 还原 PROXY_PREFIX + encodeURIComponent 包裹, 拿真实 URL (判 ad-CDN + 做 baseUrl)。
  // APP 端 PROXY_PREFIX='' 直接原样返回。
  // 关键: H5 的 context.url 是 /__proxy/<encoded>, 必须先 realUrlOf 还原才能正确判域 +
  // 解析相对路径 (否则相对路径基于 localhost:5173 解析, 拼出不存在的地址)。
  function realUrlOf(url) {
    if (!PROXY_PREFIX) return url
    if (url.indexOf(PROXY_PREFIX) === 0) {
      try { return decodeURIComponent(url.slice(PROXY_PREFIX.length)) } catch (e) { return url }
    }
    return url
  }
  // 真实 URL → PROXY_PREFIX 包裹; APP 端原样返回。
  function proxyWrap(url) {
    return PROXY_PREFIX ? PROXY_PREFIX + encodeURIComponent(url) : url
  }
  // WHATWG URL Parser 不继承 base 的 query (与 RFC 3986 §5.3 不同),
  // ffzy 系 master 的 sign= 等鉴权 token 在 variant m3u8 / segment 上必须显式合并。
  function resolveRelativeUrl(ref, baseUrl) {
    var trimmedRef = (ref || '').trim()
    if (!trimmedRef) return ref
    var absolute
    try { absolute = new URL(trimmedRef, baseUrl).toString() }
    catch (e) { return ref }
    var masterQsIdx = baseUrl.indexOf('?')
    if (masterQsIdx === -1) return absolute
    var masterQs = baseUrl.slice(masterQsIdx + 1).split('#')[0]
    if (!masterQs) return absolute
    var queryIdx = absolute.indexOf('?')
    var hashIdx = absolute.indexOf('#')
    var absolutePath, variantQs, absHash
    if (queryIdx >= 0 && (hashIdx < 0 || queryIdx < hashIdx)) {
      absolutePath = absolute.slice(0, queryIdx)
      if (hashIdx > queryIdx) { variantQs = absolute.slice(queryIdx + 1, hashIdx); absHash = absolute.slice(hashIdx) }
      else { variantQs = absolute.slice(queryIdx + 1); absHash = '' }
    } else if (hashIdx >= 0) {
      absolutePath = absolute.slice(0, hashIdx); variantQs = ''; absHash = absolute.slice(hashIdx)
    } else {
      absolutePath = absolute; variantQs = ''; absHash = ''
    }
    var merged = new URLSearchParams(masterQs)
    if (variantQs) {
      new URLSearchParams(variantQs).forEach(function (v, k) {
        if (!merged.has(k)) merged.set(k, v)
      })
    }
    var qs = merged.toString()
    return qs ? absolutePath + '?' + qs + absHash : absolutePath + absHash
  }
  // URI 重写: 相对路径 → 绝对 → proxyWrap。
  // 幂等守卫: H5 dev 时 vite proxy 已经把 URI 包成 PROXY_PREFIX 形式, 这里原样返回,
  // 避免 resolveRelativeUrl + proxyWrap 造成双重前缀 (与 utils/index.ts::defaultRewriteUri 一致)。
  function defaultRewriteUri(line, baseUrl) {
    var t = (line || '').trim()
    if (!t || t.charAt(0) === '#') return line
    if (PROXY_PREFIX && t.indexOf(PROXY_PREFIX) === 0) return t
    return proxyWrap(resolveRelativeUrl(t, baseUrl))
  }
  // stripM3u8Ads: 按广告时长模式精确匹配 strip。三个 pattern:
//   1. feifei/ffzy 5 段 [4.87,3.33,6.37] 前 3 段签名 + blockLen=5, 容差 0.15
//   2. ffzy-online6 系 4 段 [6.96,3.76,2.80] 前 3 段签名 + blockLen=4, 容差 0.15
//   3. cdnlz22 量子资源动态 run-length (不硬编码, 主循环后单独处理)
// ffzy 的 DISC 是均匀分段标记 (每 ~5 段一个), 不是成对包夹广告 —— DISC 配对会误删正常
  // segment。只能按时长模式匹配。ffzy-online6 的 DISC 才是成对包夹 (4 段广告块)。
  // 算法幂等: strip 掉的段不会再出现, 再过一次 no-op。H5 dev (vite proxy) + pLoader 双重安全。
  function stripM3u8Ads(text, opts) {
    var baseUrl = opts.baseUrl
    var hostname = opts.hostname
    var rewriteUri = opts.rewriteUri
    var logTag = opts.logTag || 'm3u8-ad-strip'
    var lines = text.split('\\n')
    if (!isAdCdn(hostname)) {
      // 批次 C 通用 DISC 分组层 (与 index.ts::stripM3u8AdsGeneric 一致, 改那边同步改这里;
      // 算法常量/守卫见 index.ts::stripAdGroupsByDiscontinuity 注释)。零反引号 (IIFE 在
      // 外层 template literal 内), 一切自包含。
      if (!GENERIC_GROUPS_ENABLED) {
        return lines.map(rewriteUri).join('\\n')
      }
      var gExtinf = []
      for (var ge = 0; ge < lines.length; ge++) {
        if (/^#EXTINF:/.test(lines[ge].trim())) gExtinf.push(ge)
      }
      if (gExtinf.length >= 2) {
        // 按 DISC 分块 (语义与 analyzeDiscBlocks 一致: DISC 在两个 segment 之间才算边界)
        var gBlocks = []
        var gCur = null
        for (var gi = 0; gi < lines.length; gi++) {
          var gT = lines[gi].trim()
          if (gT.indexOf('#EXTINF:') === 0) {
            if (!gCur) { gCur = { lineIdx: [], dur: 0 }; gBlocks.push(gCur) }
            var gM = gT.match(/^#EXTINF:([0-9.]+)/)
            var gDur = gM ? parseFloat(gM[1]) : 999
            gCur.lineIdx.push(gi)
            gCur.dur += gDur
          } else if (gT === '#EXT-X-DISCONTINUITY' && gCur && gCur.lineIdx.length > 0) {
            gCur = null
          }
        }
        if (gBlocks.length > 1) {
          var gTotal = 0
          var gMaxI = 0
          for (var gb = 0; gb < gBlocks.length; gb++) {
            gTotal += gBlocks[gb].dur
            if (gBlocks[gb].dur > gBlocks[gMaxI].dur) gMaxI = gb
          }
          // 主导性守卫: 最长组严格大于总时长 50% 才判定 (均匀分段形态整体跳过,
          // 防片头片尾误删; 恰好 50/50 同样跳过, 与 index.ts 单测锁定语义一致)
          if (gBlocks[gMaxI].dur > gTotal * 0.5) {
            var gStrip = {}
            var gRemoved = 0
            for (var gb2 = 0; gb2 < gBlocks.length; gb2++) {
              if (gb2 === gMaxI) continue
              var gD = gBlocks[gb2].dur
              var gIsAd = gD < gBlocks[gMaxI].dur * 0.3
                || ((gb2 === 0 || gb2 === gBlocks.length - 1) && gD < 30)
                || gD < 10
              if (!gIsAd) continue
              for (var gs = 0; gs < gBlocks[gb2].lineIdx.length; gs++) {
                gStrip[gBlocks[gb2].lineIdx[gs]] = true
                gStrip[gBlocks[gb2].lineIdx[gs] + 1] = true
                gRemoved++
              }
            }
            if (gRemoved > 0) {
              var gStale = collectStaleDiscontinuityLines(lines, gExtinf, gStrip)
              var gOut = []
              for (var go = 0; go < lines.length; go++) {
                if (gStrip[go]) continue
                if (gStale[go]) continue
                gOut.push(rewriteUri(lines[go]))
              }
              var gShort = baseUrl.split('?')[0].split('/').pop() || 'm3u8'
              console.log('[' + logTag + '] generic DISC-group layer removed ' + gRemoved + ' segments from ' + gShort + ' (experimental, ' + hostname + ')')
              return gOut.join('\\n')
            }
          }
        }
      }
      return lines.map(rewriteUri).join('\\n')
    }
    // 广告注入器时长模式 (与 index.ts::AD_PATTERNS 保持一致, 改那边同步改这里)
    // 匹配只用前 3 段签名, 实际 strip 整块 blockLen 段:
    //   [0] feifei/ffzy: 4.87/3.33/6.37, blockLen=5 (广告块 ~5 段 / ~20s)
    //   [1] ffzy-online6 系: 6.96/3.76/2.80, blockLen=4 (4 段块 ~17.4s, DISC 成对包夹)
    // [1] 的顺序签名 2026-09-06 起被注入器绕过 (中段漂移到 4.00/2.56 + 起始旋转),
    // 漂移/旋转形态由主循环后的 DISC 小块脊柱检测兜底 (与顺序无关)。
    // 量子资源 (cdnlz / lz-cdn) 是动态 run-length 模式, 不在此数组里硬编码,
    // 在主循环后单独处理 (见下方量子资源段)。
    var AD_PATTERNS = [
      { pattern: [4.87, 3.33, 6.37], tolerance: 0.15, blockLen: 5 },
      { pattern: [6.96, 3.76, 2.80], tolerance: 0.15, blockLen: 4 }
    ]
    // 找所有 EXTINF 行索引
    var extinfIdx = []
    for (var ei = 0; ei < lines.length; ei++) {
      if (/^#EXTINF:/.test(lines[ei].trim())) extinfIdx.push(ei)
    }
    // 预解析每个 EXTINF 的 dur (避免在主循环里反复 regex)
    var extinfDurs = []
    for (var di = 0; di < extinfIdx.length; di++) {
      var dm = lines[extinfIdx[di]].trim().match(/^#EXTINF:([0-9.]+)/)
      extinfDurs.push(dm ? parseFloat(dm[1]) : 999)
    }
    // 标记要 strip 的行 (EXTINF + 紧跟的 segment URL 行)。ENDLIST / 正常 segment 全保留;
    // 与被删广告相邻而失效的 DISC 在构建输出前单独清理。
    var stripSet = {}
    var strippedTotal = 0
    for (var pi = 0; pi < AD_PATTERNS.length; pi++) {
      var pat = AD_PATTERNS[pi].pattern
      var TOL = AD_PATTERNS[pi].tolerance
      var BLK = AD_PATTERNS[pi].blockLen
      for (var i = 0; i <= extinfIdx.length - pat.length; i++) {
        if (stripSet[extinfIdx[i]]) continue  // 已 strip, 跳过
        var durs = []
        for (var j = 0; j < pat.length; j++) {
          durs.push(extinfDurs[i + j])
        }
        var match = true
        for (var jj = 0; jj < pat.length; jj++) {
          if (Math.abs(durs[jj] - pat[jj]) >= TOL) { match = false; break }
        }
        if (match) {
          // 命中签名: strip 整个广告块 (BLK 段), 不只是 pat.length 段
          var endK = Math.min(i + BLK, extinfIdx.length)
          for (var k = i; k < endK; k++) {
            stripSet[extinfIdx[k]] = true       // EXTINF 行
            stripSet[extinfIdx[k] + 1] = true   // segment URL 行 (HLS: EXTINF 紧跟 URL)
          }
          strippedTotal += (endK - i)
          i = endK - 1  // 跳过已 strip, 避免重叠
        }
      }
    }
    // 量子资源广告块: 动态 run-length 检测。
    // 找连续 ≥ AD_RUN_MIN_LENGTH 段精确 4.000s 的 run, 若其后紧邻 ≤ 4.000s 的 transition 段
    // → 整个 run + transition 段都是广告。
    // 2026-09-06 起只对量子域族 (cdnlz / lz-cdn) 启用, 与 index.ts 门控一致: ffzy-play9
    // 正片实测有 7 处 ≥5 段连续 4.000s run (共 112 段, 码率与正片同分布, 不在 DISC 包夹内),
    // 对 ffzy 跑量子检测会误删 ~7.5 分钟正片。ffzy 广告只走 AD_PATTERNS + DISC 脊柱检测。
    if (/cdnlz|lz-cdn/.test(hostname)) {
      var AD_RUN_MIN_LENGTH = 5
      var AD_DUR_TOLERANCE = 0.01
      var AD_TRANSITION_MAX = 4.000 + AD_DUR_TOLERANCE
      var qi = 0
      while (qi < extinfIdx.length) {
        if (Math.abs(extinfDurs[qi] - 4.000) >= AD_DUR_TOLERANCE) { qi++; continue }
        var qj = qi
        while (qj < extinfIdx.length && Math.abs(extinfDurs[qj] - 4.000) < AD_DUR_TOLERANCE) qj++
        var runLen = qj - qi
        if (runLen < AD_RUN_MIN_LENGTH) { qi = qj; continue }
        var hasTransition = qj < extinfIdx.length && extinfDurs[qj] <= AD_TRANSITION_MAX
        if (!hasTransition) { qi = qj; continue }
        for (var k = qi; k <= qj; k++) {
          if (!stripSet[extinfIdx[k]]) {
            stripSet[extinfIdx[k]] = true
            stripSet[extinfIdx[k] + 1] = true
            strippedTotal += 1
          }
        }
        qi = qj + 1
      }
    }
    // ffzy online6 4 段家族: DISC 小块 + 脊柱签名 (与 index.ts 主循环后脊柱检测一致,
    // 改那边同步改这里)。顺序签名 6.96/3.76/2.80 会被中段漂移 (4.00/2.56, 差 0.24 >
    // 容差 0.15) + 起始旋转 (2.92 开头) 绕过; 块级特征与顺序无关, 三重约束:
    //   1. DISC 分出的块 ≤ 6 段 (该源正片块 89~726 段), 且必须是 DISC 双侧包夹的
    //      内部块 (首尾块跳过) —— 半包夹 (正片与广告同块) 时整块判定会误删同块正片;
    //   2. 块内任意连续三段命中 [6.96±0.15, 4.0±0.35, 2.7±0.35] (任意位置起扫, 旋转无关);
    //   3. 块总时长 10~25s。
    // 均匀 ~4.17s 分段形态的正片小块 (feifei-kan 2026-07-23) 不含 6.96 脊柱, 不误伤。
    var AD_SPINE = [6.96, 4.0, 2.7]
    var AD_SPINE_TOL = [0.15, 0.35, 0.35]
    var AD_SPINE_BLOCK_MAX = 6
    var AD_SPINE_TOTAL_MIN = 10
    var AD_SPINE_TOTAL_MAX = 25
    var discBlockOf = []
    for (var dbi = 0; dbi < extinfIdx.length; dbi++) discBlockOf.push(0)
    var discCur = 0
    var discPrevEnd = -1
    for (var dbs = 0; dbs < extinfIdx.length; dbs++) {
      var discLineIdx = extinfIdx[dbs]
      if (discPrevEnd >= 0) {
        for (var dbl = discPrevEnd + 1; dbl < discLineIdx; dbl++) {
          // 精确匹配 (与 index.ts::analyzeDiscBlocks 一致): #EXT-X-DISCONTINUITY-SEQUENCE
          // 等其他 tag 不算块边界, 否则双端块结构分裂
          if (lines[dbl] && lines[dbl].trim() === '#EXT-X-DISCONTINUITY') { discCur++; break }
        }
      }
      discBlockOf[dbs] = discCur
      discPrevEnd = discLineIdx + 1
    }
    var discBlockSegs = []
    for (var dbc = 0; dbc <= discCur; dbc++) discBlockSegs.push([])
    for (var dbi2 = 0; dbi2 < extinfIdx.length; dbi2++) discBlockSegs[discBlockOf[dbi2]].push(dbi2)
    for (var dbk = 0; dbk < discBlockSegs.length; dbk++) {
      if (dbk === 0 || dbk === discBlockSegs.length - 1) continue
      var bSegs = discBlockSegs[dbk]
      if (bSegs.length < AD_SPINE.length || bSegs.length > AD_SPINE_BLOCK_MAX) continue
      var bTotal = 0
      for (var bti = 0; bti < bSegs.length; bti++) bTotal += extinfDurs[bSegs[bti]]
      if (bTotal < AD_SPINE_TOTAL_MIN || bTotal > AD_SPINE_TOTAL_MAX) continue
      var bHit = false
      for (var bp = 0; bp + AD_SPINE.length <= bSegs.length; bp++) {
        var bOk = true
        for (var bj = 0; bj < AD_SPINE.length; bj++) {
          if (Math.abs(extinfDurs[bSegs[bp + bj]] - AD_SPINE[bj]) >= AD_SPINE_TOL[bj]) { bOk = false; break }
        }
        if (bOk) { bHit = true; break }
      }
      if (!bHit) continue
      // 整块判广告: strip 块内全部段。pattern 先命中的段不重复计数。
      for (var bsi = 0; bsi < bSegs.length; bsi++) {
        if (!stripSet[extinfIdx[bSegs[bsi]]]) {
          stripSet[extinfIdx[bSegs[bsi]]] = true
          stripSet[extinfIdx[bSegs[bsi]] + 1] = true
          strippedTotal += 1
        }
      }
    }
    // AI 通用去广告 fallback (与 index.ts 门控一致, 改那边同步改这里): 白名单域 0 命中
    // 模式签名时, 有 DISC 走帧率指纹 / 无 DISC 走前缀聚类兜底。
    if (strippedTotal === 0 && extinfIdx.length > 0) {
      var hasDisc = text.indexOf('#EXT-X-DISCONTINUITY') !== -1
      strippedTotal = hasDisc
        ? stripAdsByFramerate(discBlockOf, discCur + 1, extinfIdx, extinfDurs, stripSet)
        : stripAdsByPrefix(lines, extinfIdx, stripSet)
    }
    // 残留哨兵 (与 index.ts 一致, 改那边同步改这里): strip 后幸存的 DISC 内部小块 =
    // 疑似新形态广告, 只记录不删 (零误删风险)。判据: 清单为混合块结构 (存在 ≥20 段
    // 内容巨块) 时, 巨块间包夹的 3~10 段小块几乎必是广告 (play9 实测 9 块中 4 个小块
    // 全为 pod); 均匀分段形态 (全清单无巨块, feifei-kan 2026-07-23) 不判, 避免把分段
    // 方式当广告。OP/ED 块通常 ≥20 段也不会命中。留档进 localStorage 环形 20 条,
    // 排查时看 __m3u8_residual_ad_suspect_log__。
    if (extinfIdx.length > 0) {
      var resHasBigBlock = false
      for (var rb = 0; rb < discBlockSegs.length; rb++) {
        if (discBlockSegs[rb].length >= 20) { resHasBigBlock = true; break }
      }
      if (resHasBigBlock) {
        var resSuspects = []
        for (var rb2 = 1; rb2 < discBlockSegs.length - 1; rb2++) {
          var rSegs = discBlockSegs[rb2]
          if (rSegs.length < 3 || rSegs.length > 10) continue
          var rStripped = false
          for (var rs = 0; rs < rSegs.length; rs++) {
            if (stripSet[extinfIdx[rSegs[rs]]]) { rStripped = true; break }
          }
          if (!rStripped) resSuspects.push(rb2)
        }
        if (resSuspects.length > 0) {
          var rBrief = []
          for (var rb3 = 0; rb3 < resSuspects.length; rb3++) {
            var rBlock = discBlockSegs[resSuspects[rb3]]
            var rDurs = []
            for (var rd = 0; rd < rBlock.length && rd < 12; rd++) rDurs.push(Math.round(extinfDurs[rBlock[rd]] * 100) / 100)
            rBrief.push('块' + resSuspects[rb3] + '(' + rBlock.length + '段[' + rDurs.join('/') + '])')
          }
          console.warn('[' + logTag + '] ' + resSuspects.length + ' suspicious small DISC blocks survived (possible new ad shape, logged only): ' + rBrief.join(' '))
          try {
            var rEntry = { t: Date.now(), baseUrl: baseUrl.slice(0, 256), hostname: hostname, blocks: [] }
            for (var rb4 = 0; rb4 < resSuspects.length && rb4 < 8; rb4++) {
              var rBlock2 = discBlockSegs[resSuspects[rb4]]
              var rDurs2 = []
              for (var rd2 = 0; rd2 < rBlock2.length && rd2 < 12; rd2++) rDurs2.push(Math.round(extinfDurs[rBlock2[rd2]] * 100) / 100)
              rEntry.blocks.push({ i: resSuspects[rb4], n: rBlock2.length, durs: rDurs2 })
            }
            if (typeof localStorage !== 'undefined') {
              var rKey = '__m3u8_residual_ad_suspect_log__'
              var rLog = []
              try {
                var rRaw = localStorage.getItem(rKey)
                if (rRaw) rLog = JSON.parse(rRaw) || []
              } catch (re) {}
              rLog.unshift(rEntry)
              if (rLog.length > 20) rLog = rLog.slice(0, 20)
              try { localStorage.setItem(rKey, JSON.stringify(rLog)) } catch (re2) {}
            }
          } catch (re3) {
            // 留档尽力而为, 任何意外都不影响播放
          }
        }
      }
    }
    var staleDisc = collectStaleDiscontinuityLines(lines, extinfIdx, stripSet)
    var out = []
    for (var oi = 0; oi < lines.length; oi++) {
      if (stripSet[oi]) continue
      if (staleDisc[oi]) continue
      out.push(rewriteUri(lines[oi]))
    }
    if (strippedTotal > 0) {
      var short = baseUrl.split('?')[0].split('/').pop() || 'm3u8'
      console.log('[' + logTag + '] removed ' + strippedTotal + ' ad segments from ' + short)
    } else if (extinfIdx.length > 0) {
      // master 清单 (index.m3u8) 没有 #EXTINF 分段, 白名单域上 0 命中是必然, 警告 + 留档
      // 全是误报噪音 (与 index.ts 的 0-命中门控一致, 改那边同步改这里)。
      console.warn('[' + logTag + '] 0 segments matched AD_PATTERNS on ' + hostname + ', possible pattern drift')
      // 白名单域 0 命中现场留档 (pLoader 跑在 webview 看不到父页 uni, 只能裸 localStorage,
      // 见 utils/index.ts::recordStripMiss 注释。失败静默吞, 留档绝不影响播放)。
      // 注意: 本块在 IIFE 字符串内 (外层 template literal), 不能用反引号 (会闭合外层),
      // 不能 import, 一切自包含。
      if (isAdCdn(hostname)) {
        try {
          var entry = {
            t: Date.now(),
            baseUrl: baseUrl.slice(0, 256),
            hostname: hostname,
            durs: extinfDurs.slice(0, 400)
          }
          var key = '__m3u8_strip_miss_log__'
          var log = []
          if (typeof localStorage !== 'undefined') {
            try {
              var raw = localStorage.getItem(key)
              if (raw) log = JSON.parse(raw) || []
            } catch (e) {}
            log.unshift(entry)
            if (log.length > 20) log = log.slice(0, 20)
            try { localStorage.setItem(key, JSON.stringify(log)) } catch (e2) {}
          }
        } catch (e3) {
          // 留档尽力而为, 任何意外都不影响播放
        }
      }
    }
    return out.join('\\n')
  }

  // 删除广告后, 原本描述"进入广告/回到正片"的 DISC 会落在两个正片段之间。
  // 保留它们会让 hls.js 重建 transmux session 并重置时间戳, 可能表现为音频继续、画面冻结。
  function collectStaleDiscontinuityLines(lines, extinfIdx, stripSet) {
    var stale = {}
    var start = 0
    while (start < extinfIdx.length) {
      if (!stripSet[extinfIdx[start]]) { start++; continue }
      var end = start + 1
      while (end < extinfIdx.length && stripSet[extinfIdx[end]]) end++
      var prev = start - 1
      var next = end
      var from = prev >= 0 ? extinfIdx[prev] + 2 : 0
      var to = next < extinfIdx.length ? extinfIdx[next] : lines.length
      for (var li = from; li < to; li++) {
        if (lines[li] && lines[li].trim() === '#EXT-X-DISCONTINUITY') stale[li] = true
      }
      start = end
    }
    return stale
  }
  // AI 通用去广告 fallback (与 index.ts::stripAdsByFramerate/stripAdsByPrefix 一致,
  // 改那边同步改这里): 白名单域 0 命中模式签名时, 有 DISC 走帧率指纹 / 无 DISC 走
  // 前缀聚类兜底。缺失会让 APP 在 fallback 本可命中的清单上照播广告, 与 H5/desktop
  // 行为分裂 (verify-ploader-parity 的 fallback 样例兜底防漂)。
  function stripAdsByFramerate(discBlockOf, discBlockCount, extinfIdx, extinfDurs, stripSet) {
    var commonFps = [23.976, 24, 25, 29.97, 30, 50, 60]
    var fpsCounts = {}
    for (var fi = 0; fi < commonFps.length; fi++) fpsCounts[commonFps[fi]] = 0
    for (var fd = 0; fd < extinfDurs.length; fd++) {
      var dur = extinfDurs[fd]
      if (!isFinite(dur)) continue
      for (var fj = 0; fj < commonFps.length; fj++) {
        var frames = dur * commonFps[fj]
        if (Math.abs(frames - Math.round(frames)) < 0.05) fpsCounts[commonFps[fj]]++
      }
    }
    var mainFps = 24
    var maxMatch = 0
    for (var fk = 0; fk < commonFps.length; fk++) {
      if (fpsCounts[commonFps[fk]] > maxMatch) { maxMatch = fpsCounts[commonFps[fk]]; mainFps = commonFps[fk] }
    }
    if (maxMatch === 0) return 0
    if (discBlockCount < 2) return 0
    var blockIsAd = []
    for (var fb = 0; fb < discBlockCount; fb++) blockIsAd.push(false)
    for (var fs = 0; fs < extinfIdx.length; fs++) {
      var d2 = extinfDurs[fs]
      if (!isFinite(d2)) continue
      if (Math.abs(d2 * mainFps - Math.round(d2 * mainFps)) > 0.1) blockIsAd[discBlockOf[fs]] = true
    }
    var stripped = 0
    for (var fs2 = 0; fs2 < extinfIdx.length; fs2++) {
      if (blockIsAd[discBlockOf[fs2]] && !stripSet[extinfIdx[fs2]]) {
        stripSet[extinfIdx[fs2]] = true
        stripSet[extinfIdx[fs2] + 1] = true
        stripped++
      }
    }
    return stripped
  }
  function stripAdsByPrefix(lines, extinfIdx, stripSet) {
    var segUrls = []
    for (var pi = 0; pi < extinfIdx.length; pi++) {
      var urlLine = (lines[extinfIdx[pi] + 1] || '').trim()
      if (urlLine && urlLine.charAt(0) !== '#') segUrls.push({ idx: extinfIdx[pi], url: urlLine })
    }
    if (segUrls.length < 10) return 0
    function commonPrefixLength(a, b) {
      var i = 0
      while (i < a.length && i < b.length && a.charAt(i) === b.charAt(i)) i++
      return i
    }
    var firstSegment = segUrls[0].url
    var maxPrefixLen = 0
    var secondCandidate = ''
    var count1 = 1
    var count2 = 0
    for (var pj = 1; pj < segUrls.length && count1 + count2 < 30; pj++) {
      var url = segUrls[pj].url
      var prefixLen = commonPrefixLength(firstSegment, url)
      if (maxPrefixLen > prefixLen + 1) {
        if (secondCandidate.length < 5) secondCandidate = url
        count2++
      } else {
        maxPrefixLen = prefixLen
        count1++
      }
    }
    if (count2 > count1) firstSegment = secondCandidate
    if (maxPrefixLen === 0) return 0
    var stripped = 0
    for (var pk = 0; pk < segUrls.length; pk++) {
      if (commonPrefixLength(firstSegment, segUrls[pk].url) < maxPrefixLen && !stripSet[segUrls[pk].idx]) {
        stripSet[segUrls[pk].idx] = true
        stripSet[segUrls[pk].idx + 1] = true
        stripped++
      }
    }
    return stripped
  }
  // hls.js 1.6.16 通过 new config.pLoader(config) 实例化 loader, 只调用 load() / abort()
  // / destroy() 三个方法 (playlist-loader.ts 无 instanceof 检查), 不强制继承。
  // 写普通 class, 避开 class extends Hls.DefaultConfig.loader 求值时 Hls 在 renderjs
  // new Function 作用域里的潜在 ReferenceError。段请求兜底用 default loader 实例。
  // 构造完整 LoadStats 结构 (与 hls.js 1.x 内部 new LoadStats() 一致)。
  // PlaylistLoader 的 onSuccess 回调会写 stats.parsing.start,
  // 事件下游 (AbrController 等) 会读 stats.loading / stats.parsing / stats.buffering。
  // 0.7.6 传 {} 没事, 1.x 必须传完整结构, 否则 onSuccess 内直接抛 TypeError。
  // loading.start 填当前时间戳, 避免下游带宽计算读到全 0 / 负数。
  function makeLoadStats() {
    var now = (typeof performance !== 'undefined') ? performance.now() : Date.now()
    return {
      aborted: false,
      loaded: 0,
      retry: 0,
      total: 0,
      chunkCount: 0,
      bwEstimate: 0,
      loading: { start: now, first: now, end: now },
      parsing: { start: 0, end: 0 },
      buffering: { start: 0, first: 0, end: 0 }
    }
  }
  var DefaultLoader = (typeof Hls !== 'undefined' && Hls.DefaultConfig && Hls.DefaultConfig.loader)
    || (typeof window !== 'undefined' && window.Hls && window.Hls.DefaultConfig && window.Hls.DefaultConfig.loader)
  return class {
    constructor(config) {
      this._xhr = null
      this._cfg = config
    }
    load(context, config, callbacks) {
      // hls.js 1.6.16 playlist load 时 context.responseType 是 "text" (master/variant),
      // 段请求 (.ts / .jpeg / .aac) 走默认 fragment loader (config.loader), 不进 pLoader。
      // arraybuffer 分支仅作兜底, 交给默认 XHR loader 透传。
      if (context.responseType === 'arraybuffer') {
        console.log('[pLoader] non-playlist passthrough:', context.url)
        if (DefaultLoader) {
          var fb = new DefaultLoader(this._cfg || config)
          fb.load(context, config, callbacks)
          return
        }
        // hls.js 1.x onError 签名: (response, context, networkDetails, stats)
        callbacks.onError({ code: 0, text: 'pLoader: no default loader available for non-playlist' }, context, null, makeLoadStats())
        return
      }
      console.log('[pLoader] load playlist:', context.url)
      var self = this
      // 用 XHR 而不是 fetch: APP 老 webview 不一定有 fetch, fetch 抛 ReferenceError →
      // .catch → onError → hls.js startLoad() 重试同一个 pLoader → 死循环。
      // XHR 是 APP webview 100% 可用的; H5 iframe 也用 XHR (同源 /__proxy/ 访问)。
      var xhr = new XMLHttpRequest()
      self._xhr = xhr
      try {
        xhr.open('GET', context.url, true)
        // responseType '' / 'text' 才能拿 responseText (string); hls.js 1.x playlist 要 string。
        xhr.responseType = ''
        // 透传 hls.js 的 xhrSetup（bilibili 等需注入 Referer 的源）。失败按默认头继续。
        var xhrSetup = (self._cfg && self._cfg.xhrSetup) || (config && config.xhrSetup)
        if (typeof xhrSetup === 'function') {
          try { xhrSetup(xhr, context.url) } catch (e) { console.log('[pLoader] xhrSetup err:', String(e && e.message || e)) }
        }
      } catch (openErr) {
        console.log('[pLoader] xhr.open failed:', String(openErr && openErr.message || openErr))
        callbacks.onError({ code: 0, text: 'xhr.open failed: ' + String(openErr && openErr.message || openErr) }, context, null, makeLoadStats())
        return
      }
      xhr.onload = function () {
        if (xhr.readyState !== 4) return
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            var text = xhr.responseText
            var realUrl = realUrlOf(context.url)
            var hostname = extractHostname(realUrl)
            var stripped = AD_STRIP_ENABLED
              ? stripM3u8Ads(text, {
                  baseUrl: realUrl,
                  hostname: hostname,
                  rewriteUri: function (l) { return defaultRewriteUri(l, realUrl) },
                  logTag: 'pLoader',
                })
              : rewriteOnly(text, realUrl)
            // hls.js 1.x onSuccess 签名: (response, stats, context, networkDetails)。
            // stats 必须是完整 LoadStats, PlaylistLoader 内部会写 stats.parsing.start,
            // 传 {} 会抛 "Cannot set properties of undefined (setting 'start')"。
            callbacks.onSuccess({ url: context.url, data: stripped }, makeLoadStats(), context)
          } catch (parseErr) {
            console.log('[pLoader] parse err:', String(parseErr && parseErr.message || parseErr))
            callbacks.onError({ code: 0, text: 'parse err: ' + String(parseErr && parseErr.message || parseErr) }, context, null, makeLoadStats())
          }
        } else {
          console.log('[pLoader] HTTP', xhr.status, context.url)
          callbacks.onError({ code: xhr.status || 0, text: 'HTTP ' + xhr.status }, context, null, makeLoadStats())
        }
      }
      xhr.onerror = function () {
        console.log('[pLoader] xhr onerror', context.url)
        callbacks.onError({ code: 0, text: 'xhr network error' }, context, null, makeLoadStats())
      }
      xhr.ontimeout = function () {
        console.log('[pLoader] xhr ontimeout', context.url)
        // hls.js 1.x onTimeout 签名: (stats, context, networkDetails)
        if (typeof callbacks.onTimeout === 'function') {
          callbacks.onTimeout(makeLoadStats(), context, null)
        } else {
          callbacks.onError({ code: 0, text: 'xhr timeout' }, context, null, makeLoadStats())
        }
      }
      try {
        xhr.send()
      } catch (sendErr) {
        console.log('[pLoader] xhr.send failed:', String(sendErr && sendErr.message || sendErr))
        callbacks.onError({ code: 0, text: 'xhr.send failed: ' + String(sendErr && sendErr.message || sendErr) }, context, null, makeLoadStats())
      }
    }
    abort() {
      if (this._xhr) {
        try { this._xhr.abort() } catch (e) {}
        this._xhr = null
      }
    }
    destroy() {
      this.abort()
    }
  }
})()`
}
