import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createMDX } from 'fumadocs-mdx/next';
import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';

import { isMainCheckout } from '../../config/main-checkout.mjs';
import { getWorkspaceSourceEntries } from '../../config/workspace-source-entries.mjs';
import { pageLoadReport } from './scripts/page-load.ts';
import { PREVIEW_ICON_PACKAGES } from './src/lib/registry-icon-placeholder.ts';

const APP_ROOT = import.meta.dirname;
const REPO_ROOT = path.resolve(APP_ROOT, '../..');

const PLITE_EXACT_DOCS_REDIRECTS: ReadonlyArray<readonly [string, string]> = [
  ['/docs/plite/concepts/02-nodes', '/docs/document-model'],
  ['/docs/plite/concepts/03-locations', '/docs/locations'],
  ['/docs/plite/concepts/04-transforms', '/docs/api/editor-transforms'],
  ['/docs/plite/concepts/05-document-changes', '/docs/api/document-change'],
  ['/docs/plite/concepts/06-commands', '/docs/editor-methods'],
  ['/docs/plite/concepts/07-editor', '/docs/editor'],
  ['/docs/plite/concepts/08-plugins', '/docs/plugin'],
  ['/docs/plite/concepts/09-rendering', '/docs/plugin-components'],
  ['/docs/plite/libraries/plite-authored', '/docs/authored-changes'],
  ['/docs/plite/libraries/plite-compiler', '/docs/api/compiler'],
  ['/docs/plite/libraries/plite-diff', '/docs/diff'],
  ['/docs/plite/libraries/plite-dom', '/docs/api/dom'],
  ['/docs/plite/libraries/plite-history', '/docs/history'],
  ['/docs/plite/libraries/plite-pagination', '/docs/pagination'],
  ['/docs/plite/libraries/plite-sync', '/docs/sync'],
  ['/docs/plite/libraries/plite-testing', '/docs/unit-testing'],
  ['/docs/plite/libraries/plite', '/docs/api/core'],
  ['/docs/plite/migration', '/docs/migration-v54'],
  ['/docs/plite/to-plate', '/docs/migration-v54'],
  ['/docs/plite/walkthrough', '/docs/installation'],
  ['/docs/plite/why-this-fork', '/compare'],
];

const buildPliteDocsRedirects = () => {
  const docsRedirects = JSON.parse(
    fs.readFileSync(path.join(APP_ROOT, 'docs-redirects.json'), 'utf-8')
  ) as Record<string, string>;

  const seen = new Set<string>();
  const specific: Array<{
    destination: string;
    permanent: true;
    source: string;
  }> = [];

  const addSpecific = (source: string, destination: string) => {
    if (seen.has(source)) return;
    seen.add(source);
    const mdDestination = `${destination.split('#')[0]}.md`;
    const prefix = destination.startsWith('/docs') ? '/cn' : '';
    specific.push(
      { destination, permanent: true, source },
      { destination: mdDestination, permanent: true, source: `${source}.md` },
      {
        destination: `${prefix}${destination}`,
        permanent: true,
        source: `/cn${source}`,
      },
      {
        destination: `${prefix}${mdDestination}`,
        permanent: true,
        source: `/cn${source}.md`,
      }
    );
  };

  for (const [source, destination] of Object.entries(docsRedirects)) {
    if (source.startsWith('/docs/plite/')) {
      addSpecific(source, destination);
    }
  }
  for (const [source, destination] of PLITE_EXACT_DOCS_REDIRECTS) {
    addSpecific(source, destination);
  }

  return [
    // Catch-alls below already cover /docs/plite/* in Next's generated Route
    // union; emitting 300+ individual retired paths during typegen exceeds
    // tsgo's TS2590 union complexity limit on Route expressions.
    ...(process.argv.includes('typegen') ? [] : specific),
    {
      destination: '/docs/api/core/plate-components',
      permanent: true as const,
      source: '/docs/plite/libraries/plite-react/:path*',
    },
    {
      destination: '/cn/docs/api/core/plate-components',
      permanent: true as const,
      source: '/cn/docs/plite/libraries/plite-react/:path*',
    },
    {
      destination: '/docs',
      permanent: true as const,
      source: '/docs/plite',
    },
    {
      destination: '/docs',
      permanent: true as const,
      source: '/docs/plite/:path*',
    },
    {
      destination: '/cn/docs',
      permanent: true as const,
      source: '/cn/docs/plite',
    },
    {
      destination: '/cn/docs',
      permanent: true as const,
      source: '/cn/docs/plite/:path*',
    },
  ];
};

const toAppImportPath = (targetPath: string) => {
  const relativePath = path
    .relative(APP_ROOT, targetPath)
    .replaceAll('\\', '/');

  return relativePath.startsWith('../') ? relativePath : `./${relativePath}`;
};

