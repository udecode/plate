// Direct process.env read lets Next.js inline NEXT_PUBLIC_SITE_URL into
// serverless bundles for dynamic /cn/docs/* routes during prebuilt deploys.
const BUILD_SITE_URL = process.env.NEXT_PUBLIC_SITE_URL;

export function resolveSiteUrl(env?: NodeJS.ProcessEnv): string {
  const configured = (env ? env.NEXT_PUBLIC_SITE_URL : BUILD_SITE_URL)
    ?.trim()
    .replace(/\/+$/u, '');

  if (configured) return configured;

  const nodeEnv = env ? env.NODE_ENV : process.env.NODE_ENV;

  return nodeEnv === 'development'
    ? 'http://localhost:3000'
    : 'https://platejs.org';
}

const siteUrl = resolveSiteUrl();

export const siteConfig = {
  author: 'zbeyens',
  description: 'The rich-text editor framework for React.',
  links: {
    discord: 'https://discord.gg/mAZRuBzGM3',
    github: 'https://github.com/udecode/plate',
    spaceIframe: 'https://space.platejs.org/?embed=1',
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
  ogImage: `${siteUrl}/og.png`,
  url: siteUrl,
} as const;

export type SiteConfig = typeof siteConfig;

export const META_THEME_COLORS = {
  dark: '#09090b',
  light: '#ffffff',
};
