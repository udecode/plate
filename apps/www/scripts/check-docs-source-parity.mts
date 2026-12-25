import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  promises as fs,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type * as TS from '@typescript/typescript6';
import matter from 'gray-matter';

import { apiItemAnchor, apiListAnchor } from '@/lib/docs-anchors';
import {
  findRawJsxTags,
  replaceComponentTags,
  replaceMdxPrimitives,
  replaceReferenceTags,
} from '@/lib/docs-markdown';
import {
  type DocsCategory,
  getDocsCategoryGroups,
} from '@/lib/docs-nav-metadata';
import { hasComponentDocsPage, sourcePathToDocsRoute } from '@/lib/docs-routes';
import { hrefWithLocale } from '@/lib/withLocale';
import { createPlateRegistry } from '@/registry/registry';
import type { SidebarNavItem } from '@/types/nav';

import { registryTagAsText } from '../../../tooling/scripts/build-package-docs.mjs';
import { collectWorkspacePlateExportsWithMeta } from '../../../tooling/scripts/plate-public-exports.mjs';
import docsRedirects from '../docs-redirects.json';
import { checkDocsColorReads } from './check-docs-color-reads.mts';
import {
  computeDocsSourceInputHash,
  isDocsSourceFresh,
  resolveWwwCacheDir,
  writeDocsSourceStamp,
} from './prepare-www-build.mjs';

let tsModule: typeof TS | undefined;
async function getTs() {
  if (!tsModule) {
    const mod = await import('@typescript/typescript6');
    tsModule = mod.default;
  }
  return tsModule;
}

let tocModule:
  | typeof import('fumadocs-core/content/toc').getTableOfContents
  | undefined;
async function getRemarkTableOfContents(content: string) {
  if (!tocModule) {
    const mod = await import('fumadocs-core/content/toc');
    tocModule = mod.getTableOfContents;
  }
  return tocModule(content);
}

type SluggerCtor = new () => { slug: (value: string) => string };
let sluggerCtor: SluggerCtor | undefined;
async function getSluggerCtor(): Promise<SluggerCtor> {
  if (!sluggerCtor) {
    const wwwRequire = createRequire(import.meta.url);
    const fumadocsRequire = createRequire(
      wwwRequire.resolve('fumadocs-core/package.json')
    );
    const sluggerPath = fumadocsRequire.resolve('github-slugger');
    const mod = await import(pathToFileURL(sluggerPath).href);
    sluggerCtor = mod.default as SluggerCtor;
  }
  return sluggerCtor;
}

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const APP_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..');
const REPO_ROOT = path.resolve(APP_ROOT, '../..');