const isPliteMode = process.env.PLATE_WWW_PLITE === '1';
const basicBuild = process.env.PLATE_BUILD_BASIC !== '0';

const buildWorkspaceAliases = (rootDirName: 'dist' | 'src') =>
  Object.fromEntries(
    getWorkspaceSourceEntries(REPO_ROOT).flatMap(
      ({ distEntry, sourceEntry, specifier }) => {
        const target = rootDirName === 'src' ? sourceEntry : distEntry;

        return fs.existsSync(target)
          ? [[specifier, toAppImportPath(target)]]
          : [];
      }
    )
  );

const buildWorkspaceDevAliases = () => {
  const sourceAliases = buildWorkspaceAliases('src');
  const distAliases = buildWorkspaceAliases('dist');
  const docsSourceAlias: Record<string, string> = {};

  if (process.env.PLATE_WWW_DYNAMIC_DOCS === '1') {
    docsSourceAlias['collections/server'] = toAppImportPath(
      path.join(APP_ROOT, '.source-dev/dynamic.ts')
    );
  }

  if (process.env.PLATE_WWW_DEV_SOURCE === '1') {
    return {
      ...sourceAliases,
      ...docsSourceAlias,
    };
  }

  return {
    ...distAliases,
    ...sourceAliases,
    ...docsSourceAlias,
  };
};

// Each docs mode generates into its own directory, so a production build never
// leaves the async form in the `.source` that tests and typecheck read.
const docsSourceDir =
  process.env.PLATE_WWW_DYNAMIC_DOCS === '1'
    ? '.source-dev'
    : process.env.PLATE_WWW_ASYNC_DOCS === '1'
      ? '.source-async'
      : '.source';

const DEFAULT_MDX_PAGE_EXTENSIONS = ['mdx', 'md', 'jsx', 'js', 'tsx', 'ts'];

// next typegen calls process.exit(0) before createMDX's background init()
// finishes, which can truncate .source/server.ts mid-write under load.
const skipMdxInit =
  process.env.PLATE_WWW_SKIP_MDX_INIT === '1' ||
  process.argv.includes('typegen');

const withMDX = skipMdxInit
  ? (config: NextConfig): NextConfig => ({
      ...config,
      pageExtensions: config.pageExtensions ?? DEFAULT_MDX_PAGE_EXTENSIONS,
    })
  : createMDX({ outDir: docsSourceDir });

const REGISTRY_SOURCE_INCLUDES = [
  './src/__registry__/registry-metadata.json',
  './src/previews/**/*',
  './src/registry/app/**/*',
  './src/registry/bases/**/*',
  './src/registry/blocks/**/*',
  './src/registry/components/**/*',
  './src/registry/examples/**/*',
  './src/registry/hooks/**/*',
  './src/registry/lib/**/*',
  './src/registry/styles/**/*',
];

