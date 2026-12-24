import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { type Registry, registrySchema } from 'shadcn/schema';

import { listDocPages } from '../../../tooling/scripts/docs-sources.mjs';
import registryShadcnData from '../registry-shadcn.json';
import {
  PLATE_DEFAULT_REGISTRY_BASE,
  PLATE_DEFAULT_REGISTRY_STYLE,
  PLATE_REGISTRY_BASES,
  type PlateRegistryBase,
} from '../src/lib/plate-registry-styles';
import { createPlateRegistry } from '../src/registry/registry';
import { registryFeatures } from '../src/registry/registry-features';
import {
  assertSourceColorReads,
  assertThemeEntries,
  REGISTRY_COLOR_ITEMS,
} from './css-reads.mts';
import { REGISTRY_HOMEPAGE } from './registry-build-targets.mts';
import {
  toPublicRegistryDependencySpecifier,
  toRegistryDependencySpecifier,
} from './registry-dependencies.mts';
import {
  findNonComponentRegistryReexports,
  findNumericInputValueProps,
  findUnusedReactImports,
  isImportableRegistrySource,
  parseModuleImports,
} from './registry-imports.mts';
import { createRegistryInstalledTargetResolver } from './registry-installed-targets.mts';
import {
  createDeriveRegistryDependenciesCache,
  deriveRegistryDependencies,
} from './registry-package-dependencies.mts';
import { getShadcnRegistryName } from './vendored-shadcn.mts';

