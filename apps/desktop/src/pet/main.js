import { startPetApp } from '@zplayer/desktop-ui/entries/pet'
import { createElectronPlatform } from '../platform/electron'

startPetApp(createElectronPlatform())
