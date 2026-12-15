import fs from 'node:fs/promises';
import path from 'node:path';

import { assertSafeRelativePath } from '../shared/safe-path';
import type { ComponentsJson, ShadcnRegistryItem } from './schemas';

const ICON_LIBRARY_PACKAGES: Record<string, string> = {
  hugeicons: '@hugeicons/core-free-icons',
  lucide: 'lucide-react',
  phosphor: '@phosphor-icons/react',
  remixicon: '@remixicon/react',
  tabler: '@tabler/icons-react',
};

const ICON_PLACEHOLDER_IMPORT_REGEX =
  /import\s*\{\s*IconPlaceholder\s*\}\s*from\s*['"]@\/components\/icon-placeholder['"];?\n?/;
const ICON_LIBRARY_ATTR_REGEX =
  /[ \t]*(?:lucide|tabler|hugeicons|phosphor|remixicon)="[^"]*"/g;
const SHADCN_TRANSFORMED_CODE_EXT_REGEX = /\.(?:[cm]?[jt]sx?)$/i;
const LEADING_WHITESPACE_CHAR_REGEX = /[\s\u0085\u200B]/;
const LINE_BREAK_CHAR_REGEX = /[\n\r\u2028\u2029]/;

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

/**
 * Quote- and brace-aware scanner for `<IconPlaceholder ... />` tags so arrow
 * functions inside JSX props (e.g. `onClick={() => ...}`) never truncate the tag.
 */
function replaceIconPlaceholderTags(
  content: string,
  replacer: (fullMatch: string, attrsBlock: string, closing: string) => string
): string {
  const marker = '<IconPlaceholder';
  let result = '';
  let cursor = 0;

  while (cursor < content.length) {
    const start = content.indexOf(marker, cursor);
    if (start === -1) {
      result += content.slice(cursor);
      break;
    }

    const afterName = content[start + marker.length];
    if (afterName && /[A-Za-z0-9_$]/.test(afterName)) {
      result += content.slice(cursor, start + marker.length);
      cursor = start + marker.length;
      continue;
    }

    result += content.slice(cursor, start);

    let i = start + marker.length;
    let braceDepth = 0;
    let inQuote: string | null = null;
    let tagEnd = -1;
    let closing = '/>';

    while (i < content.length) {
      const ch = content[i];

      if (inQuote) {
        if (ch === '\\' && i + 1 < content.length) {
          i += 2;
          continue;
        }
        if (ch === inQuote) {
          inQuote = null;
        }
        i += 1;
        continue;
      }

      if (ch === '"' || ch === "'" || ch === '`') {
        inQuote = ch;
        i += 1;
        continue;
      }

      if (ch === '{') {
        braceDepth += 1;
        i += 1;
        continue;
      }

      if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        i += 1;
        continue;
      }

      if (braceDepth === 0) {
        if (ch === '/' && content[i + 1] === '>') {
          tagEnd = i + 2;
          closing = '/>';
          break;
        }
        if (ch === '>') {
          tagEnd = i + 1;
          closing = '>';
          break;
        }
      }

      i += 1;
    }

    if (tagEnd === -1) {
      throw new Error(
        `Unterminated <IconPlaceholder> JSX tag near offset ${start}.`
      );
    }

    const fullMatch = content.slice(start, tagEnd);
    const attrsBlock = content.slice(
      start + marker.length,
      tagEnd - closing.length
    );
    result += replacer(fullMatch, attrsBlock, closing);
    cursor = tagEnd;
  }

  return result;
}

function transformIcons(content: string, iconLibrary: string): string {
  if (!content.includes('IconPlaceholder')) {
    return content;
  }

  const pkg = ICON_LIBRARY_PACKAGES[iconLibrary];
  if (!pkg) {
    throw new Error(
      `Unsupported iconLibrary "${iconLibrary}" for IconPlaceholder transform. Supported: ${Object.keys(ICON_LIBRARY_PACKAGES).join(', ')}.`
    );
  }

  const iconNames = new Set<string>();
  const attrPattern = new RegExp(`\\b${iconLibrary}="([^"]+)"`);
  let out = replaceIconPlaceholderTags(
    content,
    (fullMatch, attrsBlock, closing) => {
      const match = attrPattern.exec(attrsBlock);
      if (!match?.[1]) {
        throw new Error(
          `IconPlaceholder element is missing "${iconLibrary}" attribute: ${fullMatch}`
        );
      }
      iconNames.add(match[1]);
      const rest = attrsBlock.replace(ICON_LIBRARY_ATTR_REGEX, '');
      const normalizedRest = rest.trim() === '' ? ' ' : rest;

      if (iconLibrary === 'hugeicons') {
        const hasStrokeWidth = /\bstrokeWidth=/.test(rest);
        const strokeProp = hasStrokeWidth ? '' : ' strokeWidth={2}';
        return `<HugeiconsIcon icon={${match[1]}}${strokeProp}${normalizedRest}${closing}`;
      }

      return `<${match[1]}${normalizedRest}${closing}`;
    }
  );

  if (ICON_PLACEHOLDER_IMPORT_REGEX.test(out)) {
    const sortedIcons = [...iconNames].sort().join(', ');
    let replacement = '';
    if (sortedIcons.length > 0) {
      replacement =
        iconLibrary === 'hugeicons'
          ? `import { HugeiconsIcon } from '@hugeicons/react';\nimport { ${sortedIcons} } from '${pkg}';\n`
          : `import { ${sortedIcons} } from '${pkg}';\n`;
    }
    out = out.replace(ICON_PLACEHOLDER_IMPORT_REGEX, replacement);
  }

  if (out.includes('IconPlaceholder')) {
    throw new Error(
      `Unresolved IconPlaceholder remained after transforming for iconLibrary "${iconLibrary}".`
    );
  }

  return out;
}

