import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { Registry, RegistryItem } from 'shadcn/schema';

import registryShadcnData from '../../registry-shadcn.json';
import {
  PLATE_DEFAULT_REGISTRY_BASE,
  PLATE_DEFAULT_REGISTRY_STYLE,
  type PlateRegistryBase,
} from '../../src/lib/plate-registry-styles';
import { toRegistryDependencySpecifier } from '../registry-dependencies.mts';
import {
  isImportableRegistrySource,
  parseModuleImports,
} from '../registry-imports.mts';
import type { DeriveRegistryDependenciesCache } from '../registry-package-dependencies.mts';

export const ABSOLUTE_URL_REGEX = /^https?:\/\//;
const JSON_SUFFIX_REGEX = /\.json$/;
export const EDITOR_COMPONENT_PATH_SEGMENT = 'components/editor/';
const EDITOR_COMPONENT_TARGET_PREFIX = '@components/editor/';
export const PLATE_PUBLIC_REGISTRY_BASE_URL = `https://platejs.org/r/${PLATE_DEFAULT_REGISTRY_STYLE}`;
export const BASELINE_PACKAGES = new Set([
  'class-variance-authority',
  'clsx',
  'lucide-react',
  'next',
  'platejs',
  'react',
  'react-dom',
  'server-only',
  'tailwind-merge',
]);
export const HOST_PROVIDED_ALIASES = new Set(['@/lib/utils']);
export const REMOVED_FAMILY_ITEM_NAMES = new Set([
  'ai-chat-editor',
  'ai-node',
  'block-context-menu',
  'block-draggable',
  'block-suggestion',
  'blockquote-node',
  'callout-node',
  'code-node',
  'code-block-node',
  'column-node',
  'comment-node-static',
  'date-node',
  'emoji-node',
  'equation-node',
  'excalidraw',
  'excalidraw-node',
  'footnote-node',
  'ghost-text',
  'heading-node',
  'highlight-node',
  'hr-node',
  'kbd-node',
  'link-node',
  'media-audio-node',
  'media-embed-node',
  'media-file-node',
  'media-image-node',
  'media-placeholder-node',
  'media-video-node',
  'media-upload-toast',
  'mention-node',
  'slash-node',
  'suggestion-node',
  'paragraph-node',
  'search-highlight-node',
  'table-node',
  'tag-node',
  'toc-node',
  'toggle-node',
]);

export type RegistryDependencyTarget =
  | { kind: 'plate'; name: string }
  | { kind: 'shadcn'; name: string };

export type RegistrySourceContext = {
  checkedBuyerCompatFiles: Set<string>;
  deriveCache: DeriveRegistryDependenciesCache;
  getRegistryFileImportSources: (filePath: string) => string[];
  getRegistryDependencyTarget: (
    dependency: string
  ) => RegistryDependencyTarget | null;
  getSourceRegistry: (base?: PlateRegistryBase) => Registry;
  itemsByName: Map<string, RegistryItem>;
  normalizedRegistry: Registry;
  publicItemsByName: Map<string, RegistryItem>;
  publicRegistry: Registry;
  readRegistrySource: (filePath: string) => string;
  runtimeItemsByName: Map<string, RegistryItem>;
  shadcnItemsByName: Map<string, (typeof registryShadcnData.items)[number]>;
  sourceRegistry: Registry;
  sourceRoot: string;
};

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

export function getDependencyPackageName(dependency: string) {
  if (dependency.startsWith('@')) {
    const packageEnd = dependency.indexOf('@', dependency.indexOf('/') + 1);

    return packageEnd === -1 ? dependency : dependency.slice(0, packageEnd);
  }

  return dependency.split('@')[0];
}

export function getImportPackageName(specifier: string) {
  if (
    specifier.startsWith('.') ||
    specifier.startsWith('/') ||
    specifier.startsWith('@/') ||
    specifier.startsWith('node:')
  ) {
    return null;
  }

  if (specifier.startsWith('@')) {
    return specifier.split('/').slice(0, 2).join('/');
  }

  return specifier.split('/')[0];
}

export function importsRegistryItem(importSources: string[], itemName: string) {
  return importSources.some(
    (specifier) => specifier.split('/').at(-1) === itemName
  );
}