const DOCS_HREF_REGEX = /^\/docs(?:\/|$)/;
const CN_DOCS_PREFIX_REGEX = /^\/cn(?=\/docs)/;
const CJK_REGEX = /\p{Script=Han}/u;
const HASH_OR_QUERY_REGEX = /[#?].*$/;
const META_PAGE_HREF_REGEX = /\]\(([^)]+)\)$/;
const TRAILING_SLASH_REGEX = /\/$/;
const WORKFLOW_DOCS_PROBE_FILES = [
  path.join(REPO_ROOT, '.github/workflows/deploy.yml'),
  path.join(REPO_ROOT, '.github/workflows/preview.yml'),
];
const WORKFLOW_DOCS_PROBE_REGEX = /\$DEPLOYMENT_URL(\/docs(?:\/[^\s"'`)]*)?)/gu;
const CONTENT_DIR = path.join(REPO_ROOT, 'content/docs');
const META_FILE = path.join(CONTENT_DIR, 'meta.json');
const PRO_META_FILE = path.join(CONTENT_DIR, 'pro/meta.json');
const SOURCE_FILES = [
  path.join(APP_ROOT, '.source/index.ts'),
  path.join(APP_ROOT, '.source/server.ts'),
];
const PLATE_EXPORTS_CACHE_SCHEMA_VERSION = 1;
const HEADING_ID_REGEX = /\s*\[#([^\]]+?)\]\s*$/u;
const ATX_HEADING_REGEX =
  /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*(?:#+[ \t]*)?$/u;
const SETEXT_UNDERLINE_REGEX = /^ {0,3}(?:={2,}|-{2,})[ \t]*$/u;
const FENCE_LINE_REGEX = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/u;

const fileSourceCache = new Map<string, string>();
const parsedMatterCache = new Map<string, matter.GrayMatterFile<string>>();

async function readCachedFile(filePath: string): Promise<string> {
  const cached = fileSourceCache.get(filePath);
  if (cached !== undefined) return cached;
  const content = await fs.readFile(filePath, 'utf-8');
  fileSourceCache.set(filePath, content);
  return content;
}

function parseMatterCached(filePath: string, source: string) {
  const cached = parsedMatterCache.get(filePath);
  if (cached) return cached;
  const parsed = matter(source);
  parsedMatterCache.set(filePath, parsed);
  return parsed;
}

function resolveFumadocsBin() {
  const appBin = path.join(APP_ROOT, 'node_modules/.bin/fumadocs-mdx');
  if (existsSync(appBin)) return appBin;
  const rootBin = path.join(REPO_ROOT, 'node_modules/.bin/fumadocs-mdx');
  if (existsSync(rootBin)) return rootBin;
  return 'fumadocs-mdx';
}

function ensureDocsSource() {
  const cacheDir = resolveWwwCacheDir(APP_ROOT);
  const inputHash = computeDocsSourceInputHash(APP_ROOT, {
    asyncDocs: false,
    codeHighlight: process.env.PLATE_WWW_CODE_HIGHLIGHT === '1',
    disableCodeHighlight: process.env.PLATE_WWW_DISABLE_CODE_HIGHLIGHT === '1',
    dynamicDocs: false,
  });
  if (isDocsSourceFresh(APP_ROOT, '.source', inputHash, cacheDir)) {
    return;
  }
  execFileSync(resolveFumadocsBin(), ['source.config.ts', '.source'], {
    cwd: APP_ROOT,
    env: {
      ...process.env,
      PLATE_WWW_ASYNC_DOCS: '0',
      PLATE_WWW_DYNAMIC_DOCS: '0',
    },
    stdio: 'inherit',
  });
  writeDocsSourceStamp(cacheDir, '.source', inputHash);
}
const SOURCE_INFO_PATH_REGEX = /info: {"path":"([^"]+)"/g;
const SOURCE_SERVER_DOC_PATH_REGEX = /"([^"]+\.mdx)":\s*__fd_glob_\d+/g;
const PACKAGE_INSTALL_COMMAND_REGEX =
  /^\s*(?:npm\s+(?:i|install)|pnpm\s+(?:add|install)|yarn\s+(?:add|install)|bun\s+(?:add|install))\s+(.+)$/u;
const PACKAGE_IMPORT_REGEX =
  /\b(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]((?:platejs|plitejs)(?:\/[^'"]+)?)['"]/gu;
const DOCS_ANCHOR_LINK_REGEX = /\]\(((?:\/cn)?\/docs[^\s#)]*)?#([^\s)]+)\)/g;
const CODE_FENCE_REGEX = /^\s*(?:```|~~~)/;
const API_TAG_REGEX = /<(\/?)(API[A-Za-z]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const JSX_STRING_ATTRIBUTE_REGEX = /\b(\w+)=(?:"([^"]*)"|'([^']*)')/g;
const API_LIST_TYPES: Record<string, string> = {
  APIAttributes: 'attributes',
  APIListAPI: 'api',
  APIMethods: 'methods',
  APIOptions: 'options',
  APIParameters: 'parameters',
  APIProps: 'props',
  APIReturns: 'returns',
  APIState: 'state',
  APITransforms: 'transforms',
};
const registry = createPlateRegistry();

const appOnlyDocsRoutes = new Set([
  '/docs/api',
  '/docs/examples',
  '/docs/examples/server-side',
  '/docs/examples/html-export',
  '/docs/plugins',
]);

type DocsMeta = {
  _plate?: {
    categoryGroups?: Record<string, SidebarNavItem[]>;
    docSections?: SidebarNavItem[];
    items?: Record<
      string,
      {
        label?: string | string[];
        titleCn?: string;
      }
    >;
    sections?: Record<string, string>;
  };
  pages?: string[];
};

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function normalizeDocsHref(href: string) {
  return (
    href.replace(HASH_OR_QUERY_REGEX, '').replace(TRAILING_SLASH_REGEX, '') ||
    '/docs'
  );
}

function collectDocsHrefs(items: SidebarNavItem[], hrefs = new Set<string>()) {
  for (const item of items) {
    if (item.href && !item.external && DOCS_HREF_REGEX.test(item.href)) {
      hrefs.add(normalizeDocsHref(item.href));
    }

    if (item.items) {
      collectDocsHrefs(item.items, hrefs);
    }
  }

  return hrefs;
}

function collectMetaPageHrefs(pages: string[] = []) {
  const hrefs = new Set<string>();

  for (const page of pages) {
    const href = page.match(META_PAGE_HREF_REGEX)?.[1];

    if (href && DOCS_HREF_REGEX.test(href)) {
      hrefs.add(normalizeDocsHref(href));
    }
  }

  return hrefs;
}

async function getMdxFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      files.push(...(await getMdxFiles(fullPath)));
    } else if (entry.name.endsWith('.mdx')) {
      files.push(fullPath);
    }
  }

  return files;
}

let cachedContentMdxFiles: string[] | undefined;

async function getContentMdxFiles(): Promise<string[]> {
  if (!cachedContentMdxFiles) {
    cachedContentMdxFiles = await getMdxFiles(CONTENT_DIR);
    await Promise.all(
      cachedContentMdxFiles.map((file) => readCachedFile(file))
    );
  }
  return cachedContentMdxFiles;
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

async function checkPackageDocs() {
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

function withoutCodeFences(lines: string[]) {
  let fenced = false;

  return lines.map((line) => {
    if (CODE_FENCE_REGEX.test(line)) {
      fenced = !fenced;
      return '';
    }

    return fenced ? '' : line;
  });
}

function getJsxStringAttributes(attributes: string) {
  return new Map(
    [...attributes.matchAll(JSX_STRING_ATTRIBUTE_REGEX)].map((match) => [
      match[1],
      match[2] ?? match[3],
    ])
  );
}

function flattenSimpleInlineMarkdown(raw: string): string | null {
  if (
    raw.includes('<') ||
    raw.includes('{') ||
    raw.includes('\\') ||
    raw.includes('![') ||
    raw.includes('][') ||
    raw.includes('&')
  ) {
    return null;
  }

  let out = '';
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '`') {
      let ticks = 1;
      while (raw[i + ticks] === '`') ticks += 1;
      const delim = '`'.repeat(ticks);
      const close = raw.indexOf(delim, i + ticks);
      if (close === -1) return null;
      let code = raw.slice(i + ticks, close);
      if (
        code.length >= 2 &&
        code.startsWith(' ') &&
        code.endsWith(' ') &&
        code.trim().length > 0
      ) {
        code = code.slice(1, -1);
      }
      out += code;
      i = close + ticks;
      continue;
    }
    if (ch === '[') {
      const closeBracket = raw.indexOf(']', i + 1);
      if (closeBracket !== -1 && raw[closeBracket + 1] === '(') {
        const closeParen = raw.indexOf(')', closeBracket + 2);
        if (closeParen === -1) return null;
        const inner = flattenSimpleInlineMarkdown(
          raw.slice(i + 1, closeBracket)
        );
        if (inner === null) return null;
        out += inner;
        i = closeParen + 1;
        continue;
      }
    }
    if (
      (ch === '*' && raw[i + 1] === '*') ||
      (ch === '_' && raw[i + 1] === '_') ||
      (ch === '~' && raw[i + 1] === '~')
    ) {
      const delim = ch + ch;
      const close = raw.indexOf(delim, i + 2);
      if (close !== -1) {
        const inner = flattenSimpleInlineMarkdown(raw.slice(i + 2, close));
        if (inner === null) return null;
        out += inner;
        i = close + 2;
        continue;
      }
    }
    if (ch === '*' || ch === '_') {
      const close = raw.indexOf(ch, i + 1);
      if (close !== -1) {
        // Underscores inside identifiers (foo_bar_baz) are literal in GFM.
        if (
          ch === '_' &&
          i > 0 &&
          /\w/u.test(raw[i - 1]) &&
          close + 1 < raw.length &&
          /\w/u.test(raw[close + 1])
        ) {
          out += ch;
          i += 1;
          continue;
        }
        const inner = flattenSimpleInlineMarkdown(raw.slice(i + 1, close));
        if (inner === null) return null;
        out += inner;
        i = close + 1;
        continue;
      }
    }
    out += ch;
    i += 1;
  }

  return out;
}

export async function extractHeadingAnchorsFast(
  content: string
): Promise<Set<string> | null> {
  const GithubSlugger = await getSluggerCtor();
  const slugger = new GithubSlugger();
  const anchors = new Set<string>();
  const lines = content.split(/\r?\n/u);
  let activeFence: { char: string; len: number } | null = null;
  let prevNonEmptyPlainText = false;
  let inHtmlBlock = false;

  for (const line of lines) {
    const fenceMatch = FENCE_LINE_REGEX.exec(line);
    if (activeFence) {
      if (
        fenceMatch &&
        fenceMatch[1].startsWith(activeFence.char) &&
        fenceMatch[1].length >= activeFence.len &&
        fenceMatch[2].trim() === ''
      ) {
        activeFence = null;
      }
      prevNonEmptyPlainText = false;
      continue;
    }

    const trimmed = line.trim();
    if (trimmed.length === 0) {
      inHtmlBlock = false;
      prevNonEmptyPlainText = false;
      continue;
    }

    if (inHtmlBlock) {
      prevNonEmptyPlainText = false;
      continue;
    }

    if (fenceMatch) {
      activeFence = {
        char: fenceMatch[1][0],
        len: fenceMatch[1].length,
      };
      prevNonEmptyPlainText = false;
      continue;
    }

    if (/^ {0,3}<(?:[A-Za-z/!?])/u.test(line)) {
      inHtmlBlock = true;
      prevNonEmptyPlainText = false;
      continue;
    }

    if (prevNonEmptyPlainText && SETEXT_UNDERLINE_REGEX.test(line)) {
      return null;
    }

    const headingMatch = ATX_HEADING_REGEX.exec(line);
    if (headingMatch) {
      const rawText = (headingMatch[2] ?? '').trim();
      const customIdMatch = HEADING_ID_REGEX.exec(rawText);
      if (customIdMatch?.[1]) {
        const customId = customIdMatch[1];
        anchors.add(customId);
        slugger.slug(customId);
      } else {
        const flattened = flattenSimpleInlineMarkdown(rawText);
        if (flattened === null) return null;
        anchors.add(slugger.slug(flattened));
      }
      prevNonEmptyPlainText = false;
      continue;
    }

    prevNonEmptyPlainText =
      !trimmed.startsWith('>') &&
      !trimmed.startsWith('<') &&
      !trimmed.startsWith('|') &&
      !/^[-*+]\s/u.test(trimmed) &&
      !/^\d+\.\s/u.test(trimmed) &&
      !SETEXT_UNDERLINE_REGEX.test(line);
  }

  return anchors;
}

async function getDocsAnchors(filePath: string, source: string) {
  const { content } = parseMatterCached(filePath, source);
  const fastAnchors = await extractHeadingAnchorsFast(content);
  let anchors: Set<string>;
  if (fastAnchors) {
    anchors = fastAnchors;
  } else {
    const toc = await getRemarkTableOfContents(content);
    anchors = new Set(toc.map((item) => item.url.slice(1)));
  }
  const apiNames: string[] = [];
  const listTypes: string[] = [];
  const markup = withoutCodeFences(content.split('\n')).join('\n');

  for (const [tag, closing, name, rawAttributes] of markup.matchAll(
    API_TAG_REGEX
  )) {
    const attributes = getJsxStringAttributes(rawAttributes);
    const selfClosing = tag.endsWith('/>');
    const listType =
      name === 'APIList'
        ? (attributes.get('listType') ?? 'parameters')
        : API_LIST_TYPES[name];
    const apiName = apiNames.at(-1);

    if (closing) {
      if (name === 'API') apiNames.pop();
      else if (listType) listTypes.pop();
    } else if (name === 'API') {
      if (!selfClosing) apiNames.push(attributes.get('name') ?? '');
    } else if (listType) {
      if (apiName) anchors.add(apiListAnchor(apiName, listType));
      if (!selfClosing) listTypes.push(listType);
    } else if (name === 'APIItem' && apiName) {
      anchors.add(
        apiItemAnchor(apiName, listTypes.at(-1), attributes.get('name') ?? '')
      );
    } else if (name === 'APISubListItem' && apiName) {
      anchors.add(
        apiItemAnchor(
          apiName,
          listTypes.at(-1),
          attributes.get('parent') ?? '',
          attributes.get('name') ?? ''
        )
      );
    }
  }

  for (const [, htmlId] of markup.matchAll(/\bid="([^"]+)"/g)) {
    anchors.add(htmlId);
  }

  return anchors;
}

async function checkDocsAnchors(sourcePaths: string[]) {
  const sourcePathByRoute = new Map(
    sourcePaths.map((sourcePath) => [
      sourcePathToDocsRoute(sourcePath),
      sourcePath,
    ])
  );
  const sources = new Map(
    await Promise.all(
      sourcePaths.map(async (sourcePath) => {
        const absPath = path.join(CONTENT_DIR, sourcePath);
        return [sourcePath, await readCachedFile(absPath)] as const;
      })
    )
  );
  const anchorsBySourcePath = new Map(
    await Promise.all(
      [...sources].map(
        async ([sourcePath, source]) =>
          [
            sourcePath,
            await getDocsAnchors(path.join(CONTENT_DIR, sourcePath), source),
          ] as const
      )
    )
  );
  const appOnlyAnchorsByRoute = new Map<string, Set<string>>();
  for (const [route, category] of [
    ['/docs/api', 'api'],
    ['/docs/examples', 'example'],
    ['/docs/plugins', 'plugin'],
  ] as ReadonlyArray<[string, DocsCategory]>) {
    const anchors = new Set(
      getDocsCategoryGroups(category)
        .map((group) => group.title?.toLowerCase().replaceAll(' ', '-'))
        .filter((id): id is string => Boolean(id))
    );
    appOnlyAnchorsByRoute.set(route, anchors);
    appOnlyAnchorsByRoute.set(`/cn${route}`, anchors);
  }
  const resolveRouteWithEnglishFallback = (route: string) =>
    sourcePathByRoute.get(route) ??
    sourcePathByRoute.get(route.replace(CN_DOCS_PREFIX_REGEX, ''));
  const errors: string[] = [];

  for (const [sourcePath, source] of sources) {
    const lines = withoutCodeFences(source.split('\n'));

    for (const [index, line] of lines.entries()) {
      for (const [, href = '', encodedAnchor] of line.matchAll(
        DOCS_ANCHOR_LINK_REGEX
      )) {
        const link = `${href}#${encodedAnchor}`;
        const anchor = decodeURIComponent(encodedAnchor);
        const route = normalizeDocsHref(href);
        const appOnlyAnchors = href
          ? appOnlyAnchorsByRoute.get(route)
          : undefined;
        if (appOnlyAnchors) {
          if (!appOnlyAnchors.has(anchor)) {
            errors.push(
              `${sourcePath}:${index + 1}: ${link} has no #${anchor} on ${route}`
            );
          }
          continue;
        }
        const targetPath = href
          ? resolveRouteWithEnglishFallback(route)
          : sourcePath;

        if (!targetPath) {
          errors.push(
            `${sourcePath}:${index + 1}: ${link} opens no MDX docs page`
          );
          continue;
        }
        if (anchorsBySourcePath.get(targetPath)?.has(anchor)) continue;

        const cnTwin = sourcePathByRoute.get(hrefWithLocale(route, 'cn'));
        const hint =
          sourcePath.endsWith('.cn.mdx') &&
          DOCS_HREF_REGEX.test(href) &&
          cnTwin &&
          anchorsBySourcePath.get(cnTwin)?.has(anchor)
            ? `; link /cn${link} instead`
            : '';

        errors.push(
          `${sourcePath}:${index + 1}: ${link} has no #${anchor} on ${targetPath}${hint}`
        );
      }
    }
  }

  assert(
    errors.length === 0,
    `Docs links name anchors their target page does not render:\n${errors
      .map((error) => `- ${error}`)
      .join('\n')}`
  );
}

async function getGeneratedSourcePaths() {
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

async function readDocsMeta() {
  return JSON.parse(await fs.readFile(META_FILE, 'utf-8')) as DocsMeta;
}

function checkDocsMetaOverlay(meta: DocsMeta) {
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

function getSourceRoutes(sourcePaths: string[]) {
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

function checkNavRoutes(meta: DocsMeta, sourceUrls: Set<string>) {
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

async function checkCnAppOnlyDocsRoutes() {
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

async function checkChineseRoutes(sourceRoutes: {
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
    'Expected /docs/license English source to exist for CN fallback'
  );
  assert(
    !sourceRoutes.cn.has('/cn/docs/license'),
    'Expected /docs/license to exercise the missing-translation fallback path'
  );
}

function checkChineseFallbackDocRoutes(sourceRoutes: {
  cn: Set<string>;
  en: Set<string>;
}) {
  const cnRouteParams = new Set([
    ...sourceRoutes.cn,
    ...[...sourceRoutes.en].map((route) => hrefWithLocale(route, 'cn')),
  ]);

  assert(
    cnRouteParams.has('/cn/docs/license'),
    'Expected CN static params to include English-only docs fallback routes'
  );
}

function checkChinesePagerHrefLookup() {
  const lookupHref = '/cn/docs/table'.replace(CN_DOCS_PREFIX_REGEX, '');

  assert(
    lookupHref === '/docs/table',
    'Expected CN pager lookup href to match Fumadocs page tree URLs'
  );
}

const NON_VERB_DESC_REGEX =
  /^(A |An |The |This |Documentation |API reference |Overview |Guide |How |Why |Common |Headless |Real-time |Learn how to |Core |Element |Text |Path |Point helpers |Range |Tuple |Union |Location |Node |Active |Debug |Transaction |Source |Root-aware |Pure )/i;
const LEGACY_SHADCN_ADD_REGEX =
  /npx\s+shadcn(?:@latest)?\s+add\b[^\n]*https:\/\/platejs\.org\/r\//;
const RETIRED_PLATE_PLUS_REGEX = /^##\s+(?:Plate\s+)?Plus\b/m;
const DRIFTED_PLUGIN_H2_REGEX =
  /^##\s+(Kit Usage|Manual Usage|Add the kit|Fast path|Manual setup|API reference|API)$/gm;
const CURLY_QUOTE_REGEX = /[“”‘’]/;
const AI_SLOP_REGEX =
  /\b(seamless|seamlessly|leverage|leveraging|comprehensive|out-of-the-box|out of the box|delve|streamline|effortless|effortlessly|tailored|in order to)\b/i;
const INTERNAL_DOCS_LINK_REGEX = /\]\((\/docs(?:\/[^)#\s]+)?)\)/g;
const RELATIVE_DOCS_LINK_REGEX = /\]\((\.\.?\/[^)#\s]+)(?:#[^)]*)?\)/g;
const API_REPEATED_TITLE_REGEX = /^Plate\s|API$/i;
const ALLOWED_API_TITLES = new Set(['Editor API']);
const META_LINK_ENTRY_REGEX = /^\[([^\]]+)\]\(([^)]+)\)$/;
const ALLOWED_SIDEBAR_TITLE_DIFFS = new Map<string, string>([
  ['/docs', 'Introduction'],
  ['/docs/agents', 'Overview'],
  ['/docs/api/anchor', 'Location Ref'],
  ['/docs/api/core/plate-editor', 'Editor'],
  ['/docs/editor', 'Editor'],
  ['/docs/plugin', 'Plugin'],
  ['/docs/pro/installation', 'Installation'],
  ['/docs/pro/templates', 'Templates'],
  ['/docs/unit-testing', 'Unit Testing'],
]);

function collectMetaPageLabels(pages: string[] = []): Map<string, string> {
  const labels = new Map<string, string>();
  for (const entry of pages) {
    const match = META_LINK_ENTRY_REGEX.exec(entry);
    if (!match) continue;
    labels.set(normalizeDocsHref(match[2]), match[1]);
  }
  return labels;
}

async function checkPlateDocsHouseStyle(
  meta: DocsMeta,
  sourceRoutes: Set<string>
) {
  const proMeta = JSON.parse(await fs.readFile(PRO_META_FILE, 'utf-8')) as {
    pages?: string[];
  };
  const proPages = proMeta.pages ?? [];
  const metaPageHrefs = collectMetaPageHrefs(meta.pages);
  const proMetaPageHrefs = collectMetaPageHrefs(proPages);
  const allMetaLabels = new Map<string, string>([
    ...collectMetaPageLabels(meta.pages),
    ...collectMetaPageLabels(proPages),
  ]);
  const registryFallbackUrls = new Set(
    registry.items
      .filter(hasComponentDocsPage)
      .map((item) => `/docs/components/${item.name}`)
  );
  const registryLinkedDocs = new Set<string>();
  for (const item of registry.items) {
    for (const doc of item.meta?.docs ?? []) {
      if (typeof doc.route === 'string' && doc.route.startsWith('/docs/')) {
        registryLinkedDocs.add(normalizeDocsHref(doc.route));
      }
    }
  }
  const validRoutes = new Set([
    ...appOnlyDocsRoutes,
    ...registryFallbackUrls,
    ...sourceRoutes,
  ]);
  const publishedRegistryNames = new Set(
    registry.items
      .filter((item) => item.meta?.registry !== false)
      .map((item) => item.name)
  );
  const registryFiles = new Map(
    registry.items.map((item) => [
      item.name,
      (item.files ?? []).map((entry) =>
        typeof entry === 'string' ? entry : entry.path
      ),
    ])
  );
  const getRegistryContext = () => ({ publishedRegistryNames, registryFiles });
  const findings: string[] = [];
  const incomingLinks = new Set<string>(registryLinkedDocs);
  const exampleRoutes: Array<{ rel: string; route: string }> = [];
  let previewsWithCaption = 0;
  let fenceCommentFiles = 0;

  for (const file of await getContentMdxFiles()) {
    if (file.endsWith('.cn.mdx')) continue;

    const rel = path.relative(CONTENT_DIR, file);
    const route = sourcePathToDocsRoute(rel);
    const isCommercial = rel.startsWith('pro/') || rel.startsWith('business/');
    const isPlugin = rel.includes('(plugins)/');
    const isApi = rel.startsWith('api/');
    const isExample = rel.startsWith('examples/');
    const isArchive =
      rel.includes('migration') ||
      rel.startsWith('releases/') ||
      rel.includes('why-this-fork');

    if (isExample) {
      exampleRoutes.push({ rel, route });
    } else if (isCommercial && !isArchive && !proMetaPageHrefs.has(route)) {
      findings.push(
        `${rel}: orphan EN Pro/Business page "${route}" missing from content/docs/pro/meta.json pages`
      );
    } else if (!isCommercial && !isArchive && !metaPageHrefs.has(route)) {
      findings.push(
        `${rel}: orphan EN page "${route}" missing from content/docs/meta.json pages`
      );
    }

    const raw = await readCachedFile(file);
    const parsed = parseMatterCached(file, raw);
    const body = parsed.content;
    const bodyNoFences = body.replace(/```[\s\S]*?```/g, '');
    const title =
      typeof parsed.data.title === 'string' ? parsed.data.title.trim() : '';

    const sidebarLabel = allMetaLabels.get(route);
    if (
      sidebarLabel &&
      title &&
      sidebarLabel.toLowerCase() !== title.toLowerCase() &&
      ALLOWED_SIDEBAR_TITLE_DIFFS.get(route) !== sidebarLabel
    ) {
      findings.push(
        `${rel}: frontmatter title "${title}" drifts from sidebar label "${sidebarLabel}"`
      );
    }

    if (!isArchive) {
      const desc =
        typeof parsed.data.description === 'string'
          ? parsed.data.description.trim()
          : '';
      if (!desc) {
        findings.push(`${rel}: missing frontmatter description`);
      } else if (NON_VERB_DESC_REGEX.test(desc)) {
        findings.push(`${rel}: non-verb frontmatter description "${desc}"`);
      }
    }

    if (
      isApi &&
      title &&
      API_REPEATED_TITLE_REGEX.test(title) &&
      !ALLOWED_API_TITLES.has(title)
    ) {
      findings.push(`${rel}: API title "${title}" repeats Plate or API suffix`);
    }

    if (LEGACY_SHADCN_ADD_REGEX.test(body)) {
      findings.push(
        `${rel}: uses legacy https://platejs.org/r/... install URL instead of @plate/<name>`
      );
    }

    if (RETIRED_PLATE_PLUS_REGEX.test(bodyNoFences)) {
      findings.push(`${rel}: uses retired Plus heading instead of Pro`);
    }

    if (isPlugin) {
      for (const match of bodyNoFences.matchAll(DRIFTED_PLUGIN_H2_REGEX)) {
        findings.push(
          `${rel}: drifted plugin H2 "${match[0]}" (use "## Kit usage", "## Manual usage", or "## API Reference")`
        );
      }
    }

    if (!isArchive) {
      if (CURLY_QUOTE_REGEX.test(bodyNoFences)) {
        findings.push(`${rel}: contains curly quotes in prose`);
      }
      const slopMatch = AI_SLOP_REGEX.exec(bodyNoFences);
      if (slopMatch) {
        findings.push(`${rel}: contains AI-slop filler "${slopMatch[0]}"`);
      }
    }

    for (const match of bodyNoFences.matchAll(INTERNAL_DOCS_LINK_REGEX)) {
      const target = normalizeDocsHref(match[1].replace(/\.md$/, ''));
      incomingLinks.add(target);
      if (
        target === '/docs' ||
        target.startsWith('/docs/releases/') ||
        target.startsWith('/docs/migration/') ||
        validRoutes.has(target)
      ) {
        continue;
      }
      findings.push(`${rel}: broken internal docs link "${match[1]}"`);
    }

    for (const match of bodyNoFences.matchAll(RELATIVE_DOCS_LINK_REGEX)) {
      const rawRelative = match[1];
      const baseDir = rel.endsWith('/index.mdx')
        ? route
        : path.posix.dirname(route);
      const target = normalizeDocsHref(
        path.posix.resolve(baseDir, rawRelative.replace(/\.md$/, ''))
      );
      incomingLinks.add(target);
      if (validRoutes.has(target)) {
        continue;
      }
      findings.push(
        `${rel}: broken relative docs link "${rawRelative}" (resolves to "${target}")`
      );
    }

    for (const match of bodyNoFences.matchAll(
      /<ComponentPreview\b([^>]*)\/>/g
    )) {
      if (/\bcaption=/.test(match[1])) {
        previewsWithCaption += 1;
      } else {
        const previewName =
          match[1].match(/\bname="([^"]+)"/)?.[1] ?? 'unknown';
        findings.push(
          `${rel}: <ComponentPreview name="${previewName}" /> is missing a plain-text caption`
        );
      }
    }

    if (
      /<API(Parameters|Options|Returns|Props|Methods|Transforms|State|Attributes|List|Item)\b/.test(
        bodyNoFences
      )
    ) {
      findings.push(
        `${rel}: uses legacy <API*> JSX tags instead of Markdown tables or <ApiReference>`
      );
    }

    const renderedMarkdown = replaceMdxPrimitives(
      replaceReferenceTags(
        replaceComponentTags(body, (tag) => {
          try {
            return registryTagAsText(getRegistryContext, rel, tag, REPO_ROOT);
          } catch (error) {
            findings.push(
              error instanceof Error ? error.message : String(error)
            );
            return '';
          }
        }),
        () => ''
      ),
      {
        toolbarButtonsCatalog: () => 'Catalog',
      }
    );
    const leakedJsxTags = findRawJsxTags(renderedMarkdown);
    if (leakedJsxTags.length > 0) {
      findings.push(
        `${rel}: raw JSX tag(s) leak into Markdown export: ${leakedJsxTags.map((tag) => `<${tag}>`).join(', ')}`
      );
    }

    if (/```(?:tsx?|jsx?)\b[^\n]*\n[\s\S]*?^\s*\/\//m.test(body)) {
      fenceCommentFiles += 1;
    }
  }

  for (const { rel, route } of exampleRoutes) {
    if (!incomingLinks.has(route) && !metaPageHrefs.has(route)) {
      findings.push(
        `${rel}: unlisted example page "${route}" has zero incoming links from docs or registry metadata`
      );
    }
  }

  assert(
    findings.length === 0,
    `$plate-docs house-style audit found ${findings.length} violation(s):\n${findings
      .map((line) => `- ${line}`)
      .join('\n')}`
  );

  if (process.argv.includes('--audit')) {
    console.info(
      `[plate-docs audit] 0 hard blockers (${previewsWithCaption} captioned previews, 0 legacy <API*> EN files, 0 raw JSX leaks, 0 orphan EN Plate/Plite pages; advisory: ${fenceCommentFiles} files with // lines in ts/tsx fences)`
    );
  }
}

const SKILLS_PLATE_DIR = path.join(REPO_ROOT, 'skills/plate');
const CLI_CODEMOD_DIR = path.join(REPO_ROOT, 'packages/cli/src/codemod');
const PLATE_REGISTRY_ITEM_REGEX = /@plate\/([a-z0-9][a-z0-9-]*)/gu;
const FENCE_OPEN_REGEX = /^\s*(`{3,}|~{3,})([^\n]*)$/;
const CODE_LANG_REGEX = /^(?:tsx?|jsx?|typescript|javascript)(?:\s|$)/;
const REMOVED_REGISTRY_KIT_PREFIX = '@/components/editor/plugins/';
const LEGACY_UDECODE_PLATE_REGEX = /^@udecode\/plate(?:\/|-|$)/;
const ARCHIVE_DOC_PREFIX_REGEX = /^(?:changelog|releases|migration)\//;

export type FenceImportSpec = {
  defaultName: string | null;
  kind: 'export' | 'import';
  namedBindings: string[];
  specifier: string;
};

const FENCE_COMMENT_OR_STRING_RE =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/gu;
const FENCE_IMPORT_RE =
  /(?:^|[;\n])\s*import\s+(?:type\s+)?([\s\S]*?)\s+from\s*(['"])([^'"]+)\2/gu;
const FENCE_SIDE_EFFECT_IMPORT_RE = /(?:^|[;\n])\s*import\s*(['"])([^'"]+)\1/gu;
const FENCE_EXPORT_FROM_RE =
  /(?:^|[;\n])\s*export\s+(?:type\s+)?(\*(?:\s+as\s+[A-Za-z_$][\w$]*)?|\{[\s\S]*?\})\s*from\s*(['"])([^'"]+)\2/gu;
const IDENT_RE = /^[A-Za-z_$][\w$]*$/u;
const BINDING_RE =
  /^(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+[A-Za-z_$][\w$]*)?$/u;

export function extractFenceImportsFast(
  code: string
): FenceImportSpec[] | null {
  if (
    !code.includes('platejs') &&
    !code.includes(REMOVED_REGISTRY_KIT_PREFIX) &&
    !code.includes('@udecode/plate')
  ) {
    return [];
  }
  if (code.includes('`')) return null;

  // Strip comments while keeping quoted string literals intact.
  const stripped = code.replace(FENCE_COMMENT_OR_STRING_RE, (token) =>
    token.startsWith('/') ? ' ' : token
  );

  // Bail on string literals containing import/export keywords that could fool regex matching.
  const results: FenceImportSpec[] = [];

  for (const match of stripped.matchAll(FENCE_IMPORT_RE)) {
    const clause = match[1].trim();
    const specifier = match[3];
    if (clause.includes('\nimport ') || clause.includes(';')) return null;
    let defaultName: string | null = null;
    const namedBindings: string[] = [];

    if (clause.startsWith('*')) {
      if (!/^\*\s+as\s+[A-Za-z_$][\w$]*$/u.test(clause)) return null;
    } else if (clause.startsWith('{') && clause.endsWith('}')) {
      const inner = clause.slice(1, -1);
      for (const rawPart of inner.split(',')) {
        const part = rawPart.trim();
        if (!part) continue;
        const m = BINDING_RE.exec(part);
        if (!m) return null;
        namedBindings.push(m[1]);
      }
    } else if (clause.includes('{')) {
      const commaIdx = clause.indexOf(',');
      if (commaIdx === -1) return null;
      const defPart = clause.slice(0, commaIdx).trim();
      const restPart = clause.slice(commaIdx + 1).trim();
      if (!IDENT_RE.test(defPart)) return null;
      defaultName = defPart;
      if (restPart.startsWith('{') && restPart.endsWith('}')) {
        for (const rawPart of restPart.slice(1, -1).split(',')) {
          const part = rawPart.trim();
          if (!part) continue;
          const m = BINDING_RE.exec(part);
          if (!m) return null;
          namedBindings.push(m[1]);
        }
      } else if (!/^\*\s+as\s+[A-Za-z_$][\w$]*$/u.test(restPart)) {
        return null;
      }
    } else if (IDENT_RE.test(clause)) {
      defaultName = clause;
    } else {
      return null;
    }

    results.push({ defaultName, kind: 'import', namedBindings, specifier });
  }

  for (const match of stripped.matchAll(FENCE_SIDE_EFFECT_IMPORT_RE)) {
    results.push({
      defaultName: null,
      kind: 'import',
      namedBindings: [],
      specifier: match[2],
    });
  }

  for (const match of stripped.matchAll(FENCE_EXPORT_FROM_RE)) {
    const clause = match[1].trim();
    const specifier = match[3];
    const namedBindings: string[] = [];
    if (clause.startsWith('{') && clause.endsWith('}')) {
      for (const rawPart of clause.slice(1, -1).split(',')) {
        const part = rawPart.trim();
        if (!part) continue;
        const m = BINDING_RE.exec(part);
        if (!m) return null;
        namedBindings.push(m[1]);
      }
    }
    results.push({
      defaultName: null,
      kind: 'export',
      namedBindings,
      specifier,
    });
  }

  return results;
}

async function extractFenceImportsTs(code: string): Promise<FenceImportSpec[]> {
  const ts = await getTs();
  const sf = ts.createSourceFile(
    'snippet.tsx',
    code,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TSX
  );
  const results: FenceImportSpec[] = [];

  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) && !ts.isExportDeclaration(stmt)) {
      continue;
    }
    if (!stmt.moduleSpecifier || !ts.isStringLiteral(stmt.moduleSpecifier)) {
      continue;
    }
    const specifier = stmt.moduleSpecifier.text;
    if (ts.isImportDeclaration(stmt)) {
      const defaultName = stmt.importClause?.name?.text ?? null;
      const namedBindings: string[] = [];
      const bindings = stmt.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          namedBindings.push((element.propertyName ?? element.name).text);
        }
      }
      results.push({ defaultName, kind: 'import', namedBindings, specifier });
    } else {
      const namedBindings: string[] = [];
      if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const element of stmt.exportClause.elements) {
          namedBindings.push((element.propertyName ?? element.name).text);
        }
      }
      results.push({
        defaultName: null,
        kind: 'export',
        namedBindings,
        specifier,
      });
    }
  }

  return results;
}

function loadCachedWorkspacePlateExports(repoRoot: string) {
  const cachePath = path.join(
    resolveWwwCacheDir(APP_ROOT),
    'plate-public-exports.json'
  );
  const anchorFiles = [
    'tooling/scripts/plate-public-exports.mjs',
    'tooling/scripts/plate-public-exports/resolve.mjs',
    'tooling/scripts/plate-public-exports/summarize-file.mjs',
    'packages/platejs/package.json',
    'packages/platejs/scripts/subpath-source-map.json',
  ];

  const statEntry = (relPath: string) => {
    try {
      const st = statSync(path.join(repoRoot, relPath));
      return `${st.size}:${st.mtimeMs}`;
    } catch {
      return null;
    }
  };

  if (existsSync(cachePath)) {
    try {
      const stamp = JSON.parse(readFileSync(cachePath, 'utf-8')) as {
        exportsByEntrypoint?: Record<string, string[]>;
        schemaVersion?: number;
        stats?: Record<string, string>;
      };
      if (
        stamp.schemaVersion === PLATE_EXPORTS_CACHE_SCHEMA_VERSION &&
        stamp.stats &&
        stamp.exportsByEntrypoint
      ) {
        let fresh = true;
        for (const relPath of anchorFiles) {
          if (statEntry(relPath) !== stamp.stats[relPath]) {
            fresh = false;
            break;
          }
        }
        if (fresh) {
          for (const [relPath, expectedStat] of Object.entries(stamp.stats)) {
            if (statEntry(relPath) !== expectedStat) {
              fresh = false;
              break;
            }
          }
        }
        if (fresh) {
          return new Map(
            Object.entries(stamp.exportsByEntrypoint).map(([spec, names]) => [
              spec,
              new Set(names),
            ])
          );
        }
      }
    } catch {
      // Rebuild on malformed cache.
    }
  }

  const { exportsByEntrypoint, readFiles } =
    collectWorkspacePlateExportsWithMeta(repoRoot);
  const stats: Record<string, string> = {};
  for (const relPath of new Set([...anchorFiles, ...readFiles])) {
    const value = statEntry(relPath);
    if (value !== null) stats[relPath] = value;
  }

  try {
    mkdirSync(path.dirname(cachePath), { recursive: true });
    const tempPath = `${cachePath}.${process.pid}.tmp`;
    writeFileSync(
      tempPath,
      `${JSON.stringify({
        exportsByEntrypoint: Object.fromEntries(
          [...exportsByEntrypoint].map(([spec, names]) => [spec, [...names]])
        ),
        schemaVersion: PLATE_EXPORTS_CACHE_SCHEMA_VERSION,
        stats,
      })}\n`
    );
    renameSync(tempPath, cachePath);
  } catch {
    // Cache writes are best-effort.
  }

  return exportsByEntrypoint;
}

function extractCodeFences(markdown: string) {
  const fences: Array<{ code: string; meta: string }> = [];
  let activeFence: string | null = null;
  let activeMeta = '';
  let lines: string[] = [];

  for (const line of markdown.split('\n')) {
    const match = FENCE_OPEN_REGEX.exec(line);
    const marker = match?.[1];

    if (!activeFence) {
      if (marker) {
        activeFence = marker;
        activeMeta = (match?.[2] ?? '').trim();
        lines = [];
      }
      continue;
    }

    if (
      marker &&
      marker.startsWith(activeFence[0]) &&
      marker.length >= activeFence.length &&
      (match?.[2] ?? '').trim() === ''
    ) {
      if (CODE_LANG_REGEX.test(activeMeta)) {
        fences.push({ code: lines.join('\n'), meta: activeMeta });
      }
      activeFence = null;
      activeMeta = '';
      lines = [];
      continue;
    }

    lines.push(line);
  }

  return fences;
}

async function collectMarkdownFiles(dir: string, out: string[] = []) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectMarkdownFiles(fullPath, out);
    } else if (entry.name.endsWith('.md') || entry.name.endsWith('.mdx')) {
      out.push(fullPath);
    }
  }
  return out;
}

