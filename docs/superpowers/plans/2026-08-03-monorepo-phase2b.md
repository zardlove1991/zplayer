# Phase 2b: Desktop 音乐 UI 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Desktop 补齐 7 个音乐 view + HTML5 Audio 播放引擎 + FooterPlayer 音乐播放，实现跨 7 源搜索/播放/收藏/历史。

**Architecture:** 3 层：`useAudioEngine`（HTML5 Audio + Web Audio API，移植 singer-memorial）→ `useMusic`（desktop orchestrator，连接 shared store + audio engine + adapter）→ Naive UI views（从零写，不复用 uni-app）。`@zplayer/shared/music` 数据层已就绪（Phase 2a）。

**Tech Stack:** Vue 3.5 + Naive UI 2.44 + Tailwind v4 + Pinia 3 + @vicons/ionicons5 + HTML5 Audio + Web Audio API

**参考:** `/Users/songyu/wlsk/singer-memorial/apps/desktop/src/composables/useAudioEngine.js`

**分支:** `refactor/monorepo`（Phase 1 + Phase 2a 后继续）

---

### Task 1: useAudioEngine composable（HTML5 Audio + Web Audio API）

**Files:**
- Create: `apps/desktop/src/composables/useAudioEngine.ts`

移植 singer-memorial 的音频引擎，去掉 pitch/tempo 相关（`insertProcessor`/`removeProcessor`/`activeProcessor`），保留核心播放控制。

- [ ] **Step 1: 创建 useAudioEngine.ts**

