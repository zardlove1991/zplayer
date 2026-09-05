import { defineUniPages } from '@uni-helper/vite-plugin-uni-pages'
import { SHELL_MAX_DEVICE_WIDTH } from './src/utils/tablet'

export default defineUniPages({
  globalStyle: {
    navigationBarTextStyle: 'white',
    navigationBarTitleText: 'zplayer',
    navigationBarBackgroundColor: '#1a1a2e',
    backgroundColor: '#f5f5f5',
    enablePullDownRefresh: false,
    onReachBottomDistance: 50,
    animationType: 'pop-in',
    animationDuration: 300,
    // 平板/宽屏适配：rpx 计算封顶。≤480px 设备按真实宽度算（手机不变），
    // >480px 设备（平板横竖屏）一律按 480 基准渲染，页面配合 --app-shell-max 限宽壳居中。
    // 数值与 src/utils/tablet.ts SHELL_MAX_DEVICE_WIDTH、App.vue --app-shell-max 三处一致。
    rpxCalcMaxDeviceWidth: SHELL_MAX_DEVICE_WIDTH,
    rpxCalcBaseDeviceWidth: SHELL_MAX_DEVICE_WIDTH,
  },
  tabBar: {
    // 自定义 tabBar：用 wot-design-uni 的 wd-tabbar + wd-icon 字体图标，主题色 100% 可控
    // height: '0' 关键！让原生 tabbar 容器高度为 0，根除 APP 端原生容器的"白色占位"
    custom: true,
    height: '0',
    color: '#8a8a93',
    selectedColor: '#e8a838',
    backgroundColor: '#f5f5f5',
    borderStyle: 'black',
    list: [
      { pagePath: 'pages/index/index' },
      { pagePath: 'pages/favorites/index' },
      { pagePath: 'pages/live/index' },
      { pagePath: 'pages/my/index' },
    ],
  },
  easycom: {
    custom: {
      '^(?!z-paging-refresh|z-paging-load-more)z-paging(.*)': 'z-paging/components/z-paging$1/z-paging$1.vue',
    },
  },
})