let cachedSkillMdFiles: string[] | undefined;

async function getSkillMdFiles(): Promise<string[]> {
  if (!cachedSkillMdFiles) {
    cachedSkillMdFiles = await collectMarkdownFiles(SKILLS_PLATE_DIR);
    await Promise.all(cachedSkillMdFiles.map((file) => readCachedFile(file)));
  }
  return cachedSkillMdFiles;
}

async function checkPlateDocCodeImports() {
  const symbolsByEntrypoint = loadCachedWorkspacePlateExports(REPO_ROOT);

  const allDocFiles = await getContentMdxFiles();
  const docFiles = allDocFiles.filter((fullPath) => {
    const rel = path.relative(CONTENT_DIR, fullPath).replaceAll('\\', '/');
    return !ARCHIVE_DOC_PREFIX_REGEX.test(rel);
  });
  const skillFiles = await getSkillMdFiles();
  const findings: string[] = [];

  for (const fullPath of [...docFiles, ...skillFiles]) {
    const rel = path.relative(REPO_ROOT, fullPath).replaceAll('\\', '/');
    const source = await readCachedFile(fullPath);

    for (const { code, meta } of extractCodeFences(source)) {
      if (/\bdont\b/.test(meta)) continue;

      const specs =
        extractFenceImportsFast(code) ?? (await extractFenceImportsTs(code));

      for (const stmt of specs) {
        const { specifier } = stmt;

        if (specifier.startsWith(REMOVED_REGISTRY_KIT_PREFIX)) {
          findings.push(
            `${rel}: removed v53 registry kit import "${specifier}" (use "@/components/editor/<name>")`
          );
          continue;
        }

        if (LEGACY_UDECODE_PLATE_REGEX.test(specifier)) {
          findings.push(
            `${rel}: legacy "@udecode/plate*" import "${specifier}" (use "platejs" subpaths)`
          );
          continue;
        }

        if (
          (specifier !== 'platejs' && !specifier.startsWith('platejs/')) ||
          specifier === 'platejs/package.json'
        ) {
          continue;
        }

        const exportedSymbols = symbolsByEntrypoint.get(specifier);
        if (!exportedSymbols) {
          findings.push(`${rel}: unknown platejs entrypoint "${specifier}"`);
          continue;
        }

        if (
          stmt.kind === 'import' &&
          stmt.defaultName &&
          !exportedSymbols.has('default')
        ) {
          findings.push(
            `${rel}: "${specifier}" has no default export ("${stmt.defaultName}")`
          );
        }

        for (const importedName of stmt.namedBindings) {
          if (!exportedSymbols.has(importedName)) {
            findings.push(
              `${rel}: "${importedName}" is not exported from "${specifier}"`
            );
          }
        }
      }
    }
  }

  assert(
    findings.length === 0,
    `Plate docs/skills import-export parity check found ${findings.length} violation(s):\n${findings
      .map((line) => `- ${line}`)
      .join('\n')}`
  );
}

