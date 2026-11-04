import { startLyricApp } from '@zplayer/desktop-ui/entries/lyric'
import { createElectronPlatform } from '../platform/electron'

startLyricApp(createElectronPlatform())
