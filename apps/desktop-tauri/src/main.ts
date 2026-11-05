// P2 核心壳入口：共享 UI（packages/desktop-ui）+ TauriPlatform 适配器。
import { createDesktopApp } from '@zplayer/desktop-ui'
import { createTauriPlatform } from './platform/tauri'

createDesktopApp(createTauriPlatform())
