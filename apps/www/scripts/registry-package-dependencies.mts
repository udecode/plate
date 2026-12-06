import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { isAbsolute, relative, resolve } from 'node:path';

import type { Registry, RegistryItem, RegistryItemFile } from 'shadcn/schema';

import { entrypointDags as defaultEntrypointDags } from '../../../tooling/entrypoints/entrypoint-dag.mjs';
import { ICON_PLACEHOLDER_MODULE } from '../src/lib/registry-icon-placeholder.ts';
import {
  isImportableRegistrySource,
  parseModuleImports,
  type ModuleImport,
} from './registry-imports.mts';
import { createRegistryInstalledTargetResolver } from './registry-installed-targets.mts';
import {
  intersectPackageVersionRanges,
  packageVersionRangesIntersect,
} from './registry-package-version.mts';
import {
  getShadcnRegistryName,
  isShadcnCopySource,
} from './vendored-shadcn.mts';

type Entrypoint = {
  dependencies?: readonly string[];
  externalDependencies?: readonly string[];
  peerDependencies?: readonly string[];
  public?: boolean;
};

type EntrypointDags = Record<
  string,
  {
    entrypoints: Record<string, Entrypoint>;
  }
>;

type PackageManifest = {
  peerDependencies?: Record<string, string>;
};

type DependencyRequirement = {
  context: string;
  range: string | null;
};

type TransformSource = NonNullable<
  DeriveRegistryDependenciesOptions['transformSource']
>;

export type DeriveRegistryDependenciesCache = {
  importsByContent: Map<string, ModuleImport[]>;
  sourcesByPath: Map<string, string>;
  transformedByTransform: WeakMap<TransformSource, Map<string, string>>;
};

export function createDeriveRegistryDependenciesCache(): DeriveRegistryDependenciesCache {
  return {
    importsByContent: new Map(),
    sourcesByPath: new Map(),
    transformedByTransform: new WeakMap(),
  };
}

export type DeriveRegistryDependenciesOptions = {
  sourceRoot: string;
  cache?: DeriveRegistryDependenciesCache;
  entrypointDags?: EntrypointDags;
  hostProvidedAliases?: readonly string[];
  hostProvidedPackages?: readonly string[];
  packageManifests?: Record<string, PackageManifest>;
  transformSource?: (file: {
    content: string;
    path: string;
    type: RegistryItemFile['type'];
  }) => string;
};

const DEFAULT_HOST_PROVIDED_ALIASES = ['@/lib/utils'] as const;
const DEFAULT_HOST_PROVIDED_PACKAGES = ['react', 'react-dom'] as const;
const TAILWIND_COLOR_UTILITY_PREFIX =
  '(?:bg|text|decoration|border(?:-[xysebtlr])?|divide|outline|ring(?:-offset)?|inset-ring|shadow|inset-shadow|drop-shadow|text-shadow|accent|caret|fill|stroke|from|via|to|placeholder)-';
const NODE_BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((moduleName) => `node:${moduleName}`),
]);

function readPackageManifest(path: URL): PackageManifest {
  return JSON.parse(readFileSync(path, 'utf-8')) as PackageManifest;
}

function getDefaultPackageManifests(): Record<string, PackageManifest> {
  return {
    platejs: readPackageManifest(
      new URL('../../../packages/platejs/package.json', import.meta.url)
    ),
    plitejs: readPackageManifest(
      new URL('../../../packages/plitejs/package.json', import.meta.url)
    ),
  };
}

function getPackageName(specifier: string) {
  if (
    specifier.startsWith('.') ||
    specifier.startsWith('/') ||
    specifier.startsWith('@/') ||
    specifier.startsWith('#') ||
    specifier.includes('://') ||
    NODE_BUILTINS.has(specifier)
  ) {
    return null;
  }
  if (specifier.startsWith('@')) {
    const [scope, name] = specifier.split('/');

    return name ? `${scope}/${name}` : specifier;
  }

  return specifier.split('/')[0];
}

