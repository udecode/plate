import { promises as fs } from 'node:fs';
import path from 'node:path';

import { hasComponentDocsPage, sourcePathToDocsRoute } from '@/lib/docs-routes';
import { hrefWithLocale } from '@/lib/withLocale';

import docsRedirects from '../../docs-redirects.json';
import {
  APP_ROOT,
  appOnlyDocsRoutes,
  assert,
  CN_DOCS_PREFIX_REGEX,
  collectDocsHrefs,
  collectMetaPageHrefs,
  CONTENT_DIR,
  type DocsMeta,
  getContentMdxFiles,
  META_FILE,
  normalizeDocsHref,
  parseMatterCached,
  readCachedFile,
  registry,
  REPO_ROOT,
} from './shared.mts';

const CJK_REGEX = /\p{Script=Han}/u;
const WORKFLOW_DOCS_PROBE_FILES = [
  path.join(REPO_ROOT, '.github/workflows/deploy.yml'),
  path.join(REPO_ROOT, '.github/workflows/preview.yml'),
];
const WORKFLOW_DOCS_PROBE_REGEX = /\$DEPLOYMENT_URL(\/docs(?:\/[^\s"'`)]*)?)/gu;
const SOURCE_FILES = [
  path.join(APP_ROOT, '.source/index.ts'),
  path.join(APP_ROOT, '.source/server.ts'),
];
const SOURCE_INFO_PATH_REGEX = /info: {"path":"([^"]+)"/g;
const SOURCE_SERVER_DOC_PATH_REGEX = /"([^"]+\.mdx)":\s*__fd_glob_\d+/g;
const PACKAGE_INSTALL_COMMAND_REGEX =
  /^\s*(?:npm\s+(?:i|install)|pnpm\s+(?:add|install)|yarn\s+(?:add|install)|bun\s+(?:add|install))\s+(.+)$/u;