async function collectSourceFiles(
  dir: string,
  extensions: readonly string[],
  out: string[] = []
) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectSourceFiles(fullPath, extensions, out);
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      out.push(fullPath);
    }
  }
  return out;
}

async function checkPlateRegistryRefs() {
  const knownItems = new Set(registry.items.map((item) => item.name));
  const allDocFiles = await getContentMdxFiles();
  const enDocFiles = allDocFiles.filter((fullPath) => {
    const rel = path.relative(CONTENT_DIR, fullPath).replaceAll('\\', '/');
    return !rel.endsWith('.cn.mdx') && !ARCHIVE_DOC_PREFIX_REGEX.test(rel);
  });
  const skillFiles = await getSkillMdFiles();
  const cliCodemodFiles = await collectSourceFiles(CLI_CODEMOD_DIR, ['.ts']);
  const findings: string[] = [];

  for (const fullPath of [...enDocFiles, ...skillFiles, ...cliCodemodFiles]) {
    const rel = path.relative(REPO_ROOT, fullPath).replaceAll('\\', '/');
    const source = await readCachedFile(fullPath);

    for (const [lineIndex, line] of source.split('\n').entries()) {
      for (const match of line.matchAll(PLATE_REGISTRY_ITEM_REGEX)) {
        const itemName = match[1];
        if (!knownItems.has(itemName)) {
          findings.push(
            `${rel}:${lineIndex + 1}: references unknown Plate registry item "@plate/${itemName}"`
          );
        }
      }
    }
  }

  assert(
    findings.length === 0,
    `Plate registry item reference check found ${findings.length} violation(s):\n${findings
      .map((line) => `- ${line}`)
      .join('\n')}`
  );
}

