export interface ProjectMeta {
  id: string;
  name: string;
  taglineKey: string;
  descriptionKey: string;
  repoUrl: string;
  badge: string;
  icon: string;
  accentColor: string;
}

export interface SiteConfig {
  siteTitle: string;
  siteDescriptionKey: string;
  defaultLang: 'en';
  languages: Record<string, { name: string; dir: 'ltr' | 'rtl'; flag: string }>;
  base: string;
  author: {
    name: string;
    github: string;
    profileUrl: string;
  };
  projects: Record<string, ProjectMeta>;
}

export const siteConfig: SiteConfig = {
  siteTitle: 'IPO Systems Platform',
  siteDescriptionKey: 'site.description',
  defaultLang: 'en',
  languages: {
    en: { name: 'English', dir: 'ltr', flag: '🇬🇧' },
    ru: { name: 'Русский', dir: 'ltr', flag: '🇷🇺' },
    uk: { name: 'Українська', dir: 'ltr', flag: '🇺🇦' },
    de: { name: 'Deutsch', dir: 'ltr', flag: '🇩🇪' },
    es: { name: 'Español', dir: 'ltr', flag: '🇪🇸' },
    fr: { name: 'Français', dir: 'ltr', flag: '🇫🇷' },
    zh: { name: '简体中文', dir: 'ltr', flag: '🇨🇳' },
    ja: { name: '日本語', dir: 'ltr', flag: '🇯🇵' },
    pt: { name: 'Português', dir: 'ltr', flag: '🇵🇹' },
    pl: { name: 'Polski', dir: 'ltr', flag: '🇵🇱' },
  },
  base: process.env.BASE_URL || '/',
  author: {
    name: 'IPOleksenko',
    github: 'IPOleksenko',
    profileUrl: 'https://github.com/IPOleksenko'
  },
  projects: {
    ipo_os: {
      id: 'ipo_os',
      name: 'IPO_OS',
      taglineKey: 'projects.ipo_os.tagline',
      descriptionKey: 'projects.ipo_os.description',
      repoUrl: 'https://github.com/IPOleksenko/IPO_OS',
      badge: 'Operating System',
      icon: 'cpu',
      accentColor: '#3b82f6'
    },
    ipo_boot_firmware: {
      id: 'ipo_boot_firmware',
      name: 'IPO_Boot_Firmware',
      taglineKey: 'projects.ipo_boot_firmware.tagline',
      descriptionKey: 'projects.ipo_boot_firmware.description',
      repoUrl: 'https://github.com/IPOleksenko/IPO_Boot_Firmware',
      badge: 'Hardware Reset ROM',
      icon: 'zap',
      accentColor: '#10b981'
    },
    ipo_bios: {
      id: 'ipo_bios',
      name: 'IPO_BIOS',
      taglineKey: 'projects.ipo_bios.tagline',
      descriptionKey: 'projects.ipo_bios.description',
      repoUrl: 'https://github.com/IPOleksenko/IPO_BIOS',
      badge: 'BIOS Service Layer',
      icon: 'hard-drive',
      accentColor: '#8b5cf6'
    },
    ipo_os_software: {
      id: 'ipo_os_software',
      name: 'IPO_OS_Software',
      taglineKey: 'projects.ipo_os_software.tagline',
      descriptionKey: 'projects.ipo_os_software.description',
      repoUrl: 'https://github.com/IPOleksenko/IPO_OS_Software',
      badge: 'Userland Ecosystem',
      icon: 'package',
      accentColor: '#f59e0b'
    }
  }
};
