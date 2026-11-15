// apps/desktop/electron/torrent-service.js
// 磁力/种子播放核心服务（设计：docs/FEATURE-SUBTITLE-TORRENT-DESKTOP-DESIGN.md §二）。
// 模块级单例（watch-room-server 同款结构）：main.js 只做 IPC 壳，这里持 WebTorrent client
// + 本地流服务 + 任务表。合规边界：只播放用户自备的 magnet/.torrent，无任何内容发现入口。
//
// spike 结论（2026-09-11，scripts/spike-torrent.mjs 全封闭验证，四问全过）：
// - webtorrent v3 ESM 在 Node 22 可 import（node-datachannel 需要 prebuild 产物，
//   根 package.json neverBuiltDependencies 不可取——会缺 .node 崩 import，走 prebuild-install 拉取）
// - createServer({ hostname: '127.0.0.1' }) 对伪造 Host 直接拒连（socket hang up）
// - streamURL = '/webtorrent/<infoHash>/<encodeURIComponent(path)>'（相对路径，拼 origin）
// - Range 请求返回 206 + 正确 Content-Range（DPlayer seek 可用）
// 注意：webtorrent v3 只做 DHT/tracker/webseed；WebRTC（node-datachannel）仅浏览器 peer
// 互联用，本服务不创建 WebRTC peer。

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'

const VIDEO_EXTS = /\.(mp4|mkv|webm|m4v|mov)$/i
const INFOHASH_RE = /^[0-9a-f]{40}$/

// 内置公共 tracker 兜底：magnet 不带 tr= 时只剩 DHT 一条 peer 发现路径，UDP 一旦被
// 防火墙/运营商拦就直接「获取元数据超时」。以下 7 条 2026-09-12 逐个实测存活
// （scripts/check-trackers.mjs：UDP connect 握手 + HTTP announce），最后一条 HTTP 走 TCP，
// 留作 UDP 全拦场景的兜底。别往里加没验证过的——死 tracker 只会白白拖慢发现。
export const DEFAULT_ANNOUNCE = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.dler.org:6969/announce',
  'http://tracker.opentrackr.org:1337/announce',
]

// 元数据等待上限。健康 swarm 常规 10~30s 出元数据；冷启动（DHT 路由表为空）+ announce
// 一轮往返可能贴着 90s，放宽到 120s。死种再久也没用，别无限等。
const METADATA_TIMEOUT_MS = 120_000

/** 任务目录：infoHash 必须是 40 位小写 hex 才允许拼路径（IPC 传入的 infoHash 直达此处，
 *  无白名单的话恶意/损坏值可经 path.join 做目录穿越——Mimosa L2 标记项的源级修复）。 */
function validateInfoHash(infoHash) {
  if (!INFOHASH_RE.test(String(infoHash))) throw new Error(`infoHash 非法：${String(infoHash).slice(0, 60)}`)
  return infoHash
}

/** 纯函数：magnet URI 解析校验（v1 btih：40 位 hex 或 32 位 base32）。非法 throw 语义化错误。 */
export function parseMagnetUri(uri) {
  const raw = String(uri || '')
  if (!raw.startsWith('magnet:?')) throw new Error('不是 magnet 链接（应以 magnet:? 开头）')
  if (raw.length > 4096) throw new Error('magnet 链接超长（>4KB），疑似损坏')
  const params = new URLSearchParams(raw.slice('magnet:?'.length))
  const xts = params.getAll('xt').map(v => v.toLowerCase())
  const btih = xts.find(x => x.startsWith('urn:btih:'))
  if (!btih) throw new Error('magnet 缺少 btih 信息哈希（xt=urn:btih:...）')
  // dn/tr 用 URLSearchParams 的单次解码结果：再叠 decodeURIComponent 会把裸 % 的名字炸成 URIError
  const displayName = params.get('dn') ?? ''
  // tr= 原样带回（诊断用：区分「用户指定的 tracker」与「仅内置兜底」两种失败面）
  const trackers = params.getAll('tr')
  let hash = btih.slice('urn:btih:'.length)
  if (/^[0-9a-f]{40}$/.test(hash)) {
    return { infoHash: hash, displayName, trackers }
  }
  if (/^[a-z2-7]{32}$/.test(hash)) {
    return { infoHash: base32ToHex(hash), displayName, trackers }
  }
  throw new Error('magnet 的 btih 格式无法识别（仅支持 v1 的 40 位 hex 或 32 位 base32）')
}

