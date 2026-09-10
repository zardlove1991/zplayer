import type { I18nContent } from './types';

const zh: I18nContent = {
  meta: {
    title: 'ZPlayer：跨端媒体工作台',
    description: 'ZPlayer 聚合用户自行配置的视频、音乐、小说、漫画与直播源，用同一套业务层驱动移动端和桌面端。',
  },
  nav: {
    features: '功能',
    platforms: '下载',
    preview: '界面',
    source: '源代码',
    switch: 'English',
  },
  hero: {
    eyebrow: '用户自配置 · 不托管内容',
    title: '跨端媒体工作台',
    lead: '把视频、音乐、小说、漫画与直播放进同一个工作台。源由你导入，进度、收藏与设置跟随你的使用习惯。',
    primaryCta: '下载最新版',
    secondaryCta: '查看源代码',
    note: '安装包发布在 zplayer-release 仓库',
    highlights: [
      { label: '媒体类型', value: '5 类' },
      { label: '客户端', value: '移动 + 桌面' },
      { label: '源配置', value: '用户自主' },
    ],
    imageAlt: 'ZPlayer 桌面端与移动端界面示意图',
  },
  features: {
    eyebrow: 'Core modules',
    title: '一个入口，五类媒体',
    lead: '每个模块都围绕真实使用链路设计：导入源、搜索、播放或阅读、保留进度。',
    items: [
      {
        icon: 'video',
        title: '视频',
        desc: 'CMS 多源与 Bilibili 源、跨源搜索、HLS / FLV / MP4 播放、历史进度与收藏。',
        capabilities: ['跨源搜索', '广告切片过滤', '下载与缓存'],
      },
      {
        icon: 'music',
        title: '音乐',
        desc: '榜单、歌单、歌手与专辑浏览，支持本地播放记录与歌词展示。',
        capabilities: ['榜单', '歌单', '歌词'],
      },
      {
        icon: 'book',
        title: '小说',
        desc: '规则书源导入、书架、阅读历史与书签，支持 TXT / EPUB / HTML 导出。',
        capabilities: ['规则书源', '断点阅读', '导出'],
      },
      {
        icon: 'comic',
        title: '漫画',
        desc: '分类、排行、搜索、书架与章节阅读器，桌面端支持滚动与翻页两种模式。',
        capabilities: ['章节进度', '离线缓存', '阅读模式'],
      },
      {
        icon: 'live',
        title: '直播',
        desc: 'IPTV M3U 订阅、频道分组、XMLTV 节目单与 EPG 当前节目定位。',
        capabilities: ['M3U', 'EPG', '频道分组'],
      },
    ],
  },
  morph: {
    eyebrow: 'Four platforms',
    title: '一份代码，四端同形',
    lead: '粒子从应用图标开始，在四端形态之间流动。移动端、Windows、macOS 与 Android TV 共享同一套业务层与适配器，端差异只留在传输、文件系统与界面能力上。',
    hint: '点击标签切换形态 · 鼠标掠过可拨动粒子',
    chips: [
      { key: 'portrait', label: '应用图标' },
      { key: 'brand', label: '品牌标识' },
      { key: 'mobile', label: '移动端' },
      { key: 'windows', label: 'Windows' },
      { key: 'mac', label: 'macOS' },
      { key: 'tv', label: 'Android TV' },
    ],
  },
  platforms: {
    eyebrow: 'Downloads',
    title: '选择你的客户端',
    lead: '移动端与桌面端共享业务层，端差异集中在传输、文件系统与界面能力。',
    items: [
      {
        kind: 'mobile',
        name: '移动端',
        os: 'Android APK',
        status: 'beta',
        statusLabel: 'Beta',
        download: '下载 APK',
        downloadUrl: 'https://github.com/zardlove1991/zplayer-release/releases/latest',
        artifacts: ['CMS 视频源', 'App 端缓存', '移动网络策略'],
      },
      {
        kind: 'desktop-windows',
        name: 'Windows',
        os: 'Windows 10/11',
        status: 'alpha',
        statusLabel: 'Alpha',
        download: '下载 EXE',
        downloadUrl: 'https://github.com/zardlove1991/zplayer-release/releases/download/v1.1.5/ZPlayer-Setup-1.1.5.exe',
        artifacts: ['观影室', 'WebDAV 同步', '全局媒体快捷键'],
      },
      {
        kind: 'desktop-mac',
        name: 'macOS',
        os: 'macOS 12+',
        status: 'alpha',
        statusLabel: 'Alpha',
        download: '下载 DMG',
        downloadUrl: 'https://github.com/zardlove1991/zplayer-release/releases/download/v1.1.5/ZPlayer-1.1.5.dmg',
        artifacts: ['观影室', 'WebDAV 同步', '全局媒体快捷键'],
      },
    ],
  },
  screenshots: {
    eyebrow: '界面预览',
    title: '真实桌面端界面',
    lead: '以下截图全部来自 ZPlayer 桌面端真实界面，展示五大媒体模块的完整使用流程。',
    modules: {
      video: {
        title: '视频模块',
        items: [
          { file: 'video-home.jpg', caption: '视频首页：分类导航 + 缩略图网格', alt: '视频首页界面' },
          { file: 'video-detail.jpg', caption: '视频详情：选集列表 + 简介 + 收藏', alt: '视频详情界面' },
          { file: 'video-player.jpg', caption: '播放器：弹幕 + 控制栏 + 倍速', alt: '视频播放界面' },
        ],
      },
      live: {
        title: '直播模块',
        items: [
          { file: 'live-home.jpg', caption: '直播首页：频道网格 + 分组', alt: '直播首页界面' },
          { file: 'live-player.jpg', caption: '直播播放：EPG 节目单 + 时移回看', alt: '直播播放界面' },
        ],
      },
      music: {
        title: '音乐模块',
        items: [
          { file: 'music-home.jpg', caption: '音乐首页：推荐 / 歌手 / 歌单三大 Tab', alt: '音乐首页界面' },
          { file: 'music-player.jpg', caption: '音乐播放：歌词滚动 + 播放控件', alt: '音乐播放界面' },
        ],
      },
      novel: {
        title: '小说模块',
        items: [
          { file: 'novel-bookshelf.jpg', caption: '小说书架：封面网格 + 阅读进度', alt: '小说书架界面' },
          { file: 'novel-reader.jpg', caption: '阅读器：目录 + 书签 + 字号设置', alt: '小说阅读器界面' },
        ],
      },
      comic: {
        title: '漫画模块',
        items: [
          { file: 'comic-bookshelf.jpg', caption: '漫画书架：网格布局 + 更新标记', alt: '漫画书架界面' },
          { file: 'comic-reader.jpg', caption: '漫画阅读：条漫滚动 / 页漫翻页', alt: '漫画阅读器界面' },
        ],
      },
    },
  },
  footer: {
    tagline: '个人向跨端媒体工作台',
    project: '主仓库',
    releases: '发布仓库',
    license: 'Apache-2.0 License',
    copyright: '© 2026 ZPlayer',
    disclaimer: 'ZPlayer 不托管、不存储、不分发任何媒体内容；播放与阅读能力取决于用户导入的第三方源。',
  },
};

export default zh;