function parsePackageDependency(dependency: string) {
  if (dependency.startsWith('@')) {
    const versionSeparator = dependency.indexOf(
      '@',
      dependency.indexOf('/') + 1
    );

    return versionSeparator === -1
      ? { name: dependency, range: null }
      : {
          name: dependency.slice(0, versionSeparator),
          range: dependency.slice(versionSeparator + 1),
        };
  }

  const versionSeparator = dependency.indexOf('@');

  return versionSeparator === -1
    ? { name: dependency, range: null }
    : {
        name: dependency.slice(0, versionSeparator),
        range: dependency.slice(versionSeparator + 1),
      };
}

function getExactEntrypoint(
  specifier: string,
  dags: EntrypointDags,
  { publicOnly }: { publicOnly: boolean }
) {
  for (const [packageName, definition] of Object.entries(dags)) {
    const entrypointName =
      specifier === packageName
        ? 'root'
        : specifier.startsWith(`${packageName}/`)
          ? specifier.slice(packageName.length + 1)
          : null;

    if (
      entrypointName &&
      definition.entrypoints[entrypointName] &&
      (!publicOnly || definition.entrypoints[entrypointName].public !== false)
    ) {
      return { entrypointName, packageName };
    }
  }

  return null;
}

function formatContext(
  itemName: string,
  filePath: string,
  imported: ModuleImport
) {
  return `${itemName}:${filePath}:${imported.line}:${imported.column} -> ${imported.specifier}`;
}

function assertSourcePath(sourceRoot: string, filePath: string) {
  const absoluteRoot = resolve(sourceRoot);
  const sourcePath = resolve(absoluteRoot, filePath);
  const relativePath = relative(absoluteRoot, sourcePath);

  if (
    isAbsolute(relativePath) ||
    relativePath === '..' ||
    relativePath.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)
  ) {
    throw new Error(`Registry source path escapes its root: ${filePath}`);
  }

  return sourcePath;
}

function addRequirement(
  requirements: Map<string, DependencyRequirement>,
  name: string,
  requirement: DependencyRequirement
) {
  const existing = requirements.get(name);

  if (!existing) {
    requirements.set(name, requirement);

    return;
  }
  if (!existing.range) {
    requirements.set(name, requirement.range ? requirement : existing);

    return;
  }
  if (!requirement.range) return;
  const intersection = intersectPackageVersionRanges(
    existing.range,
    requirement.range
  );

  if (!intersection) {
    throw new Error(
      `${requirement.context}: derived ${name}@${requirement.range} conflicts with ${name}@${existing.range} required by ${existing.context}.`
    );
  }
  requirements.set(name, {
    context: `${existing.context}; ${requirement.context}`,
    range: intersection,
  });
}

function reconcileDependencies(
  authoredDependencies: readonly string[],
  derivedRequirements: Map<string, DependencyRequirement>,
  itemName: string
) {
  const authoredByName = new Map<
    string,
    { dependency: string; range: string | null }
  >();

  for (const dependency of authoredDependencies) {
    const parsed = parsePackageDependency(dependency);
    const existing = authoredByName.get(parsed.name);

    if (existing) {
      throw new Error(
        `${itemName}: authored dependencies contain multiple requirements for ${parsed.name}: ${existing.dependency}, ${dependency}.`
      );
    }
    authoredByName.set(parsed.name, { dependency, range: parsed.range });
  }

  for (const [name, requirement] of derivedRequirements) {
    const authored = authoredByName.get(name);

    if (!authored) continue;
    if (!authored.range) {
      throw new Error(
        requirement.range
          ? `${requirement.context}: authored ${authored.dependency} hides derived ${name}@${requirement.range}; delete it.`
          : `${requirement.context}: authored ${authored.dependency} duplicates derived ${name}; delete it.`
      );
    }
    if (
      requirement.range &&
      !packageVersionRangesIntersect(authored.range, requirement.range)
    ) {
      throw new Error(
        `${requirement.context}: authored ${authored.dependency} is incompatible with derived ${name}@${requirement.range}.`
      );
    }
  }

  const derived = [...derivedRequirements.entries()]
    .filter(([name]) => !authoredByName.has(name))
    .sort(([left], [right]) => left.localeCompare(right, 'en'))
    .map(([name, requirement]) =>
      requirement.range ? `${name}@${requirement.range}` : name
    );

  return [...authoredDependencies, ...derived];
}

