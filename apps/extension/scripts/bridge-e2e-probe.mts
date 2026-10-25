// 一次性端到端探针（不入 vitest）：桌面端真服务（extension-bridge-service.js，真端口窗口）
// × 插件真同步链路（desktop-sync.ts probe+sync，真 fetch）对撞，抓两端契约漂移
// （端口窗 /health 标识 /api/sites 载荷形状 / Host 校验）。跑法：
//   npx tsx scripts/bridge-e2e-probe.mts
// 注意：Node fetch 无 Chrome LNA 策略，本探针验证的是服务/协议契约——扩展侧真实浏览器
// 行为（LNA 拦截）见 win-cdp-sync-probe.mts。
// @ts-expect-error 桌面端纯 JS 服务无类型声明（跨包诊断脚本，不为它补 d.ts）
import { ensureExtBridgeService, stopExtBridgeService, setExtBridgeSites } from '../../desktop/electron/extension-bridge-service.js'
import { probeDesktopBridge } from '../src/shared/desktop-sync'
import { mapDesktopSitesPayload, saveDesktopSites } from '../src/shared/sites'

let fails = 0
function check(name: string, cond: boolean, detail?: unknown) {
  console.log(`${cond ? '✓' : '✗'} ${name}${detail !== undefined ? ` → ${JSON.stringify(detail)}` : ''}`)
  if (!cond) fails++
}

// chrome.storage 桩（desktop-sync 落库面）
const store = new Map<string, unknown>()
;(globalThis as any).chrome = {
  storage: {
    local: {
      get: async (keys: string | string[]) => Object.fromEntries(
        (Array.isArray(keys) ? keys : [keys]).map(k => [k, store.get(k)]),
      ),
      set: async (obj: Record<string, unknown>) => { for (const [k, v] of Object.entries(obj)) store.set(k, v) },
    },
  },
}

// 1) 桌面侧：推源 → 起服务
setExtBridgeSites([
  { id: 't1', name: '量子资源', url: 'https://cj.example.com/api.php/provide/vod', type: 't1', enabled: true },
  { id: 'emb', name: '家庭Emby', url: 'https://emb.example.com', type: 'emby', enabled: true },
  { id: 'off', name: '已停用', url: 'https://off.example.com', type: 't1', enabled: false },
  { id: 'drpy', name: 'drpy源', url: 'http://127.0.0.1:28915/gw/tok', type: 't4-drpys', ext: { extend: 'https://raw.example/s.js' } },
])
const ensureRes: any = await ensureExtBridgeService()
check('桌面服务 ensure ok', ensureRes?.ok === true, ensureRes)
// 注意：探测会扫整个端口窗口，用户真桌面（29070）可能先命中——协议断言全部锁定本探针
// 自己的实例基址（ensureRes.url），窗口扫描只作连通性对照，不作数据断言。
const ownBase: string = ensureRes?.url || ''

// 2) 插件侧：探测（信息性——可能命中真桌面）→ 对自己的实例做全链路同步断言
const found = await probeDesktopBridge()
check('插件探测命中基址（窗口内任一桥）', !!found, found)

// syncDesktopSites 会连窗口内第一个桥（可能是用户真桌面）——契约断言改为直连自己实例
const ownResp = await fetch(`${ownBase}/api/sites`)
const ownPayload: any = await ownResp.json()
check('own /api/sites 信封 + service 标识', ownPayload?.ok === true && ownPayload?.service === 'zplayer-ext-bridge', { status: ownResp.status })

const r2 = mapDesktopSitesPayload(ownPayload.sites)
check('own 载荷过滤面（emby/停用跳过、drpy 收）', r2.sites.length === 2
  && r2.sites.some((s: any) => s.id === 'drpy' && s.ext?.extend)
  && r2.skipped.some(s => s.reason.includes('Emby')) && r2.skipped.some(s => s.reason.includes('桌面端已停用')), r2.sites.map((s: any) => s.id))

await saveDesktopSites(r2.sites, Date.now())
const desktopLayer = store.get('zplayer:desktop-sites') as any[]
check('桌面层落 2 条且 ext 透传', Array.isArray(desktopLayer) && desktopLayer.length === 2
  && desktopLayer.some((s: any) => s.id === 'drpy' && s.ext?.extend), desktopLayer?.map((s: any) => s.id))
check('本地层 zplayer:sites 未被触碰（同步绝不写本地层）', !store.has('zplayer:sites'))
check('syncedAt 落库', typeof store.get('zplayer:desktop-synced-at') === 'number')

// 3) 桌面端删源 → 再同步 → 删除可传播（整层替换语义）——直连自己实例
setExtBridgeSites([{ id: 't1', name: '量子资源', url: 'https://cj.example.com/api.php/provide/vod', type: 't1', enabled: true }])
const second: any = await (await fetch(`${ownBase}/api/sites`)).json()
const r3 = mapDesktopSitesPayload(second.sites)
check('重同步整层替换（drpy 消失）', r3.sites.length === 1 && r3.sites[0].id === 't1', r3.sites.map((s: any) => s.id))

stopExtBridgeService()
console.log(fails ? `\n✗ ${fails} 项失败` : '\n✓ 端到端探针全过')
process.exit(fails ? 1 : 0)
