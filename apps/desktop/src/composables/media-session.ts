export interface MediaSessionPlayerController {
  togglePlay(): void
  previousTrack(): void
  nextTrack(): void
  seekTo(time: number): void
}

const controllers = new Map<string, MediaSessionPlayerController>()
const DEFAULT_CONTROLLER_KEY = 'music'
let activeKey: string | null = null
let bound = false

const MEDIA_ACTIONS = ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto'] as const
type MediaAction = typeof MEDIA_ACTIONS[number]

function activeController(): MediaSessionPlayerController | undefined {
  return controllers.get(activeKey ?? DEFAULT_CONTROLLER_KEY)
}

function bindGlobalActions() {
  if (bound || !('mediaSession' in navigator)) return
  bound = true

  const run = (action: MediaAction, details?: MediaSessionActionDetails) => {
    const player = activeController()
    if (!player) return

    if (action === 'play' || action === 'pause') {
      player.togglePlay()
      return
    }
    if (action === 'previoustrack') {
      player.previousTrack()
      return
    }
    if (action === 'nexttrack') {
      player.nextTrack()
      return
    }
    const seekTime = (details as { seekTime?: number } | undefined)?.seekTime
    if (typeof seekTime === 'number') player.seekTo(seekTime)
  }

  for (const action of MEDIA_ACTIONS) {
    try {
      navigator.mediaSession.setActionHandler(action, details => run(action, details))
    } catch {
      // Some platforms do not support every action.
    }
  }
}

export function bindMediaSessionController(
  key: string,
  controller: MediaSessionPlayerController,
): void {
  controllers.set(key, controller)
  bindGlobalActions()
}

export function activateMediaSession(key: string): void {
  if (controllers.has(key)) activeKey = key
}

export function deactivateMediaSession(key: string): void {
  if (activeKey === key) activeKey = null
}

export function getActiveMediaSessionKey(): string | null {
  return activeKey
}

export function resetMediaSessionDispatcherForTests(): void {
  activeKey = null
  controllers.clear()
  bound = false
}
