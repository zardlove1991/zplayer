// options 页样式生效断言（真 Chrome + 真 dist）——CDP 抓 computed style 验证设计令牌。
// 截图给人看（options-screenshot.mts），断言给回归看。样板已下沉 scripts/lib/cdp.mts。
import { launchExtensionChrome } from './lib/cdp.mts'

const failures: string[] = []
function check(name: string, cond: boolean, detail?: unknown) {
  console.log(`${cond ? '✓' : '✗'} ${name}${detail !== undefined ? ` → ${String(detail).slice(0, 90)}` : ''}`)
  if (!cond) failures.push(name)
}

try {
  const session = await launchExtensionChrome()
  const { conn, targetId } = await session.openPage('src/options/index.html', { settleMs: 2000 })
  const evaluate = async (expression: string) => {
    const r = await conn.send('Runtime.evaluate', { expression, returnByValue: true })
    return r.result?.result?.value
  }

  const cardBg = await evaluate(`getComputedStyle(document.querySelector('.mod')).backgroundColor`)
  check('模块卡实色兜底 #0d141d', cardBg === 'rgb(13, 20, 29)', cardBg)
  const pageBg = await evaluate(`getComputedStyle(document.body).backgroundColor`)
  check('页面底色 #070b10（无白闪）', pageBg === 'rgb(7, 11, 16)', pageBg)
  const primaryBtn = await evaluate(`getComputedStyle(document.querySelector('.btn.primary')).backgroundColor`)
  check('主按钮磷光青 #0e7ec2', primaryBtn === 'rgb(14, 126, 194)', primaryBtn)
  const inputBg = await evaluate(`getComputedStyle(document.querySelector('.row input')).backgroundColor`)
  check('输入框墨井 #0a1017', inputBg === 'rgb(10, 16, 23)', inputBg)
  const overflow = await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`)
  check('无横向溢出', overflow === true)
  const cardCount = await evaluate(`document.querySelectorAll('.mod').length`)
  check('六个模块全渲染', cardCount === 6, cardCount)
  await session.browser.send('Target.closeTarget', { targetId }).catch(() => {})
  session.kill()
  console.log(failures.length ? `✗ ${failures.length} 项失败` : '✓ 样式断言全过')
  process.exitCode = failures.length ? 1 : 0
}
catch (err) {
  console.log('✗', err instanceof Error ? err.message : String(err))
  process.exit(1)
}