const PACKAGE_IMPORT_REGEX =
  /\b(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]((?:platejs|plitejs)(?:\/[^'"]+)?)['"]/gu;

export async function getGeneratedSourcePaths() {
  for (const sourceFile of SOURCE_FILES) {
    let source: string;

    try {
      source = await fs.readFile(sourceFile, 'utf-8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        continue;
      }

      throw error;
    }

    const sourcePaths = [
      ...[...source.matchAll(SOURCE_INFO_PATH_REGEX)].map((match) => match[1]),
      ...[...source.matchAll(SOURCE_SERVER_DOC_PATH_REGEX)].map(
        (match) => match[1]
      ),
    ];

    if (sourcePaths.length > 0) {
      return sourcePaths;
    }
  }

  throw new Error(
    'Expected Fumadocs generated source file to include MDX paths'
  );
}

export async function readDocsMeta() {
  return JSON.parse(await readCachedFile(META_FILE)) as DocsMeta;
}

export function checkDocsMetaOverlay(meta: DocsMeta) {
  assert(
    meta._plate?.sections?.['Get Started'] === '开始',
    'Expected content/docs/meta.json to carry localized section labels'
  );
  assert(
    collectMetaPageHrefs(meta.pages).has('/docs/plugin-input-rules'),
    'Expected content/docs/meta.json pages to carry docs routes'
  );
  assert(
    meta._plate?.items?.['/docs/pro']?.label === 'Pro' &&
      meta._plate?.items?.['/docs/business']?.label === 'Business',
    'Expected content/docs/meta.json to carry commercial tier nav labels'
  );
  for (const [href, item] of Object.entries(meta._plate?.items ?? {})) {
    const labels = Array.isArray(item.label)
      ? item.label
      : item.label
        ? [item.label]
        : [];
    assert(
      !labels.includes('New') && !labels.includes('Updated'),
      `Expected content/docs/meta.json item "${href}" not to carry deprecated New/Updated nav labels`
    );
  }
  assert(
    meta._plate?.items?.['/docs/plugin-shortcuts']?.titleCn === '插件快捷键',
    'Expected content/docs/meta.json to carry localized item labels'
  );
  assert(
    !meta._plate?.categoryGroups,
    'Expected content/docs/meta.json to use pages as the single navigation tree without _plate.categoryGroups'
  );
  const pageHrefs = collectMetaPageHrefs(meta.pages);
  for (const requiredHref of [
    '/docs/collaboration',
    '/docs/ai-agents',
    '/docs/components/editor',
    '/docs/table',
    '/docs/lock',
    '/docs/markdown',
    '/docs/html',
  ]) {
    assert(
      pageHrefs.has(requiredHref),
      `Expected content/docs/meta.json pages to include ${requiredHref}`
    );
  }
}

export function getSourceRoutes(sourcePaths: string[]) {
  return {
    cn: new Set(
      sourcePaths
        .filter((sourcePath) => sourcePath.endsWith('.cn.mdx'))
        .map((sourcePath) => sourcePathToDocsRoute(sourcePath))
    ),
    en: new Set(
      sourcePaths
        .filter((sourcePath) => !sourcePath.endsWith('.cn.mdx'))
        .map((sourcePath) => sourcePathToDocsRoute(sourcePath))
    ),
  };
}

async function getFrontmatterTitle(filePath: string) {
  const absPath = path.join(CONTENT_DIR, filePath);
  const source = await readCachedFile(absPath);
  const { data } = parseMatterCached(absPath, source);
  return data.title;
}

export function checkNavRoutes(meta: DocsMeta, sourceUrls: Set<string>) {
  const registryFallbackUrls = new Set(
    registry.items
      .filter(hasComponentDocsPage)
      .map((item) => `/docs/components/${item.name}`)
  );

  const navHrefs = new Set(collectMetaPageHrefs(meta.pages));

  for (const group of Object.values(meta._plate?.categoryGroups ?? {})) {
    for (const href of collectDocsHrefs(group)) {
      navHrefs.add(href);
    }
  }

  const missing = [...navHrefs]
    .filter((href) => !appOnlyDocsRoutes.has(href))
    .filter((href) => !registryFallbackUrls.has(href))
    .filter((href) => !sourceUrls.has(href));

  assert(
    missing.length === 0,
    `content/docs/meta.json contains routes missing from Fumadocs source or registry fallback:\n${missing
      .map((href) => `- ${href}`)
      .join('\n')}`
  );

  const redirectedSources = new Set(Object.keys(docsRedirects));
  const redirected = [...navHrefs].filter((href) =>
    redirectedSources.has(href)
  );

  assert(
    redirected.length === 0,
    `content/docs/meta.json contains redirected routes from docs-redirects.json:\n${redirected
      .map((href) => `- ${href}`)
      .join('\n')}`
  );
}

export async function checkCnAppOnlyDocsRoutes() {
  for (const route of appOnlyDocsRoutes) {
    const routePath =
      route === '/docs'
        ? 'page.tsx'
        : `${route.replace('/docs/', '')}/page.tsx`;
    const pagePath = path.join(APP_ROOT, 'src/app/cn/docs', routePath);

    try {
      await fs.stat(pagePath);
    } catch {
      throw new Error(`Expected CN app-only docs route to exist: ${pagePath}`);
    }
  }
}

export async function checkChineseRoutes(sourceRoutes: {
  cn: Set<string>;
  en: Set<string>;
}) {
  const mdxFiles = await getContentMdxFiles();
  const cnFiles = mdxFiles.filter((file) => file.endsWith('.cn.mdx'));

  assert(cnFiles.length > 0, 'Expected translated .cn.mdx docs to exist');

  const untranslated: string[] = [];

  for (const file of cnFiles) {
    const source = await readCachedFile(file);
    const prose = source
      .split(/^\s*(?:```|~~~).*$/m)
      .filter((_, index) => index % 2 === 0)
      .join('\n');

    if (!CJK_REGEX.test(prose)) {
      untranslated.push(path.relative(CONTENT_DIR, file));
    }
  }

  assert(
    untranslated.length === 0,
    `Expected every .cn.mdx doc to hold Chinese text outside code blocks, so /cn/docs does not serve English as a translation:\n${untranslated.join('\n')}`
  );

  assert(
    sourceRoutes.cn.has('/cn/docs/table'),
    'Expected /cn/docs/table to resolve from translated MDX'
  );
  assert(
    (await getFrontmatterTitle('(plugins)/(elements)/table.cn.mdx')) === '表格',
    'Expected the translated table MDX frontmatter title to be Chinese'
  );

  assert(
    sourceRoutes.cn.has('/cn/docs/plugin-input-rules'),
    'Expected /cn/docs/plugin-input-rules to resolve from translated MDX'
  );
  assert(
    sourceRoutes.cn.has('/cn/docs/pro/slices/collab-do'),
    'Expected /cn/docs/pro/slices/collab-do to resolve from translated MDX'
  );
  assert(
    sourceRoutes.en.has('/docs/license'),
    'Expected /docs/license English source to exist'
  );
  assert(
    sourceRoutes.cn.has('/cn/docs/license'),
    'Expected /cn/docs/license to resolve from translated MDX'
  );
}

export function checkChineseFallbackDocRoutes(sourceRoutes: {
  cn: Set<string>;
  en: Set<string>;
}) {
  const missingRoute = '/docs/__missing-cn-fallback-check';
  const cnRouteParams = new Set([
    ...sourceRoutes.cn,
    ...[...sourceRoutes.en, missingRoute].map((route) =>
      hrefWithLocale(route, 'cn')
    ),
  ]);

  assert(
    cnRouteParams.has('/cn/docs/license'),
    'Expected CN static params to include /cn/docs/license'
  );
  assert(
    cnRouteParams.has('/cn/docs/__missing-cn-fallback-check'),
    'Expected CN static params to include English-only docs fallback routes'
  );
}

export function checkChinesePagerHrefLookup() {
  const lookupHref = '/cn/docs/table'.replace(CN_DOCS_PREFIX_REGEX, '');

  assert(
    lookupHref === '/docs/table',
    'Expected CN pager lookup href to match Fumadocs page tree URLs'
  );
}

async function getPackageSpecifiers(packageName: 'platejs') {
  const manifest = JSON.parse(
    await readCachedFile(
      path.join(REPO_ROOT, `packages/${packageName}/package.json`)
    )
  ) as { exports: Record<string, unknown> };

  return new Set(
    Object.keys(manifest.exports).map((subpath) =>
      subpath === '.' ? packageName : `${packageName}${subpath.slice(1)}`
    )
  );
}

export async function checkPackageDocs() {
  const packageSpecifiers = new Set([
    ...(await getPackageSpecifiers('platejs')),
  ]);
  const errors: string[] = [];

  for (const filePath of await getContentMdxFiles()) {
    const source = await readCachedFile(filePath);
    const relativePath = path.relative(CONTENT_DIR, filePath);
    const lines = source.split('\n');

    for (const [index, line] of lines.entries()) {
      const installArguments = line.match(PACKAGE_INSTALL_COMMAND_REGEX)?.[1];

      if (installArguments) {
        const packageTokens = installArguments
          .split(/\s+/u)
          .filter((token) => !token.startsWith('-'));
        const invalidSubpaths = packageTokens.filter((token) =>
          /^(?:platejs|plitejs)\//u.test(token)
        );

        if (invalidSubpaths.length > 0) {
          errors.push(
            `${relativePath}:${index + 1}: install package roots, then import ${invalidSubpaths.join(', ')} as subpaths`
          );
        }

        for (const packageName of ['platejs', 'plitejs']) {
          if (
            packageTokens.filter((token) => token === packageName).length > 1
          ) {
            errors.push(
              `${relativePath}:${index + 1}: installs ${packageName} more than once`
            );
          }
        }
      }
    }

    const isMigrationDoc =
      relativePath.startsWith(`migration${path.sep}`) ||
      relativePath === `(guides)${path.sep}migration-v54.mdx` ||
      relativePath === `(guides)${path.sep}migration-v54.cn.mdx`;

    if (!isMigrationDoc) {
      if (source.includes('@platejs/*')) {
        errors.push(
          `${relativePath}: teaches the retired @platejs/* namespace`
        );
      }
      if (source.includes('@udecode/')) {
        errors.push(
          `${relativePath}: teaches the retired @udecode/* namespace`
        );
      }
    }

    for (const match of source.matchAll(PACKAGE_IMPORT_REGEX)) {
      if (!packageSpecifiers.has(match[1])) {
        errors.push(
          `${relativePath}: imports unknown package subpath ${match[1]}`
        );
      }
    }
  }

  assert(
    errors.length === 0,
    `Package documentation is stale:\n${errors.map((error) => `- ${error}`).join('\n')}`
  );
}

export async function checkWorkflowDocsProbes(sourceUrls: Set<string>) {
  const redirects: Record<string, string> = docsRedirects;
  const findings: string[] = [];

  for (const fullPath of WORKFLOW_DOCS_PROBE_FILES) {
    const rel = path.relative(REPO_ROOT, fullPath).replaceAll('\\', '/');
    const source = await readCachedFile(fullPath);

    for (const [lineIndex, line] of source.split('\n').entries()) {
      for (const match of line.matchAll(WORKFLOW_DOCS_PROBE_REGEX)) {
        const route = normalizeDocsHref(match[1]);
        const target = redirects[route];

        if (target) {
          findings.push(
            `${rel}:${lineIndex + 1}: probes redirected docs route "${route}" (redirects to "${target}")`
          );
        } else if (!appOnlyDocsRoutes.has(route) && !sourceUrls.has(route)) {
          findings.push(
            `${rel}:${lineIndex + 1}: probes unknown docs route "${route}"`
          );
        }
      }
    }
  }

  assert(
    findings.length === 0,
    `Workflow docs route probe check found ${findings.length} violation(s):\n${findings
      .map((line) => `- ${line}`)
      .join('\n')}`
  );
}
