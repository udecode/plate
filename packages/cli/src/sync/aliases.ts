import fs from 'node:fs/promises';
import path from 'node:path';

import type { ComponentsJson } from './schemas';

export type ResolvedAliases = Readonly<{
  componentsDir: string;
  componentsImport: string;
  hooksDir: string;
  hooksImport: string;
  libDir: string;
  libImport: string;
  uiDir: string;
  uiImport: string;
  utilsImport: string;
}>;

function stripJsonc(raw: string): string {
  let out = '';
  let inString = false;
  let quote = '';
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < raw.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      inString = true;
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < raw.length && raw[i] !== '\n') i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i + 1 < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) {
        i += 1;
      }
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out.replaceAll(/,\s*([}\]])/g, '$1');
}

async function dirExists(dirPath: string): Promise<boolean> {
  try {
    const stats = await fs.stat(dirPath);
    return stats.isDirectory();
  } catch {
    return false;
  }
}

export async function resolveAtAliasPrefix(cwd: string): Promise<string> {
  for (const configName of ['tsconfig.json', 'jsconfig.json']) {
    const configPath = path.join(cwd, configName);
    try {
      const raw = await fs.readFile(configPath, 'utf-8');
      const parsed = JSON.parse(stripJsonc(raw)) as {
        compilerOptions?: {
          baseUrl?: string;
          paths?: Record<string, string[]>;
        };
      };
      const target = parsed.compilerOptions?.paths?.['@/*']?.[0];
      if (typeof target === 'string' && target.length > 0) {
        const baseUrl = parsed.compilerOptions?.baseUrl ?? '.';
        const combined = path.posix
          .normalize(
            path.posix.join(
              baseUrl.replaceAll('\\', '/'),
              target.replaceAll('\\', '/').replace(/\/?\*$/, '')
            )
          )
          .replace(/^\.\/?/, '')
          .replace(/\/+$/, '');
        return combined === '.' ? '' : combined;
      }
    } catch {
      // Ignore missing or unparseable tsconfig/jsconfig and fall back to layout detection.
    }
  }

  if (await dirExists(path.join(cwd, 'src'))) {
    return 'src';
  }
  if (
    (await dirExists(path.join(cwd, 'components'))) ||
    (await dirExists(path.join(cwd, 'app')))
  ) {
    return '';
  }

  return 'src';
}

function joinRelPrefix(prefix: string, suffix: string): string {
  const cleanPrefix = prefix.replace(/^\/+|\/+$/g, '');
  const cleanSuffix = suffix.replace(/^\/+/, '');
  return cleanPrefix ? `${cleanPrefix}/${cleanSuffix}` : cleanSuffix;
}

function aliasToDir(
  alias: string | undefined,
  fallbackSuffix: string,
  atPrefix: string
): string {
  if (!alias) return joinRelPrefix(atPrefix, fallbackSuffix);
  if (alias.startsWith('@/')) {
    return joinRelPrefix(atPrefix, alias.slice(2));
  }
  if (alias.startsWith('~/')) {
    return alias.slice(2).replace(/^\/+/, '');
  }
  return alias.replace(/^\.\//, '').replace(/^\/+/, '');
}

export function resolveAliases(
  componentsConfig: ComponentsJson | null,
  atPrefix = 'src'
): ResolvedAliases {
  const aliases = componentsConfig?.aliases;
  return {
    componentsDir: aliasToDir(aliases?.components, 'components', atPrefix),
    componentsImport: aliases?.components ?? '@/components',
    hooksDir: aliasToDir(aliases?.hooks, 'hooks', atPrefix),
    hooksImport: aliases?.hooks ?? '@/hooks',
    libDir: aliasToDir(aliases?.lib, 'lib', atPrefix),
    libImport: aliases?.lib ?? '@/lib',
    uiDir: aliasToDir(aliases?.ui, 'components/ui', atPrefix),
    uiImport: aliases?.ui ?? '@/components/ui',
    utilsImport: aliases?.utils ?? '@/lib/utils',
  };
}
