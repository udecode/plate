import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

export const DEFAULT_PREWARM_ROUTE = '/blocks/editor-basic';

const SPEC_ROUTE_PATTERN =
  /['"`](\/(?:(?:blocks|docs|cn\/docs|create-preview|create)(?:\/[a-zA-Z0-9_-]+)*|(?:view|dev)(?:\/[a-zA-Z0-9_-]+)+))(?=['"`?#]|\$\{)/gu;
const ROOT_APP_ROUTE_PATTERN = /['"`](\/)(?=\?app=)/gu;
const LOCAL_IMPORT_PATTERN =
  /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/gu;

const DEDICATED_BLOCK_ROUTES = new Set([
  '/blocks/playground',
  '/blocks/discussion-proof',
  '/blocks/document-migration',
  '/blocks/live-block-static',
]);

const STATIC_PARAMS_FAMILIES = new Set([
  '/blocks',
  '/docs',
  '/cn/docs',
  '/view',
  '/docs/releases',
]);

const WARMUP_FAMILIES = [
  {
    canonical: '/blocks/editor-basic',
    family: '/blocks',
    pattern: /['"`]\/blocks\/[a-zA-Z0-9/_-]+/u,
  },
  {
    canonical: '/docs/diff',
    family: '/docs',
    pattern: /['"`]\/docs(?:\/[a-zA-Z0-9/_-]+)?['"`?#]/u,
  },
  {
    canonical: '/cn/docs/components/block-menu',
    family: '/cn/docs',
    pattern: /['"`]\/cn\/docs(?:\/[a-zA-Z0-9/_-]+)?['"`?#]/u,
  },
  {
    canonical: '/view/editor-ai',
    family: '/view',
    pattern: /['"`]\/view\/[a-zA-Z0-9/_-]+/u,
  },
  {
    canonical: '/create',
    family: '/create',
    pattern: /['"`]\/create(?:\/[a-zA-Z0-9/_-]+)?['"`?#]/u,
  },
];

export const routeFamily = (route) => {
  // Dedicated routes compile independently from /docs/[[...slug]].
  if (
    route === '/docs/examples/html-export' ||
    route === '/cn/docs/examples/html-export'
  ) {
    return route;
  }
  if (route.startsWith('/docs/releases/')) return '/docs/releases';
  if (route.startsWith('/docs')) return '/docs';
  if (route.startsWith('/cn/docs')) return '/cn/docs';
  if (route.startsWith('/blocks')) return '/blocks';
  if (route.startsWith('/view')) return '/view';
  if (route.startsWith('/create')) return '/create';
  if (route.startsWith('/dev/')) return route;
  return route;
};

export const staticParamsFamily = (route) => {
  if (DEDICATED_BLOCK_ROUTES.has(route)) return null;
  const family = routeFamily(route);
  return STATIC_PARAMS_FAMILIES.has(family) ? family : null;
};

export const orderPrewarmRoutes = (routes) => {
  const firstByFamily = new Map();
  const followups = [];

  for (const route of routes) {
    const family = routeFamily(route);
    if (firstByFamily.has(family)) {
      followups.push(route);
    } else {
      firstByFamily.set(family, route);
    }
  }

  return [...firstByFamily.values(), ...followups];
};

export const pruneRedundantPrewarmRoutes = (routes) => {
  const ordered = orderPrewarmRoutes(routes);

  // Prefer the lightweight /docs index page as the /docs family leader only when
  // 2+ non-index MDX pages follow it so those MDX pages can compile in parallel.
  const docsRoutes = ordered.filter(
    (route) => staticParamsFamily(route) === '/docs'
  );
  const docsIndex = ordered.indexOf('/docs');
  if (docsRoutes.length >= 3 && docsIndex > 0) {
    const firstDocsIndex = ordered.findIndex(
      (route) => staticParamsFamily(route) === '/docs'
    );
    if (firstDocsIndex !== -1 && firstDocsIndex < docsIndex) {
      [ordered[firstDocsIndex], ordered[docsIndex]] = [
        ordered[docsIndex],
        ordered[firstDocsIndex],
      ];
    }
  }

  return ordered;
};

export const isBrowserTestTarget = (candidate) =>
  /\.(?:spec|test)\.[cm]?[jt]sx?$/u.test(candidate) ||
  /(?:^|\/)tests\/browser\/suites\/.+\.[cm]?[jt]sx?$/u.test(candidate);

export const resolveTargetFile = (appRoot, candidate) =>
  [
    path.resolve(appRoot, candidate),
    path.resolve(appRoot, 'tests/browser', candidate),
    path.resolve(process.cwd(), candidate),
  ].find((resolved) => existsSync(resolved) && statSync(resolved).isFile());

export const extractRoutesFromSlices = (slices, routes, families) => {
  for (const slice of slices) {
    for (const match of slice.matchAll(SPEC_ROUTE_PATTERN)) {
      routes.add(match[1]);
      families.add(routeFamily(match[1]));
    }
    for (const match of slice.matchAll(ROOT_APP_ROUTE_PATTERN)) {
      routes.add(match[1]);
      families.add(routeFamily(match[1]));
    }
    if (/getPlateCreatePreviewPath\s*\(/u.test(slice)) {
      routes.add('/create-preview');
      families.add(routeFamily('/create-preview'));
    }
  }
  for (const slice of slices) {
    for (const family of WARMUP_FAMILIES) {
      if (family.pattern.test(slice) && !families.has(family.family)) {
        routes.add(family.canonical);
        families.add(family.family);
      }
    }
  }
};

const resolveLocalImportFile = (fromFile, specifier) => {
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.js`,
    `${base}.mjs`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ];
  return candidates.find(
    (candidate) => existsSync(candidate) && statSync(candidate).isFile()
  );
};

export const collectSpecWithLocalHelperSources = (entryFile) => {
  const visited = new Set();
  const sources = [];
  const queue = [entryFile];

  while (queue.length > 0) {
    const file = queue.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    const source = readFileSync(file, 'utf-8');
    sources.push(source);
    for (const match of source.matchAll(LOCAL_IMPORT_PATTERN)) {
      const resolved = resolveLocalImportFile(file, match[1]);
      if (resolved) queue.push(realpathSync(resolved));
    }
  }

  return sources;
};
