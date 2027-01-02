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

const ALIAS_IMPORT_REGEX =
  /(['"])@\/(?:((?:registry\/)?lib\/utils)(?=\1)|((?:registry\/bases\/[^/'"]+\/ui|components\/ui)\/)|((?:registry\/(?:blocks\/[^/'"]+\/)?components|registry\/examples|components)\/)|((?:registry\/)?lib\/)|((?:registry\/)?hooks\/))/g;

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

  // Transform icon placeholders first so '@/components/icon-placeholder' is
  // removed before custom component aliases rewrite '@/components/*' imports.
  const withIcons = transformIcons(rawContent, iconLibrary);

  return withIcons.replaceAll(
    ALIAS_IMPORT_REGEX,
    (
      match,
      quote: string,
      utilsMatch: string | undefined,
      uiMatch: string | undefined,
      componentsMatch: string | undefined,
      libMatch: string | undefined,
      hooksMatch: string | undefined
    ) => {
      if (utilsMatch) return `${quote}${aliases.utilsImport}`;
      if (uiMatch) return `${quote}${aliases.uiImport}/`;
      if (componentsMatch) return `${quote}${aliases.componentsImport}/`;
      if (libMatch) return `${quote}${aliases.libImport}/`;
      if (hooksMatch) return `${quote}${aliases.hooksImport}/`;
      return match;
    }
  );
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
