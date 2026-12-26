import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { LRUCache } from 'lru-cache';
import type { RegistryItemFile } from 'shadcn/schema';

const SHIKI_CACHE_VERSION =
  'shiki-v2:1.10.1:github-light-aa:github-dark:line-numbers-v1';

const highlightCache = new LRUCache<string, string>({
  max: 4000,
  ttl: 1000 * 60 * 60,
});

let shikiPromise: Promise<typeof import('shiki')> | null = null;
let shikiCacheDir: string | null | undefined;

function getShikiModule() {
  if (!shikiPromise) {
    shikiPromise = import('shiki');
  }
  return shikiPromise;
}

function resolveShikiDiskCacheDir(): string | null {
  if (shikiCacheDir !== undefined) return shikiCacheDir;
  if (
    process.env.VERCEL ||
    process.env.VERCEL_ENV ||
    process.env.PLATE_WWW_SHIKI_DISK_CACHE === '0'
  ) {
    shikiCacheDir = null;
    return null;
  }

  try {
    const cwd = process.cwd();
    const directPkg = path.join(
      /* turbopackIgnore: true */
      cwd,
      'package.json'
    );
    const localHighlightFile = path.join(
      /* turbopackIgnore: true */
      cwd,
      'src/lib/highlight-code.ts'
    );
    const nestedAppPkg = path.join(
      /* turbopackIgnore: true */
      cwd,
      'apps/www/package.json'
    );
    const appDir = existsSync(
      /* turbopackIgnore: true */
      localHighlightFile
    )
      ? cwd
      : existsSync(
            /* turbopackIgnore: true */
            directPkg
          ) &&
          existsSync(
            /* turbopackIgnore: true */
            nestedAppPkg
          )
        ? path.join(
            /* turbopackIgnore: true */
            cwd,
            'apps/www'
          )
        : cwd;
    const dir = path.join(
      /* turbopackIgnore: true */
      appDir,
      'node_modules/.cache/plate-www/shiki-v1'
    );
    mkdirSync(
      /* turbopackIgnore: true */
      dir,
      { recursive: true }
    );
    shikiCacheDir = dir;
    return dir;
  } catch {
    shikiCacheDir = null;
    return null;
  }
}

function readDiskHighlight(cacheKey: string): string | null {
  const dir = resolveShikiDiskCacheDir();
  if (!dir) return null;

  try {
    const filePath = path.join(
      /* turbopackIgnore: true */
      dir,
      `${cacheKey}.html`
    );
    if (
      !existsSync(
        /* turbopackIgnore: true */
        filePath
      )
    ) {
      return null;
    }
    return readFileSync(
      /* turbopackIgnore: true */
      filePath,
      'utf-8'
    );
  } catch {
    return null;
  }
}

function writeDiskHighlight(cacheKey: string, html: string) {
  const dir = resolveShikiDiskCacheDir();
  if (!dir) return;

  try {
    const filePath = path.join(
      /* turbopackIgnore: true */
      dir,
      `${cacheKey}.html`
    );
    const tmpPath = `${filePath}.${process.pid}.${Math.random().toString(16).slice(2, 8)}.tmp`;
    writeFileSync(
      /* turbopackIgnore: true */
      tmpPath,
      html,
      'utf-8'
    );
    renameSync(
      /* turbopackIgnore: true */
      tmpPath,
      filePath
    );
  } catch {
    // Ignore read-only filesystem or cross-worker rename races.
  }
}

function getLanguageFromFilePath(filePath?: string) {
  const extension = filePath?.split('.').pop();

  switch (extension) {
    case 'css':
    case 'json':
    case 'ts':
    case 'tsx': {
      return extension;
    }
    case 'js':
    case 'jsx': {
      return extension;
    }
    default: {
      return 'tsx';
    }
  }
}

export async function highlightCode(code: string, language = 'tsx') {
  const cacheKey = createHash('sha256')
    .update(`${SHIKI_CACHE_VERSION}:${language}\0${code}`)
    .digest('hex');
  const cached = highlightCache.get(cacheKey);

  if (cached) {
    return cached;
  }

  const diskCached = readDiskHighlight(cacheKey);
  if (diskCached !== null) {
    highlightCache.set(cacheKey, diskCached);
    return diskCached;
  }

  const { codeToHtml } = await getShikiModule();
  const html = await codeToHtml(code, {
    colorReplacements: {
      'github-light': {
        '#22863a': '#116329',
        '#d73a49': '#cf222e',
        '#e36209': '#953800',
      },
    },
    lang: language,
    themes: {
      dark: 'github-dark',
      light: 'github-light',
    },
    transformers: [
      {
        pre(node) {
          node.properties.class =
            'no-scrollbar min-w-0 overflow-x-auto overflow-y-auto overscroll-x-contain overscroll-y-auto px-4 py-3.5 outline-none has-[[data-highlighted-line]]:px-0 has-[[data-line-numbers]]:px-0 has-[[data-slot=tabs]]:p-0 !bg-transparent';
        },
        code(node) {
          node.properties['data-line-numbers'] = '';
        },
        line(node) {
          node.properties['data-line'] = '';
        },
      },
    ],
  });

  highlightCache.set(cacheKey, html);
  writeDiskHighlight(cacheKey, html);

  return html;
}

export async function highlightFiles(files?: RegistryItemFile[]) {
  if (!files) {
    return null;
  }

  return await Promise.all(
    files.map(async (file) => ({
      ...file,
      highlightedContent:
        typeof file.content === 'string'
          ? await highlightCode(
              file.content,
              getLanguageFromFilePath(file.path)
            )
          : '',
    }))
  );
}