```ts
// apps/desktop/src/composables/useAudioEngine.ts
import { ref, onUnmounted } from 'vue'

export interface AudioEngineCallbacks {
  onPlay?: () => void
  onPause?: () => void
  onEnded?: () => void
  onError?: (e: Event | string) => void
  onTimeUpdate?: (time: number) => void
}

export function useAudioEngine(callbacks: AudioEngineCallbacks = {}) {
  const audioElement = ref<HTMLAudioElement | null>(null)
  const audioContext = ref<AudioContext | null>(null)
  const sourceNode = ref<MediaElementAudioSourceNode | null>(null)
  const analyserNode = ref<AnalyserNode | null>(null)

  const isPlaying = ref(false)
  const currentTime = ref(0)
  const duration = ref(0)
  const volume = ref(1)
  const playbackRate = ref(1)
  const isLoading = ref(false)

  let progressInterval: ReturnType<typeof setInterval> | null = null

  const ensureContext = async () => {
    if (audioContext.value) {
      if (audioContext.value.state === 'suspended') await audioContext.value.resume()
      return
    }
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)()
    if (ctx.state === 'suspended') await ctx.resume()
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 256
    analyser.smoothingTimeConstant = 0.8
    analyser.connect(ctx.destination)
    audioContext.value = ctx
    analyserNode.value = analyser
  }

  const loadAudio = async (src: string) => {
    await ensureContext()

    if (sourceNode.value) { try { sourceNode.value.disconnect() } catch {}; sourceNode.value = null }
    if (audioElement.value) {
      audioElement.value.pause()
      audioElement.value.removeAttribute('src')
      audioElement.value.load()
    }

    const audio = new Audio()
    audio.crossOrigin = 'anonymous'
    audio.preload = 'metadata'
    audio.volume = volume.value
    audio.playbackRate = playbackRate.value
    audioElement.value = audio

    sourceNode.value = audioContext.value!.createMediaElementSource(audio)
    sourceNode.value.connect(analyserNode.value!)

    audio.addEventListener('loadedmetadata', () => {
      const dur = audio.duration
      if (dur && !isNaN(dur)) duration.value = dur
      isLoading.value = false
    })
    audio.addEventListener('durationchange', () => {
      const dur = audio.duration
      if (dur && !isNaN(dur) && dur !== Infinity) duration.value = dur
    })
    audio.addEventListener('ended', () => {
      isPlaying.value = false
      stopProgress()
      callbacks.onEnded?.()
    })
    audio.addEventListener('error', (e) => {
      console.error('AudioEngine: load error', e)
      isLoading.value = false
      callbacks.onError?.(e)
    })

    isLoading.value = true
    duration.value = 0
    currentTime.value = 0
    audio.src = src
  }

  const play = async () => {
    if (!audioElement.value) return
    try {
      if (audioContext.value?.state === 'suspended') await audioContext.value.resume()
      await audioElement.value.play()
      isPlaying.value = true
      startProgress()
      callbacks.onPlay?.()
    } catch (e: any) {
      if (!e.message?.includes('interrupted')) console.warn('AudioEngine: play error', e)
    }
  }

  const pause = () => {
    if (!audioElement.value) return
    audioElement.value.pause()
    isPlaying.value = false
    stopProgress()
    callbacks.onPause?.()
  }

  const stop = () => {
    if (!audioElement.value) return
    audioElement.value.pause()
    audioElement.value.currentTime = 0
    isPlaying.value = false
    stopProgress()
    currentTime.value = 0
  }

  const seek = (time: number) => {
    if (!audioElement.value || typeof time !== 'number' || isNaN(time) || time < 0) return
    const validTime = Math.min(time, duration.value || Infinity)
    audioElement.value.currentTime = validTime
    currentTime.value = validTime
  }

  const setVolume = (v: number) => {
    volume.value = Math.max(0, Math.min(1, v))
    if (audioElement.value) audioElement.value.volume = volume.value
  }

  const setRate = (r: number) => {
    const rate = Math.max(0.5, Math.min(4, r))
    playbackRate.value = rate
    if (audioElement.value) audioElement.value.playbackRate = rate
  }

  const cycleRate = () => {
    const rates = [0.5, 1.0, 1.25, 1.5, 2.0]
    const idx = rates.indexOf(playbackRate.value)
    setRate(rates[(idx + 1) % rates.length])
  }

  // ---- 进度循环 ----
  const startProgress = () => {
    stopProgress()
    progressInterval = setInterval(() => {
      if (audioElement.value && !audioElement.value.paused) {
        const time = audioElement.value.currentTime
        currentTime.value = time
        callbacks.onTimeUpdate?.(time)
      }
    }, 100)
  }

  const stopProgress = () => {
    if (progressInterval) { clearInterval(progressInterval); progressInterval = null }
  }

  // ---- 清理 ----
  const destroy = () => {
    stopProgress()
    if (audioElement.value) { audioElement.value.pause(); audioElement.value.src = ''; audioElement.value = null }
    if (sourceNode.value) { try { sourceNode.value.disconnect() } catch {}; sourceNode.value = null }
    if (analyserNode.value) { try { analyserNode.value.disconnect() } catch {}; analyserNode.value = null }
    if (audioContext.value) { try { audioContext.value.close() } catch {}; audioContext.value = null }
  }

  onUnmounted(() => destroy())

  return {
    audioElement, analyserNode,
    isPlaying, currentTime, duration, volume, playbackRate, isLoading,
    loadAudio, play, pause, stop, seek,
    setVolume, setRate, cycleRate,
    destroy,
  }
}
```

- [ ] **Step 2: commit**

```bash
git add apps/desktop/src/composables/useAudioEngine.ts
git commit -m "feat(desktop): Task 1 useAudioEngine（HTML5 Audio + Web Audio API）"
```

---

### Task 2: useMusicPlayer composable（desktop playback orchestrator）

**Files:**
- Create: `apps/desktop/src/composables/useMusicPlayer.ts`

连接 shared music store + useAudioEngine + adapter URL 获取。mobile useMusic 用 `uni.createInnerAudioContext`，desktop 用 HTML5 Audio。API 对齐 mobile useMusic 的对外接口（`playSong` / `togglePlay` / `seekTo` / `next` / `prev` / `cyclePlayMode`）。

- [ ] **Step 1: 创建 useMusicPlayer.ts**

