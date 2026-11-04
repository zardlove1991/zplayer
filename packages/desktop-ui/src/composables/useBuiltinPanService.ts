// apps/desktop/src/composables/useBuiltinPanService.ts
// 内置 pansou 服务拉起（网盘搜索 / 磁力搜索共用）：
// 未配置服务地址时走主进程 zplayer:pan:ensure（拉起/收养本地 pansou 并返回 127.0.0.1 地址），
// 成功即写进 panStore 持久化，用户全程无感；失败才引导去设置。

import { onMounted, ref } from 'vue'
import { usePanStore } from '@zplayer/shared/pan'
import { getDesktopPlatform } from '@/platform/current'

// 内置服务端口窗口（与 electron/pan-service.js 的 PORT_BASE/PORT_SPAN 保持一致；
// 端口是探测出来的，跨会话可能变化，挂载时凡内置地址段一律重新 ensure 刷新）
const BUILTIN_PORT_BASE = 28888
const BUILTIN_PORT_SPAN = 22

export function isBuiltinPanUrl(url: string): boolean {
  const m = url.trim().match(/^http:\/\/127\.0\.0\.1:(\d+)$/)
  if (!m) return false
  const port = Number(m[1])
  return port >= BUILTIN_PORT_BASE && port < BUILTIN_PORT_BASE + BUILTIN_PORT_SPAN
}

export function useBuiltinPanService() {
  const panStore = usePanStore()
  const provisioning = ref(false)
  const provisionFailed = ref('')

  async function provision() {
    if (provisioning.value) return
    provisioning.value = true
    provisionFailed.value = ''
    try {
      const legacy = getDesktopPlatform().capabilities.legacyServices ? getDesktopPlatform().legacy : undefined
      const res = await legacy?.invoke<{ ok?: boolean, url?: string, error?: string }>('zplayer:pan:ensure')
      if (res?.ok && res.url) {
        panStore.setConfig({ baseURL: res.url })
      }
      else {
        provisionFailed.value = res?.error || '无法启动内置网盘搜索服务'
      }
    }
    catch {
      provisionFailed.value = '无法启动内置网盘搜索服务'
    }
    finally {
      provisioning.value = false
    }
  }

  /**
   * 挂载时的拉起策略：未配置 → 自动拉起；已配置且是内置地址段 → 重新 ensure 刷新端口
   * （自定义远端地址不碰）。调用方在 onMounted 里决定是否调用。
   */
  function provisionOnMount() {
    onMounted(() => {
      if (!panStore.isConfigured || isBuiltinPanUrl(panStore.baseURL)) provision()
    })
  }

  return { provisioning, provisionFailed, provision, provisionOnMount }
}