/** base32（RFC4648 无填充）→ 40 位 hex（btih base32 形态转标准形态）。
 * 位流写法：余数累加器 ≤9 位，绝不用大数移位（JS 位运算 32 位溢出会算错高位 nibble）。 */
function base32ToHex(input) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567'
  const nibbles = []
  let remVal = 0
  let remBits = 0
  for (const ch of input.toLowerCase()) {
    const idx = alphabet.indexOf(ch)
    if (idx === -1) throw new Error('magnet btih base32 含非法字符')
    remVal = (remVal << 5) | idx
    remBits += 5
    while (remBits >= 4) {
      const drop = remBits - 4
      nibbles.push(((remVal >>> drop) & 0xf).toString(16))
      remVal &= (1 << drop) - 1
      remBits = drop
    }
  }
  const hex = nibbles.join('')
  if (hex.length !== 40) throw new Error('magnet btih base32 长度异常')
  return hex
}

/** 纯函数：流 URL 拼装（filePath 逐段编码防穿越/特殊字符） */
export function buildStreamUrl(port, infoHash, filePath) {
  if (!INFOHASH_RE.test(infoHash)) throw new Error('infoHash 非法')
  const encoded = String(filePath).split(/[\\/]/).map(encodeURIComponent).join('/')
  return `http://127.0.0.1:${port}/webtorrent/${infoHash}/${encoded}`
}

/** 纯函数：元数据超时时的发现状态快照。字段全部可选链——webtorrent 内部形状漂移时
 * 降级为「DHT 无节点」分支，绝不因诊断代码抛错。 */
export function collectDiscoveryState(torrent, dhtEnabled, explicitTrackers) {
  return {
    dhtEnabled: dhtEnabled !== false,
    dhtNodes: torrent?.discovery?.dht?.nodes?.length ?? 0,
    numPeers: torrent?.numPeers ?? 0,
    hadTrackers: (explicitTrackers ?? []).length > 0,
  }
}

/** 纯函数：把发现状态翻译成可指导下一步动作的错误文案（弹窗一行展示） */
export function describeMetadataTimeout({ dhtEnabled, dhtNodes, numPeers, hadTrackers }) {
  if (numPeers > 0) return `已连上 ${numPeers} 个 peer 但元数据交换失败，请稍后在设置里续传重试`
  if (!dhtEnabled) return 'DHT 已在设置中关闭，tracker 也未发现可用 peer：请开启 DHT 后续传重试'
  if (dhtNodes === 0) return 'DHT 与 tracker 均无任何节点响应：本机 UDP 可能被防火墙/运营商拦截，或该种子已死'
  return hadTrackers
    ? 'tracker 和 DHT 均未发现可用 peer：该种子当前大概率无人做种'
    : 'magnet 未带 tracker（已用内置公共 tracker 兜底）且 DHT 未发现可用 peer：该种子当前大概率无人做种'
}

let state = null

/** 同 infohash 在途单飞：双击/多源同种的并发 add 复用同一 Promise——webtorrent 对重复
 * add 会 destroy 败者并抛「Cannot add duplicate torrent」，且第二次 add 会覆写共享 task
 * 的 pendingTorrent 踩坏 stillMine 归属守卫（2026-11-14 实测）。首建/续传/错误重试都走
 * addTorrent，全部被此层收敛。 */
const inflightAdds = new Map()

function broadcast(type, payload) {
  if (!state) return
  try {
    state.broadcast({ type, ...payload })
  } catch { /* 窗口已销毁等，静默 */ }
}

function taskDir(infoHash) {
  validateInfoHash(infoHash)
  return path.join(state.root, infoHash)
}