async function checkWorkflowDocsProbes(sourceUrls: Set<string>) {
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

const SKILL_ENTRY_MAX_BYTES = 5 * 1024;
const SKILL_REFERENCE_MAX_BYTES = Math.round(4.5 * 1024);
const SKILL_TOTAL_MAX_BYTES = 24 * 1024;

async function checkSkillByteBudgets() {
  const findings: string[] = [];
  let totalBytes = 0;

  const entryPath = path.join(SKILLS_PLATE_DIR, 'SKILL.md');
  const entrySource = await readCachedFile(entryPath);
  const entryBytes = Buffer.byteLength(entrySource, 'utf-8');
  totalBytes += entryBytes;

  if (entryBytes > SKILL_ENTRY_MAX_BYTES) {
    findings.push(
      `skills/plate/SKILL.md is ${entryBytes} bytes (max ${SKILL_ENTRY_MAX_BYTES} bytes)`
    );
  }

  const refsDir = path.join(SKILLS_PLATE_DIR, 'references');
  const rawRefEntries = await fs.readdir(refsDir, { withFileTypes: true });
  const refEntries = rawRefEntries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of refEntries) {
    const refPath = path.join(refsDir, entry.name);
    const refSource = await readCachedFile(refPath);
    const refBytes = Buffer.byteLength(refSource, 'utf-8');
    totalBytes += refBytes;

    if (refBytes > SKILL_REFERENCE_MAX_BYTES) {
      findings.push(
        `skills/plate/references/${entry.name} is ${refBytes} bytes (max ${SKILL_REFERENCE_MAX_BYTES} bytes)`
      );
    }
  }

  if (totalBytes > SKILL_TOTAL_MAX_BYTES) {
    findings.push(
      `skills/plate/ total is ${totalBytes} bytes (max ${SKILL_TOTAL_MAX_BYTES} bytes)`
    );
  }

  assert(
    findings.length === 0,
    `Plate consumer skill byte-budget check found ${findings.length} violation(s):\n${findings
      .map((line) => `- ${line}`)
      .join('\n')}`
  );
}

