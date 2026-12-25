import { execFileSync } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import matter from 'gray-matter';

import { createPlateRegistry } from '@/registry/registry';
import type { SidebarNavItem } from '@/types/nav';

import {
  computeDocsSourceInputHash,
  isDocsSourceFresh,
  readDocsFiles,
  resolveWwwCacheDir,
  writeDocsSourceStamp,
} from './docs-source-freshness.mjs';

export const APP_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..'
);
export const REPO_ROOT = path.resolve(APP_ROOT, '../..');
export const CONTENT_DIR = path.join(REPO_ROOT, 'content/docs');
export const SKILLS_PLATE_DIR = path.join(REPO_ROOT, 'skills/plate');
export const META_FILE = path.join(CONTENT_DIR, 'meta.json');
export const PRO_META_FILE = path.join(CONTENT_DIR, 'pro/meta.json');

export const DOCS_HREF_REGEX = /^\/docs(?:\/|$)/;
export const CN_DOCS_PREFIX_REGEX = /^\/cn(?=\/docs)/;
export const HASH_OR_QUERY_REGEX = /[#?].*$/;
export const META_PAGE_HREF_REGEX = /\]\(([^)]+)\)$/;
export const TRAILING_SLASH_REGEX = /\/$/;
export const CODE_FENCE_REGEX = /^\s*(?:```|~~~)/;
export const ARCHIVE_DOC_PREFIX_REGEX = /^(?:changelog|releases|migration)\//;

export const registry = createPlateRegistry();

export const appOnlyDocsRoutes = new Set([
  '/docs/api',
  '/docs/examples',
  '/docs/examples/server-side',
  '/docs/examples/html-export',
  '/docs/plugins',
]);

export type DocsMeta = {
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

export const fileSourceCache = new Map<string, string>();
const parsedMatterCache = new Map<string, matter.GrayMatterFile<string>>();
let cachedContentMdxFiles: string[] | undefined;
let cachedSkillMdFiles: string[] | undefined;

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

export function normalizeDocsHref(href: string) {
  return (
    href.replace(HASH_OR_QUERY_REGEX, '').replace(TRAILING_SLASH_REGEX, '') ||
    '/docs'
  );
}

export function collectDocsHrefs(
  items: SidebarNavItem[],
  hrefs = new Set<string>()
) {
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

export function collectMetaPageHrefs(pages: string[] = []) {
  const hrefs = new Set<string>();

  for (const page of pages) {
    const href = page.match(META_PAGE_HREF_REGEX)?.[1];

    if (href && DOCS_HREF_REGEX.test(href)) {
      hrefs.add(normalizeDocsHref(href));
    }
  }

  return hrefs;
}

export function withoutCodeFences(lines: string[]) {
  let fenced = false;

  return lines.map((line) => {
    if (CODE_FENCE_REGEX.test(line)) {
      fenced = !fenced;
      return '';
    }

    return fenced ? '' : line;
  });
}

export async function readCachedFile(filePath: string): Promise<string> {
  const cached = fileSourceCache.get(filePath);
  if (cached !== undefined) return cached;
  const content = await fs.readFile(filePath, 'utf-8');
  fileSourceCache.set(filePath, content);
  return content;
}

export function parseMatterCached(filePath: string, source: string) {
  const cached = parsedMatterCache.get(filePath);
  if (cached) return cached;
  const parsed = matter(source);
  parsedMatterCache.set(filePath, parsed);
  return parsed;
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

export async function getContentMdxFiles(): Promise<string[]> {
  if (!cachedContentMdxFiles) {
    cachedContentMdxFiles = await getMdxFiles(CONTENT_DIR);
    await Promise.all(
      cachedContentMdxFiles.map((file) => readCachedFile(file))
    );
  }
  return cachedContentMdxFiles;
}

export async function collectSourceFiles(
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

export async function getSkillMdFiles(): Promise<string[]> {
  if (!cachedSkillMdFiles) {
    cachedSkillMdFiles = await collectSourceFiles(SKILLS_PLATE_DIR, [
      '.md',
      '.mdx',
    ]);
    await Promise.all(cachedSkillMdFiles.map((file) => readCachedFile(file)));
  }
  return cachedSkillMdFiles;
}

function resolveFumadocsBin() {
  const appBin = path.join(APP_ROOT, 'node_modules/.bin/fumadocs-mdx');
  if (existsSync(appBin)) return appBin;
  const rootBin = path.join(REPO_ROOT, 'node_modules/.bin/fumadocs-mdx');
  if (existsSync(rootBin)) return rootBin;
  return 'fumadocs-mdx';
}

export function ensureDocsSource() {
  const cacheDir = resolveWwwCacheDir(APP_ROOT);
  const docsFiles = readDocsFiles(CONTENT_DIR);
  const mdxFiles: string[] = [];
  for (const { buf, relPath } of docsFiles) {
    const absPath = path.join(CONTENT_DIR, relPath);
    fileSourceCache.set(absPath, buf.toString('utf-8'));
    if (relPath.endsWith('.mdx')) {
      mdxFiles.push(absPath);
    }
  }
  cachedContentMdxFiles = mdxFiles;

  const inputHash = computeDocsSourceInputHash(APP_ROOT, {
    asyncDocs: false,
    codeHighlight: process.env.PLATE_WWW_CODE_HIGHLIGHT === '1',
    disableCodeHighlight: process.env.PLATE_WWW_DISABLE_CODE_HIGHLIGHT === '1',
    docsFiles,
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