/** 任务快照（渲染层列表 + 事件负载共用形状） */
function snapshot(task) {
  return {
    infoHash: task.infoHash,
    name: task.name,
    magnetURI: task.magnetURI || '',
    status: task.status,
    progress: task.torrent ? task.torrent.progress : (task.progress ?? 0),
    downloadedBytes: task.torrent ? task.torrent.downloaded : (task.downloadedBytes ?? 0),
    totalBytes: task.torrent ? task.torrent.length : (task.totalBytes ?? 0),
    downloadSpeed: task.torrent ? Math.round(task.torrent.downloadSpeed) : 0,
    peers: task.torrent ? task.torrent.numPeers : 0,
    error: task.error,
    files: task.files,
    addedAt: task.addedAt,
    lastAccessedAt: task.lastAccessedAt,
  }
}

function isVideoFile(name) {
  return VIDEO_EXTS.test(name)
}

// 选择性下载：没有「自动选」——磁力常打包多文件，默认全选=流量灾难，单文件也让用户在
// 弹框里显式确认后再下载（渲染层添加/续传完成后弹框收集勾选，见 TorrentFileSelectModal）。
// 任务只有确认过的勾选集（selectedPaths）才开始下载；等待勾选期间 0 速度是预期状态。

/** 纯函数：新旧勾选集 diff（保持 wanted 的顺序，去重由调用方保证） */
export function diffSelection(current, wanted) {
  const wantedSet = new Set(wanted)
  const currentSet = new Set(current)
  return {
    toSelect: wanted.filter(p => !currentSet.has(p)),
    toDeselect: current.filter(p => !wantedSet.has(p)),
  }
}

function applyFileSelection(torrent, toDeselect, toSelect) {
  const byPath = new Map(torrent.files.map(f => [f.path, f]))
  for (const p of toDeselect) byPath.get(p)?.deselect()
  for (const p of toSelect) byPath.get(p)?.select()
}

function refreshFiles(task) {
  const t = task.torrent
  if (!t) return
  task.files = t.files.map(f => ({
    path: f.path,
    name: f.name,
    length: f.length,
    isVideo: isVideoFile(f.name),
    isSelected: (task.selectedPaths ?? []).includes(f.path),
    progress: f.progress,
    streamURL: buildStreamUrl(state.port, task.infoHash, f.path),
  }))
}

export async function ensureTorrentService(opts = {}, broadcastFn) {
  if (state) {
    if (state.broadcast !== broadcastFn) state.broadcast = broadcastFn
    return state
  }
  // 动态 import：webtorrent 在 vite external 清单里，运行时从 node_modules 解析（不打包）。
  // utp 保持 false：utp-native 是 NAN 原生模块，prebuild 只出 Node ABI，Electron 主进程
  // require 即崩；maxConns 默认 55 偏保守，桌面端放宽到 200（连接槽越多，piece 供给方越多）。
  // UPnP/NAT-PMP 端口映射 webtorrent 默认开启（natUpnp/natPmp ?? true），勿关——可连接性
  // 决定能连到多少 peer（2026-09-12 实测本机路由器映射成功，scripts/check-nat.mjs 可复验）。
  const { default: WebTorrent } = await import('webtorrent')
  // origin:false 关掉 ACAO 头：本机任意网页扫到端口也无法跨源读取种子库/文件内容
  // （<video> 播放不走 CORS 不受影响；'*' 默认值等于把种子库暴露给所有本地页面）
  const client = new WebTorrent({ utp: false, dht: opts.dht !== false, maxConns: 200 })
  const server = client.createServer({ hostname: '127.0.0.1', origin: false })
  const port = await new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
    setTimeout(() => reject(new Error('本地流服务监听超时')), 15_000)
  })
  state = {
    client,
    server,
    port,
    tasks: new Map(),
    root: opts.root,
    broadcast: broadcastFn,
    opts: { dht: opts.dht !== false, diskCapBytes: opts.diskCapBytes || 10 * 1024 ** 3 },
  }
  return state
}

function findTask(infoHash) {
  const task = state.tasks.get(infoHash)
  if (!task) throw new Error('任务不存在（可能已被删除）')
  return task
}

/** 只读查询：剪贴板监听去重用——已添加过的 infoHash 不再弹窗（state 未建时视为无） */
export function hasTorrentTask(infoHash) {
  try { return validateInfoHash(infoHash) && state.tasks.has(infoHash) } catch { return false }
}

