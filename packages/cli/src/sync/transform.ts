import path from 'node:path';

import { assertSafeRelativePath } from '../shared/safe-path';
import {
  resolveAliases,
  type ResolvedAliases,
  resolveAtAliasPrefix,
} from './aliases';
import { transformIcons } from './icons';
import type { ComponentsJson, ShadcnRegistryItem } from './schemas';

export { resolveAliases, type ResolvedAliases, resolveAtAliasPrefix };

const SHADCN_TRANSFORMED_CODE_EXT_REGEX = /\.(?:[cm]?[jt]sx?)$/i;
const LEADING_WHITESPACE_CHAR_REGEX = /[\s\u0085\u200B]/;
const LINE_BREAK_CHAR_REGEX = /[\n\r\u2028\u2029]/;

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