```ts
// apps/desktop/src/composables/useMusicPlayer.ts
import { useMusicStore } from '@zplayer/shared/music'
import { getMusicAdapter, getAllMusicPlatforms } from '@zplayer/shared/music'
import { useAudioEngine } from './useAudioEngine'
import { useMusicFavoriteStore, useMusicHistoryStore } from '@zplayer/shared/music'
import { useToast } from '@/uni-shim/ui'

export function useMusicPlayer() {
  const musicStore = useMusicStore()
  const favoriteStore = useMusicFavoriteStore()
  const historyStore = useMusicHistoryStore()

  const engine = useAudioEngine({
    onEnded: () => handleEnded(),
    onTimeUpdate: (time) => musicStore.updateTime(time),
  })

  // ---- 播放控制 ----
  async function playSong(song: MusicSong, list?: MusicSong[]) {
    musicStore.play(song, list)
    historyStore.add(song)

    try {
      const adapter = getMusicAdapter(song.source)
      if (!adapter) throw new Error(`无适配器: ${song.source}`)
      const url = await adapter.getStreamUrl(song.id)
      musicStore.setStreamUrl(url)
      await engine.loadAudio(url)
      await engine.play()
    } catch (e: any) {
      useToast().showToast({ title: `播放失败: ${e.message || '未知错误'}`, icon: 'error' })
      musicStore.setPlaying(false)
    }
  }

  function togglePlay() {
    if (!musicStore.currentSong) return
    if (engine.isPlaying.value) {
      engine.pause()
      musicStore.setPlaying(false)
    } else {
      engine.play()
      musicStore.setPlaying(true)
    }
  }

  function playPause() { togglePlay() }

  function seekTo(time: number) {
    engine.seek(time)
    musicStore.updateTime(time)
  }

  function stopMusic() {
    engine.stop()
    musicStore.setPlaying(false)
    musicStore.currentSong = null
  }

  async function loadAndPlay(song: MusicSong, list?: MusicSong[]) {
    await playSong(song, list)
  }

  // ---- 切歌（播放模式感知） ----
  function next() {
    const { currentSong, playlist, playMode } = musicStore
    if (!currentSong || !playlist.length) return
    let idx = playlist.findIndex(s => s.id === currentSong.id && s.source === currentSong.source)
    let nextIdx: number
    if (playMode === 'shuffle') {
      nextIdx = Math.floor(Math.random() * playlist.length)
    } else if (playMode === 'repeat-one') {
      nextIdx = idx
    } else {
      nextIdx = idx + 1
      if (nextIdx >= playlist.length) nextIdx = 0
    }
    playSong(playlist[nextIdx], playlist)
  }

  function prev() {
    const { currentSong, playlist } = musicStore
    if (!currentSong || !playlist.length) return
    let idx = playlist.findIndex(s => s.id === currentSong.id && s.source === currentSong.source)
    if (idx <= 0) idx = playlist.length - 1
    else idx = idx - 1
    playSong(playlist[idx], playlist)
  }

  function cyclePlayMode() {
    const modes: PlayMode[] = ['sequence', 'repeat-one', 'shuffle']
    const idx = modes.indexOf(musicStore.playMode)
    musicStore.playMode = modes[(idx + 1) % modes.length]
  }

  function handleEnded() {
    const { playMode, currentSong } = musicStore
    if (playMode === 'repeat-one' && currentSong) {
      engine.seek(0)
      engine.play().catch(() => {})
    } else {
      next()
    }
  }

  // ---- 歌词 ----
  async function loadLyrics(song: MusicSong) {
    try {
      const adapter = getMusicAdapter(song.source)
      if (adapter?.getLyrics) {
        const raw = await adapter.getLyrics(song.id)
        musicStore.lyricText = raw
      }
    } catch {
      musicStore.lyricText = ''
    }
  }

  return {
    engine,
    musicStore,
    favoriteStore,
    historyStore,
    playSong,
    togglePlay,
    playPause,
    seekTo,
    stopMusic,
    loadAndPlay,
    next,
    prev,
    cyclePlayMode,
    loadLyrics,
  }
}
```

- [ ] **Step 2: 验证编译**

