import { defineUniPages } from '@uni-helper/vite-plugin-uni-pages'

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
      { pagePath: 'pages/music/index' },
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
