import type { I18nContent } from './types';

const en: I18nContent = {
  meta: {
    title: 'ZPlayer: Cross-platform media workbench',
    description: 'ZPlayer brings user-configured video, music, novel, comic, and live sources into one workbench shared by mobile and desktop clients.',
  },
  nav: {
    features: 'Features',
    platforms: 'Downloads',
    preview: 'Preview',
    source: 'Source',
    switch: '中文',
  },
  hero: {
    eyebrow: 'User-configured sources · No hosted media',
    title: 'Cross-platform media workbench',
    lead: 'Keep Video, music, novels, comics, and live channels in one workbench. You bring the sources; ZPlayer keeps playback and reading close at hand.',
    primaryCta: 'Download latest',
    secondaryCta: 'View source',
    note: 'Installers are published in the zplayer-release repository',
    highlights: [
      { label: 'Media types', value: '5' },
      { label: 'Clients', value: 'Mobile + Desktop' },
      { label: 'Sources', value: 'User managed' },
    ],
    imageAlt: 'Illustration of ZPlayer desktop and mobile interfaces',
  },
  features: {
    eyebrow: 'Core modules',
    title: 'One workbench for five media types',
    lead: 'Each module follows the real workflow: import sources, search, play or read, and keep your place.',
    items: [
      {
        icon: 'video',
        title: 'Video',
        desc: 'Multi-source CMS and Bilibili sources, cross-source search, HLS / FLV / MP4 playback, history, and favorites.',
        capabilities: ['Cross-source search', 'Ad filtering', 'Downloads and cache'],
      },
      {
        icon: 'music',
        title: 'Music',
        desc: 'Browse charts, playlists, artists, and albums with local play history and lyrics.',
        capabilities: ['Charts', 'Playlists', 'Lyrics'],
      },
      {
        icon: 'book',
        title: 'Novels',
        desc: 'Import rule-based book sources, maintain a bookshelf and history, and export TXT / EPUB / HTML.',
        capabilities: ['Rule sources', 'Reading progress', 'Export'],
      },
      {
        icon: 'comic',
        title: 'Comics',
        desc: 'Browse categories and rankings, build a bookshelf, and read with scroll or paged desktop modes.',
        capabilities: ['Chapter progress', 'Offline cache', 'Reading modes'],
      },
      {
        icon: 'live',
        title: 'Live',
        desc: 'Load IPTV M3U subscriptions, group channels, and navigate XMLTV guides with EPG positioning.',
        capabilities: ['M3U', 'EPG', 'Channel groups'],
      },
    ],
  },
  morph: {
    eyebrow: 'Four platforms',
    title: 'One codebase, four shapes',
    lead: 'The particles start from the app icon and flow between the four shapes. Mobile, Windows, macOS and Android TV share the business layer and one adapter set; differences stay in transport, file system and UI capabilities.',
    hint: 'Click a label to switch shape · Move the pointer to push the particles',
    chips: [
      { key: 'portrait', label: 'App icon' },
      { key: 'brand', label: 'Brand mark' },
      { key: 'mobile', label: 'Mobile' },
      { key: 'windows', label: 'Windows' },
      { key: 'mac', label: 'macOS' },
      { key: 'tv', label: 'Android TV' },
    ],
  },
  platforms: {
    eyebrow: 'Downloads',
    title: 'Choose your client',
    lead: 'Mobile and desktop share the business layer while retaining platform-native transport and file behavior.',
    items: [
      {
        kind: 'mobile',
        name: 'Mobile',
        os: 'Android APK',
        status: 'beta',
        statusLabel: 'Beta',
        download: 'Download APK',
        downloadUrl: 'https://github.com/zardlove1991/zplayer-release/releases/latest',
        artifacts: ['CMS video sources', 'App cache', 'Network policies'],
      },
      {
        kind: 'desktop-windows',
        name: 'Windows',
        os: 'Windows 10/11',
        status: 'alpha',
        statusLabel: 'Alpha',
        download: 'Download EXE',
        downloadUrl: 'https://github.com/zardlove1991/zplayer-release/releases/download/v1.1.5/ZPlayer-Setup-1.1.5.exe',
        artifacts: ['Watch room', 'WebDAV sync', 'Media shortcuts'],
      },
      {
        kind: 'desktop-mac',
        name: 'macOS',
        os: 'macOS 12+',
        status: 'alpha',
        statusLabel: 'Alpha',
        download: 'Download DMG',
        downloadUrl: 'https://github.com/zardlove1991/zplayer-release/releases/download/v1.1.5/ZPlayer-1.1.5.dmg',
        artifacts: ['Watch room', 'WebDAV sync', 'Media shortcuts'],
      },
    ],
  },
  screenshots: {
    eyebrow: 'Interface Preview',
    title: 'Real desktop interface',
    lead: 'All screenshots are from the actual ZPlayer desktop client, showcasing the complete workflow across five media modules.',
    modules: {
      video: {
        title: 'Video Module',
        items: [
          { file: 'video-home.jpg', caption: 'Video home: category nav + thumbnail grid', alt: 'Video home interface' },
          { file: 'video-detail.jpg', caption: 'Video detail: episode list + info + favorites', alt: 'Video detail interface' },
          { file: 'video-player.jpg', caption: 'Player: danmaku + controls + playback speed', alt: 'Video player interface' },
        ],
      },
      live: {
        title: 'Live Module',
        items: [
          { file: 'live-home.jpg', caption: 'Live home: channel grid + groups', alt: 'Live home interface' },
          { file: 'live-player.jpg', caption: 'Live player: EPG guide + time-shift', alt: 'Live player interface' },
        ],
      },
      music: {
        title: 'Music Module',
        items: [
          { file: 'music-home.jpg', caption: 'Music home: Featured / Artists / Playlists', alt: 'Music home interface' },
          { file: 'music-player.jpg', caption: 'Music player: scrolling lyrics + controls', alt: 'Music player interface' },
        ],
      },
      novel: {
        title: 'Novel Module',
        items: [
          { file: 'novel-bookshelf.jpg', caption: 'Novel bookshelf: cover grid + progress', alt: 'Novel bookshelf interface' },
          { file: 'novel-reader.jpg', caption: 'Reader: table of contents + bookmarks + settings', alt: 'Novel reader interface' },
        ],
      },
      comic: {
        title: 'Comic Module',
        items: [
          { file: 'comic-bookshelf.jpg', caption: 'Comic bookshelf: grid layout + updates', alt: 'Comic bookshelf interface' },
          { file: 'comic-reader.jpg', caption: 'Comic reader: strip scroll / page flip', alt: 'Comic reader interface' },
        ],
      },
    },
  },
  footer: {
    tagline: 'Personal cross-platform media workbench',
    project: 'Main repository',
    releases: 'Release repository',
    license: 'Apache-2.0 License',
    copyright: '© 2026 ZPlayer',
    disclaimer: 'ZPlayer does not host, store, or distribute media content; playback and reading depend on third-party sources imported by the user.',
  },
};

export default en;
