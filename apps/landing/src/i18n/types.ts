export type Locale = 'zh' | 'en';
export type FeatureIcon = 'video' | 'music' | 'book' | 'comic' | 'live';
export type PlatformKind = 'mobile' | 'desktop-windows' | 'desktop-mac';

export interface NavContent {
  features: string;
  architecture: string;
  platforms: string;
  preview: string;
  source: string;
  download: string;
  switch: string;
}

export interface HeroStat {
  label: string;
  value: string;
}

export interface HeroContent {
  eyebrow: string;
  title: string;
  titleAccent: string;
  lead: string;
  primaryCta: string;
  secondaryCta: string;
  note: string;
  stats: HeroStat[];
  desktopAlt: string;
  mobileAlt: string;
  windowTitle: string;
}

export interface FeatureItem {
  icon: FeatureIcon;
  title: string;
  desc: string;
  capabilities: string[];
}

export interface FeaturesContent {
  eyebrow: string;
  title: string;
  lead: string;
  items: FeatureItem[];
}

export interface PlatformInfo {
  kind: PlatformKind;
  name: string;
  os: string;
  status: string;
  statusLabel: string;
  download: string;
  downloadUrl?: string;
  artifacts: string[];
}

export interface PlatformsContent {
  eyebrow: string;
  title: string;
  lead: string;
  items: PlatformInfo[];
  note: string;
}

export interface ArchRow {
  key: string;
  value: string;
}

export interface ArchContent {
  eyebrow: string;
  title: string;
  lead: string;
  clientsLabel: string;
  clients: string[];
  sharedLabel: string;
  shared: ArchRow[];
  sourcesLabel: string;
  sources: string[];
  caption: string;
}

/** 粒子区块可切换的形态，与脚本侧的 MorphShape.key 一一对应 */
export type MorphShapeKey =
  | 'portrait'
  | 'brand'
  | 'mobile'
  | 'windows'
  | 'mac'
  | 'tv';

export interface MorphChip {
  key: MorphShapeKey;
  label: string;
}

export interface MorphContent {
  eyebrow: string;
  title: string;
  lead: string;
  hint: string;
  /**
   * 形态切换按钮。用 key 而不是下标来对应形态：
   * 人像是位图素材、异步加载，加载失败时该形态不存在，用 key 才不会错位。
   */
  chips: MorphChip[];
}

export interface ScreenshotShot {
  file: string;
  key: string;
  caption: string;
  alt: string;
}

export interface ScreenshotsContent {
  eyebrow: string;
  title: string;
  lead: string;
  /** 首图（大）+ 右侧两张小图 */
  featured: ScreenshotShot;
  side: ScreenshotShot[];
}

export interface CtaContent {
  eyebrow: string;
  title: string;
  primaryCta: string;
  secondaryCta: string;
}

export interface FooterContent {
  tagline: string;
  project: string;
  releases: string;
  license: string;
  copyright: string;
  disclaimer: string;
}

export interface I18nContent {
  meta: {
    title: string;
    description: string;
  };
  nav: NavContent;
  hero: HeroContent;
  features: FeaturesContent;
  morph?: MorphContent;
  arch: ArchContent;
  platforms: PlatformsContent;
  screenshots: ScreenshotsContent;
  cta: CtaContent;
  footer: FooterContent;
}