const ABSOLUTE_URL_REGEX = /^https?:\/\//;
const JSON_SUFFIX_REGEX = /\.json$/;
const EDITOR_COMPONENT_PATH_SEGMENT = 'components/editor/';
const EDITOR_COMPONENT_TARGET_PREFIX = '@components/editor/';
const PLATE_PUBLIC_REGISTRY_BASE_URL = `https://platejs.org/r/${PLATE_DEFAULT_REGISTRY_STYLE}`;
const BASELINE_PACKAGES = new Set([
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
const HOST_PROVIDED_ALIASES = new Set(['@/lib/utils']);
const REMOVED_FAMILY_ITEM_NAMES = new Set([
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

const sourceRoot = fileURLToPath(new URL('../src/registry', import.meta.url));
const deriveCache = createDeriveRegistryDependenciesCache();
const sourceRegistries = Object.fromEntries(
  PLATE_REGISTRY_BASES.map((base) => [
    base,
    deriveRegistryDependencies(
      createPlateRegistry(REGISTRY_HOMEPAGE, { base }),
      { cache: deriveCache, sourceRoot }
    ),
  ])
) as Record<PlateRegistryBase, Registry>;
const getSourceRegistry = (
  base: PlateRegistryBase = PLATE_DEFAULT_REGISTRY_BASE
) => sourceRegistries[base];

const sourceRegistry = getSourceRegistry();
const normalizedRegistry = registrySchema.parse({
  ...sourceRegistry,
  items: sourceRegistry.items.map((item) => ({
    ...item,
    registryDependencies: item.registryDependencies?.map(
      toRegistryDependencySpecifier
    ),
  })),
});
const publicRegistry = registrySchema.parse({
  ...sourceRegistry,
  items: sourceRegistry.items.map((item) => ({
    ...item,
    registryDependencies: item.registryDependencies?.map((dependency) =>
      toPublicRegistryDependencySpecifier(
        dependency,
        PLATE_PUBLIC_REGISTRY_BASE_URL
      )
    ),
  })),
});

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
const unbackedBaseKitDependencies: string[] = [];
const liveKitBaseImports: string[] = [];
const shallowFeatureSplits: string[] = [];

type RegistryDependencyTarget =
  | { kind: 'plate'; name: string }
  | { kind: 'shadcn'; name: string };

function getRegistryDependencyTarget(
  dependency: string
): RegistryDependencyTarget | null {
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
}

const importCache = new Map<string, string[]>();

function readRegistrySource(filePath: string) {
  const resolvedPath = resolve(sourceRoot, filePath);
  const cached = deriveCache.sourcesByPath.get(resolvedPath);
  if (cached !== undefined) return cached;
  const source = readFileSync(resolvedPath, 'utf-8');
  deriveCache.sourcesByPath.set(resolvedPath, source);
  return source;
}

function getRegistryFileImportSources(filePath: string) {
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
}

function getDependencyPackageName(dependency: string) {
  if (dependency.startsWith('@')) {
    const packageEnd = dependency.indexOf('@', dependency.indexOf('/') + 1);

    return packageEnd === -1 ? dependency : dependency.slice(0, packageEnd);
  }

  return dependency.split('@')[0];
}

function getImportPackageName(specifier: string) {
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

function importsRegistryItem(importSources: string[], itemName: string) {
  return importSources.some(
    (specifier) => specifier.split('/').at(-1) === itemName
  );
}

for (const item of sourceRegistry.items) {
  for (const dependency of item.registryDependencies ?? []) {
    assert(
      !dependency.startsWith('@shadcn/'),
      `Expected source item ${
        item.name
      } to use bare shadcn dependency ${dependency.slice(
        '@shadcn/'.length
      )} instead of ${dependency}`
    );
  }

  const files = (item.files ?? []).map((file) => ({
    imports: getRegistryFileImportSources(file.path),
    path: file.path,
  }));

  for (const dependency of item.registryDependencies ?? []) {
    if (!dependency.endsWith('-base-kit')) continue;

    const dependencyName = dependency.slice('@plate/'.length);

    if (
      !files.some((file) => importsRegistryItem(file.imports, dependencyName))
    ) {
      unbackedBaseKitDependencies.push(`${item.name} -> ${dependency}`);
    }
  }

  if (!item.name.endsWith('-kit') || item.name.endsWith('-base-kit')) {
    continue;
  }

  for (const file of files) {
    if (
      file.imports.some((specifier) =>
        specifier.split('/').at(-1)?.endsWith('-base-kit')
      )
    ) {
      liveKitBaseImports.push(`${item.name}:${file.path}`);
    }
  }
}

for (const item of registryFeatures) {
  if (item.name.includes('-classic')) continue;

  const featureName = item.name.replace(/-static$/, '');
  const staticSuffix = item.name.endsWith('-static') ? '-static' : '';

  for (const file of item.files ?? []) {
    const fileName = file.path
      .split('/')
      .at(-1)
      ?.replace(/\.[^.]+$/, '');

    if (fileName && REMOVED_FAMILY_ITEM_NAMES.has(fileName)) {
      shallowFeatureSplits.push(`${item.name}:${file.path}`);
    }

    for (const specifier of getRegistryFileImportSources(file.path)) {
      const importedName = specifier
        .split('/')
        .at(-1)
        ?.replace(/\.[^.]+$/, '');
      const isGenericFamilySplit = [
        `${featureName}-node${staticSuffix}`,
        `${featureName}-buttons`,
        `${featureName}-toast`,
      ].includes(importedName ?? '');

      if (
        importedName &&
        (REMOVED_FAMILY_ITEM_NAMES.has(importedName) || isGenericFamilySplit)
      ) {
        shallowFeatureSplits.push(`${item.name}:${file.path} -> ${specifier}`);
      }
    }
  }
}

for (const itemName of REMOVED_FAMILY_ITEM_NAMES) {
  if (itemsByName.has(itemName)) shallowFeatureSplits.push(itemName);
}

for (const item of sourceRegistry.items) {
  if (item.name.endsWith('-node')) {
    shallowFeatureSplits.push(item.name);
  }

  for (const file of item.files ?? []) {
    const fileName = file.path.split('/').at(-1) ?? '';

    if (/-node(?:-static)?\.[cm]?[jt]sx?$/.test(fileName)) {
      shallowFeatureSplits.push(`${item.name}:${file.path}`);
    }
  }
}

assert(
  shallowFeatureSplits.length === 0,
  [
    'Expected modern registry items and files to use semantic feature names without -node implementation suffixes or shallow sibling owners.',
    ...shallowFeatureSplits,
  ].join('\n')
);

assert(
  unbackedBaseKitDependencies.length === 0 && liveKitBaseImports.length === 0,
  [
    'Expected base-kit registry dependencies to be source-backed and live kits to stay independent from base presets.',
    ...unbackedBaseKitDependencies,
    ...liveKitBaseImports,
  ].join('\n')
);

const installedTargetResolver =
  createRegistryInstalledTargetResolver(normalizedRegistry);

const installedPackagesCache = new Map<string, Set<string>>();

function getInstalledPackages(itemName: string) {
  const cached = installedPackagesCache.get(itemName);
  if (cached) return cached;

  const packages = new Set(BASELINE_PACKAGES);
  const visitedPlateItems = new Set<string>();
  const visitedShadcnItems = new Set<string>();

  const visitShadcnItem = (dependencyName: string) => {
    if (visitedShadcnItems.has(dependencyName)) return;
    visitedShadcnItems.add(dependencyName);

    const item = shadcnItemsByName.get(dependencyName);
    if (!item) return;

    for (const dependency of item.dependencies ?? []) {
      packages.add(getDependencyPackageName(dependency));
    }

    if ('registryDependencies' in item) {
      for (const dependency of item.registryDependencies ?? []) {
        const target = getRegistryDependencyTarget(dependency);

        if (target?.kind === 'plate') visitPlateItem(target.name);
        if (target?.kind === 'shadcn') visitShadcnItem(target.name);
      }
    }
  };

  const visitPlateItem = (dependencyName: string) => {
    if (visitedPlateItems.has(dependencyName)) return;
    visitedPlateItems.add(dependencyName);

    const item = itemsByName.get(dependencyName);
    if (!item) return;

    for (const dependency of item.dependencies ?? []) {
      packages.add(getDependencyPackageName(dependency));
    }

    for (const dependency of item.registryDependencies ?? []) {
      const target = getRegistryDependencyTarget(dependency);

      if (target?.kind === 'plate') visitPlateItem(target.name);
      if (target?.kind === 'shadcn') visitShadcnItem(target.name);
    }
  };

  visitPlateItem(itemName);
  installedPackagesCache.set(itemName, packages);

  return packages;
}

const duplicateDependencies: string[] = [];
const exampleAliasImports: string[] = [];
const invalidPackageDependencies: string[] = [];
const missingPackageDependencies: string[] = [];
const unresolvedCopiedImports: string[] = [];

for (const item of normalizedRegistry.items) {
  const dependencies = item.dependencies ?? [];
  const registryDependencies = item.registryDependencies ?? [];

  for (const dependency of dependencies) {
    if (/^[^@][^/]*\//.test(dependency)) {
      invalidPackageDependencies.push(`${item.name}: ${dependency}`);
    }
  }

  if (new Set(dependencies).size !== dependencies.length) {
    duplicateDependencies.push(`${item.name}: dependencies`);
  }
  if (new Set(registryDependencies).size !== registryDependencies.length) {
    duplicateDependencies.push(`${item.name}: registryDependencies`);
  }

  for (const file of item.files ?? []) {
    if (item.type === 'registry:example' || file.path.startsWith('examples/')) {
      for (const specifier of getRegistryFileImportSources(file.path)) {
        if (specifier.startsWith('@/registry/examples/')) {
          exampleAliasImports.push(`${item.name}:${file.path} -> ${specifier}`);
        }
      }
    }
  }

  if (runtimeItemsByName.get(item.name)?.meta?.registry === false) continue;

  const installedPackages = getInstalledPackages(item.name);

  for (const file of item.files ?? []) {
    const imports = getRegistryFileImportSources(file.path);

    for (const specifier of imports) {
      if (getShadcnRegistryName(specifier, file.path)) continue;

      if (HOST_PROVIDED_ALIASES.has(specifier)) continue;

      const copiedOwners = installedTargetResolver.resolveCopiedOwners(
        file,
        specifier
      );

      if (
        !copiedOwners &&
        (specifier.startsWith('.') || specifier.startsWith('@/'))
      ) {
        unresolvedCopiedImports.push(
          `${item.name}:${file.path} -> ${specifier}`
        );
        continue;
      }

      if (copiedOwners) continue;

      const packageName = getImportPackageName(specifier);

      if (packageName && !installedPackages.has(packageName)) {
        missingPackageDependencies.push(
          `${item.name}:${file.path} -> ${packageName}`
        );
      }
    }
  }
}

assert(
  exampleAliasImports.length === 0,
  [
    'Use relative imports (`./...`) between files in `src/registry/examples/` instead of `@/registry/examples/...` so `npx shadcn add` and Code tab copies resolve cleanly.',
    ...exampleAliasImports,
  ].join('\n')
);

assert(
  duplicateDependencies.length === 0 &&
    invalidPackageDependencies.length === 0 &&
    missingPackageDependencies.length === 0 &&
    unresolvedCopiedImports.length === 0,
  [
    'Expected every published registry source import to resolve to a copied file and an installable package closure.',
    ...duplicateDependencies,
    ...invalidPackageDependencies.map(
      (entry) => `invalid subpath package dependency: ${entry}`
    ),
    ...missingPackageDependencies,
    ...unresolvedCopiedImports,
  ].join('\n')
);

function assert(condition: unknown, message: string) {
  if (!condition) {
    throw new Error(message);
  }
}

function toEditorComponentTarget(filePath: string) {
  const segmentIndex = filePath.indexOf(EDITOR_COMPONENT_PATH_SEGMENT);

  assert(
    segmentIndex !== -1,
    `Expected ${filePath} to include ${EDITOR_COMPONENT_PATH_SEGMENT}`
  );

  return `${EDITOR_COMPONENT_TARGET_PREFIX}${filePath.slice(
    segmentIndex + EDITOR_COMPONENT_PATH_SEGMENT.length
  )}`;
}

assert(itemsByName.has('plate-ui'), 'Expected plate-ui registry item');
assert(itemsByName.has('editor-basic'), 'Expected editor-basic registry item');

const editorItem = itemsByName.get('editor');
assert(
  editorItem?.registryDependencies?.includes('@plate/plate-ui'),
  'Expected editor to depend on namespaced plate-ui registry item after normalization'
);

const editorBasic = itemsByName.get('editor-basic');
assert(
  editorBasic?.registryDependencies?.includes('@plate/editor'),
  'Expected editor-basic to depend on namespaced editor registry item after normalization'
);

const publicEditor = publicItemsByName.get('editor');
assert(
  publicEditor?.registryDependencies?.includes(
    `${PLATE_PUBLIC_REGISTRY_BASE_URL}/plate-ui.json`
  ),
  'Expected public editor to keep direct URL installs on the same Plate registry base'
);

const publicEditorBasic = publicItemsByName.get('editor-basic');
assert(
  publicEditorBasic?.registryDependencies?.includes(
    `${PLATE_PUBLIC_REGISTRY_BASE_URL}/editor.json`
  ),
  'Expected public editor-basic to keep direct URL installs on the same Plate registry base'
);
assert(
  !publicEditorBasic?.registryDependencies?.some((dependency) =>
    dependency.startsWith('@plate/')
  ),
  'Expected public editor-basic to avoid @plate self-dependencies'
);

const runtimeEditor = runtimeItemsByName.get('editor');
assert(
  runtimeEditor?.registryDependencies?.includes('@plate/plate-ui'),
  'Expected runtime editor to depend on namespaced plate-ui'
);

const runtimeEditorBasic = runtimeItemsByName.get('editor-basic');
assert(
  runtimeEditorBasic?.registryDependencies?.includes('@plate/editor'),
  'Expected runtime editor-basic to depend on namespaced editor'
);

for (const item of normalizedRegistry.items) {
  for (const file of item.files ?? []) {
    if (!file.path.includes(EDITOR_COMPONENT_PATH_SEGMENT)) {
      continue;
    }

    assert(
      file.target === toEditorComponentTarget(file.path),
      `Expected ${item.name} file ${file.path} to install under the configured components alias for relative editor imports`
    );
  }
}

const staticEditorPlugins = itemsByName.get('editor-plugins-static');
const staticEditorPluginsFile = staticEditorPlugins?.files?.[0];
assert(
  staticEditorPluginsFile?.target === '@components/editor/plugins-static.ts',
  'Expected static editor plugins to install in the configured components editor directory'
);

for (const dependency of staticEditorPlugins?.registryDependencies ?? []) {
  if (!dependency.startsWith('@plate/')) {
    continue;
  }

  const dependencyName = dependency.slice('@plate/'.length);
  const dependencyItem = itemsByName.get(dependencyName);
  const dependencyFile = dependencyItem?.files?.[0];

  assert(
    dependencyFile?.path &&
      dependencyFile.target === toEditorComponentTarget(dependencyFile.path) &&
      dependencyFile.target.startsWith('@components/editor/') &&
      !dependencyFile.target.includes('/plugins/'),
    `Expected static editor dependency ${dependency} to install flat in the configured components editor directory`
  );
}

const editorAi = itemsByName.get('editor-ai');
assert(
  editorAi?.files?.some(
    (file) =>
      file.path === 'blocks/editor-ai/components/editor/rich-text-editor.tsx' &&
      file.target === '@components/editor/rich-text-editor.tsx'
  ),
  'Expected editor-ai rich-text-editor to install under the configured components editor directory'
);
assert(
  editorBasic?.files?.some(
    (file) =>
      file.path ===
        'blocks/editor-basic/components/editor/rich-text-editor.tsx' &&
      file.target === '@components/editor/rich-text-editor.tsx'
  ),
  'Expected editor-basic rich-text-editor to install under the configured components editor directory'
);

const JSX_PRAGMA_RE = /@(?:jsxRuntime|jsx\s+jsx)\b/;
const RADIX_ONLY_OVERLAY_PROP_RE =
  /\b(onCloseAutoFocus|onOpenAutoFocus|collisionPadding)\s*=/g;
const BIGINT_LITERAL_RE =
  /(?<![A-Za-z0-9_$.])(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*)n\b/;
const ES2023_ARRAY_METHOD_RE =
  /\.(toSorted|toReversed|toSpliced|findLast|findLastIndex)\s*\(/g;
const BUYER_COMPAT_PREFILTER_RE =
  /onCloseAutoFocus|onOpenAutoFocus|collisionPadding|(?:0[xXbBoO][0-9a-fA-F_]+|\d[\d_]*)n\b|\.(?:toSorted|toReversed|toSpliced|findLast|findLastIndex)\s*\(/;
const COMMENTS_AND_STRINGS_RE =
  /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g;
const publicHyperscriptViolations: string[] = [];
const radixOnlyOverlayPropViolations: string[] = [];
const bigintLiteralViolations: string[] = [];
const es2023ArrayMethodViolations: string[] = [];
const unusedReactImportViolations: string[] = [];
const nonComponentRegistryReexportViolations: string[] = [];
const numericInputValuePropViolations: string[] = [];
const checkedBuyerCompatFiles = new Set<string>();

for (const item of normalizedRegistry.items) {
  if (item.meta?.registry !== false) {
    for (const dependency of item.dependencies ?? []) {
      if (getDependencyPackageName(dependency) === '@platejs/test') {
        publicHyperscriptViolations.push(
          `${item.name} declares dev/test dependency ${dependency}`
        );
      }
    }

    for (const file of item.files ?? []) {
      const imports = getRegistryFileImportSources(file.path);
      if (
        imports.some(
          (specifier) => getImportPackageName(specifier) === '@platejs/test'
        )
      ) {
        publicHyperscriptViolations.push(
          `${item.name}:${file.path} imports @platejs/test`
        );
      }
      const source = readRegistrySource(file.path);
      if (JSX_PRAGMA_RE.test(source)) {
        publicHyperscriptViolations.push(
          `${item.name}:${file.path} uses a JSX pragma (stripped by shadcn add on install)`
        );
      }
      if (!checkedBuyerCompatFiles.has(file.path)) {
        checkedBuyerCompatFiles.add(file.path);
        if (file.path.endsWith('.ts') || file.path.endsWith('.tsx')) {
          for (const unused of findUnusedReactImports(source, file.path)) {
            unusedReactImportViolations.push(
              `${item.name}:${file.path}:${unused.line} has unused \`${unused.localName}\` import from 'react' (fails Vite and TanStack Start default "jsx": "react-jsx" + "noUnusedLocals": true)`
            );
          }
          for (const reexport of findNonComponentRegistryReexports(
            source,
            file.path
          )) {
            nonComponentRegistryReexportViolations.push(
              `${item.name}:${file.path}:${reexport.line} re-exports directly from '${reexport.specifier}' (shadcn CLI rewrites export-from declarations to '@/components/...' instead of '@/lib/...' or '@/hooks/...'; import and re-export the local binding instead)`
            );
          }
          for (const prop of findNumericInputValueProps(source, file.path)) {
            numericInputValuePropViolations.push(
              `${item.name}:${file.path}:${prop.line} passes a numeric expression to <Input ${prop.propName}={...} /> (@ui-sdk/react Input requires string | undefined; wrap with String(...))`
            );
          }
        }
        if (BUYER_COMPAT_PREFILTER_RE.test(source)) {
          const codeOnly = source.replace(COMMENTS_AND_STRINGS_RE, ' ');
          if (!file.path.startsWith('bases/radix/')) {
            const matchedProps = [
              ...new Set(
                Array.from(
                  codeOnly.matchAll(RADIX_ONLY_OVERLAY_PROP_RE),
                  (m) => m[1]
                )
              ),
            ];
            if (matchedProps.length > 0) {
              radixOnlyOverlayPropViolations.push(
                `${item.name}:${file.path} passes Radix-only overlay prop(s) ${matchedProps.join(', ')}`
              );
            }
          }
          if (
            (file.path.endsWith('.ts') || file.path.endsWith('.tsx')) &&
            BIGINT_LITERAL_RE.test(codeOnly)
          ) {
            bigintLiteralViolations.push(
              `${item.name}:${file.path} uses BigInt literal syntax (fails create-next-app default ES2017 target; use BigInt(...) instead)`
            );
          }
          if (file.path.endsWith('.ts') || file.path.endsWith('.tsx')) {
            const es2023Methods = [
              ...new Set(
                Array.from(
                  codeOnly.matchAll(ES2023_ARRAY_METHOD_RE),
                  (m) => m[1]
                )
              ),
            ];
            if (es2023Methods.length > 0) {
              es2023ArrayMethodViolations.push(
                `${item.name}:${file.path} uses ES2023+ Array method(s) ${es2023Methods.join(', ')} (fails create-vite default ES2022 lib; use ES2022-compatible equivalents instead)`
              );
            }
          }
        }
      }
    }
  }

  for (const dependency of item.registryDependencies ?? []) {
    assert(
      !dependency.startsWith('@shadcn/'),
      `Expected ${item.name} to use bare shadcn dependency ${dependency.slice(
        '@shadcn/'.length
      )} instead of ${dependency}`
    );

    const target = getRegistryDependencyTarget(dependency);

    if (target?.kind === 'plate') {
      assert(
        itemsByName.has(target.name),
        `Expected ${item.name} Plate dependency ${dependency} to reference a registry item`
      );

      continue;
    }

    if (target?.kind === 'shadcn') continue;

    if (
      dependency.startsWith('@') ||
      dependency.startsWith('/') ||
      dependency.startsWith('./') ||
      dependency.startsWith('../') ||
      ABSOLUTE_URL_REGEX.test(dependency)
    ) {
      continue;
    }

    assert(
      shadcnItemsByName.has(dependency),
      `Expected bare dependency ${dependency} in ${item.name} to be a shadcn registry item`
    );
  }
}

for (const item of publicRegistry.items) {
  for (const dependency of item.registryDependencies ?? []) {
    assert(
      !dependency.startsWith('@shadcn/'),
      `Expected public ${
        item.name
      } to use bare shadcn dependency ${dependency.slice(
        '@shadcn/'.length
      )} instead of ${dependency}`
    );

    assert(
      !dependency.startsWith('@plate/'),
      `Expected public ${item.name} to use same-base URL dependency instead of ${dependency}`
    );

    if (dependency.startsWith(`${PLATE_PUBLIC_REGISTRY_BASE_URL}/`)) {
      const itemName = dependency
        .slice(`${PLATE_PUBLIC_REGISTRY_BASE_URL}/`.length)
        .replace(/\.json$/, '');

      assert(
        publicItemsByName.has(itemName),
        `Expected public ${item.name} Plate dependency ${dependency} to reference a registry item`
      );

      continue;
    }

    if (
      dependency.startsWith('@') ||
      dependency.startsWith('/') ||
      dependency.startsWith('./') ||
      dependency.startsWith('../') ||
      ABSOLUTE_URL_REGEX.test(dependency)
    ) {
      continue;
    }

    assert(
      shadcnItemsByName.has(dependency),
      `Expected public bare dependency ${dependency} in ${item.name} to be a shadcn registry item`
    );
  }
}

const readWwwCss = (path: string) =>
  readFileSync(new URL(`../src/app/${path}`, import.meta.url), 'utf-8');

const globalsCss = readWwwCss('globals.css');

await assertSourceColorReads('www globals.css', globalsCss);
await assertSourceColorReads(
  'the Plite example stylesheet plite-example-styles.css',
  readFileSync(
    new URL(
      '../../plite/src/app/examples/plite/plite-example-styles.css',
      import.meta.url
    ),
    'utf-8'
  )
);

const PLATE_UI_COLOR_CONTROLS = new Set([
  'align',
  'line-height',
  'upload',
  'upload-browser',
]);
const checkedSources = new Map<
  string,
  ReturnType<typeof assertSourceColorReads>
>();
const usedThemeTokens = new Set<string>();
const missingPlateUiEdges: string[] = [];

for (const base of PLATE_REGISTRY_BASES) {
  const servedItems = new Map(
    getSourceRegistry(base).items.map((item) => [item.name, item])
  );

  for (const colorItem of REGISTRY_COLOR_ITEMS) {
    const served = servedItems.get(colorItem.name);
    assert(
      served?.type === 'registry:lib' &&
        JSON.stringify(served.cssVars) === JSON.stringify(colorItem.cssVars),
      `Expected ${base} ${colorItem.name} to be a registry:lib item shipping ${JSON.stringify(colorItem.cssVars)}`
    );
  }

  for (const item of servedItems.values()) {
    const usedItems = new Map<string, string>();
    for (const file of item.files ?? []) {
      const source = readRegistrySource(file.path);
      if (
        item.meta?.registry !== false &&
        !checkedBuyerCompatFiles.has(file.path)
      ) {
        checkedBuyerCompatFiles.add(file.path);
        if (file.path.endsWith('.ts') || file.path.endsWith('.tsx')) {
          for (const unused of findUnusedReactImports(source, file.path)) {
            unusedReactImportViolations.push(
              `${base} ${item.name}:${file.path}:${unused.line} has unused \`${unused.localName}\` import from 'react' (fails Vite and TanStack Start default "jsx": "react-jsx" + "noUnusedLocals": true)`
            );
          }
          for (const reexport of findNonComponentRegistryReexports(
            source,
            file.path
          )) {
            nonComponentRegistryReexportViolations.push(
              `${base} ${item.name}:${file.path}:${reexport.line} re-exports directly from '${reexport.specifier}' (shadcn CLI rewrites export-from declarations to '@/components/...' instead of '@/lib/...' or '@/hooks/...'; import and re-export the local binding instead)`
            );
          }
          for (const prop of findNumericInputValueProps(source, file.path)) {
            numericInputValuePropViolations.push(
              `${base} ${item.name}:${file.path}:${prop.line} passes a numeric expression to <Input ${prop.propName}={...} /> (@ui-sdk/react Input requires string | undefined; wrap with String(...))`
            );
          }
        }
      }
      const pending =
        checkedSources.get(file.path) ??
        assertSourceColorReads(file.path, source);
      checkedSources.set(file.path, pending);
      const reads = await pending;
      for (const token of reads.themeTokens) usedThemeTokens.add(token);
      for (const name of reads.items) {
        if (!usedItems.has(name)) usedItems.set(name, file.path);
      }
    }
    if (item.meta?.registry === false) continue;
    if (PLATE_UI_COLOR_CONTROLS.has(item.name)) {
      const listed = REGISTRY_COLOR_ITEMS.some((colorItem) =>
        item.registryDependencies?.includes(`@plate/${colorItem.name}`)
      );
      assert(
        usedItems.size === 0 && !listed,
        `Expected ${base} ${item.name} to read no registry color item and install none`
      );
    }
    for (const [name, readerPath] of usedItems) {
      if (
        name !== item.name &&
        !item.registryDependencies?.includes(`@plate/${name}`)
      ) {
        missingPlateUiEdges.push(
          `${base} ${item.name}:${readerPath} -> @plate/${name}`
        );
      }
    }
  }

  for (const control of PLATE_UI_COLOR_CONTROLS) {
    assert(
      servedItems.has(control),
      `Expected ${base} registry item ${control}`
    );
  }
}

await assertThemeEntries('www globals.css', globalsCss, usedThemeTokens);

assert(
  publicHyperscriptViolations.length === 0,
  [
    'Expected public registry items to avoid @platejs/test and JSX pragmas (shadcn CLI strips leading JSX pragmas on install). Use plain Plate Value JSON arrays instead:',
    ...publicHyperscriptViolations,
  ].join('\n')
);

assert(
  radixOnlyOverlayPropViolations.length === 0,
  [
    'Expected shared public registry items (outside bases/radix/) to avoid Radix-only overlay props (`onCloseAutoFocus`, `onOpenAutoFocus`, `collisionPadding`) so Base UI (`base-nova`) installs typecheck cleanly. Use `@/registry/components/editor/dropdown-menu` (`onFinalFocus`) or omit Radix-only props:',
    ...radixOnlyOverlayPropViolations,
  ].join('\n')
);

assert(
  bigintLiteralViolations.length === 0,
  [
    'Expected public registry TypeScript files to use `BigInt(...)` instead of BigInt literals (`0n`) so clean-room Next.js apps with default `"target": "ES2017"` typecheck cleanly:',
    ...bigintLiteralViolations,
  ].join('\n')
);

assert(
  es2023ArrayMethodViolations.length === 0,
  [
    'Expected public registry TypeScript files to avoid ES2023+ Array methods (`toSorted`, `toReversed`, `toSpliced`, `findLast`, `findLastIndex`) so clean-room Vite and TanStack Start apps with default `"lib": ["ES2022", ...]` typecheck cleanly:',
    ...es2023ArrayMethodViolations,
  ].join('\n')
);

assert(
  unusedReactImportViolations.length === 0,
  [
    'Expected public registry TypeScript files to omit unused default/namespace React imports so clean-room Vite and TanStack Start apps with default `"jsx": "react-jsx"` and `"noUnusedLocals": true` typecheck cleanly:',
    ...unusedReactImportViolations,
  ].join('\n')
);

assert(
  nonComponentRegistryReexportViolations.length === 0,
  [
    'Expected public registry TypeScript files to avoid `export ... from "@/registry/lib/..."` and `export ... from "@/registry/hooks/..."` (shadcn CLI mangles export-from paths to `@/components/...`); import first and re-export the local binding instead:',
    ...nonComponentRegistryReexportViolations,
  ].join('\n')
);

assert(
  numericInputValuePropViolations.length === 0,
  [
    'Expected public registry TSX files to pass strings (`String(...)`) to `<Input value={...} />` and `<Input defaultValue={...} />` so default `ui-sdk` installs (`@ui-sdk/react/input`) typecheck cleanly:',
    ...numericInputValuePropViolations,
  ].join('\n')
);

assert(
  missingPlateUiEdges.length === 0,
  [
    'Expected every item whose copied files read a registry color item to list that @plate/<item> dependency. Run pnpm --filter www build:registry.',
    ...missingPlateUiEdges,
  ].join('\n')
);

if (!process.argv.includes('--skip-docs')) {
  for (const { file } of listDocPages(
    fileURLToPath(new URL('../../../', import.meta.url))
  )) {
    await assertSourceColorReads(
      file,
      readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf-8')
    );
  }
}

console.info('Registry source check passed.');