export async function addTorrent(input, opts = {}, broadcastFn) {
  await ensureTorrentService(opts, broadcastFn)
  // 渲染层的磁盘上限改动即时生效（DHT 开关只在首建时生效，UI 已注明重启后生效）
  if (opts.diskCapBytes) state.opts.diskCapBytes = opts.diskCapBytes
  let magnetURI = ''
  let infoHash = ''
  let displayName = ''
  let explicitTrackers = []
  if (input.magnetURI) {
    const parsed = parseMagnetUri(input.magnetURI)
    magnetURI = input.magnetURI
    infoHash = parsed.infoHash
    displayName = parsed.displayName
    explicitTrackers = parsed.trackers
  } else if (input.torrentDataBase64) {
    const buf = Buffer.from(input.torrentDataBase64, 'base64')
    // base64 形态的 infoHash 要从种子内容解析（parse-torrent 是 webtorrent 自带依赖）
    const { parseTorrent } = await import('parse-torrent')
    const parsed = parseTorrent(buf)
    infoHash = parsed.infoHash
    magnetURI = parsed.magnetURI ?? ''
    displayName = parsed.name || ''
    explicitTrackers = parsed.announce ?? []
  } else {
    throw new Error('需要 magnetURI 或 torrentDataBase64 之一')
  }

  // 同 hash 在途：直接复用第一次的 Promise（结果含 paused/败者 resolve null 的既有语义）
  const inflight = inflightAdds.get(infoHash)
  if (inflight) return inflight
  const promise = (async () => {
    const existing = state.tasks.get(infoHash)
    if (existing && existing.torrent) return snapshot(existing)

    const dir = taskDir(infoHash)
    fs.mkdirSync(dir, { recursive: true })
    await enforceDiskCap(state.opts.diskCapBytes)

    // enforceDiskCap 有多个 await 让出点：两个全新并发 add 同 hash 会双双走到这。
    // 必须复用先到者已在 map 里的 task 对象——后者覆盖前者会让 duplicate 败者
    // 恰好占据 map 条目，把该 hash 砖到重启（败者 reject「Cannot add duplicate」落在 map 条目上）
    const raced = state.tasks.get(infoHash)
    const task = raced ?? {
      infoHash,
      name: displayName || infoHash,
      magnetURI,
      status: 'fetching-metadata',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      error: undefined,
      files: [],
      addedAt: existing?.addedAt ?? Date.now(),
      lastAccessedAt: Date.now(),
      torrent: null,
      dir,
    }
    state.tasks.set(infoHash, task)
    // 复用旧任务（暂停后续传）时也要回到「获取元数据」态，否则列表在元数据到手前仍显示已暂停
    task.status = 'fetching-metadata'
    task.error = undefined

    const torrent = await new Promise((resolve, reject) => {
      // announce 与 magnet/.torrent 自带 tracker 合并去重（webtorrent _processParsedTorrent）；
      // 元数据到手前私种标记未知，公共 tracker 对私种只会无效 announce，无害。
      // strategy：sequential（默认）让 piece 按播放顺序到达=边下边播快；rarest 吞吐更高但
      // 开播要等字节 0 的 piece，只给「不立即播放」的批量下载入口用（设置页添加）。
      // deselect:true（_startAsDeselected）是选择性下载的关键：webtorrent 在元数据到手后会
      // select(0, N-1) 默认全选（torrent.js），且晚于 'metadata' 事件——事后逐文件 deselect
      // 会被它整体盖回去（真网探针复现过），必须从构造期就禁掉全选。
      const t = state.client.add(
        magnetURI || Buffer.from(input.torrentDataBase64, 'base64'),
        { path: dir, announce: DEFAULT_ANNOUNCE, strategy: opts.strategy === 'rarest' ? 'rarest' : 'sequential', deselect: true },
        () => {},
      )
      // 挂到任务上：元数据等待期用户可暂停，pauseTorrent 靠它把 client 里的 pending 摘掉
      task.pendingTorrent = t
      const cleanup = () => {
        clearTimeout(timer)
        t.removeListener('metadata', onMetadata)
        t.removeListener('error', onError)
        if (task.pendingTorrent === t) task.pendingTorrent = null
      }
      function onMetadata() { cleanup(); resolve(t) }
      function onError(e) {
        const stillMine = task.pendingTorrent === t
        cleanup()
        // 等待期被暂停：别把 paused 任务标成 error，resolve null（post-await 按 paused 收场）
        if (task.status === 'paused') { resolve(null); return }
        // 并发重复 add 时败者会被 webtorrent destroy：不是自己的失败就别落状态
        if (stillMine) {
          task.status = 'error'
          task.error = e?.message || '添加失败'
        }
        reject(e)
      }
      function onTimeout() {
        const stillMine = task.pendingTorrent === t
        cleanup()
        if (task.status === 'paused' || !stillMine) { resolve(null); return }
        // 僵尸清理：不 remove 的话 torrent 会永远挂在 client 里后台下载，而任务表已标失败。
        // remove 是 async，torrent 已被销毁时以 promise rejection 报「No torrent」，吞掉即可
        state.client.remove(t, { destroyStore: false }, () => {}).catch(() => {})
        task.status = 'error'
        task.error = describeMetadataTimeout(collectDiscoveryState(t, state.opts.dht, explicitTrackers))
        reject(new Error(task.error))
      }
      const timer = setTimeout(onTimeout, METADATA_TIMEOUT_MS)
      t.once('metadata', onMetadata)
      t.once('error', onError)
    })

    // 元数据等待期被暂停：刚到手的 torrent 立即销毁，保持 paused 态原样返回
    if (task.status === 'paused') {
      if (torrent) state.client.remove(torrent, { destroyStore: false }, () => {}).catch(() => {})
      return snapshot(task)
    }
    // 并发重复 add 的败者（onTimeout 归属守卫 resolve null）：任务归胜者管，原样返回快照
    if (!torrent) return snapshot(task)

    if (task.magnetURI === '' && torrent.magnetURI) task.magnetURI = torrent.magnetURI
    if (displayName || torrent.name) task.name = displayName || torrent.name
    task.torrent = torrent
    task.status = 'downloading'
    task.error = undefined
    // 文件级选择性下载：deselect:true 让 webtorrent 从构造期就不做默认全选——确认勾选前
    // 一个字节都不拉。这里只把用户确认过的勾选集 select 回来（无勾选 = 全不选，等待弹框）
    task.selectedPaths = (task.selectedPaths ?? []).filter(p => torrent.files.some(f => f.path === p))
    applyFileSelection(torrent, [], task.selectedPaths)
    refreshFiles(task)

    const send = (type, extra = {}) => broadcast(type, { type, infoHash: task.infoHash, name: task.name, ...snapshotFields(task), ...extra })
    torrent.on('download', scheduleProgress(task, send))
    torrent.on('done', () => {
      task.status = 'ready'
      send('ready')
    })
    torrent.on('error', (e) => {
      task.error = e?.message || '未知错误'
      send('error', { message: task.error })
    })
    torrent.on('warning', () => { /* tracker 级警告频发且无害，不上抛 */ })

    // 走到这里说明元数据已到手（addTorrent 的 Promise 只等元数据）。再观察 90s：仍 0 peer
    // 则标记「无人做种」。判据用 numPeers===0：有 peer 但 0 字节是慢源，不该误标
    setTimeout(() => {
      if (task.torrent && task.torrent.numPeers === 0 && task.status !== 'ready' && task.status !== 'paused') {
        // 摘掉 torrent 再标 error：否则 resumeTorrent 的 existing.torrent 查重会原样返回
        // error 快照，续传变成永远「假成功」（点续传有反应但永远不重新发现 peer）
        const t = task.torrent
        task.progress = t.progress
        task.downloadedBytes = t.downloaded
        task.torrent = null
        state.client.remove(t, { destroyStore: false }, () => {}).catch(() => {})
        task.status = 'error'
        task.error = '连接 90 秒未发现可用 peer：该种子当前大概率无人做种，可稍后续传重试'
        broadcast('error', { type: 'error', infoHash: task.infoHash, message: task.error })
      }
    }, 90_000)

    const snap = snapshot(task)
    broadcast('metadata', { type: 'metadata', infoHash: task.infoHash, name: task.name, files: snap.files })
    return snap
  })()
  inflightAdds.set(infoHash, promise)
  // 清理挂 detached：finally 的新 promise 不能吞原 promise 的 rejection
  void promise.finally(() => { inflightAdds.delete(infoHash) }).catch(() => {})
  return promise
}