const isMain = () => {
  if (!process.argv[1]) return false;
  try {
    return (
      realpathSync(path.resolve(process.argv[1])) === realpathSync(SCRIPT_PATH)
    );
  } catch {
    return path.resolve(process.argv[1]) === SCRIPT_PATH;
  }
};

if (isMain()) {
  try {
    if (process.argv.includes('--ensure-source')) {
      ensureDocsSource();
    }

    const sourcePaths = [...new Set(await getGeneratedSourcePaths())];
    const sourceRoutes = getSourceRoutes(sourcePaths);
    const docsMeta = await readDocsMeta();

    checkDocsMetaOverlay(docsMeta);
    checkNavRoutes(docsMeta, sourceRoutes.en);
    await checkWorkflowDocsProbes(sourceRoutes.en);
    await checkCnAppOnlyDocsRoutes();
    await checkChineseRoutes(sourceRoutes);
    checkChineseFallbackDocRoutes(sourceRoutes);
    checkChinesePagerHrefLookup();
    await checkPackageDocs();
    await checkDocsAnchors(sourcePaths);
    await checkPlateDocsHouseStyle(docsMeta, sourceRoutes.en);
    await checkPlateDocCodeImports();
    await checkPlateRegistryRefs();
    await checkSkillByteBudgets();

    if (process.argv.includes('--with-color-reads')) {
      const docsByRelPath = new Map<string, string>();
      for (const [absPath, content] of fileSourceCache) {
        const rel = path.relative(REPO_ROOT, absPath).replaceAll('\\', '/');
        docsByRelPath.set(rel, content);
      }
      await checkDocsColorReads({ docsByRelPath, repoRoot: REPO_ROOT });
    }

    console.info('Docs source parity check passed.');
  } catch (error) {
    console.error(
      `Docs source parity check failed: ${error instanceof Error ? error.message : String(error)}`
    );
    console.error(
      'Invariant: EN/CN docs routes, navigation meta, anchors, house style, and platejs/* code-fence imports must match live workspace source.'
    );
    console.error(
      'Fix: repair the flagged docs file or manifest (run `pnpm --filter www api-reference` if exports changed) and rerun `pnpm --filter www typecheck`.'
    );
    process.exit(1);
  }
}
