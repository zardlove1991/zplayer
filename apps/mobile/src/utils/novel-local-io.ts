/**
 * 本地 TXT 小说导入 —— mobile 平台 IO（选文件 / 全文存取删）。
 *
 * 存储位置（与 zplayer-cache 分离，不参与缓存清理）：
 *   - APP-PLUS：_doc/novel-local/<bookId>/book.txt（shared fsIo，mobile 实现在 cache-video/fs-adapter，删除走 removeDirRecursively）
 *   - H5：IndexedDB（localStorage 配额放不下整本书；库名 zplayer-local-novels/store texts）
 *
 * 编码检测：UTF-8 优先，检出替换符 \uFFFD 再按 GBK 重读一次。
 *
 * 已知限制：classic uni-app 的 App 平台没有 uni.chooseFile（仅 H5/uni-app x 支持），
 * APP 端 pickFile 如实报错；导入入口按钮也只在 H5 渲染（见 novel-home 书架工具栏）。
 */
import { ensureDir, readTextFile, removeDirRecursively, writeTextFile } from '@zplayer/shared/video-cache'
import { setNovelLocalPlatformIO, setNovelLocalTextLoader } from '@zplayer/shared/novel'

const LOCAL_DIR = '_doc/novel-local'

// #ifdef H5
const DB_NAME = 'zplayer-local-novels'
const STORE = 'texts'

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error || new Error('IndexedDB 打开失败'))
  })
}

function idbRun<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  return openDb().then(db => new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    const req = fn(tx.objectStore(STORE))
    req.onsuccess = () => resolve(req.result as T)
    req.onerror = () => reject(req.error || new Error('IndexedDB 操作失败'))
    tx.oncomplete = () => db.close()
    tx.onerror = () => db.close()
  }))
}

function readBlobAsText(blob: Blob, encoding?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'))
    if (encoding) reader.readAsText(blob, encoding)
    else reader.readAsText(blob)
  })
}

/** H5 拾取 TXT：input[type=file]，UTF-8 检出替换符时回退 GBK */
function pickTxtH5(): Promise<{ fileName: string, text: string } | null> {
  return new Promise((resolve) => {
    let settled = false
    const done = (v: { fileName: string, text: string } | null) => {
      if (settled) return
      settled = true
      window.removeEventListener('focus', onFocus)
      resolve(v)
    }
    // 老 webview 没有 input cancel 事件（Chrome 113+/FF 91+/Safari 16.4+ 才有）：
    // 文件选择框关闭（无论选没选）都会让 window 重新获得焦点，兜底 resolve(null)，
    // 与 onchange 谁先到谁生效
    const onFocus = () => setTimeout(() => done(null), 300)
    window.addEventListener('focus', onFocus, { once: true })

    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.txt,.text'
    input.onchange = async () => {
      const file = input.files?.[0]
      if (!file) {
        done(null)
        return
      }
      let text = await readBlobAsText(file)
      if (text.includes('\uFFFD')) {
        try {
          text = await readBlobAsText(file, 'gbk')
        }
        catch { /* GBK 重读失败则保留 UTF-8 结果 */ }
      }
      done({ fileName: file.name, text })
    }
    input.oncancel = () => done(null)
    input.click()
  })
}
// #endif

/** 平台注入（main.ts 启动时调用一次） */
export function setupNovelLocalIO(): void {
  setNovelLocalTextLoader(async (bookId) => {
    // #ifdef H5
    return (await idbRun<string | undefined>('readonly', store => store.get(bookId))) || ''
    // #endif
    // #ifdef APP-PLUS
    return (await readTextFile(`${LOCAL_DIR}/${bookId}/book.txt`)) || ''
    // #endif
  })

  setNovelLocalPlatformIO({
    pickFile: async () => {
      // #ifdef H5
      return pickTxtH5()
      // #endif
      // #ifdef APP-PLUS
      // classic uni-app App 平台无 uni.chooseFile（仅 H5 支持），如实报错而非假装可用
      throw new Error('APP 端暂不支持从系统选择文件导入，请使用桌面端或 H5 版本')
      // #endif
    },
    saveText: async (bookId: string, text: string) => {
      // #ifdef H5
      await idbRun('readwrite', store => store.put(text, bookId))
      // #endif
      // #ifdef APP-PLUS
      await ensureDir(`${LOCAL_DIR}/${bookId}`)
      await writeTextFile(`${LOCAL_DIR}/${bookId}/book.txt`, text)
      // #endif
    },
    deleteText: async (bookId: string) => {
      // #ifdef H5
      await idbRun('readwrite', store => store.delete(bookId))
      // #endif
      // #ifdef APP-PLUS
      removeDirRecursively(`${LOCAL_DIR}/${bookId}`)
      // #endif
    },
  })
}
