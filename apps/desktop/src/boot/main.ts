import { startBootApp } from '@zplayer/desktop-ui/entries/boot'
import { createElectronPlatform } from '../platform/electron'

startBootApp(createElectronPlatform())