const nextConfig = (_phase: string) => {
  const isDev = _phase === PHASE_DEVELOPMENT_SERVER;
  const isLocalBrowserProd =
    !process.env.VERCEL &&
    !process.env.VERCEL_ENV &&
    process.env.PLATE_WWW_BROWSER_PROD === '1';
  const baseDistDir = isPliteMode ? '.next-plite' : '.next';
  // next dev sets PORT before it loads this file, and Next lets only one
  // server hold a distDir, so each port gets its own folder.
  const devDistDir =
    isDev && process.env.PORT
      ? `${baseDistDir}-${process.env.PORT}`
      : baseDistDir;
  const config: NextConfig = {
    cacheComponents: true,
    distDir: process.env.PLATE_WWW_DIST_DIR ?? devDistDir,
    enablePrerenderSourceMaps: false,
    allowedDevOrigins: ['127.0.0.1', 'udecodes-mac-studio.tail49dee1.ts.net'],
    env: {
      NEXT_PUBLIC_PLATE_BROWSER_HANDLE:
        process.env.NEXT_PUBLIC_PLATE_BROWSER_HANDLE ?? '',
      ...(process.env.NEXT_PUBLIC_SITE_URL
        ? { NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL }
        : {}),
      PLATE_WWW_DRIVE: isDev && process.env.PLATE_WWW_DRIVE_DIR ? '1' : '',
    },
    typescript: {
      ignoreBuildErrors: true,
    },

    experimental: {
      externalDir: isDev,
      // Turbopack's dev disk cache pays back for interactive dev in the main
      // checkout, but triggers Next.js 16.4.6 HMR hash mismatch reload loops
      // across checkout switches in automated browser servers and Local CI.
      turbopackFileSystemCacheForDev:
        process.env.PLATE_WWW_TURBOPACK_FS_CACHE === '1' ||
        (process.env.PLATE_WWW_TURBOPACK_FS_CACHE !== '0' &&
          isMainCheckout(REPO_ROOT)),
      turbopackSharedRuntime: false,
      useLightningcss: true,
      lightningCssFeatures: {
        exclude: ['dir-selector'],
      },
      instantInsights: {
        validationLevel: 'manual-warning',
      },
      ...(process.env.PLATE_WWW_WEBPACK
        ? {}
        : { turbopackRustReactCompiler: true }),
      ...(!isDev
        ? {
            cpus: Math.min(10, Math.max(4, os.availableParallelism() - 1)),
            turbopackSourceMaps: false,
          }
        : {}),
      ...(!isDev && (isLocalBrowserProd || !basicBuild)
        ? { turbopackFileSystemCacheForBuild: true }
        : {}),
      ...(!isDev && isLocalBrowserProd
        ? {
            turbopackMinify: false,
          }
        : {}),
      webpackBuildWorker: true,
      webpackMemoryOptimizations: basicBuild,
      optimizePackageImports: Object.values(PREVIEW_ICON_PACKAGES),
    },
    logging: {
      browserToTerminal: true,
    },
    productionBrowserSourceMaps: false,
    images: {
      unoptimized: true,
    },
    outputFileTracingExcludes: {
      '/*': [
        './src/registry/**/*.spec.*',
        './src/registry/**/*.test.*',
        './src/registry/changelog/entries/**/*',
        './tests/**/*',
        './scripts/**/*',
        './*.tsbuildinfo',
      ],
      '/.well-known/skills/**/*': ['./src/**/*', './public/**/*'],
      '/api/dev/**/*': ['./src/**/*', './public/**/*'],
      '/dev/**/*': ['./src/**/*', './public/**/*'],
    },
    outputFileTracingIncludes: {
      '/api/registry-source/\\[name\\]': REGISTRY_SOURCE_INCLUDES,
      '/api/search': [
        './src/generated/docs-search-index-en.json',
        './src/generated/docs-search-index-cn.json',
        './src/generated/docs-search-api-anchors.json',
      ],
      '/blocks/\\[name\\]': REGISTRY_SOURCE_INCLUDES,
      // Keys are globs matched against the route, so route brackets are escaped.
      // This matches both /docs/[[...slug]] and /cn/docs/[[...slug]].
      '/docs/\\[\\[...slug\\]\\]': [
        '../../content/docs/**/*',
        ...REGISTRY_SOURCE_INCLUDES,
        './src/registry/changelog/*.json',
      ],
      '/docs/releases/\\[major\\]': ['./src/registry/changelog/*.json'],
      '/llm/\\[\\[...slug\\]\\]': ['../../content/docs/**/*'],
      '/llms/\\[section\\]': ['../../content/docs/**/*'],
      '/r/\\[style\\]/\\[name\\]': [
        './public/r/*.json',
        './src/__registry__/generation.json',
        './src/__registry__/registry-metadata.json',
        './src/__registry__/overlays/**/*.json',
      ],
      '/rd/\\[style\\]/\\[name\\]': [
        './public/r/*.json',
        './src/__registry__/generation.json',
        './src/__registry__/registry-metadata.json',
        './src/__registry__/overlays/**/*.json',
      ],
      '/registry/changelog/\\[event\\]': ['./src/registry/changelog/*.json'],
      '/view/\\[name\\]': REGISTRY_SOURCE_INCLUDES,
      '/cn/docs/examples/html-export': [
        './public/tailwind.css',
        './src/__registry__/registry-metadata.json',
      ],
      '/docs/examples/html-export': [
        './public/tailwind.css',
        './src/__registry__/registry-metadata.json',
      ],
      '/.well-known/skills/index.json': ['../../skills/plate/**/*'],
      '/.well-known/skills/\\[...path\\]': ['../../skills/plate/**/*'],
    },
    partialPrefetching: true,
    reactCompiler: true,
    // Configure domains to allow for optimized image loading.
    // https://nextjs.org/docs/api-reference/next.config.js/react-strict-mod
    reactStrictMode: true,

    staticPageGenerationTimeout: 1200,

    ...(process.env.PLATE_WWW_WEBPACK === '1' &&
    docsSourceDir === '.source-async'
      ? {
          // tsconfig paths resolve collections/server before resolve.alias
          // applies, so the request is rewritten before resolution starts.
          webpack: (webpackConfig, { dev, isServer, webpack }) => {
            if (!dev && !isServer) {
              webpackConfig.plugins.push(pageLoadReport(APP_ROOT));
            }
            if (basicBuild) {
              webpackConfig.cache = false;
              webpackConfig.parallelism = 4;
            }
            webpackConfig.plugins.push(
              new webpack.NormalModuleReplacementPlugin(
                /^collections\/server$/,
                path.join(APP_ROOT, '.source-async/server')
              )
            );
            return webpackConfig;
          },
        }
      : {}),

    turbopack: {
      // sqlite-wasm's Worker1 helper builds its OPFS proxy URL at runtime, which
      // Turbopack cannot resolve; the workspace query demo never starts that worker.
      ignoreIssue: [{ path: '**/sqlite-wasm/dist/sqlite3-worker1.mjs' }],
      root: REPO_ROOT,
      ...(isDev
        ? {
            resolveAlias: buildWorkspaceDevAliases(),
          }
        : isLocalBrowserProd
          ? {
              resolveAlias: {
                ...buildWorkspaceAliases('dist'),
                'collections/server': toAppImportPath(
                  path.join(APP_ROOT, '.source-dev/dynamic.ts')
                ),
              },
            }
          : docsSourceDir === '.source-async'
            ? {
                resolveAlias: {
                  ...buildWorkspaceAliases('dist'),
                  'collections/server': toAppImportPath(
                    path.join(APP_ROOT, '.source-async/server.ts')
                  ),
                },
              }
            : {}),
    },

    // The AI demo emulators read their fonts beside their own module as they
    // load. Webpack bakes that module's build-machine path into the bundle,
    // and a deployed function has no file there.
    serverExternalPackages: [
      '@emulators/ai',
      '@emulators/core',
      ...(process.env.PLATE_WWW_WEBPACK ? ['ts-morph'] : []),
    ],
    transpilePackages: process.env.PLATE_WWW_WEBPACK ? [] : ['ts-morph'],
    typedRoutes: true,

    headers() {
      return [
        {
          headers: [
            {
              key: 'Content-Security-Policy',
              value: "frame-ancestors 'self'",
            },
            {
              key: 'Referrer-Policy',
              value: 'strict-origin-when-cross-origin',
            },
            {
              key: 'X-Content-Type-Options',
              value: 'nosniff',
            },
            {
              key: 'X-Frame-Options',
              value: 'SAMEORIGIN',
            },
          ],
          source: '/:path*',
        },
      ];
    },

    redirects() {
      return [
        {
          destination: '/blocks?tab=demos',
          permanent: true,
          source: '/demos',
        },
        {
          destination: '/cn/blocks?tab=demos',
          permanent: true,
          source: '/cn/demos',
        },
        {
          destination: '/blocks?tab=demos',
          permanent: true,
          source: '/examples/plite',
        },
        {
          destination: '/blocks?tab=demos',
          permanent: true,
          source: '/examples/plite/:path*',
        },
        {
          destination: '/cn/blocks?tab=demos',
          permanent: true,
          source: '/cn/examples/plite',
        },
        {
          destination: '/cn/blocks?tab=demos',
          permanent: true,
          source: '/cn/examples/plite/:path*',
        },
        {
          destination: '/create',
          permanent: true,
          source: '/editors',
        },
        {
          destination: '/create',
          permanent: true,
          source: '/editors/:path*',
        },
        {
          destination: '/create',
          permanent: true,
          source: '/cn/editors',
        },
        ...buildPliteDocsRedirects(),
        {
          destination: '/llms.txt',
          permanent: true,
          source: '/llms-plite.txt',
        },
        {
          destination: '/llms.txt',
          permanent: true,
          source: '/cn/llms-plite.txt',
        },
        {
          destination: '/llms.txt',
          permanent: true,
          source: '/llms-full.txt',
        },
        {
          destination: '/llms.txt',
          permanent: true,
          source: '/llms-plugins.txt',
        },
        {
          destination: '/llms.txt',
          permanent: true,
          source: '/llms-guides.txt',
        },
        {
          destination: '/llms.txt',
          permanent: true,
          source: '/cn/llms-plugins.txt',
        },
        {
          destination: '/llms.txt',
          permanent: true,
          source: '/cn/llms-guides.txt',
        },
        {
          destination: '/llms.txt',
          permanent: true,
          source: '/docs/guides.md',
        },
        {
          destination: '/llms.txt',
          permanent: true,
          source: '/cn/docs/guides.md',
        },
      ];
    },

    rewrites() {
      return [
        {
          destination: '/llms/:section',
          source: '/llms-:section(agents|pro).txt',
        },
        {
          destination: '/cn/llms/:section',
          source: '/cn/llms-:section(agents|pro).txt',
        },
        ...(isDev || isLocalBrowserProd
          ? [
              {
                destination: '/api/ready',
                source: '/api/plite/ready',
              },
            ]
          : []),
      ];
    },
  };

  return withMDX(config);
};

export default nextConfig;