export function transformRegistryFileContent(
  rawContent: string,
  componentsConfig: ComponentsJson | null,
  preResolvedAliases?: ResolvedAliases
): string {
  if (componentsConfig?.tsx === false) {
    throw new Error(
      'plate sync currently requires TypeScript projects (tsx: true in components.json).'
    );
  }

  const aliases = preResolvedAliases ?? resolveAliases(componentsConfig);
  const iconLibrary = componentsConfig?.iconLibrary ?? 'lucide';

  let out = rawContent;
  out = out.replaceAll(
    /(['"])@\/registry\/components\/editor\//g,
    `$1${aliases.componentsImport}/editor/`
  );
  out = out.replaceAll(
    /(['"])@\/registry\/bases\/[^/'"]+\/ui\//g,
    `$1${aliases.uiImport}/`
  );
  out = out.replaceAll(/(['"])@\/components\/ui\//g, `$1${aliases.uiImport}/`);
  out = out.replaceAll(/(['"])@\/registry\/lib\//g, `$1${aliases.libImport}/`);
  out = out.replaceAll(
    /(['"])@\/registry\/hooks\//g,
    `$1${aliases.hooksImport}/`
  );
  out = out.replaceAll(
    /(\bfrom\s+)(['"])@\/(?:registry\/)?lib\/utils\2/g,
    `$1$2${aliases.utilsImport}$2`
  );

  return transformIcons(out, iconLibrary);
}

function stripLeadingJsTsTrivia(content: string): string {
  let i = content.codePointAt(0) === 0xfe_ff ? 1 : 0;

  if (content.startsWith('#!', i)) {
    while (i < content.length && !LINE_BREAK_CHAR_REGEX.test(content[i])) {
      i += 1;
    }
  }

  while (i < content.length) {
    if (LEADING_WHITESPACE_CHAR_REGEX.test(content[i])) {
      i += 1;
      continue;
    }

    if (content.startsWith('//', i)) {
      i += 2;
      while (i < content.length && !LINE_BREAK_CHAR_REGEX.test(content[i])) {
        i += 1;
      }
      continue;
    }

    if (content.startsWith('/*', i)) {
      const end = content.indexOf('*/', i + 2);
      if (end === -1) {
        return content;
      }
      i = end + 2;
      continue;
    }

    break;
  }

  return content.slice(i);
}

export function matchesShadcnStrippedLeadingTrivia(
  relPath: string,
  localContent: string,
  referenceContent: string
): boolean {
  if (!SHADCN_TRANSFORMED_CODE_EXT_REGEX.test(relPath)) {
    return false;
  }

  const stripped = stripLeadingJsTsTrivia(referenceContent);

  return (
    stripped.length > 0 &&
    stripped !== referenceContent &&
    localContent === stripped
  );
}

function normalizeOverrideDir(rawDir: string): string {
  const trimmed = rawDir.trim().replaceAll('\\', '/');
  if (trimmed === '.' || trimmed === './') {
    return '';
  }
  let normalized = trimmed;
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  normalized = normalized.replace(/\/+$/, '');
  if (!normalized || normalized === '.') {
    return '';
  }
  return assertSafeRelativePath(normalized);
}

export function resolveRegistryTargetPath(
  file: ShadcnRegistryItem['files'][number],
  componentsConfig: ComponentsJson | null,
  overrideDir?: string,
  atPrefix = 'src',
  preResolvedAliases?: ResolvedAliases
): string {
  const aliases =
    preResolvedAliases ?? resolveAliases(componentsConfig, atPrefix);
  const rawTarget = file.target?.trim();

  if (overrideDir !== undefined) {
    const base = normalizeOverrideDir(overrideDir);
    const stripped = rawTarget
      ? rawTarget
          .replace(/^@(?:components|ui|lib|hooks)\//, '')
          .replace(/^~\//, '')
      : file.path.replace(/^src\/registry\//, '').replace(/^registry\//, '');
    return assertSafeRelativePath(base ? `${base}/${stripped}` : stripped);
  }

  if (rawTarget) {
    if (rawTarget.startsWith('~/')) {
      return assertSafeRelativePath(rawTarget.slice(2));
    }
    if (rawTarget.startsWith('@components/')) {
      return assertSafeRelativePath(
        `${aliases.componentsDir}/${rawTarget.slice('@components/'.length)}`
      );
    }
    if (rawTarget.startsWith('@ui/')) {
      return assertSafeRelativePath(
        `${aliases.uiDir}/${rawTarget.slice('@ui/'.length)}`
      );
    }
    if (rawTarget.startsWith('@lib/')) {
      return assertSafeRelativePath(
        `${aliases.libDir}/${rawTarget.slice('@lib/'.length)}`
      );
    }
    if (rawTarget.startsWith('@hooks/')) {
      return assertSafeRelativePath(
        `${aliases.hooksDir}/${rawTarget.slice('@hooks/'.length)}`
      );
    }
    return assertSafeRelativePath(rawTarget);
  }

  const normalizedSource = file.path
    .replace(/^src\/registry\//, '')
    .replace(/^registry\//, '');
  const baseName = path.posix.basename(normalizedSource);

  switch (file.type) {
    case 'registry:ui': {
      return assertSafeRelativePath(`${aliases.uiDir}/${baseName}`);
    }
    case 'registry:hook': {
      return assertSafeRelativePath(`${aliases.hooksDir}/${baseName}`);
    }
    case 'registry:lib': {
      return assertSafeRelativePath(`${aliases.libDir}/${baseName}`);
    }
    case 'registry:component': {
      return assertSafeRelativePath(`${aliases.componentsDir}/${baseName}`);
    }
    default: {
      return assertSafeRelativePath(normalizedSource);
    }
  }
}
