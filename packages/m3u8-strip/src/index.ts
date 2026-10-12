/**
 * m3u8 ad-strip + URI rewrite 工具
 *
 * 与 vite.config.ts::rewriteM3U8Text (经 import 复用本函数) + ploader-string.ts
 * (内联算法副本, 改这里记得同步改) 算法保持一致。
 *
 * 匹配策略: 按时长签名匹配广告块, 命中后 strip 整个块 (blockLen 段)。尾部时长会漂移,
 * 不作为判据, 判据只用块前 3 段稳定签名:
 *   - feifei/ffzy 5 段块: 4.87/3.33/6.37 (ffzy 系跨域稳定)
 *   - ffzy-online6 系 4 段块: 6.96/3.76/2.80 (DISC 成对包夹, ~17.4s, 2026-08-02 实测)
 * 量子资源系列改用 run-length + transition 动态检测 (见主循环后 detectQuantumAdBlocks)。
 * ffzy-online6 4 段块的顺序签名会被"中段漂移 + 起始旋转"绕过 (2026-09-06 play9 实测
 * 6.96/4.00/2.56 与 2.92/6.96/4.00/2.56), 由 DISC 小块脊柱检测兜底 (见主循环后), 顺序无关。
 *
 * 用于客户端 m3u8 预处理 (Plan C): 父组件拿到 m3u8 文本后, 调本函数去广告段 +
 * 重写 URI, 把结果打包成 Blob URL (H5) 或本地文件 (APP) 喂给 hls.js。
 *
 * 优势: 算法在普通 .ts 文件里, IDE 提示 / linter / 单元测试全支持;
 * 不再依赖 yb-video 内部的 `new Function('return ' + str)` 字符串解析,
 * 避免"在字符串里写注释会踩 \n 拆注释"等坑。
 *
 * 不命中域 → 退化为纯 URI 重写, 行为与改动前一致(向后兼容)。
 */

// 广告注入器 CDN 白名单 (子串匹配, 不限固定域): 命中启用 ad-strip, 不命中退化为
// 纯 URI 重写 (向后兼容)。
//
// 历史:
//   feifei / ffzy: 多个同族投放域 —— 广告注入器时长组合 4.87/3.33/6.37/1.73/3.33。
//   量子资源系列 (cdnlz / lz-cdn / ...): 多个同族投放域, 共享同一个参数化广告注入器
//   (实测两类 URL 编号形态: 一类脱离主序列 30654286..., 一类连续 aef2af8bab8000XXX,
//   算法统一靠"≥5 段连续
//   4.000s + 后紧邻 ≤4s transition"判定, 见 AD_PATTERNS[1])。
//
// 子串策略: 用 `cdnlz` (匹配 cdnlz22 / cdnlzXX) 和 `lz-cdn` (匹配 lz-cdn1 / lz-cdn2
// ...) 两个 token 覆盖已知量子资源域族。未来加新域只需往正则里加 token。
const AD_CDN_RE = /feifei|ffzy|cdnlz|lz-cdn/

/** 已知广告注入器 CDN 域名白名单 */
export function isAdCdn(hostname: string): boolean {
  return AD_CDN_RE.test(hostname)
}

/** 从 URL 提取 hostname（处理 userinfo@ + port）。失败返回空串。
 *  调用方（ad-strip-loader / ad-filter 等）用它从 m3u8 URL 算 hostname 传给 stripM3u8Ads。 */
export function extractHostname(url: string): string {
  if (!url) return ''
  const m = url.match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i)
  if (!m) return ''
  const authority = m[1]
  const atIdx = authority.lastIndexOf('@')
  const hostPart = atIdx >= 0 ? authority.slice(atIdx + 1) : authority
  const colonIdx = hostPart.indexOf(':')
  return colonIdx >= 0 ? hostPart.slice(0, colonIdx) : hostPart
}

export interface StripOptions {
  /** 原始 m3u8 的 URL, 用于解析相对路径 */
  baseUrl: string
  /** upstream 域名, 决定是否启用 ad-strip */
  hostname: string
  /**
   * URI 重写函数, 一般:
   *   - H5 走 /__proxy/ (proxyUrl(url))
   *   - APP 原样返回 (proxyUrl 在 APP 端原样返回)
   * 入参是 m3u8 里的一行 (可能是 segment URI / variant URI), 出参是喂给 hls.js 的 URL。
   * 如果行不是 URI (空行 / #EXTM3U / #EXTINF / ...), 函数应原样返回。
   */
  rewriteUri: (line: string) => string
  /** 调试日志 tag, 默认 'm3u8-ad-strip' */
  logTag?: string
  /**
   * 实验性:通用广告过滤 (批次 C, 默认 false)。仅对**非白名单域**生效——护栏外的
   * 新广告域自动覆盖, 无需改代码加域名。白名单域 (ffzy/feifei/量子) 不走此层:
   * 签名/脊柱/量子/帧率链已覆盖且更精确, 通用层不对其保下的正片二次判决。
   *
   * 算法 = Kazumi hls_ad_filter 式 DISC 分组统计 + 主导性守卫 (严格过半 >50%), 详见
   * stripAdGroupsByDiscontinuity。语义边界: 中插式 SSAI (内容被广告切成多个可比块,
   * 无过半主导块) 会被守卫跳过——防误删优先, 该形态由残留哨兵留档观察。
   */
  genericGroups?: boolean
}

/**
 * 把 m3u8 文本处理成"无广告段 + URI 已重写"的文本。
 *
 * 不会改输入参数, 返回新字符串。
 */
