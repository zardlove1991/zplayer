import { startPetApp } from '@zplayer/desktop-ui/entries/pet'
import { createTauriPlatform } from '../platform/tauri'

startPetApp(createTauriPlatform())
