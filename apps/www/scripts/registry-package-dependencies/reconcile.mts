import { builtinModules } from 'node:module';
import { isAbsolute, relative, resolve } from 'node:path';

import type { RegistryItem } from 'shadcn/schema';

import type { ModuleImport } from '../registry-imports.mts';
import {
  intersectPackageVersionRanges,
  packageVersionRangesIntersect,
} from '../registry-package-version.mts';

export type DependencyRequirement = {
  context: string;
  range: string | null;
};

const TAILWIND_COLOR_UTILITY_PREFIX =
  '(?:bg|text|decoration|border(?:-[xysebtlr])?|divide|outline|ring(?:-offset)?|inset-ring|shadow|inset-shadow|drop-shadow|text-shadow|accent|caret|fill|stroke|from|via|to|placeholder)-';
const NODE_BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((moduleName) => `node:${moduleName}`),
]);

export function getPackageName(specifier: string) {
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

export function parsePackageDependency(dependency: string) {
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

export function formatContext(
  itemName: string,
  filePath: string,
  imported: ModuleImport
) {
  return `${itemName}:${filePath}:${imported.line}:${imported.column} -> ${imported.specifier}`;
}

export function assertSourcePath(sourceRoot: string, filePath: string) {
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

export function addRequirement(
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

export function reconcileDependencies(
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

export function createColorUsePattern(cssVars: RegistryItem['cssVars']) {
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

  return {
    pattern: new RegExp(
      String.raw`(?<![\w-])(?:${TAILWIND_COLOR_UTILITY_PREFIX}|${cssVariablePrefix})(?:${alternatives})(?![\w-])`
    ),
    quickPattern: new RegExp(alternatives),
  };
}

export function getPlateDependencyNames(dependencies: readonly string[]) {
  return new Set(
    dependencies
      .filter((dependency) => dependency.startsWith('@plate/'))
      .map((dependency) => dependency.slice('@plate/'.length))
  );
}

export function emitRegistryDependencies(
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
