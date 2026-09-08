/**
 * APP 端(Android)系统文件选择器桥 —— Native.js 单例封装。
 *
 * 为什么必须是模块级单例:`plus.android.implements('...AbsActivityResultListener', ...)`
 * 每次调用都向 runtime 注册一个**新的**监听器,且 plus 无对应注销 API。此前写在组件
 * importJson() 里,每点一次「从文件导入」就累积一个监听器,第 N 次导入会触发 N 次
 * 回调(重复导入 N 次)(2026-09 审计 4.1)。
 *
 * 用法:
 *   onAppJsonFilePicked((json) => { ... })   // 注入结果回调(每次挑选前设置)
 *   const ok = startAppJsonFilePick()        // 弹系统选择器;false = Native.js 不可用,回退粘贴导入
 */

let registered = false
let pickCallback: ((content: string) => void) | null = null

const REQUEST_CODE = 1001

function plusRuntime(): any {
  return (globalThis as any).plus
}

/** 注册系统文件选择结果监听(全程仅一次)。返回 false = Native.js 不可用。 */
export function ensureAppJsonFilePicker(): boolean {
  if (registered) return true
  const plus = plusRuntime()
  if (!plus?.android) return false
  try {
    const Intent = plus.android.importClass('android.content.Intent')
    const mainActivity = plus.android.runtimeMainActivity()
    const intent = new Intent(Intent.ACTION_GET_CONTENT)
    intent.setType('application/json')
    intent.addCategory(Intent.CATEGORY_OPENABLE)
    plus.android.implements('io.dcloud.feature.uniapp.AbsActivityResultListener', {
      onActivityResult(code: number, resultCode: number, data: any) {
        // 只认本桥自己的请求;其它 startActivityForResult 流程的结果不消费
        if (code !== REQUEST_CODE) return
        if (resultCode !== -1 || !data) {
          // 用户取消选择:清掉挂起的回调,防残留回调消费后续无关结果
          pickCallback = null
          return
        }
        const cb = pickCallback
        pickCallback = null
        if (!cb) return
        const uri = data.getData()
        const ContentResolver = plus.android.importClass('android.content.ContentResolver')
        const resolver = mainActivity.getContentResolver()
        const inputStream = resolver.openInputStream(uri)
        const BufferedReader = plus.android.importClass('java.io.BufferedReader')
        const InputStreamReader = plus.android.importClass('java.io.InputStreamReader')
        const reader = new BufferedReader(new InputStreamReader(inputStream, 'UTF-8'))
        const sb = new (plus.android.importClass('java.lang.StringBuilder'))()
        let line = reader.readLine()
        while (line !== null) {
          sb.append(line)
          line = reader.readLine()
        }
        reader.close()
        inputStream.close()
        cb(sb.toString())
      },
    })
    registered = true
    return true
  } catch {
    return false
  }
}

/** 弹出系统文件选择器。返回 false = Native.js 不可用(调用方回退粘贴导入)。 */
export function startAppJsonFilePick(): boolean {
  if (!ensureAppJsonFilePicker()) return false
  const plus = plusRuntime()
  try {
    const Intent = plus.android.importClass('android.content.Intent')
    const mainActivity = plus.android.runtimeMainActivity()
    const intent = new Intent(Intent.ACTION_GET_CONTENT)
    intent.setType('application/json')
    intent.addCategory(Intent.CATEGORY_OPENABLE)
    mainActivity.startActivityForResult(intent, REQUEST_CODE)
    return true
  } catch {
    return false
  }
}

/** 设置本次挑选的结果回调(每次挑选前调用)。 */
export function onAppJsonFilePicked(cb: (content: string) => void): void {
  pickCallback = cb
}
