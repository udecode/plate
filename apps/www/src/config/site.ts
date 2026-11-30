export const siteConfig = {
  author: 'zbeyens',
  description: 'The rich-text editor framework for React.',
  links: {
    discord: 'https://discord.gg/mAZRuBzGM3',
    github: 'https://github.com/udecode/plate',
    platePro: 'https://pro.platejs.org',
    plateProIframe: 'https://pro.platejs.org/iframe',
    // Quick fix: playground crashes on iOS
    potionIframe: 'https://potion.platejs.org/ai?iframe=true',
    potionTemplate: 'https://pro.platejs.org/docs/templates/potion',
    profile: 'https://github.com/zbeyens',
    twitter: 'https://twitter.com/zbeyens',
    plateProExample: (id: string) =>
      `https://pro.platejs.org/docs/examples/${id}`,
  },
  name: 'Plate',
  navItems: [
    {
      href: '/docs',
      label: 'Docs',
      labelCn: '文档',
    },
    {
      href: '/docs/plugins',
      label: 'Plugins',
      labelCn: '插件',
    },
    {
      href: '/docs/components',
      label: 'Components',
      labelCn: '组件',
    },
    {
      href: '/docs/api',
      label: 'API',
      labelCn: 'API',
    },
    {
      href: '/create',
      label: 'Create',
      labelCn: '创建',
    },
    {
      href: '/pricing',
      label: 'Pricing',
      labelCn: '定价',
    },
  ],
  ogImage: 'https://platejs.org/og.png',
  url:
    process.env.NODE_ENV === 'development'
      ? 'http://localhost:3000'
      : 'https://platejs.org',
} as const;

export type SiteConfig = typeof siteConfig;

export const META_THEME_COLORS = {
  dark: '#09090b',
  light: '#ffffff',
};
