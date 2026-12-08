export const siteConfig = {
  author: 'zbeyens',
  description: 'The rich-text editor framework for React.',
  links: {
    discord: 'https://discord.gg/mAZRuBzGM3',
    github: 'https://github.com/udecode/plate',
    // Quick fix: playground crashes on iOS
    spaceIframe: 'https://space.platejs.org/templates/product-spec?embed=1',
    spaceTemplate: '/pricing',
    profile: 'https://github.com/zbeyens',
    twitter: 'https://twitter.com/zbeyens',
  },
  name: 'Plate',
  navItems: [
    {
      href: '/docs',
      label: 'Docs',
      labelCn: '文档',
    },
    {
      href: '/blocks',
      label: 'Blocks',
      labelCn: '区块',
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
