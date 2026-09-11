// 一次性诊断：本机 UPnP/NAT-PMP 端口映射能否成功（决定 BT 客户端「可连接性」，
// 不可连接 = 只能连别人挂好的 peer，swarm 有效面直接减半）。与 webtorrent 内部同款 nat-api。
import NatAPI from '@silentbot1/nat-api'

const nat = new NatAPI({ enableUPNP: true, enablePMP: true })
const port = 41987

try {
  await nat.map(port, port)
  console.log(`UPnP/PMP 映射成功：公网端口 ${port} → 本机 ${port} (TCP)。你的路由器放行了 UPnP，BT 可连接性 OK。`)
} catch (e) {
  console.log(`映射失败：${e?.message || e}`)
  console.log('→ 路由器大概率关闭了 UPnP。要到路由器管理页开启 UPnP，或手动把一个端口段转发到本机。')
} finally {
  try { await nat.destroy() } catch { /* ignore */ }
}
