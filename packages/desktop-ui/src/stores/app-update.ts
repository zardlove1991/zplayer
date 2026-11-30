import { defineStore } from 'pinia'
import { getDesktopPlatform } from '@/platform/current'
import type { UpdatePayload } from '@/platform/types'

export type UpdaterState = 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error'
export type FailureStage = 'download' | 'install' | null

const CHECK_TIMEOUT_MS = 15_000
const DOWNLOAD_STALL_TIMEOUT_MS = 30_000
const CHECK_TIMEOUT_MSG = '检查更新超时（15 秒），请检查网络后重试'
const STALL_MSG = '下载停滞超过 30 秒，已自动取消，请检查网络后重试'

export const useAppUpdateStore = defineStore('app-update', {
  state: () => ({
    state: 'idle' as UpdaterState,
    currentVersion: '',
    latestVersion: '',
    releaseNotes: '',
    progress: 0,
    downloadedBytes: 0,
    totalBytes: null as number | null,
    error: '',
    failureStage: null as FailureStage,
    checking: false,
    portable: false,
    // 内部态（守卫/定时器/瞬态标记）
    bound: false,
    off: null as null | (() => void),
    stallTimer: null as null | ReturnType<typeof setTimeout>,
    activeCheckGen: null as null | number,
    downloadActive: false,
    /** 是否发生过下载（区分「从未下载」与「回滚后 downloadActive=false」，用于迟到事件守卫） */
    downloadStarted: false,
    installing: false,
    checkManual: true,
    checkGen: 0,
  }),
  getters: {
    pending: s => ['available', 'downloading', 'downloaded'].includes(s.state),
    busy: s => s.state === 'checking' || s.state === 'downloading',
    /** 检查结果类事件是否过期：check 已被发起且当前没有在飞的检查（超时/已 settle 后迟到的结果） */
    checkStale(s): boolean {
      return s.checkGen > 0 && s.activeCheckGen === null
    },
    /** 下载类事件是否过期：下载发起过且当前不在下载（watchdog/用户取消回滚后迟到的进度） */
    downloadStale(s): boolean {
      return s.downloadStarted && !s.downloadActive
    },
  },
  actions: {
    bind() {
      const platform = getDesktopPlatform()
      if (!platform.capabilities.updater || this.bound) return
      this.bound = true
      this.off = platform.updater.onEvent(p => this.apply(p))
      void this.refresh()
    },
    unbind() {
      this.off?.()
      this.off = null
      this.bound = false
      this.clearStall()
    },
    /** SPEC §3.2 路由优先级：error 分支 → 事实分支（守卫）→ 字段合并 */
    apply(p: UpdatePayload, explicit = false) {
      if (!p || typeof p !== 'object') return
      const guarded = !explicit
      if (p.error) {
        if (p.state === 'downloading') {
          if (guarded && this.downloadStale) return
          this.clearStall()
          this.downloadActive = false
          this.state = 'available'
          this.failureStage = 'download'
          this.error = p.error
          return
        }
        if (p.state === 'downloaded') {
          // install 失败载荷：不受下载守卫（下载早已 settle）
          this.installing = false
          this.state = 'downloaded'
          this.failureStage = 'install'
          this.error = p.error
          return
        }
        if (p.state === 'checking') {
          if (guarded && this.checkStale) return
          this.checking = false
          this.activeCheckGen = null
          if (this.checkManual) { this.state = 'error'; this.error = p.error }
          else { this.state = 'idle'; this.error = ''; console.warn('[app-update] auto check failed:', p.error) }
          return
        }
        // 其他（含 idle）：陈旧 check 失败载荷 → 静默（manual 可见性由 check() 返回值保证）
        this.state = 'idle'
        this.error = ''
        return
      }
      if (p.state === 'checking' || p.state === 'available' || p.state === 'not-available') {
        if (guarded && this.checkStale) return
      }
      if (p.state === 'downloading') {
        if (guarded && this.downloadStale) return
        if (explicit) { this.downloadActive = true; this.downloadStarted = true }
        this.armStall()
      }
      if (p.state === 'downloaded') {
        if (guarded && this.downloadStale) return
        this.downloadActive = false
        this.clearStall()
        this.installing = false
      }
      if (p.state) this.state = p.state as UpdaterState
      if (typeof p.currentVersion === 'string') this.currentVersion = p.currentVersion
      if (typeof p.latestVersion === 'string') this.latestVersion = p.latestVersion
      if (typeof p.releaseNotes === 'string') this.releaseNotes = p.releaseNotes
      if (typeof p.progress === 'number') this.progress = p.progress
      if (typeof p.downloadedBytes === 'number') this.downloadedBytes = p.downloadedBytes
      if (p.totalBytes !== undefined) this.totalBytes = p.totalBytes
      if (typeof p.portable === 'boolean') this.portable = p.portable
      if (p.state === 'available' || p.state === 'not-available' || p.state === 'idle') {
        if (this.activeCheckGen !== null) { this.activeCheckGen = null; this.checking = false }
      }
      if (p.state === 'downloaded') this.progress = 100
    },
    async refresh() {
      if (!getDesktopPlatform().capabilities.updater) return
      try { this.apply(await getDesktopPlatform().updater.status(), true) } catch {}
    },
    async check(opts?: { manual?: boolean }) {
      const platform = getDesktopPlatform()
      if (!platform.capabilities.updater || this.checking) return
      if (this.state === 'downloaded') return
      const manual = opts?.manual !== false
      this.checkManual = manual
      const gen = ++this.checkGen
      this.activeCheckGen = gen
      this.checking = true
      this.state = 'checking'
      this.error = ''
      this.failureStage = null
      let timer: ReturnType<typeof setTimeout> | undefined
      const fail = (msg: string) => {
        if (manual) { this.state = 'error'; this.error = msg }
        else { this.state = 'idle'; this.error = ''; console.warn('[app-update] auto check failed:', msg) }
      }
      try {
        const p = await Promise.race([
          platform.updater.check(),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('CHECK_TIMEOUT')), CHECK_TIMEOUT_MS) }),
        ])
        if (gen !== this.checkGen) return
        if (p?.error) fail(p.error)
        else this.apply(p, true)
      } catch (e: any) {
        if (gen !== this.checkGen) return
        fail(e?.message === 'CHECK_TIMEOUT' ? CHECK_TIMEOUT_MSG : (e?.message || '检查更新失败'))
      } finally {
        clearTimeout(timer)
        if (this.activeCheckGen === gen) this.activeCheckGen = null
        if (gen === this.checkGen) this.checking = false
      }
    },
    async download() {
      const platform = getDesktopPlatform()
      if (!platform.capabilities.updater || this.state !== 'available') return
      this.downloadActive = true
      this.downloadStarted = true
      this.failureStage = null
      this.error = ''
      this.armStall()
      try {
        const p: any = await platform.updater.download()
        if (p && p.ok === false) {
          this.downloadActive = false
          this.clearStall()
          this.error = p.error || '下载失败'
          return
        }
        this.apply(p, true)
      } catch {}
    },
    async cancel() {
      if (!getDesktopPlatform().capabilities.updater) return
      this.clearStall()
      this.downloadActive = false
      try { this.apply(await getDesktopPlatform().updater.cancel(), true) } catch {}
      this.failureStage = null
      this.error = ''
    },
    async install() {
      const platform = getDesktopPlatform()
      if (!platform.capabilities.updater || this.state !== 'downloaded') return
      this.installing = true
      this.error = ''
      this.failureStage = null
      try { await platform.updater.install() }
      catch (e: any) {
        this.installing = false
        this.state = 'downloaded'
        this.failureStage = 'install'
        this.error = e?.message || '安装失败'
      }
    },
    armStall() {
      this.clearStall()
      this.stallTimer = setTimeout(() => this.onStall(), DOWNLOAD_STALL_TIMEOUT_MS)
    },
    clearStall() {
      if (this.stallTimer) { clearTimeout(this.stallTimer); this.stallTimer = null }
    },
    onStall() {
      if (!this.downloadActive) return
      this.downloadActive = false
      this.clearStall()
      void getDesktopPlatform().updater.cancel().catch(() => {})
      this.state = 'available'
      this.failureStage = 'download'
      this.error = STALL_MSG
    },
  },
})