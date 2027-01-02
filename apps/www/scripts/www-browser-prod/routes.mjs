export const BROWSER_PROD_DIST_DIR = '.next-plite-browser-prod';
export const BROWSER_PROD_MANIFEST_VERSION = 'v3';

export const WWW_BROWSER_PROD_BUILD_PATHS = [
  'app/(app)/page.tsx',
  'app/cn/page.tsx',
  'app/cn/account/page.tsx',
  'app/cn/blocks/page.tsx',
  'app/cn/docs/[[...slug]]/page.tsx',
  'app/cn/pricing/page.tsx',
  'app/(app)/bench/page.tsx',
  'app/(app)/blocks/page.tsx',
  'app/(app)/compare/page.tsx',
  'app/(app)/pricing/page.tsx',
  'app/(app)/privacy/page.tsx',
  'app/(app)/security/page.tsx',
  'app/(app)/terms/page.tsx',
  'app/(app)/account/page.tsx',
  'app/(app)/create/page.tsx',
  'app/(blocks)/blocks/[name]/page.tsx',
  'app/(blocks)/blocks/document-migration/page.tsx',
  'app/(blocks)/blocks/playground/page.tsx',
  'app/(app)/docs/[[...slug]]/page.tsx',
  'app/(app)/docs/examples/html-export/page.tsx',
  'app/(app)/docs/api/page.tsx',
  'app/(app)/docs/examples/page.tsx',
  'app/(app)/docs/plugins/page.tsx',
  'app/(app)/docs/releases/page.tsx',
  'app/(view)/create-preview/page.tsx',
  'app/(view)/view/[name]/page.tsx',
  'app/dev/node-selection-container/page.tsx',
  'app/dev/ink-qa/page.tsx',
  'app/dev/clipboard-upload-proof/page.tsx',
  'app/dev/quickstart-proof/page.tsx',
  'app/api/ai/command/route.ts',
  'app/api/ai/copilot/route.ts',
  'app/api/create/theme/route.ts',
  'app/api/files/route.ts',
  'app/api/ready/route.ts',
  'app/api/registry-source/[name]/route.ts',
  'app/api/docs-sidebar/route.ts',
  'app/api/search/route.ts',
  'app/api/pengpt/hand/route.ts',
  'app/r/[style]/[name]/route.ts',
];

const EXACT_COVERED_ROUTES = new Set([
  '/',
  '/cn',
  '/cn/account',
  '/cn/blocks',
  '/cn/docs',
  '/cn/pricing',
  '/account',
  '/bench',
  '/blocks',
  '/blocks/document-migration',
  '/blocks/playground',
  '/compare',
  '/create',
  '/create-preview',
  '/dev/clipboard-upload-proof',
  '/dev/ink-qa',
  '/dev/node-selection-container',
  '/dev/quickstart-proof',
  '/docs',
  '/docs/api',
  '/docs/examples',
  '/docs/examples/html-export',
  '/docs/plugins',
  '/docs/releases',
  '/pricing',
  '/privacy',
  '/security',
  '/terms',
]);

const EXCLUDED_BLOCK_ROUTES = new Set([
  '/blocks/discussion-proof',
  '/blocks/live-block-static',
]);

const SINGLE_SEGMENT_BLOCK_PATTERN = /^\/blocks\/[^/]+$/u;
const SINGLE_SEGMENT_VIEW_PATTERN = /^\/view\/[^/]+$/u;

const normalizeRoutePath = (route) => {
  if (typeof route !== 'string') return '';
  const withoutFragment = route.split('#', 1)[0];
  const withoutQuery = withoutFragment.split('?', 1)[0];
  if (withoutQuery.length > 1 && withoutQuery.endsWith('/')) {
    return withoutQuery.slice(0, -1);
  }
  return withoutQuery;
};

export const canServeRoutesFromBrowserProd = (routes) => {
  if (!Array.isArray(routes) || routes.length === 0) return false;

  for (const rawRoute of routes) {
    const route = normalizeRoutePath(rawRoute);
    if (!route) return false;
    if (EXACT_COVERED_ROUTES.has(route)) continue;
    if (
      SINGLE_SEGMENT_BLOCK_PATTERN.test(route) &&
      !EXCLUDED_BLOCK_ROUTES.has(route)
    ) {
      continue;
    }
    if (SINGLE_SEGMENT_VIEW_PATTERN.test(route)) continue;
    if (
      route.startsWith('/docs/') &&
      !route.startsWith('/docs/releases/') &&
      route !== '/docs/examples/server-side' &&
      !route.startsWith('/docs/examples/server-side/')
    ) {
      continue;
    }
    return false;
  }

  return true;
};

/**
 * @param {{ env?: Record<string, string | undefined>; routes?: string[]; shared?: boolean }} [options]
 */
export const resolveBrowserServerMode = ({
  env = process.env,
  routes = [],
  shared = false,
} = {}) => {
  if (env.PLATE_WWW_BROWSER_SERVER_MODE === 'dev') return 'dev';
  if (env.PLATE_WWW_BROWSER_SERVER_MODE === 'prod' || shared) return 'prod';
  return canServeRoutesFromBrowserProd(routes) ? 'prod' : 'dev';
};