function snapshotFields(task) {
  const t = task.torrent
  return {
    progress: t ? t.progress : 0,
    downloadSpeed: t ? Math.round(t.downloadSpeed) : 0,
    peers: t ? t.numPeers : 0,
    downloaded: t ? t.downloaded : 0,
    total: t ? t.length : 0,
  }
}

/** 进度广播节流：≥1s 一次（对齐 zplayer-cache:download-progress 的节流先例） */
function scheduleProgress(task, send) {
  let last = 0
  return () => {
    const now = Date.now()
    if (now - last < 1000) return
    last = now
    send('progress')
  }
}

export function selectAndStream(infoHash, filePath) {
  const task = findTask(infoHash)
  if (task.status === 'error') throw new Error(task.error)
  if (task.status === 'paused' || !task.torrent) throw new Error('任务已暂停，请先在设置里续传')
  const file = task.files.find(f => f.path === filePath)
  if (!file) throw new Error('文件不在该种子内')
  task.lastAccessedAt = Date.now()
  // 播放即选择：多文件种子默认全不选，直接点播放也要把目标文件加进勾选集开始下载
  if (!(task.selectedPaths ?? []).includes(filePath)) {
    task.selectedPaths = [...(task.selectedPaths ?? []), filePath]
    task.torrent.files.find(f => f.path === filePath)?.select()
    refreshFiles(task)
  }
  return { url: buildStreamUrl(state.port, infoHash, filePath) }
}