export function toEditorComponentTarget(filePath: string) {
  const segmentIndex = filePath.indexOf(EDITOR_COMPONENT_PATH_SEGMENT);

  assert(
    segmentIndex !== -1,
    `Expected ${filePath} to include ${EDITOR_COMPONENT_PATH_SEGMENT}`
  );

  return `${EDITOR_COMPONENT_TARGET_PREFIX}${filePath.slice(
    segmentIndex + EDITOR_COMPONENT_PATH_SEGMENT.length
  )}`;
}

export function createRegistrySourceContext({
  deriveCache,
  normalizedRegistry,
  publicRegistry,
  sourceRegistries,
  sourceRoot,
}: {
  deriveCache: DeriveRegistryDependenciesCache;
  normalizedRegistry: Registry;
  publicRegistry: Registry;
  sourceRegistries: Record<PlateRegistryBase, Registry>;
  sourceRoot: string;
}): RegistrySourceContext {
  const getSourceRegistry = (
    base: PlateRegistryBase = PLATE_DEFAULT_REGISTRY_BASE
  ) => sourceRegistries[base];
  const sourceRegistry = getSourceRegistry();
  const itemsByName = new Map(
    normalizedRegistry.items.map((item) => [item.name, item])
  );
  const publicItemsByName = new Map(
    publicRegistry.items.map((item) => [item.name, item])
  );
  const shadcnItemsByName = new Map(
    registryShadcnData.items.map((item) => [item.name, item])
  );
  const runtimeItemsByName = new Map(
    sourceRegistry.items.map((item) => [item.name, item])
  );
  const importCache = new Map<string, string[]>();

  const readRegistrySource = (filePath: string) => {
    const resolvedPath = resolve(sourceRoot, filePath);
    const cached = deriveCache.sourcesByPath.get(resolvedPath);
    if (cached !== undefined) return cached;
    const source = readFileSync(resolvedPath, 'utf-8');
    deriveCache.sourcesByPath.set(resolvedPath, source);
    return source;
  };

  const getRegistryFileImportSources = (filePath: string) => {
    if (!isImportableRegistrySource(filePath)) return [];
    const cached = importCache.get(filePath);
    if (cached !== undefined) return cached;
    const source = readRegistrySource(filePath);
    const parsed =
      deriveCache.importsByContent.get(`${filePath}\0${source}`) ??
      parseModuleImports(source, { filePath });
    const imports = parsed.map((entry) => entry.specifier);
    importCache.set(filePath, imports);
    return imports;
  };

  const getRegistryDependencyTarget = (
    dependency: string
  ): RegistryDependencyTarget | null => {
    const canonicalDependency = toRegistryDependencySpecifier(dependency);

    if (canonicalDependency.startsWith('@plate/')) {
      return {
        kind: 'plate',
        name: canonicalDependency.slice('@plate/'.length),
      };
    }
    if (!ABSOLUTE_URL_REGEX.test(canonicalDependency)) {
      return shadcnItemsByName.has(canonicalDependency)
        ? { kind: 'shadcn', name: canonicalDependency }
        : null;
    }

    const url = new URL(canonicalDependency);
    const name = url.pathname.split('/').at(-1)?.replace(JSON_SUFFIX_REGEX, '');
    if (!name) return null;

    const isPlateRegistry =
      url.hostname === 'platejs.org' ||
      url.hostname === 'localhost' ||
      url.hostname === '127.0.0.1';

    if (isPlateRegistry && itemsByName.has(name)) {
      return { kind: 'plate', name };
    }
    if (url.hostname === 'ui.shadcn.com' && shadcnItemsByName.has(name)) {
      return { kind: 'shadcn', name };
    }

    return null;
  };

  return {
    checkedBuyerCompatFiles: new Set<string>(),
    deriveCache,
    getRegistryDependencyTarget,
    getRegistryFileImportSources,
    getSourceRegistry,
    itemsByName,
    normalizedRegistry,
    publicItemsByName,
    publicRegistry,
    readRegistrySource,
    runtimeItemsByName,
    shadcnItemsByName,
    sourceRegistry,
    sourceRoot,
  };
}