```bash
cd apps/desktop && npx vue-tsc --noEmit src/composables/useMusicPlayer.ts 2>&1 | head -20
```

- [ ] **Step 3: commit**

```bash
git add apps/desktop/src/composables/useMusicPlayer.ts
git commit -m "feat(desktop): Task 2 useMusicPlayer（desktop playback orchestrator）"
```

---
## 前置确认

1. **shared/music 数据层已就绪**（Phase 2a）：11 adapter + 5 store + useMusicLyrics → `@zplayer/shared/music`
2. **desktop 现有文件**：`FooterPlayer.vue`（硬编码视频占位，68px 底部栏）、`App.vue`（showPlayerBar 在 Home 隐藏）、`Sidebar.vue`（无音乐入口）、`router/index.js`（7 条视频路由）
3. **mobile useMusic.ts + useMusicBrowse.ts** 留 mobile（用 `uni.*`），desktop **新建**自己的 `useMusicPlayer.ts`

## 文件结构

```
apps/desktop/src/
├── composables/
│   ├── useAudioEngine.ts          # Create: HTML5 Audio + Web Audio API
│   └── useMusicPlayer.ts          # Create: playback orchestrator（engine + store + adapter）
├── components/
│   ├── FooterPlayer.vue           # Modify: 重写为音乐播放条
│   ├── Sidebar.vue                # Modify: 加"音乐"导航
│   └── music/
│       ├── MusicPlayer.vue        # Create: 全屏播放器（封面/控制/进度/歌词）
│       └── SongItem.vue           # Create: 可复用歌曲行组件
├── views/
│   └── music/
│       ├── Music.vue              # Create: 主页 3 tab（推荐歌单/榜单/歌手）
│       ├── MusicSearch.vue        # Create: 跨源搜索
│       ├── PlaylistDetail.vue     # Create: 歌单详情
│       ├── ArtistDetail.vue       # Create: 歌手详情
│       ├── ChartDetail.vue        # Create: 榜单详情
│       └── MusicMine.vue          # Create: 收藏 + 历史
├── router/index.js                # Modify: 加 7 条音乐路由
└── App.vue                        # Modify: FooterPlayer 音乐状态下也显示
```

---

### Task 1: useAudioEngine composable

**Files:**
- Create: `apps/desktop/src/composables/useAudioEngine.ts`

参考 singer-memorial，HTML5 Audio + Web Audio API。去掉 pitch/tempo 相关，只保留核心。

- [ ] **Step 1: 创建 useAudioEngine.ts**

完整代码见 singer-memorial 移植版（$useAudioEngine 小节），`loadAudio` / `play` / `pause` / `stop` / `seek` / `setVolume` / `setRate` / `cycleRate` / `destroy`。

- [ ] **Step 2: commit**

---

### Task 2: useMusicPlayer composable

**Files:**
- Create: `apps/desktop/src/composables/useMusicPlayer.ts`

连接 shared musicStore + useAudioEngine + adapter。API 对齐 mobile useMusic：`playSong` / `togglePlay` / `playPause` / `seekTo` / `stopMusic` / `next` / `prev` / `cyclePlayMode` / `loadLyrics`。

- [ ] **Step 1: 创建 useMusicPlayer.ts**
- [ ] **Step 2: commit**

---

### Task 3: SongItem 歌曲行组件

**Files:**
- Create: `apps/desktop/src/components/music/SongItem.vue`

序号 / 封面 / 标题-歌手 / 时长 / VIP 标记 / 播放+收藏按钮。`dblclick` 或播放按钮 emit `play`。

- [ ] **Step 1: 创建 SongItem.vue**
- [ ] **Step 2: commit**

---

### Task 4: FooterPlayer 重写

**Files:**
- Modify: `apps/desktop/src/components/FooterPlayer.vue`

从硬编码视频占位改为响应式音乐播放条。读取 `useMusicStore` + `useMusicPlayer`。封面/标题/歌手、播放暂停、上下首、播放模式切换、进度条拖拽、音量弹出控制。