/** 文件勾选（设置页）：增量 select/deselect，已下载内容保留；任务级勾选记录持久到续传 */
export function setTorrentFileSelection(infoHash, wantedPaths) {
  const task = findTask(infoHash)
  if (!task.torrent) throw new Error('任务未在运行，请先续传')
  const known = new Set(task.files.map(f => f.path))
  const wanted = [...new Set(wantedPaths)].filter(p => known.has(p))
  const { toSelect, toDeselect } = diffSelection(task.selectedPaths ?? [], wanted)
  applyFileSelection(task.torrent, toDeselect, toSelect)
  task.selectedPaths = wanted
  refreshFiles(task)
  return snapshot(task)
}

/** LRU 访问时间回写（Player detach 时调，不要求任务在播） */
export function touchTorrent(infoHash) {
  const task = state.tasks.get(infoHash)
  if (task) task.lastAccessedAt = Date.now()
}

export function listTorrents() {
  if (!state) return []
  return [...state.tasks.values()].map(snapshot)
}

export function pauseTorrent(infoHash) {
  const task = findTask(infoHash)
  if (task.status === 'paused') return snapshot(task)
  if (task.torrent) {
    task.progress = task.torrent.progress
    task.downloadedBytes = task.torrent.downloaded
    task.torrent.destroy({ destroyStore: false })
    task.torrent = null
  } else if (task.pendingTorrent) {
    // 元数据等待期暂停：摘掉 client 里的 pending torrent。addTorrent 的等待 Promise
    // 经 paused 分支 resolve null 收场，不会把暂停态覆盖成下载/报错
    state.client.remove(task.pendingTorrent, { destroyStore: false }, () => {}).catch(() => {})
    task.pendingTorrent = null
  }
  task.status = 'paused'
  broadcast('paused', { type: 'paused', infoHash: task.infoHash, name: task.name })
  return snapshot(task)
}

export async function resumeTorrent(infoHash) {
  const task = findTask(infoHash)
  if (!task.magnetURI) throw new Error('该任务没有可用的 magnet 元数据，无法续传')
  return addTorrent({ magnetURI: task.magnetURI }, state.opts, state.broadcast)
}

