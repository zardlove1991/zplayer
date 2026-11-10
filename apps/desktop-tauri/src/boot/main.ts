import { startBootApp } from '@zplayer/desktop-ui/entries/boot'
import { createTauriPlatform } from '../platform/tauri'

startBootApp(createTauriPlatform())
