// ========== DLNA 投屏控制端（Electron 主进程） ==========
// SSDP 发现局域网 MediaRenderer 设备 + UPnP AVTransport 控制端
// （SetAVTransportURI / Play / Pause / Stop / Seek）。
// v1 边界：仅支持电视可直接拉取的公网 URL（http/https）；本地代理流（127.0.0.1）
// 电视拉不到，不可投。
// 设备描述 XML 解析：拒 DOCTYPE（实体攻击防护，Mimosa 约束）+ 正则提取
// （不用 XML 解析器，天然不启用外部实体）。
import dgram from 'node:dgram'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'

const SSDP_ADDR = '239.255.255.250'
const SSDP_PORT = 1900
const SEARCH_ST = 'urn:schemas-upnp-org:device:MediaRenderer:1'
const SEARCH_TIMEOUT_MS = 3000

/**
 * SSDP 发现局域网 DLNA 渲染设备。返回去重后的设备列表
 * （{ location, server, usn }——location 为设备描述 XML URL）。
 */
export function searchDlnaDevices(timeoutMs = SEARCH_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const found = new Map() // location → { location, server, usn }
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true })

    const finish = () => {
      try { sock.close() } catch { /* 忽略重复 close */ }
      resolve([...found.values()])
    }
    const timer = setTimeout(finish, timeoutMs)

    sock.on('error', () => {
      clearTimeout(timer)
      finish()
    })
    sock.on('message', (buf) => {
      const text = buf.toString('utf8')
      if (!/^HTTP\/1\.[01] 200/i.test(text)) return
      const location = text.match(/^LOCATION:\s*(.+)$/im)?.[1]?.trim()
      if (!location || !/^https?:\/\//i.test(location)) return
      const server = text.match(/^SERVER:\s*(.+)$/im)?.[1]?.trim() ?? ''
      const usn = text.match(/^USN:\s*(.+)$/im)?.[1]?.trim() ?? ''
      if (!found.has(location)) found.set(location, { location, server, usn })
    })
    sock.bind(async () => {
      const msg = Buffer.from(
        [
          'M-SEARCH * HTTP/1.1',
          `HOST: ${SSDP_ADDR}:${SSDP_PORT}`,
          `ST: ${SEARCH_ST}`,
          'MAN: "ssdp:discover"',
          'MX: 2',
          '', '',
        ].join('\r\n'),
      )
      // 多网卡遍历发送：组播只走 OS 默认路由接口，VPN/TUN 占默认路由时 M-SEARCH
      // 进隧道、局域网收不到 → 发现静默为空（2026-09-29 审查 Important 2）。
      // 对每个非内部 IPv4 依次 setMulticastInterface + send。**必须串行**：
      // dgram.send 异步排队而 setMulticastInterface 即时切换出口接口，连续调用
      // 会让所有包都从最后一个接口发出（send 完成回调后再切下一个）。
      const addrs = []
      for (const list of Object.values(os.networkInterfaces())) {
        for (const ni of list ?? []) {
          if (ni.family === 'IPv4' && !ni.internal) addrs.push(ni.address)
        }
      }
      if (!addrs.length) {
        try { sock.send(msg, 0, msg.length, SSDP_PORT, SSDP_ADDR) } catch { /* 忽略 */ }
        return
      }
      for (const addr of addrs) {
        const ok = await new Promise((resolve) => {
          try {
            sock.setMulticastInterface(addr)
            sock.send(msg, 0, msg.length, SSDP_PORT, SSDP_ADDR, (err) => resolve(!err))
          } catch {
            resolve(false)
          }
        })
        // 单接口失败 continue（VPN 网卡可能排最前但其余可用）；socket 死亡时
        // 后续迭代会快速同步失败自然终止
        if (!ok) continue
      }
    })
  })
}

