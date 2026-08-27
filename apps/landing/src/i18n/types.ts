export type Locale = 'zh' | 'en';
export type FeatureIcon = 'video' | 'music' | 'book' | 'comic' | 'live';
export type PlatformKind = 'mobile' | 'desktop-windows' | 'desktop-mac';

export interface NavContent {
  features: string;
  platforms: string;
  preview: string;
  source: string;
  switch: string;
}

export interface HeroHighlight {
  label: string;
  value: string;
}

export interface HeroContent {
  eyebrow: string;
  title: string;
  lead: string;
  primaryCta: string;
  secondaryCta: string;
  note: string;
  highlights: HeroHighlight[];
  imageAlt: string;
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
}

export interface ScreenshotItem {
  file: string;
  caption: string;
  alt: string;
}

export interface ScreenshotModule {
  title: string;
  items: ScreenshotItem[];
}

export interface ScreenshotsContent {
  eyebrow: string;
  title: string;
  lead: string;
  modules: {
    video: ScreenshotModule;
    live: ScreenshotModule;
    music: ScreenshotModule;
    novel: ScreenshotModule;
    comic: ScreenshotModule;
  };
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
  platforms: PlatformsContent;
  screenshots: ScreenshotsContent;
  footer: FooterContent;
}