function createColorUsePattern(cssVars: RegistryItem['cssVars']) {
  const names = new Set([
    ...Object.keys(cssVars?.light ?? {}),
    ...Object.keys(cssVars?.dark ?? {}),
    ...Object.keys(cssVars?.theme ?? {})
      .filter((key) => key.startsWith('color-'))
      .map((key) => key.slice('color-'.length)),
  ]);

  if (names.size === 0) return null;

  const alternatives = [...names]
    .map((name) => name.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`))
    .join('|');
  const cssVariablePrefix = '--(?:color-)?';

  return new RegExp(
    String.raw`(?<![\w-])(?:${TAILWIND_COLOR_UTILITY_PREFIX}|${cssVariablePrefix})(?:${alternatives})(?![\w-])`
  );
}

function getPlateDependencyNames(dependencies: readonly string[]) {
  return new Set(
    dependencies
      .filter((dependency) => dependency.startsWith('@plate/'))
      .map((dependency) => dependency.slice('@plate/'.length))
  );
}

function emitRegistryDependencies(
  authored: readonly string[],
  requiredPlate: Map<string, string>,
  requiredShadcn: Map<string, string>
) {
  for (const dependency of authored) {
    const context = dependency.startsWith('@plate/')
      ? requiredPlate.get(dependency.slice('@plate/'.length))
      : dependency.includes('://')
        ? undefined
        : requiredShadcn.get(dependency.replace(/^@shadcn\//, ''));

    if (context) {
      throw new Error(
        `${context}: registryDependencies lists ${dependency}, which this import already installs; delete it.`
      );
    }
  }

  const byName = (left: string, right: string) =>
    left.localeCompare(right, 'en');

  return [
    ...authored,
    ...[...requiredPlate.keys()].sort(byName).map((name) => `@plate/${name}`),
    ...[...requiredShadcn.keys()].sort(byName),
  ];
}

export function deriveRegistryDependencies(
  registry: Registry,
  options: DeriveRegistryDependenciesOptions
): Registry {
  const dags: EntrypointDags = options.entrypointDags ?? defaultEntrypointDags;
  const packageManifests =
    options.packageManifests ?? getDefaultPackageManifests();
  const hostProvidedAliases = new Set(
    options.hostProvidedAliases ?? DEFAULT_HOST_PROVIDED_ALIASES
  );
  const hostProvidedPackages = new Set(
    options.hostProvidedPackages ?? DEFAULT_HOST_PROVIDED_PACKAGES
  );
  const authoredVersions = new Map<
    string,
    { dependency: string; itemName: string }
  >();

  for (const item of registry.items) {
    for (const dependency of item.dependencies ?? []) {
      const parsed = parsePackageDependency(dependency);

      if (!parsed.range) continue;

      const existing = authoredVersions.get(parsed.name);

      if (existing && existing.dependency !== dependency) {
        throw new Error(
          `${item.name}: authored dependency ${dependency} conflicts with ${existing.dependency} in ${existing.itemName}.`
        );
      }
      if (!existing) {
        authoredVersions.set(parsed.name, { dependency, itemName: item.name });
      }
    }
  }

  const itemsByName = new Map(registry.items.map((item) => [item.name, item]));
  const targetResolver = createRegistryInstalledTargetResolver(registry);
  const colorItemPatterns = registry.items.flatMap((entry) => {
    if (
      entry.type !== 'registry:lib' ||
      entry.meta?.registry === false ||
      (entry.files?.length ?? 0) > 0
    ) {
      return [];
    }
    const pattern = createColorUsePattern(entry.cssVars);

    return pattern ? [{ name: entry.name, pattern }] : [];
  });

  for (const item of registry.items) {
    for (const file of item.files ?? []) {
      if (isShadcnCopySource(file.path)) {
        throw new Error(
          `${item.name}:${file.path}: a copied shadcn component is never served; import it so the install uses the project's own.`
        );
      }
    }
    for (const dependency of item.registryDependencies ?? []) {
      if (
        dependency.startsWith('@plate/') &&
        !itemsByName.has(dependency.slice('@plate/'.length))
      ) {
        throw new Error(
          `${item.name}: unknown Plate registry dependency ${dependency}.`
        );
      }
    }
  }

  return {
    ...registry,
    items: registry.items.map((item) => {
      const isDocsOnly = item.meta?.registry === false;
      const requirements = new Map<string, DependencyRequirement>();
      const authoredEdges = item.registryDependencies ?? [];
      const directPlateDependencies = getPlateDependencyNames(authoredEdges);
      const requiredPlate = new Map<string, string>();
      const requiredShadcn = new Map<string, string>();
      const sharedImports: Array<{ context: string; owners: string[] }> = [];

      const addEntrypointPeers = (
        initialSpecifier: string,
        context: string
      ) => {
        const initialTarget = getExactEntrypoint(initialSpecifier, dags, {
          publicOnly: true,
        });

        if (!initialTarget) {
          throw new Error(
            `${context}: unknown public Plate/Plite entrypoint ${initialSpecifier}.`
          );
        }

        const visited = new Set<string>();
        const visit = (packageName: string, entrypointName: string) => {
          const identity = `${packageName}/${entrypointName}`;

          if (visited.has(identity)) return;
          visited.add(identity);

          const entrypoint = dags[packageName]?.entrypoints[entrypointName];

          if (!entrypoint) {
            throw new Error(
              `${context}: missing entrypoint DAG node ${identity}.`
            );
          }

          for (const peerDependency of entrypoint.peerDependencies ?? []) {
            if (hostProvidedPackages.has(peerDependency)) continue;

            const version =
              packageManifests[packageName]?.peerDependencies?.[peerDependency];

            if (!version) {
              throw new Error(
                `${context}: ${identity} requires ${peerDependency}, but ${packageName}/package.json has no peer dependency version.`
              );
            }
            addRequirement(requirements, peerDependency, {
              context: `${context} via ${identity}`,
              range: version,
            });
          }

          for (const dependency of entrypoint.dependencies ?? []) {
            visit(packageName, dependency);
          }
          for (const dependency of entrypoint.externalDependencies ?? []) {
            const target = getExactEntrypoint(dependency, dags, {
              publicOnly: false,
            });

            if (!target) {
              throw new Error(
                `${context}: ${identity} references missing external entrypoint ${dependency}.`
              );
            }
            visit(target.packageName, target.entrypointName);
          }
        };

        visit(initialTarget.packageName, initialTarget.entrypointName);
      };

      const { cache, transformSource } = options;
      let transformCache: Map<string, string> | null = null;
      if (cache && transformSource) {
        transformCache =
          cache.transformedByTransform.get(transformSource) ?? null;
        if (!transformCache) {
          transformCache = new Map<string, string>();
          cache.transformedByTransform.set(transformSource, transformCache);
        }
      }

      for (const file of item.files ?? []) {
        const sourcePath = assertSourcePath(options.sourceRoot, file.path);
        let source = cache?.sourcesByPath.get(sourcePath);

        if (source === undefined) {
          try {
            source = readFileSync(sourcePath, 'utf-8');
          } catch (error) {
            throw new Error(
              `${item.name}:${file.path}: unable to read registry source: ${error instanceof Error ? error.message : String(error)}`,
              { cause: error }
            );
          }
          cache?.sourcesByPath.set(sourcePath, source);
        }

        let served: string;
        if (options.transformSource) {
          const transformKey = `${file.path}\0${file.type}\0${source}`;
          const cachedTransformed = transformCache?.get(transformKey);
          if (cachedTransformed === undefined) {
            served = options.transformSource({
              content: source,
              path: file.path,
              type: file.type,
            });
            transformCache?.set(transformKey, served);
          } else {
            served = cachedTransformed;
          }
        } else {
          served = source;
        }

        for (const { name, pattern } of colorItemPatterns) {
          if (
            name !== item.name &&
            pattern.test(served) &&
            !directPlateDependencies.has(name) &&
            !requiredPlate.has(name)
          ) {
            requiredPlate.set(
              name,
              `${item.name}:${file.path} uses a ${name} color`
            );
          }
        }
        if (!isImportableRegistrySource(file.path)) continue;

        const importKey = `${file.path}\0${served}`;
        let parsedImports = cache?.importsByContent.get(importKey);
        if (parsedImports === undefined) {
          parsedImports = parseModuleImports(served, {
            filePath: file.path,
          });
          cache?.importsByContent.set(importKey, parsedImports);
        }

        for (const imported of parsedImports) {
          const context = formatContext(item.name, file.path, imported);
          const { specifier } = imported;

          if (specifier === ICON_PLACEHOLDER_MODULE) continue;

          const shadcnName = getShadcnRegistryName(specifier, file.path);

          if (shadcnName) {
            if (!requiredShadcn.has(shadcnName)) {
              requiredShadcn.set(shadcnName, context);
            }
            continue;
          }
          if (hostProvidedAliases.has(specifier)) continue;

          if (specifier.startsWith('.') || specifier.startsWith('@/')) {
            const owners = targetResolver.resolveCopiedOwners(file, specifier);

            if (!owners) {
              if (isDocsOnly) continue;

              throw new Error(`${context}: no installed registry target.`);
            }

            if (owners.has(item.name)) continue;

            const publishedOwners = [...owners].filter(
              (owner) => itemsByName.get(owner)?.meta?.registry !== false
            );

            if (publishedOwners.length === 0) {
              if (isDocsOnly) continue;

              throw new Error(
                `${context}: no published registry item installs this target.`
              );
            }
            if (publishedOwners.length === 1) {
              if (!requiredPlate.has(publishedOwners[0])) {
                requiredPlate.set(publishedOwners[0], context);
              }
              continue;
            }
            sharedImports.push({ context, owners: publishedOwners });
            continue;
          }

          const packageName = getPackageName(specifier);

          if (!packageName || hostProvidedPackages.has(packageName)) continue;

          addRequirement(requirements, packageName, {
            context,
            range: null,
          });

          if (packageName === 'platejs' || packageName === 'plitejs') {
            addEntrypointPeers(specifier, context);
          }
          if (packageName === '@ui-sdk/react') {
            addRequirement(requirements, '@ui-sdk/core', {
              context,
              range: null,
            });
          }
        }
      }

      for (const { context, owners } of sharedImports) {
        if (owners.some((owner) => requiredPlate.has(owner))) continue;
        if (
          owners.filter((owner) => directPlateDependencies.has(owner))
            .length !== 1
        ) {
          throw new Error(
            `${context}: installed registry target is ambiguous between ${owners.join(', ')}; list exactly one of ${owners.map((owner) => `@plate/${owner}`).join(', ')}.`
          );
        }
      }

      const dependencies = reconcileDependencies(
        item.dependencies ?? [],
        requirements,
        item.name
      );

      const { registryDependencies: _authoredEdges, ...rest } =
        dependencies.length > 0 || item.dependencies
          ? { ...item, dependencies }
          : { ...item };
      const registryDependencies = emitRegistryDependencies(
        authoredEdges,
        requiredPlate,
        requiredShadcn
      );

      return registryDependencies.length > 0
        ? { ...rest, registryDependencies }
        : rest;
    }),
  };
}
