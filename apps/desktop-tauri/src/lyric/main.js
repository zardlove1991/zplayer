import { startLyricApp } from '@zplayer/desktop-ui/entries/lyric'
import { createTauriPlatform } from '../platform/tauri'

startLyricApp(createTauriPlatform())
