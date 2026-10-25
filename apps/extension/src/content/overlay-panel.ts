// 换源侧栏渲染（纯入参出参）：候选频道条 / 空态可行动按钮 / 选集网格。
// 状态由调用方（overlay 编排）持有，本模块只按入参画 DOM——class 名（.zp-hit 等）是
// 冒烟脚本（win-journey-smoke / browser-smoke）的断言锚点，勿改名。
import { el } from './dom'
import type { ResolvePlayEpisode, ScoredCandidate } from '../shared/messages'

export interface PanelState {
  candidates: ScoredCandidate[]
  episodes: ResolvePlayEpisode[]
  /** 当前播放集下标；-1 = 尚未开播 */
  currentIndex: number
  activeSiteId: string
  activeVideoId: string
  /** 首轮搜索是否已落定（false = 自动寻找中，空态不出按钮） */
  searched: boolean
}

export interface PanelHandlers {
  onCandidate: (siteId: string, videoId: string) => void
  onEpisode: (index: number) => void
  onSyncDesktop: (btn: HTMLButtonElement) => void
  onOpenOptions: () => void
}

export function renderPanel(list: HTMLElement, state: PanelState, handlers: PanelHandlers): void {
  list.textContent = ''

  // 换源候选（带分数）
  list.append(el('div', 'zp-side-title', `换源候选（${state.candidates.length}）`))
  if (!state.candidates.length) {
    if (!state.searched) {
      list.append(el('div', 'zp-empty', '自动寻找中…'))
    }
    else {
      // 空态可行动（而非死文案）：同步桌面源 / 打开源管理
      list.append(el('div', 'zp-empty', '没有候选。可从桌面端一键同步源：'))
      const actions = el('div', 'zp-empty-actions')
      const syncBtn = el('button', 'zp-action-btn', '⟳ 同步桌面源')
      syncBtn.addEventListener('click', () => { handlers.onSyncDesktop(syncBtn) })
      const optsBtn = el('button', 'zp-action-btn', '源管理')
      optsBtn.addEventListener('click', () => { handlers.onOpenOptions() })
      actions.append(syncBtn, optsBtn)
      list.append(actions)
    }
  }
  for (const cand of state.candidates) {
    const item = el('div', 'zp-hit')
    if (cand.siteId === state.activeSiteId && cand.videoId === state.activeVideoId) item.classList.add('zp-hit-cur')
    // 海报缩略图：search 命中自带；无图回退占位块
    if (cand.pic) {
      const img = document.createElement('img')
      img.className = 'zp-hit-poster'
      img.src = cand.pic
      img.loading = 'lazy'
      img.alt = ''
      img.addEventListener('error', () => img.replaceWith(el('div', 'zp-hit-poster zp-hit-poster-empty')), { once: true })
      item.append(img)
    }
    else {
      item.append(el('div', 'zp-hit-poster zp-hit-poster-empty'))
    }
    const body = el('div', 'zp-hit-body')
    body.append(el('div', 'zp-hit-name', cand.videoName))
    const sub = el('div', 'zp-hit-sub')
    sub.append(el('span', 'zp-hit-src', cand.siteName))
    if (cand.year) sub.append(el('span', '', cand.year))
    sub.append(el('span', 'zp-hit-score', `匹配 ${cand.score}`))
    if (cand.last) sub.append(el('span', '', cand.last))
    body.append(sub)
    item.append(body)
    item.addEventListener('click', () => { handlers.onCandidate(cand.siteId, cand.videoId) })
    list.append(item)
  }

  // 选集（解析成功后才有）
  if (state.episodes.length) {
    list.append(el('div', 'zp-side-title', `选集（${state.episodes.length}）`))
    const grid = el('div', 'zp-eps-grid')
    state.episodes.forEach((ep, i) => {
      const btn = el('button', i === state.currentIndex ? 'zp-ep zp-ep-cur' : 'zp-ep', ep.name)
      btn.addEventListener('click', () => { handlers.onEpisode(i) })
      grid.append(btn)
    })
    list.append(grid)
  }
}
