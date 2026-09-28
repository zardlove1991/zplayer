// packages/shared/src/emby/composables/useEmbyServers.ts
// 服务器管理编排：添加（登录验证一把过）→ 回填凭据 → 自动生成 emby Site。
import { useSiteStore } from '../../video/stores/site'
import { authenticateByName, normalizeEmbyBase } from '../client'
import { useEmbyStore } from '../stores/emby'
import type { EmbyServer } from '../types'

export function useEmbyServers() {
  const embyStore = useEmbyStore()
  const siteStore = useSiteStore()

  /**
   * 添加并登录服务器：登录成功 → 凭据入 store → 自动生成/更新 emby Site
   * （site.url=baseUrl、ext={serverId}，源管理里即刻可浏览）。
   * 登录失败抛 EmbyError（UI 展示原因，store 不留残迹）。
   */
  async function addAndLogin(input: { name?: string, baseUrl: string, username: string, password: string }): Promise<EmbyServer> {
    const baseUrl = normalizeEmbyBase(input.baseUrl)
    const draft = embyStore.addServer({
      name: input.name ?? '',
      baseUrl,
      username: input.username,
    })
    try {
      const auth = await authenticateByName({ baseUrl, deviceId: draft.deviceId }, input.username, input.password)
      embyStore.markAuthed(draft.id, auth.accessToken, auth.userId, auth.username || input.username)
      if (auth.serverName) embyStore.updateServer(draft.id, { name: auth.serverName })
      const server = embyStore.servers.find(s => s.id === draft.id)!
      upsertEmbySite(server)
      return server
    } catch (err) {
      embyStore.removeServer(draft.id)
      throw err
    }
  }

  /** 重新登录（token 失效后） */
  async function relogin(serverId: string, password: string): Promise<void> {
    const server = embyStore.servers.find(s => s.id === serverId)
    if (!server) throw new Error('服务器不存在')
    const auth = await authenticateByName(server, server.username, password)
    embyStore.markAuthed(serverId, auth.accessToken, auth.userId, auth.username)
  }

  /** 凭据变化（登录/重登）后同步 upsert 对应 Site——site store 按 id 幂等 */
  function upsertEmbySite(server: EmbyServer) {
    const siteId = `emby_${server.id}`
    const site = {
      id: siteId,
      name: server.name,
      url: server.baseUrl,
      type: 'emby' as const,
      enabled: true,
      ext: { serverId: server.id },
    }
    const existing = siteStore.sites.find(s => s.id === siteId)
    if (existing) siteStore.updateSite(siteId, site)
    else siteStore.addSite(site)
  }

  /** 移除服务器：连带移除 emby Site（凭据没了源就是死的） */
  function removeServerWithSite(serverId: string) {
    embyStore.removeServer(serverId)
    siteStore.removeSite(`emby_${serverId}`)
  }

  return { addAndLogin, relogin, removeServerWithSite }
}