/** 拉设备描述 XML，提取 friendlyName + AVTransport controlURL（绝对地址；http/https 均支持）。 */
export function fetchDlnaDeviceDesc(location) {
  return new Promise((resolve, reject) => {
    const transport = location.startsWith('https:') ? https : http
    const req = transport.get(location, { timeout: 5000 }, (res) => {
      let body = ''
      res.on('data', (c) => { body += c })
      res.on('end', () => {
        try {
          if (/<!DOCTYPE/i.test(body)) throw new Error('设备描述含 DOCTYPE，已拒绝解析')
          const friendlyName = body.match(/<friendlyName>([^<]+)<\/friendlyName>/i)?.[1]?.trim()
          // 定位 AVTransport service 块内的 controlURL（同为该 service 的 serviceType 前缀块）
          const serviceBlocks = body.match(/<service>[\s\S]*?<\/service>/gi) ?? []
          let controlURL = ''
          for (const block of serviceBlocks) {
            if (/AVTransport/i.test(block)) {
              controlURL = block.match(/<controlURL>([^<]+)<\/controlURL>/i)?.[1]?.trim() ?? ''
              break
            }
          }
          if (!controlURL) {
            reject(new Error('设备无 AVTransport 服务（非 DLNA 渲染器？）'))
            return
          }
          const base = new URL(location)
          const absControl = new URL(controlURL, `${base.protocol}//${base.host}${base.pathname.replace(/\/[^/]*$/, '/')}`).toString()
          resolve({ friendlyName: friendlyName || '未知设备', controlURL: absControl })
        } catch (e) {
          reject(e)
        }
      })
    })
    req.on('error', (e) => reject(new Error(`设备描述拉取失败：${e.message}`)))
    req.on('timeout', () => { req.destroy(); reject(new Error('设备描述拉取超时')) })
  })
}

/** AVTransport SOAP 动作（http/https controlURL 均支持）。action ∈ Set|Play|Pause|Stop|Seek。 */
export function avTransportAction(controlURL, action, args = {}) {
  const soapActions = {
    Set: {
      action: 'SetAVTransportURI',
      // CurrentURIMetaData 传空：部分电视严格校验 DIDL-Lite，占位串会被拒
      body: (a) => `
        <InstanceID>0</InstanceID>
        <CurrentURI>${escapeXml(a.url)}</CurrentURI>
        <CurrentURIMetaData></CurrentURIMetaData>`,
    },
    Play: { action: 'Play', body: () => '<InstanceID>0</InstanceID><Speed>1</Speed>' },
    Pause: { action: 'Pause', body: () => '<InstanceID>0</InstanceID>' },
    Stop: { action: 'Stop', body: () => '<InstanceID>0</InstanceID>' },
    Seek: {
      action: 'Seek',
      body: (a) => '<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>' + escapeXml(a.target) + '</Target>',
    },
  }
  const def = soapActions[action]
  if (!def) return Promise.reject(new Error(`未知 AVTransport 动作：${action}`))
  const soap = `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <u:${def.action} xmlns:u="urn:schemas-upnp-org:service:AVTransport:1">${def.body(args)}
    </u:${def.action}>
  </s:Body>
</s:Envelope>`
  const target = new URL(controlURL)
  const transport = target.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const req = transport.request({
      hostname: target.hostname,
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      path: target.pathname + target.search,
      method: 'POST',
      headers: {
        'Content-Type': 'text/xml; charset="utf-8"',
        SOAPAction: `"urn:schemas-upnp-org:service:AVTransport:1#${def.action}"`,
        'Content-Length': Buffer.byteLength(soap),
      },
      timeout: 8000,
    }, (res) => {
      let body = ''
      res.on('data', (c) => { body += c })
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) resolve(true)
        else reject(new Error(`设备返回 HTTP ${res.statusCode}${/UPnPError/.test(body) ? `：${body.match(/<errorDescription>([^<]+)</)?.[1] ?? ''}` : ''}`))
      })
    })
    req.on('error', (e) => reject(new Error(`投屏指令失败：${e.message}`)))
    req.on('timeout', () => { req.destroy(); reject(new Error('投屏指令超时')) })
    req.write(soap)
    req.end()
  })
}

function escapeXml(s) {
  return String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]))
}
