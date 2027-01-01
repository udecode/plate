import { registryFeatures } from '../../src/registry/registry-features';
import { registryVerticals } from '../../src/registry/registry-verticals';
import { createRegistryInstalledTargetResolver } from '../registry-installed-targets.mts';
import { getShadcnRegistryName } from '../vendored-shadcn.mts';
import {
  assert,
  BASELINE_PACKAGES,
  EDITOR_COMPONENT_PATH_SEGMENT,
  getDependencyPackageName,
  getImportPackageName,
  HOST_PROVIDED_ALIASES,
  importsRegistryItem,
  PLATE_PUBLIC_REGISTRY_BASE_URL,
  type RegistrySourceContext,
  REMOVED_FAMILY_ITEM_NAMES,
  toEditorComponentTarget,
} from './context.mts';

export function checkRegistryStructureAndTargets(ctx: RegistrySourceContext) {
  const {
    getRegistryDependencyTarget,
    getRegistryFileImportSources,
    itemsByName,
    normalizedRegistry,
    publicItemsByName,
    runtimeItemsByName,
    shadcnItemsByName,
    sourceRegistry,
  } = ctx;

  const unbackedBaseKitDependencies: string[] = [];
  const liveKitBaseImports: string[] = [];
  const shallowFeatureSplits: string[] = [];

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

  for (const item of [...registryFeatures, ...registryVerticals]) {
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
          shallowFeatureSplits.push(
            `${item.name}:${file.path} -> ${specifier}`
          );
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
      if (
        item.type === 'registry:example' ||
        file.path.startsWith('examples/')
      ) {
        for (const specifier of getRegistryFileImportSources(file.path)) {
          if (specifier.startsWith('@/registry/examples/')) {
            exampleAliasImports.push(
              `${item.name}:${file.path} -> ${specifier}`
            );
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

  assert(itemsByName.has('plate-ui'), 'Expected plate-ui registry item');
  assert(
    itemsByName.has('editor-basic'),
    'Expected editor-basic registry item'
  );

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
      if (!file.path.includes(EDITOR_COMPONENT_PATH_SEGMENT)) continue;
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
    if (!dependency.startsWith('@plate/')) continue;

    const dependencyName = dependency.slice('@plate/'.length);
    const dependencyItem = itemsByName.get(dependencyName);
    const dependencyFile = dependencyItem?.files?.[0];

    assert(
      dependencyFile?.path &&
        dependencyFile.target ===
          toEditorComponentTarget(dependencyFile.path) &&
        dependencyFile.target.startsWith('@components/editor/') &&
        !dependencyFile.target.includes('/plugins/'),
      `Expected static editor dependency ${dependency} to install flat in the configured components editor directory`
    );
  }

  const editorAi = itemsByName.get('editor-ai');
  assert(
    editorAi?.files?.some(
      (file) =>
        file.path ===
          'blocks/editor-ai/components/editor/rich-text-editor.tsx' &&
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
}
