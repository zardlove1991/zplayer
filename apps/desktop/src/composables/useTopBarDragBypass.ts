import { watch, onUnmounted, type Ref } from 'vue'

/**
 * 顶栏弹层（NPopover trigger=click）打开期间，把标题栏拖拽条带临时切到 no-drag，
 * 让「点击空白处关闭弹层」在条带范围内也生效。
 *
 * 背景：Electron 拖拽区是窗口级平铺掩码（见 style.css 注释），.top-bar 的 -drag
 * 会吞掉落在条带里的 mousedown/mouseup——它们根本不会成为 DOM 事件。而 naive-ui
 * popover 的点外关闭靠 evtd clickoutside 在 document 上判定这对事件，条带上的
 * 点击收不到 → 弹层开着时点标题栏空白永远关不掉（弹层自身已由
 * .v-binder-follower-container 的 no-drag 打洞保证可点，内容区正常 DOM 不受影响）。
 *
 * 代价：弹层打开期间标题栏整条暂时不能拖动窗口（瞬时态，可接受）。
 * 两个顶栏弹层（日历/继续观看）不会同时打开：开后者必先经 clickoutside 关前者
 * （mouseup 关旧 → click 开新，两个任务顺序落定），末次 toggle 即终态。
 */
export function useTopBarDragBypass(open: Ref<boolean>) {
  watch(open, (v) => {
    document.querySelector('.top-bar')?.classList.toggle('-no-drag', v)
  })
  onUnmounted(() => {
    document.querySelector('.top-bar')?.classList.remove('-no-drag')
  })
}