- [ ] **Step 1: 重写 FooterPlayer.vue**
- [ ] **Step 2: commit**

---

### Task 5: MusicPlayer 全屏播放器

**Files:**
- Create: `apps/desktop/src/components/music/MusicPlayer.vue`

`NModal` 全屏 + 大封面 + 歌词滚动（`parseLyrics` + `findActiveLyricIndex` from shared）+ 完整控制（进度/上下首/收藏/播放模式）。

- [ ] **Step 1: 创建 MusicPlayer.vue**
- [ ] **Step 2: commit**

---

### Task 6: Music.vue（主页 3 tab）

**Files:**
- Create: `apps/desktop/src/views/music/Music.vue`

NTabs：推荐歌单（`getHotPlaylists('netease')` NCard grid）、榜单（`getHotSongs('netease')` SongItem list）、歌手（`getHotArtists('netease')` NCard grid avatar）。

- [ ] **Step 1: 创建 Music.vue**
- [ ] **Step 2: commit**

---

### Task 7: MusicSearch.vue

**Files:**
- Create: `apps/desktop/src/views/music/MusicSearch.vue`

NInput round 搜索框 + 400ms 防抖 + 跨 `getAllMusicPlatforms()` 并发 `search()` + 去重合并 → SongItem list。

- [ ] **Step 1: 创建 MusicSearch.vue**
- [ ] **Step 2: commit**

---

### Task 8: PlaylistDetail.vue + ArtistDetail.vue + ChartDetail.vue

**Files:**
- Create: `apps/desktop/src/views/music/PlaylistDetail.vue`
- Create: `apps/desktop/src/views/music/ArtistDetail.vue`
- Create: `apps/desktop/src/views/music/ChartDetail.vue`

三个详情页模式相同：路由参数 source/id → adapter 加载 → SongItem list + 播放全部按钮。

- [ ] **Step 1: 创建 3 个详情 view**
- [ ] **Step 2: commit**

---

### Task 9: MusicMine.vue

**Files:**
- Create: `apps/desktop/src/views/music/MusicMine.vue`

NTabs（收藏/历史），各 tab 用 `useMusicFavoriteStore` / `useMusicHistoryStore` → SongItem list + 清空按钮。

- [ ] **Step 1: 创建 MusicMine.vue**
- [ ] **Step 2: commit**

---

### Task 10: 路由 + Sidebar + App.vue

**Files:**
- Modify: `apps/desktop/src/router/index.js`（加 6 条 `/music/*` 路由）
- Modify: `apps/desktop/src/components/Sidebar.vue`（加"音乐"导航组：音乐库/音乐搜索/我的音乐）
- Modify: `apps/desktop/src/App.vue`（`showPlayerBar` 在有音乐时也显示；挂载 `<MusicPlayer v-model:show>`）

- [ ] **Step 1: router 加 6 条 music 路由**
- [ ] **Step 2: Sidebar 加 music 导航**
- [ ] **Step 3: App.vue 改 FooterPlayer 可见性 + MusicPlayer 挂载**
- [ ] **Step 4: commit**

---

### Task 11: 验证（dev:desktop 音乐功能）

- [ ] **Step 1: pnpm build:shared 通过**
- [ ] **Step 2: pnpm dev:desktop 启动 → Sidebar 音乐入口出现 → 音乐库 3 tab 加载正常 → 搜索跨源 → 播放/FooterPlayer/全屏歌词 → 收藏/历史页面**

---

## Self-Review

**Spec 覆盖**（spec §8.3-8.5）：
- 7 个 music view → Task 6-9 ✓
- FooterPlayer 扩展 → Task 4 ✓
- MusicPlayer 全屏 → Task 5 ✓
- 路由 + Sidebar → Task 10 ✓
- Desktop 验证 → Task 11 ✓

**占位符检查**：无 TBD/TODO。

**类型一致性**：所有 view 使用 `MusicSong` / `MusicPlaylist` / `MusicArtist` from shared；`useMusicPlayer` 暴露的 API 与 FooterPlayer / MusicPlayer 调用一致。