/** 删除任务（引擎无关）：重启后 state=null 时任务元数据只在渲染层持久化 store——
 * 照样广播 removed 让渲染层清行 + deleteData 时清磁盘缓存（root 由 main 传入 TORRENT_ROOT()，
 * 不依赖 state.root）。task 存在 ⇒ state 存在（tasks 活在 state 上），pending 路径无需额外守卫。
 * infoHash 在入口统一校验（非法输入含路径穿越早抛，先于任何 fs/引擎操作）。 */
export async function removeTorrent(infoHash, deleteData = false, broadcastFn, root) {
  validateInfoHash(infoHash)
  const broadcast = broadcastFn ?? state?.broadcast
  const task = state?.tasks.get(infoHash)
  if (task?.torrent) await new Promise(r => task.torrent.destroy({ destroyStore: !!deleteData }, r))
  else if (task?.pendingTorrent) {
    // 元数据等待期删除：pending 也得摘掉，否则它会在 client 里挂到超时才被清
    try { await state.client.remove(task.pendingTorrent, { destroyStore: !!deleteData }, () => {}) } catch { /* 已被销毁 */ }
  }
  if (task) state.tasks.delete(infoHash)
  if (deleteData) {
    const dir = path.join(root ?? state?.root ?? '', validateInfoHash(infoHash))
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  if (broadcast) broadcast('removed', { type: 'removed', infoHash })
}

/** 纯函数：超限时按 LRU 挑选待删 infoHash（active/播放中豁免；返回后 total 已按删除折算）。
 * entries: [{ infoHash, lastAccessedAt, active }]；sizes: infoHash → 目录字节数。 */
export function pickLruVictims(entries, sizes, capBytes) {
  let total = 0
  for (const e of entries) total += sizes.get(e.infoHash) ?? 0
  if (total <= capBytes) return []
  const victims = []
  const candidates = entries
    .filter(e => !e.active)
    .sort((a, b) => a.lastAccessedAt - b.lastAccessedAt)
  for (const c of candidates) {
    if (total <= capBytes) break
    victims.push(c.infoHash)
    total -= sizes.get(c.infoHash) ?? 0
  }
  return victims
}

/** 磁盘上限 LRU：超限时按 lastAccessedAt 升序清掉未在播放的任务。
 *  全异步遍历（readdir/stat 走 fs.promises）：同步 stat 整个缓存树会阻塞主进程，
 *  卡住正在播放的本地流 Range 请求与全部 IPC。 */
async function enforceDiskCap(capBytes) {
  if (!state || !capBytes || capBytes <= 0) return
  const entries = []
  const sizes = new Map()
  for (const [infoHash, task] of state.tasks) {
    entries.push({ infoHash, lastAccessedAt: task.lastAccessedAt, active: !!(task.torrent || task.pendingTorrent) })
    sizes.set(infoHash, await dirSize(taskDir(infoHash)))
  }
  const victims = pickLruVictims(entries, sizes, capBytes)
  for (const infoHash of victims) {
    const task = state.tasks.get(infoHash)
    // 尺寸计算阶段的多个 await 让出点里，受害者可能被并发续传：删前复检，活着的跳过。
    // 删除用同步 rm 一次跑完——异步 rm 的多次让出会把窗口拉长到秒级，删到活 torrent 脚下
    if (task?.torrent || task?.pendingTorrent) continue
    try {
      fs.rmSync(taskDir(infoHash), { recursive: true, force: true })
      state.tasks.delete(infoHash)
      broadcast('warning', { type: 'warning', infoHash, message: `磁盘超限，已自动清理「${task?.name || infoHash}」` })
      // 补发 removed：渲染层持久化 store 靠它清元数据，否则列表留幽灵「可续传」行
      broadcast('removed', { type: 'removed', infoHash })
    } catch { /* 清理失败不阻塞后续 */ }
  }
}

async function dirSize(dir) {
  let total = 0
  try {
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name)
      if (entry.isDirectory()) total += await dirSize(p)
      else { try { total += (await fsp.stat(p)).size } catch { /* 不可读按 0 */ } }
    }
  } catch { /* 不可读按 0 */ }
  return total
}

export function stopTorrentService() {
  if (!state) return
  try { state.client.destroy() } catch { /* noop */ }
  state = null
}
