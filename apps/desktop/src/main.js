import { createDesktopApp } from '@zplayer/desktop-ui'
import { createElectronPlatform } from './platform/electron'

createDesktopApp(createElectronPlatform())
