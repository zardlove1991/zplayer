declare module 'flv.js' {
  namespace flvjs {
    interface Player {
      on(event: string, callback: (error: unknown) => void): void
      attachMediaElement(element: HTMLVideoElement): void
      load(): void
      destroy(): void
    }
  }
  const flvjs: {
    isSupported(): boolean
    createPlayer(config: { type: 'flv', url: string }): flvjs.Player
    Events: { ERROR: string }
  }
  export default flvjs
}