export function stripM3u8Ads(text: string, opts: StripOptions): string {
  const { baseUrl, hostname, rewriteUri, logTag = 'm3u8-ad-strip' } = opts
  const lines = text.split('\n')

  // 非白名单域: 默认纯 URI 重写。批次 C 实验开关开启时走通用 DISC 分组层 (仅非白名单域,
  // 白名单域的精确链不重复跑——ffzy play9 零回归的构造性保证)。
  if (!isAdCdn(hostname)) {
    if (!opts.genericGroups) return lines.map(rewriteUri).join('\n')
    return stripM3u8AdsGeneric(text, lines, baseUrl, hostname, rewriteUri, logTag)
  }

  // 广告注入器时长模式 (按广告注入器特征逐个枚举, 时长组合是唯一可靠特征)。
  //
  // AD_PATTERNS[0]: feifei / ffzy (共享一个注入器) —— 广告块 ~20s, 前三段签名
  //   4.87/3.33/6.37 跨多个 ffzy 域稳定;
  //   第四/五段时长会漂移 —— 早期实测 1.73/3.33, 同族的另一剧实测
  //   2.10/2.97 (2026-08-01). 故只用前三段做"是否广告"判定, 实际 strip 的块长度由
  //   blockLen (5) 单独给, 与 ffzy "~5 段一个 DISC 段" 的分段粒度一致。
  //   ffzy 的 DISCONTINUITY 是均匀分段标记, 不是成对包夹广告; 广告可能跨多个 DISC
  //   (注入器在广告中间插 DISC 分段)。DISC 配对会误删正常 segment, 必须按时长模式精确匹配。
  //
  // AD_PATTERNS[1]: ffzy-online6 系 4 段广告块 (DISC 成对包夹, ~17.4s) —— 实测
  //   online6 形态样本 (2026-08-02): 整文件 9 个 DISC, 只有两个 4 段小 run
  //   (seg#419-422 与 seg#1428-1431) 是广告, 时长序列完全相同 6.96/3.76/2.80/3.84,
  //   内容段全部围绕 ~4.17s 主时长。签名 6.96/3.76/2.80 在全文件只命中这两个位置
  //   (1842 段 0 误报)。跟 ffzy[0] 一样只用前 3 段签名 + blockLen=4 strip 整块,
  //   尾部段漂移不影响命中。
  //   2026-09-06 play9 实测该顺序签名已被绕过: 中段漂移到 4.00/2.56 (各差 0.24 >
  //   容差 0.15), 且块起始旋转 (2.92 开头)。此 pattern 保留 (对未漂移的旧形态仍
  //   精确), 漂移/旋转形态由下方 DISC 小块脊柱检测兜底。
  //
  // 量子资源 (AD_CDN_RE 里 cdnlz / lz-cdn, 参数化广告注入器): 硬编码长度不可靠 ——
  //   同族样本实测 6 段和 5/6/7/8/14/17/50 段都出现。
  //   改用"run-length 检测 + transition 段吞尾" (见主循环后 detectQuantumAdBlocks):
  //   找连续 ≥ 5 段精确 4.000s, 若其后紧邻 ≤ 4.000s 的 transition 段 → 整个 run +
  //   transition 都是广告。特征: 时长固定 4.000s; run 后必有 1 段 ≤ 4.000s transition;
  //   URL 编号是否连续不能作为判据 (两类同族样本分别为脱离主序列 / 连续),
  //   必须纯靠时长。正常段连续 4.000s run 实测最长 4, 不会触发 ≥ 5 阈值。
  const AD_PATTERNS: { pattern: number[], tolerance: number, blockLen: number }[] = [
    // 匹配只用前 3 段时长签名 (4.87/3.33/6.37), 实际 strip 整块 blockLen=5 段
    // (ffzy 广告块固定 ~5 段 / ~20s)。blockLen >= pattern.length 必须成立。
    { pattern: [4.87, 3.33, 6.37], tolerance: 0.15, blockLen: 5 },
    // ffzy-online6 4 段广告块: 前 3 段签名 6.96/3.76/2.80, strip 整块 blockLen=4 段
    { pattern: [6.96, 3.76, 2.80], tolerance: 0.15, blockLen: 4 },
  ]

  // 找所有 EXTINF 行索引
  const extinfIdx: number[] = []
  for (let i = 0; i < lines.length; i++) {
    if (/^#EXTINF:/.test(lines[i].trim())) extinfIdx.push(i)
  }

  // 解析每个 EXTINF 的 dur (避免在主循环里反复 regex)
  const extinfDurs: number[] = []
  for (const idx of extinfIdx) {
    const m = lines[idx].trim().match(/^#EXTINF:([0-9.]+)/)
    extinfDurs.push(m ? parseFloat(m[1]) : 999)
  }

  // 标记要 strip 的行 (EXTINF + 紧跟的 segment URL 行)。ENDLIST / 正常 segment 全保留;
  // 与被删广告相邻而失效的 DISC 在构建输出前单独清理。
  // 对每个 AD_PATTERNS 条目各扫一遍: 命中时长签名则 strip 整块 blockLen 段。
  // 量子资源 (cdnlz / lz-cdn, 参数化注入器) 时长不固定, 不能硬编码 pattern, 主循环后
  // 单独走 detectQuantumAdBlocks 动态 run-length 检测。
  // stripSet 去重防重叠匹配。blockLen 不可越界: 超过剩余段数则只 strip 到末尾。
  const stripSet = new Set<number>()
  let strippedTotal = 0
  for (let patIdx = 0; patIdx < AD_PATTERNS.length; patIdx++) {
    const { pattern, tolerance, blockLen } = AD_PATTERNS[patIdx]
    for (let i = 0; i <= extinfIdx.length - pattern.length; i++) {
      if (stripSet.has(extinfIdx[i])) continue
      const durs: number[] = []
      for (let j = 0; j < pattern.length; j++) {
        durs.push(extinfDurs[i + j])
      }
      if (pattern.every((d, j) => Math.abs(durs[j] - d) < tolerance)) {
        // 命中签名: strip 整个广告块 (blockLen 段), 不只是 pattern.length 段
        const end = Math.min(i + blockLen, extinfIdx.length)
        for (let k = i; k < end; k++) {
          stripSet.add(extinfIdx[k])
          stripSet.add(extinfIdx[k] + 1)
        }
        strippedTotal += (end - i)
        i = end - 1  // 跳过已 strip, 避免重叠匹配
      }
    }
  }

  // 量子资源广告块 (cdnlz / lz-cdn): 动态 run-length 检测。
  // 找连续 ≥ AD_RUN_MIN_LENGTH 段精确 4.000s 的 run, 若其后紧邻 ≤ 4.000s 的 transition 段
  // → 整个 run + transition 段都是广告。详细边界条件见 AD_PATTERNS 上方注释。
  //
  // 2026-09-06 起只对量子域族启用: ffzy-play9 正片实测存在 7 处 ≥5 段连续 4.000s run
  // (片中 6 处 + 片尾 62 段, 共 112 段; 码率 1167~2293kbps 与正片分布 1117~3024 重合,
  // pod 广告段则是 2732±534; 且这些 run 不在 DISC 包夹内) —— "正片 4.000s run 最长 4 段"
  // 的不变量只在 cdnlz 域族实测过, 对 ffzy 不成立, 跑量子检测会误删 ~7.5 分钟正片
  // (app 实测 "removed 122" = 112 误删正片 + 10 真广告)。ffzy 广告只走 AD_PATTERNS +
  // DISC 脊柱检测。
  const QUANTUM_CDN_RE = /cdnlz|lz-cdn/
  if (QUANTUM_CDN_RE.test(hostname)) {
    const AD_RUN_MIN_LENGTH = 5
    const AD_DUR_TOLERANCE = 0.01
    const AD_TRANSITION_MAX = 4.000 + AD_DUR_TOLERANCE // 4.01
    let i = 0
    while (i < extinfIdx.length) {
      // 找连续 dur=4.000 (容差 0.01) 的 run
      if (Math.abs(extinfDurs[i] - 4.000) >= AD_DUR_TOLERANCE) {
        i++
        continue
      }
      let j = i
      while (j < extinfIdx.length && Math.abs(extinfDurs[j] - 4.000) < AD_DUR_TOLERANCE) j++
      const runLen = j - i
      // run 太短 (正常段) → 跳过
      if (runLen < AD_RUN_MIN_LENGTH) {
        i = j
        continue
      }
      // 检查 run 后紧邻 transition 段 (≤ 4.01)
      const hasTransition = j < extinfIdx.length && extinfDurs[j] <= AD_TRANSITION_MAX
      if (!hasTransition) {
        // 没有 transition 段, 可能是巧合连续 4.000s (例 seg#85-89 后跟 7.64), 不 strip
        i = j
        continue
      }
      // 整个 run + transition 段都是广告
      for (let k = i; k <= j; k++) {
        // 已 strip 的不重复加 (去重)
        if (!stripSet.has(extinfIdx[k])) {
          stripSet.add(extinfIdx[k])
          stripSet.add(extinfIdx[k] + 1)
          strippedTotal += 1
        }
      }
      i = j + 1
    }
  }

  // ffzy online6 4 段广告块家族 —— DISC 小块 + 脊柱签名检测 (2026-09-06 play9 实测)。
  // AD_PATTERNS[1] 的顺序签名 6.96/3.76/2.80 被注入器绕过: 中段漂移到 4.00/2.56 (各差
  // 0.24 > 容差 0.15), 且块起始旋转 (2.92 开头), 从任何段起点都凑不齐顺序签名。改用与
  // 顺序无关的块级特征, 三重约束:
  //   1. 块由 #EXT-X-DISCONTINUITY 分出且 ≤ AD_SPINE_BLOCK_MAX 段 (该源正片块 89~726 段),
  //      且必须是 DISC 双侧包夹的内部块 (首尾块跳过) —— 半包夹 (正片与广告同块, 块首无
  //      DISC) 时整块判定会误删同块正片, 见 verify-ploader-parity AD_ONLINE6 样例;
  //   2. 块内存在连续三段命中脊柱 [6.96±0.15, 4.0±0.35, 2.7±0.35] —— 老形态 6.96/3.76/2.80
  //      与新形态 6.96/4.00/2.56 都命中, 旋转起始靠"任意位置起扫"覆盖;
  //   3. 块总时长 10~25s (二次约束)。
  // 均匀 ~4.17s 分段形态的正片小块 (feifei-kan 2026-07-23) 不含 6.96 脊柱, 不误伤。
  const AD_SPINE = [6.96, 4.0, 2.7]
  const AD_SPINE_TOL = [0.15, 0.35, 0.35]
  const AD_SPINE_BLOCK_MAX = 6
  const AD_SPINE_TOTAL_MIN = 10
  const AD_SPINE_TOTAL_MAX = 25
  // DISC 分块只解析一次, 脊柱检测 / 帧率 fallback / 残留哨兵共用
  const discBlocks = analyzeDiscBlocks(text)
  for (let b = 1; b < discBlocks.length - 1; b++) {
    const blockSegs = discBlocks[b].segs
    if (blockSegs.length < AD_SPINE.length || blockSegs.length > AD_SPINE_BLOCK_MAX) continue
    const blockTotal = discBlocks[b].totalDur
    if (blockTotal < AD_SPINE_TOTAL_MIN || blockTotal > AD_SPINE_TOTAL_MAX) continue
    let spineHit = false
    for (let p = 0; p + AD_SPINE.length <= blockSegs.length; p++) {
      let segMatch = true
      for (let j = 0; j < AD_SPINE.length; j++) {
        if (Math.abs(blockSegs[p + j].dur - AD_SPINE[j]) >= AD_SPINE_TOL[j]) {
          segMatch = false
          break
        }
      }
      if (segMatch) {
        spineHit = true
        break
      }
    }
    if (!spineHit) continue
    // 整块判广告: strip 块内全部段。pattern 先命中的段不重复计数。
    for (const seg of blockSegs) {
      if (!stripSet.has(seg.lineIdx)) {
        stripSet.add(seg.lineIdx)
        stripSet.add(seg.lineIdx + 1)
        strippedTotal += 1
      }
    }
  }

  // AI 通用去广告 fallback (zyfun fixAdM3u8Ai 算法): 白名单域 0 命中模式签名时, 用
  // 帧率指纹 (SSAI) / 前缀聚类 (非 SSAI) 兜底。纯函数, 不发网络请求。必须在构建 out
  // 之前运行, 确保 stripSet 被完整填充。
  if (strippedTotal === 0 && extinfIdx.length > 0) {
    const hasDiscontinuity = text.includes('#EXT-X-DISCONTINUITY')
    strippedTotal = hasDiscontinuity
      ? stripAdsByFramerate(discBlocks, extinfIdx, extinfDurs, stripSet)
      : stripAdsByPrefix(lines, extinfIdx, stripSet)
  }

  // 第一层哨兵 (2026-09-06): strip 后幸存的 DISC 内部小块 = 疑似新形态广告, 只记录不删
  // (零误删风险)。判据见 findResidualSuspectBlocks —— 混合块结构 (有内容巨块) 下巨块间
  // 包夹的小块几乎必是广告 (play9 实测 9 块中 4 个小块全为 pod); 已被 pattern/脊柱/fallback
  // 删掉的块不算残留。留档供离线复盘, 新形态出现第一次就能被捕获, 不用等用户肉眼发现。
  if (extinfIdx.length > 0) {
    const suspects = findResidualSuspectBlocks(discBlocks)
      .filter(b => !b.segs.some(s => stripSet.has(s.lineIdx)))
    if (suspects.length > 0) {
      const brief = suspects
        .map(b => `块${b.index}(${b.segs.length}段[${b.segs.map(s => s.dur.toFixed(2)).join('/')}])`)
        .join(' ')
      console.warn(`[${logTag}] ${suspects.length} suspicious small DISC blocks survived (possible new ad shape, logged only): ${brief}`)
      recordResidualSuspect(baseUrl, hostname, suspects)
    }
  }

  const staleDiscontinuityLines = strippedTotal > 0
    ? collectStaleDiscontinuityLines(lines, extinfIdx, stripSet)
    : new Set<number>()

  // 构建输出: 跳过 stripSet 中的行, 其余走 rewriteUri
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    if (stripSet.has(i)) continue
    if (staleDiscontinuityLines.has(i)) continue
    out.push(rewriteUri(lines[i]))
  }

  if (strippedTotal > 0) {
    const short = baseUrl.split('?')[0].split('/').pop() || 'm3u8'
    console.log(`[${logTag}] removed ${strippedTotal} ad segments from ${short}`)
  } else if (extinfIdx.length > 0) {
    // master 清单 (index.m3u8) 只有 #EXT-X-STREAM-INF 变体条目, 没有 #EXTINF 分段, 白名单域
    // 上每次播放都会 0 命中 —— 警告 + 留档全是误报噪音 (2026-09-06 play9 实测), 还白占
    // recordStripMiss 的 20 条诊断环形配额。只有真正含分段的 variant 才值得报告 drift。
    console.warn(`[${logTag}] 0 segments matched AD_PATTERNS on ${hostname}, possible pattern drift — update AD_PATTERNS if ads reappear`)
    // 白名单域 0 命中 = 大概率又是尾部漂移了 (见 memory ffzy-ad-tail-drift)。把现场
    // (baseUrl + hostname + extinf 时长列表) 环形存进 storage, 下次离线复现不用再依赖
    // 用户贴 URL。非白名单域本来就 0 命中 (走纯 URI 重写), 留档无意义, 跳过。
    if (isAdCdn(hostname)) {
      recordStripMiss(baseUrl, hostname, extinfDurs)
    }
  }

  return out.join('\n')
}

// ==================== 批次 C:通用 DISC 分组层 (实验开关, 仅非白名单域) ====================
//
// 算法蓝本 Kazumi utils/m3u8_ad_filter.dart (mimics FFmpeg hls_ad_filter), 加一道
// 主导性守卫。判定流程:
//   1. 按 DISC 分组 (analyzeDiscBlocks, ≥2 组才继续);
//   2. 主导性守卫: 最长组时长**严格大于**全清单总时长 50% 才进入判定 —— 均匀分段
//      形态 (ffzy 52-DISC, 各组 ~20s 相近) 最长组占比 ~1/N 远低于 50%, 整体跳过,
//      防「首末组 <30s」规则切掉片头片尾 (Kazumi 原版在 ffzy 均匀形态上的确定性误删,
//      见 docs/KAZUMI-COMPARATIVE-STUDY-2026-10.md §三 误伤推演); 恰好 50/50 的两组
//      (无严格主导) 同样跳过, 否则「末组 <30s」会删掉一半内容 (单测锁定)。
//   3. 广告组判定 (全部相对最长组, 跳过最长组自身):
//      - 时长 < 最长组 30%; 或
//      - 首组/末组 且 < 30s; 或
//      - 任意组 且 < 10s (几乎必然是广告)。
// 语义边界 (守卫的代价, 防误删优先): 中插式 SSAI (内容被广告切成多个可比块,
// 无 ≥50% 主导块) 不判定——该形态由白名单域的签名/脊柱层管, 通用域由残留哨兵留档。

/** 主导性守卫: 最长组时长须**严格大于**全清单总时长的该比例 (真主导, 50/50 跳过) */
const GENERIC_DOMINANCE_RATIO = 0.5
/** 非最长组时长 < 最长组的该比例 → 广告 (Kazumi 同款) */
const GENERIC_SHORT_RATIO = 0.3
/** 首组/末组时长 < 该秒数 → 广告 (Kazumi 同款) */
const GENERIC_EDGE_MAX_SECS = 30
/** 任意组时长 < 该秒数 → 广告 (Kazumi 同款) */
const GENERIC_ABS_MIN_SECS = 10

/**
 * 通用 DISC 分组统计层核心 (纯函数)。往 stripSet 里标记广告组的行 (EXTINF + 紧跟
 * URL 行), 返回剥离的 segment 数。已标记段从组时长中剔除 (防御性: 理论上本层只
 * 在独立路径调用, stripSet 初始为空)。导出供单测与 parity 对齐。
 */
export function stripAdGroupsByDiscontinuity(
  blocks: DiscBlockInfo[],
  stripSet: Set<number>,
): number {
  const live = blocks
    .map((b) => {
      const liveSegs = b.segs.filter(s => !stripSet.has(s.lineIdx))
      return { segs: liveSegs, dur: liveSegs.reduce((a, s) => a + s.dur, 0) }
    })
    .filter(b => b.segs.length > 0)
  if (live.length <= 1) return 0

  const totalDur = live.reduce((a, b) => a + b.dur, 0)
  let maxIdx = 0
  for (let i = 1; i < live.length; i++) {
    if (live[i].dur > live[maxIdx].dur) maxIdx = i
  }
  if (live[maxIdx].dur <= totalDur * GENERIC_DOMINANCE_RATIO) return 0

  let removed = 0
  for (let i = 0; i < live.length; i++) {
    if (i === maxIdx) continue
    const dur = live[i].dur
    const isAd = dur < live[maxIdx].dur * GENERIC_SHORT_RATIO
      || ((i === 0 || i === live.length - 1) && dur < GENERIC_EDGE_MAX_SECS)
      || dur < GENERIC_ABS_MIN_SECS
    if (!isAd) continue
    for (const s of live[i].segs) {
      stripSet.add(s.lineIdx)
      stripSet.add(s.lineIdx + 1)
      removed++
    }
  }
  return removed
}

/** 通用层的独立处理路径 (非白名单域 + genericGroups 开): 分组统计 → strip → 失效 DISC 清理 → 重写。 */
function stripM3u8AdsGeneric(
  text: string,
  lines: string[],
  baseUrl: string,
  hostname: string,
  rewriteUri: (line: string) => string,
  logTag: string,
): string {
  const extinfIdx: number[] = []
  for (let i = 0; i < lines.length; i++) {
    if (/^#EXTINF:/.test(lines[i].trim())) extinfIdx.push(i)
  }
  if (extinfIdx.length < 2) return lines.map(rewriteUri).join('\n')

  const stripSet = new Set<number>()
  const removed = stripAdGroupsByDiscontinuity(analyzeDiscBlocks(text), stripSet)
  if (removed === 0) return lines.map(rewriteUri).join('\n')

  const staleDisc = collectStaleDiscontinuityLines(lines, extinfIdx, stripSet)
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    if (stripSet.has(i)) continue
    if (staleDisc.has(i)) continue
    out.push(rewriteUri(lines[i]))
  }
  const short = baseUrl.split('?')[0].split('/').pop() || 'm3u8'
  console.log(`[${logTag}] generic DISC-group layer removed ${removed} segments from ${short} (experimental, ${hostname})`)
  return out.join('\n')
}

/** 收集只服务于被删广告的 DISC 标记，避免正片段被误切到新的解码/转码会话。 */
function collectStaleDiscontinuityLines(
  lines: string[],
  extinfIdx: number[],
  stripSet: Set<number>,
): Set<number> {
  const stale = new Set<number>()
  const isStripped = (segmentIndex: number) => stripSet.has(extinfIdx[segmentIndex])
  let start = 0

  while (start < extinfIdx.length) {
    if (!isStripped(start)) {
      start++
      continue
    }

    let end = start + 1
    while (end < extinfIdx.length && isStripped(end)) end++

    const previousSegment = start - 1
    const nextSegment = end
    const rangeStart = previousSegment >= 0 ? extinfIdx[previousSegment] + 2 : 0
    const rangeEnd = nextSegment < extinfIdx.length ? extinfIdx[nextSegment] : lines.length

    for (let i = Math.max(0, rangeStart); i < rangeEnd; i++) {
      if (lines[i]?.trim() === '#EXT-X-DISCONTINUITY') stale.add(i)
    }

    start = end
  }

  return stale
}

/** DISC 分块中的一个 segment。lineIdx = EXTINF 行号 (stripSet 按 EXTINF 行索引), dur = 时长秒。 */
export interface DiscBlockSeg {
  lineIdx: number
  dur: number
}

/** DISC 分块结构 (stripM3u8Ads 脊柱检测/帧率 fallback/analyze-m3u8.mjs 诊断脚本共用)。 */
export interface DiscBlockInfo {
  /** 块号 (0 起) */
  index: number
  /** 块内首段的 segment 序号 (全清单 0 起的顺序号) */
  segStart: number
  segs: DiscBlockSeg[]
  /** 块内段时长总和 (秒) */
  totalDur: number
}

/**
 * 按 #EXT-X-DISCONTINUITY 把 segment 分块。
 * 语义: DISC 出现在两个 segment 之间才算块边界; 首个 segment 之前的 DISC 不是边界
 * (半包夹样例依赖此语义, 见 verify-ploader-parity AD_ONLINE6)。
 * `#EXT-X-DISCONTINUITY-SEQUENCE` 等其他 tag 不算边界 (精确匹配)。
 */
export function analyzeDiscBlocks(text: string): DiscBlockInfo[] {
  const lines = text.split('\n')
  const blocks: DiscBlockInfo[] = []
  let cur: DiscBlockInfo | null = null
  let segOrdinal = 0
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (trimmed.startsWith('#EXTINF:')) {
      if (!cur) {
        cur = { index: blocks.length, segStart: segOrdinal, segs: [], totalDur: 0 }
        blocks.push(cur)
      }
      const m = trimmed.match(/^#EXTINF:([0-9.]+)/)
      const dur = m ? parseFloat(m[1]) : 999
      cur.segs.push({ lineIdx: i, dur })
      cur.totalDur += dur
      segOrdinal++
    }
    else if (trimmed === '#EXT-X-DISCONTINUITY' && cur && cur.segs.length > 0) {
      cur = null
    }
  }
  return blocks
}

/**
 * 残留哨兵判据 (2026-09-06): 从 DISC 分块里找"疑似漏网广告"的小块 —— 只诊断不删,
 * 由调用方决定记录 / 展示。判据:
 *   - 清单为混合块结构: 存在 ≥ bigBlockMinSegs 段的内容巨块 (play9 实测 89~726 段)。
 *     均匀分段形态 (feifei-kan 2026-07-23: 全清单 ~5 段块, 无巨块) 不判, 避免把
 *     分段方式当广告。
 *   - 嫌疑块 = 内部块 (首尾块除外, 半包夹防误删) 且段数在 [minSegs, maxSegs]
 *     (3~10 段 ≈ 12~70s; OP/ED 块通常 ≥ 20 段, 不会命中)。
 */
export function findResidualSuspectBlocks(
  blocks: DiscBlockInfo[],
  minSegs = 3,
  maxSegs = 10,
  bigBlockMinSegs = 20,
): DiscBlockInfo[] {
  if (!blocks.some(b => b.segs.length >= bigBlockMinSegs)) return []
  return blocks.filter((b, i) =>
    i > 0
    && i < blocks.length - 1
    && b.segs.length >= minSegs
    && b.segs.length <= maxSegs,
  )
}

/**
 * SSAI (Server-Side Ad Insertion) 帧率指纹去广告 — 通用 fallback 算法。
 *
 * 移植自 zyfun fixAdM3u8Ai 的 SSAI 分支。
 * 原理: 正片 segment 的时长 × 帧率接近整数帧 (帧率对齐); 广告 segment 来自不同
 * 编码源, dur × mainFps 偏离整数 > 0.1。按 #EXT-X-DISCONTINUITY 分块, 整块判定:
 * 块内任一 segment 帧率不匹配 → 整块视为广告。
 *
 * 纯函数, 不发网络请求。
 *
 * @returns 剥离的 segment 数量
 */
function stripAdsByFramerate(
  discBlocks: DiscBlockInfo[],
  extinfIdx: number[],
  extinfDurs: number[],
  stripSet: Set<number>,
): number {
  const commonFps = [23.976, 24, 25, 29.97, 30, 50, 60]
  const fpsCounts: Record<string, number> = {}
  for (const fps of commonFps) fpsCounts[fps] = 0

  // 统计每个 fps 下多少 segment 的 dur*fps 接近整数帧
  for (const dur of extinfDurs) {
    if (!Number.isFinite(dur)) continue
    for (const fps of commonFps) {
      const frames = dur * fps
      if (Math.abs(frames - Math.round(frames)) < 0.05) fpsCounts[fps]++
    }
  }

  // 找匹配最多的 fps = 主视频帧率
  let mainFps = 24
  let maxMatch = 0
  for (const fps of commonFps) {
    if (fpsCounts[fps] > maxMatch) {
      maxMatch = fpsCounts[fps]
      mainFps = fps
    }
  }

  // 没有足够数据判断 → 不去广告
  if (maxMatch === 0) return 0

  // 按 DISC 块判定: blockOf[si] = 段 si 的块号 (由 analyzeDiscBlocks 的分块展开)
  if (discBlocks.length < 2) return 0
  const blockOf: number[] = new Array(extinfDurs.length).fill(0)
  for (let bi = 0; bi < discBlocks.length; bi++) {
    const block = discBlocks[bi]
    for (let k = 0; k < block.segs.length; k++) blockOf[block.segStart + k] = bi
  }

  // 标记每个块是否含帧率不匹配的 segment
  const blockIsAd: boolean[] = new Array(discBlocks.length).fill(false)
  for (let si = 0; si < extinfIdx.length; si++) {
    const dur = extinfDurs[si]
    if (!Number.isFinite(dur)) continue
    const frames = dur * mainFps
    if (Math.abs(frames - Math.round(frames)) > 0.1) {
      blockIsAd[blockOf[si]] = true
    }
  }

  // 剥离广告块的所有 segment
  let stripped = 0
  for (let si = 0; si < extinfIdx.length; si++) {
    if (blockIsAd[blockOf[si]] && !stripSet.has(extinfIdx[si])) {
      stripSet.add(extinfIdx[si])
      stripSet.add(extinfIdx[si] + 1)
      stripped++
    }
  }
  return stripped
}

/**
 * 非 SSAI 流公共前缀聚类去广告 — 通用 fallback 算法。
 *
 * 移植自 zyfun fixAdM3u8Ai 的常规通道分支。
 * 原理: 正片 segment 共享同一 CDN 路径前缀 (如 /vod/xxx/seg-001.ts);
 * 广告 segment 来自不同注入器, URL 前缀与正片不同。采样前 30 个 segment 确定多数
 * 前缀, 偏离该前缀的 segment 视为广告。
 *
 * 纯函数, 不发网络请求。
 *
 * @returns 剥离的 segment 数量
 */
function stripAdsByPrefix(
  lines: string[],
  extinfIdx: number[],
  stripSet: Set<number>,
): number {
  // 收集所有 segment URL (EXTINF 行的下一行)
  const segUrls: { idx: number, url: string }[] = []
  for (const idx of extinfIdx) {
    const urlLine = lines[idx + 1]?.trim()
    if (urlLine && !urlLine.startsWith('#')) {
      segUrls.push({ idx, url: urlLine })
    }
  }
  if (segUrls.length < 10) return 0

  const commonPrefixLength = (a: string, b: string): number => {
    let i = 0
    while (i < a.length && i < b.length && a[i] === b[i]) i++
    return i
  }

  // 采样前 30 个 segment 确定多数前缀
  let firstSegment = segUrls[0].url
  let maxPrefixLen = 0
  let secondCandidate = ''
  let count1 = 1
  let count2 = 0
  for (let i = 1; i < segUrls.length && count1 + count2 < 30; i++) {
    const url = segUrls[i].url
    const prefixLen = commonPrefixLength(firstSegment, url)
    if (maxPrefixLen > prefixLen + 1) {
      if (secondCandidate.length < 5) secondCandidate = url
      count2++
    } else {
      maxPrefixLen = prefixLen
      count1++
    }
  }
  // 首段本身是广告 → 用第二候选 (首个偏离段)
  if (count2 > count1) firstSegment = secondCandidate
  if (maxPrefixLen === 0) return 0

  // 剥离偏离多数前缀的 segment
  let stripped = 0
  for (const { idx, url } of segUrls) {
    if (commonPrefixLength(firstSegment, url) < maxPrefixLen && !stripSet.has(idx)) {
      stripSet.add(idx)
      stripSet.add(idx + 1)
      stripped++
    }
  }
  return stripped
}

/**
 * 白名单域 0 命中现场留档: 存 baseUrl + hostname + extinf 时长列表 (不存全文, 几 KB 够诊断),
 * 环形保留最近 20 条。下次遇到同源失效直接离线看哪几段时长变了, 不用等用户贴 URL。
 *
 * 用 uni.getStorageSync/setStorageSync (跨 H5/APP), 失败静默吞 —— 留档是诊断辅助,
 * 绝不能抛错影响播放。key 与 utils/cache.ts::CACHE_STORAGE_KEYS 体系独立 (诊断专用)。
 */
const STRIP_MISS_KEY = '__m3u8_strip_miss_log__'
const STRIP_MISS_MAX = 20

interface StripMissStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

interface SyncStorage {
  getStorageSync(key: string): unknown
  setStorageSync(key: string, value: unknown): void
  removeStorageSync(key: string): void
}

function toStripMissStorage(storage: SyncStorage): StripMissStorage {
  return {
    getItem: key => {
      const value = storage.getStorageSync(key)
      return typeof value === 'string' ? value : null
    },
    setItem: (key, value) => storage.setStorageSync(key, value),
    removeItem: key => storage.removeStorageSync(key),
  }
}

function getStripMissStorage(): StripMissStorage | null {
  const globalScope = globalThis as typeof globalThis & {
    __M3U8_STRIP_STORAGE__?: StripMissStorage
    uni?: SyncStorage
    localStorage?: StripMissStorage
  }
  return globalScope.__M3U8_STRIP_STORAGE__
    || (globalScope.uni ? toStripMissStorage(globalScope.uni) : null)
    || globalScope.localStorage
    || null
}

function recordStripMiss(baseUrl: string, hostname: string, extinfDurs: number[]): void {
  try {
    const storage = getStripMissStorage()
    if (!storage) return
    const entry = {
      t: Date.now(),
      baseUrl: baseUrl.slice(0, 256),
      hostname,
      durs: extinfDurs.slice(0, 400), // 上限防超长 m3u8 撑爆 storage
    }
    let log: any[] = []
    let rawText: string | null = null
    try {
      rawText = storage.getItem(STRIP_MISS_KEY)
    }
    catch {
      // 读失败当空 log
    }
    try {
      const parsed = JSON.parse(rawText || '[]')
      if (Array.isArray(parsed)) log = parsed
    }
    catch {
      // JSON 解析失败当空 log
    }
    log.unshift(entry)
    if (log.length > STRIP_MISS_MAX) log = log.slice(0, STRIP_MISS_MAX)
    try {
      storage.setItem(STRIP_MISS_KEY, JSON.stringify(log))
    }
    catch {
      // 写失败 (storage 满 / 权限) 忽略, 留档本就是尽力而为
    }
  }
  catch {
    // 任何意外都不影响播放主流程
  }
}

/**
 * 读 0-命中现场日志 (诊断页 / 排查时用)。返回最近 N 条, 新的在前面。
 */
export function readStripMissLog(): any[] {
  try {
    const storage = getStripMissStorage()
    if (!storage) return []
    const raw = JSON.parse(storage.getItem(STRIP_MISS_KEY) || '[]')
    return Array.isArray(raw) ? raw : []
  }
  catch {
    return []
  }
}

/** 清空现场日志。 */
export function clearStripMissLog(): void {
  try {
    getStripMissStorage()?.removeItem(STRIP_MISS_KEY)
  }
  catch {
    // 忽略
  }
}

/**
 * 残留哨兵留档 (2026-09-06): strip 后幸存的 DISC 内部小块。与 recordStripMiss 同一套
 * storage 通道 / 环形 20 条 / 静默失败约定, key 独立 (与 0-命中现场分开看)。
 */
const RESIDUAL_SUSPECT_KEY = '__m3u8_residual_ad_suspect_log__'
const RESIDUAL_SUSPECT_MAX = 20

function recordResidualSuspect(baseUrl: string, hostname: string, suspects: DiscBlockInfo[]): void {
  try {
    const storage = getStripMissStorage()
    if (!storage) return
    const entry = {
      t: Date.now(),
      baseUrl: baseUrl.slice(0, 256),
      hostname,
      blocks: suspects.slice(0, 8).map(b => ({
        i: b.index,
        n: b.segs.length,
        durs: b.segs.slice(0, 12).map(s => Number(s.dur.toFixed(2))),
      })),
    }
    let log: any[] = []
    let rawText: string | null = null
    try {
      rawText = storage.getItem(RESIDUAL_SUSPECT_KEY)
    }
    catch {
      // 读失败当空 log
    }
    try {
      const parsed = JSON.parse(rawText || '[]')
      if (Array.isArray(parsed)) log = parsed
    }
    catch {
      // JSON 解析失败当空 log
    }
    log.unshift(entry)
    if (log.length > RESIDUAL_SUSPECT_MAX) log = log.slice(0, RESIDUAL_SUSPECT_MAX)
    try {
      storage.setItem(RESIDUAL_SUSPECT_KEY, JSON.stringify(log))
    }
    catch {
      // 写失败 (storage 满 / 权限) 忽略, 留档本就是尽力而为
    }
  }
  catch {
    // 任何意外都不影响播放主流程
  }
}

/**
 * 读残留哨兵日志 (诊断页 / 排查时用)。返回最近 N 条, 新的在前面。
 * 条目: { t, baseUrl, hostname, blocks: [{ i: 块号, n: 段数, durs: 前 12 段时长 }] }。
 */
export function readResidualSuspectLog(): any[] {
  try {
    const storage = getStripMissStorage()
    if (!storage) return []
    const raw = JSON.parse(storage.getItem(RESIDUAL_SUSPECT_KEY) || '[]')
    return Array.isArray(raw) ? raw : []
  }
  catch {
    return []
  }
}

/** 清空残留哨兵日志。 */
export function clearResidualSuspectLog(): void {
  try {
    getStripMissStorage()?.removeItem(RESIDUAL_SUSPECT_KEY)
  }
  catch {
    // 忽略
  }
}

/**
 * 默认 URI 重写: 把相对路径解析为绝对 URL, 再过一遍 proxyUrl。
 * 用于 H5 端 (H5 dev + H5 build 共用, 因为 proxyUrl 在 build 端原样返回)。
 *
 * 幂等: 已经是 /__proxy/ 形式 (vite 已经处理过) 直接返回, 避免重复嵌套。
 *
 * 用 resolveRelativeUrl 替代裸 new URL(ref, base) —— WHATWG 不继承 base query,
 * 会丢 master 的鉴权参数 (如 ffzy 的 sign=), 导致 segment 请求 4xx。
 */
export function defaultRewriteUri(line: string, baseUrl: string, proxyUrlFn: (u: string) => string): string {
  const trimmed = line.trim()
  if (!trimmed || trimmed.startsWith('#')) return line
  if (trimmed.startsWith('/__proxy/')) return trimmed
  const absolute = resolveRelativeUrl(trimmed, baseUrl)
  return proxyUrlFn(absolute)
}

/**
 * 解析相对 URL, 保留 base URL 的 query string (WHATWG URL Parser 默认不继承)。
 *
 * 实际场景: HLS CDN 把鉴权 token (sign / expire / msisdn 等) 拼在 master m3u8 的
 * query 上, variant m3u8 / segment .ts 在 master / variant 里写成相对路径,
 * query 为空。WHATWG 规范下 `new URL(ref, base).toString()` 不继承 base 的 query
 * (与 RFC 3986 §5.3 "reference 无 query 则继承 base query" 行为不同),
 * 结果就是变体 / 分片 URL 干干净净, 鉴权参数静默丢失, 上游返回 4xx。
 *
 * 规则:
 * - base 无 query → 原样返回 (没有需要继承的东西)
 * - ref 自带 query → 合并 base 缺失的 key, base 优先 (避免覆盖 master 的 sign)
 * - ref 无 query   → 继承 base 完整 query (鉴权 token)
 *
 * 实现注意: APP 老 webview 缺 `URL` / `URLSearchParams` 全局 (见
 * [[cache-video-url-global-gap]] memory)。早期实现直接 `new URL()`, catch 块静默吞
 * 错返回原 ref, uni.request 把相对路径当 file:// 处理 → "Expected URL scheme 'http' or
 * 'https' but was 'file'" abort。本版 URL 全局优先 + 字符串降级 (resolveByString /
 * mergeQueryStringsByString) 并存, 运行时按可用性选。
 *
 * 早期 vite.config.ts rewriteM3U8Text 也有 query 不继承的 bug, 直播节目单 tap-to-jump
 * 时暴露 (variant URL 丢了 catchup 参数)。本次同步修复 player/index.vue 的 master
 * 处理 + segment URI 改写。
 *
 * 见 [[vite-proxy-whatwg-query-no-inherit]] memory 验证 + 修法记录。
 */
export function resolveRelativeUrl(ref: string, baseUrl: string): string {
  const trimmedRef = ref.trim()
  if (!trimmedRef) return ref

  // Step 1: 把 ref 解析为绝对 URL (URL 全局优先, 缺则走字符串拼接)
  // APP 老 webview 缺 `URL` 全局, 直接 new URL() 会抛错被 catch 静默吞掉,
  // 返回原 ref (相对路径), uni.request 当 file:// 处理就 abort。
  // 见 [[cache-video-url-global-gap]] memory。
  let absolute: string
  if (typeof URL !== 'undefined') {
    try {
      absolute = new URL(trimmedRef, baseUrl).toString()
    }
    catch {
      absolute = resolveByString(trimmedRef, baseUrl)
    }
  }
  else {
    absolute = resolveByString(trimmedRef, baseUrl)
  }

  // Step 2: 合并 query, master 优先 (修复 WHATWG 不继承 base query 的 bug)
  const masterQsIdx = baseUrl.indexOf('?')
  if (masterQsIdx === -1) return absolute

  const masterQs = baseUrl.slice(masterQsIdx + 1).split('#')[0]
  if (!masterQs) return absolute

  // 从 absolute 拆出 path / query / hash 三段 (按 URL spec: path?query#hash)
  // 因为后续要插入 master query, 必须保证 ?query 在 #hash 之前
  const queryIdx = absolute.indexOf('?')
  const hashIdx = absolute.indexOf('#')
  let absolutePath: string
  let variantQs: string
  let absHash: string
  if (queryIdx >= 0 && (hashIdx < 0 || queryIdx < hashIdx)) {
    // query 在 hash 前 (或无 hash): path / ?query / 可选 #hash
    absolutePath = absolute.slice(0, queryIdx)
    if (hashIdx > queryIdx) {
      variantQs = absolute.slice(queryIdx + 1, hashIdx)
      absHash = absolute.slice(hashIdx)
    }
    else {
      variantQs = absolute.slice(queryIdx + 1)
      absHash = ''
    }
  }
  else if (hashIdx >= 0) {
    // 只有 hash 没有 query
    absolutePath = absolute.slice(0, hashIdx)
    variantQs = ''
    absHash = absolute.slice(hashIdx)
  }
  else {
    absolutePath = absolute
    variantQs = ''
    absHash = ''
  }

  // 合并 query (URLSearchParams 优先, 缺则走 Map 实现)
  let qs: string
  if (typeof URLSearchParams !== 'undefined') {
    const merged = new URLSearchParams(masterQs)
    if (variantQs) {
      new URLSearchParams(variantQs).forEach((v, k) => {
        if (!merged.has(k)) merged.set(k, v)
      })
    }
    qs = merged.toString()
  }
  else {
    qs = mergeQueryStringsByString(masterQs, variantQs)
  }

  return qs ? `${absolutePath}?${qs}${absHash}` : `${absolutePath}${absHash}`
}

/**
 * 字符串版 URL 解析, 不依赖 URL 全局。
 * 模式抄自 cache-video/url.ts::resolveByString, 详见 [[cache-video-url-global-gap]] memory。
 * 行为与 WHATWG URL 一致: 绝对 URL 直接返回, 协议相对继承 base protocol, 相对路径
 * 基于 base 所在目录拼接,处理 `.` / `..`。
 *
 * 注意: 这里不复用 base 的 ?query#hash — 留给上层 resolveRelativeUrl 单独合并。
 * (cache-video 那边的实现会把 base 的 suffix 一并返回, m3u8 这里需要重新控制 query。)
 */
function resolveByString(ref: string, baseUrl: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(ref)) return ref

  if (ref.startsWith('//')) {
    const protoEnd = baseUrl.indexOf('://')
    if (protoEnd >= 0) return baseUrl.slice(0, protoEnd + 1) + ref
    return ref
  }

  const m = baseUrl.match(/^([a-z][a-z0-9+.-]*:)\/\/([^/?#]*)([^?#]*)(.*)$/i)
  if (!m) return ref

  const scheme = m[1]
  const authority = m[2]
  const basePath = m[3] || '/'

  let path: string
  if (ref.startsWith('/')) {
    path = normalizePath(ref)
  }
  else {
    const lastSlash = basePath.lastIndexOf('/')
    const dir = lastSlash >= 0 ? basePath.slice(0, lastSlash + 1) : '/'
    path = normalizePath(dir + ref)
  }

  return scheme + '//' + authority + path
}

function normalizePath(p: string): string {
  const leading = p.startsWith('/') ? '/' : ''
  const parts = p.split('/').filter(s => s.length > 0)
  const stack: string[] = []
  for (const seg of parts) {
    if (seg === '.') continue
    if (seg === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') stack.pop()
      else if (!leading) stack.push('..')
      continue
    }
    stack.push(seg)
  }
  return leading + stack.join('/')
}

/**
 * 字符串版 query 合并 (master 优先), 不依赖 URLSearchParams。
 * 用 Map 保持 key 顺序与 master 一致 (URLSearchParams 也保持插入顺序, 行为对齐)。
 */
function mergeQueryStringsByString(masterQs: string, variantQs: string): string {
  const merged = new Map<string, string>()
  for (const pair of masterQs.split('&')) {
    if (!pair) continue
    const eqIdx = pair.indexOf('=')
    if (eqIdx === -1) {
      merged.set(safeDecode(pair), '')
    }
    else {
      merged.set(safeDecode(pair.slice(0, eqIdx)), safeDecode(pair.slice(eqIdx + 1)))
    }
  }
  if (variantQs) {
    for (const pair of variantQs.split('&')) {
      if (!pair) continue
      const eqIdx = pair.indexOf('=')
      const k = eqIdx === -1 ? safeDecode(pair) : safeDecode(pair.slice(0, eqIdx))
      if (!merged.has(k)) {
        const v = eqIdx === -1 ? '' : safeDecode(pair.slice(eqIdx + 1))
        merged.set(k, v)
      }
    }
  }
  return [...merged.entries()].map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')
}

function safeDecode(s: string): string {
  try { return decodeURIComponent(s) } catch { return s }
}

/**
 * 把 /__proxy/<encoded upstream> 反解出原始 upstream URL。
 * H5 dev 时 upstream 经过 proxyResourceUrl 包了一层, 需要这步拿到真正的 hostname
 * 给 isAdCdn 判定, 以及作为 baseUrl 给 defaultRewriteUri 解析相对路径。
 */
export function decodeProxyUrl(url: string): string {
  if (!url.startsWith('/__proxy/')) return url
  try {
    return decodeURIComponent(url.slice('/__proxy/'.length))
  }
  catch {
    return url
  }
}

/**
 * URL → 短 hash (用于 APP 端生成稳定的本地 m3u8 文件名)。
 * 同一个 upstream URL 总是映射到同一个文件名, 重复 prep 自动覆盖, 不会无限增长 _doc/。
 * 不要求密码学强度, 只是为了唯一性。
 */
export function hashUrl(url: string): string {
  let h = 0
  for (let i = 0; i < url.length; i++) {
    h = ((h << 5) - h) + url.charCodeAt(i)
    h |= 0
  }
  return Math.abs(h).toString(36).padStart(7, '0')
}
