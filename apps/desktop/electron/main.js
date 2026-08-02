import { app, BrowserWindow, ipcMain, session } from 'electron'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// vite-plugin-electron 在 dev 时注入 VITE_DEV_SERVER_URL；production 走 dist/index.html
const isDev = !!process.env.VITE_DEV_SERVER_URL

console.log('[main] isDev:', isDev, 'VITE_DEV_SERVER_URL:', process.env.VITE_DEV_SERVER_URL)

let mainWindow

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    frame: false,                      // 无原生边框，配合自定义 TitleBar
    titleBarStyle: 'hidden',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  })

  if (isDev) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL)
    mainWindow.webContents.openDevTools()
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // 最大化/还原状态同步到渲染进程
  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('window-maximized-change', true)
  })
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('window-maximized-change', false)
  })
}

// ========== CORS 绕过 ==========
// H5 端用 Vite /__proxy/ 中间件绕 CORS；桌面端 Chromium 同样有 CORS 限制，
// 用 session.webRequest 给所有响应注入 Access-Control-Allow-Origin，
// 并对 Bilibili/夸克等需要验 Referer 的源注入对应头。
function setupCorsBypass() {
  const filter = { urls: ['<all_urls>'] }

  // 出站请求：按需注入 Referer / User-Agent
  session.defaultSession.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
    const headers = details.requestHeaders
    const url = details.url

    // Bilibili UGC 流 CDN 验 Referer
    if (url.includes('/upgcxcode/') || url.includes('bilivideo.com') || url.includes('bilivideo.cn') || url.includes('akamaized.net')) {
      headers['Referer'] = 'https://www.bilibili.com'
      headers['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'
    }
    // 夸克反爬
    if (url.includes('quark.cn')) {
      headers['Referer'] = 'https://vt.quark.cn/'
      headers['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'
    }

    callback({ requestHeaders: headers })
  })

  // 入站响应：注入 CORS 头，让 renderer fetch 不被拦截。
  // 必须先按大小写不敏感删掉上游已有的 CORS 头再注入单一值——
  // 否则上游自带 Access-Control-Allow-Origin 时两个键并存，浏览器收到
  // '*, *, *' 多值 → 直接 CORS 拒绝（"multiple values, but only one is allowed"）。
  session.defaultSession.webRequest.onHeadersReceived(filter, (details, callback) => {
    const responseHeaders = details.responseHeaders || {}
    for (const key of Object.keys(responseHeaders)) {
      if (key.toLowerCase().startsWith('access-control-')) {
        delete responseHeaders[key]
      }
    }
    responseHeaders['access-control-allow-origin'] = ['*']
    responseHeaders['access-control-allow-methods'] = ['*']
    responseHeaders['access-control-allow-headers'] = ['*']
    callback({ responseHeaders })
  })
}

// ========== IPC：窗口控制 ==========

ipcMain.on('window-minimize', () => {
  mainWindow?.minimize()
})

ipcMain.on('window-maximize', () => {
  if (!mainWindow) return
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize()
  } else {
    mainWindow.maximize()
  }
})

ipcMain.on('window-close', () => {
  mainWindow?.close()
})

ipcMain.handle('window-is-maximized', () => {
  return mainWindow?.isMaximized() || false
})

// ========== 应用生命周期 ==========

app.on('ready', () => {
  setupCorsBypass()
  createWindow()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('activate', () => {
  if (mainWindow === null) {
    createWindow()
  }
})
