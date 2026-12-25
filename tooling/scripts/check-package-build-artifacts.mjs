#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertNoPrivatePlateDeclarationBrands } from './check-package-declaration-brands.mjs';
import {
  assertNoRuntimeImportCycles,
  assertRuntimeImportBoundaries,
  getPackageRuntimeImportBoundaries,
  parseRuntimeModule,
  readRuntimeTargets,
  runtimeExtensionPattern,
} from './check-package-runtime-graph.mjs';

export { getPackageRuntimeImportBoundaries };

const topLevelAwaitBoundaryTypes = new Set([
  'ArrowFunctionExpression',
  'ClassMethod',
  'ClassPrivateMethod',
  'FunctionDeclaration',
  'FunctionExpression',
  'ObjectMethod',
  'StaticBlock',
]);
const rolldownRuntimeImportPattern =
  /import\s*\{([^}]*)\}\s*from\s*["'][^"']*\/_rolldown\/runtime\.js["']/gu;
const namespaceHelpers = new Set(['__exportAll', '__reExport']);
const namespaceMemberPattern = /\b\w+_exports\.(\w+)/gu;
const anyPluginDeclarationPattern =
  /\bdeclare\s+const\s+[A-Za-z_$][\w$]*Plugin\s*:\s*any\s*;/gu;
const incompleteReadonlyAliasPattern =
  /\btype\s+[A-Za-z_$][\w$]*(?:<[^;]+>)?\s*=\s*Readonly\s*;/gu;

export function getPackageBuildArtifacts(packageJson) {
  const artifacts = new Set();
  const addArtifact = (target) => {
    if (!target || target === './package.json') return;
    if (!target.startsWith('./dist/')) {
      throw new Error(`Public build target must live in ./dist: ${target}`);
    }

    artifacts.add(target.slice(2));
  };

  for (const value of Object.values(packageJson.exports ?? {})) {
    const runtimeTargets = readRuntimeTargets(value);
    const explicitTypesTargets = readTypesTargets(value);
    const typesTargets =
      explicitTypesTargets.length > 0
        ? explicitTypesTargets
        : runtimeTargets.map(toTypesTarget);

    for (const target of [...runtimeTargets, ...typesTargets]) {
      addArtifact(target);
    }
  }

  const binTargets =
    typeof packageJson.bin === 'string'
      ? [packageJson.bin]
      : Object.values(packageJson.bin ?? {});

  binTargets.forEach(addArtifact);

  if (artifacts.size === 0) {
    throw new Error('Package has no public build artifacts.');
  }

  return [...artifacts];
}

export function assertPackageBuildArtifacts(
  packageRoot = process.cwd(),
  { knownImportCycles = [], runtimeImportBoundaries = [] } = {}
) {
  const packageJson = JSON.parse(
    readFileSync(join(packageRoot, 'package.json'), 'utf-8')
  );
  const artifacts = getPackageBuildArtifacts(packageJson);
  const missing = artifacts.filter(
    (artifact) => !existsSync(join(packageRoot, artifact))
  );

  if (missing.length > 0) {
    throw new Error(`Missing public build artifacts: ${missing.join(', ')}`);
  }

  const erasedPlugins = artifacts
    .filter((artifact) => artifact.endsWith('.d.ts'))
    .flatMap((artifact) => {
      const source = readFileSync(join(packageRoot, artifact), 'utf-8');

      return [...source.matchAll(anyPluginDeclarationPattern)].map(
        (match) => `${artifact}: ${match[0]}`
      );
    });

  if (erasedPlugins.length > 0) {
    throw new Error(
      `Public plugin declarations collapsed to any:\n${erasedPlugins
        .map((entry) => `- ${entry}`)
        .join('\n')}`
    );
  }

  const incompleteReadonlyAliases = artifacts
    .filter((artifact) => artifact.endsWith('.d.ts'))
    .flatMap((artifact) => {
      const source = readFileSync(join(packageRoot, artifact), 'utf-8');

      return [...source.matchAll(incompleteReadonlyAliasPattern)].map(
        (match) => `${artifact}: ${match[0]}`
      );
    });

  if (incompleteReadonlyAliases.length > 0) {
    throw new Error(
      `Public declaration aliases lost their Readonly type arguments:\n${incompleteReadonlyAliases
        .map((entry) => `- ${entry}`)
        .join('\n')}`
    );
  }

  assertRuntimeImportBoundaries(
    packageRoot,
    packageJson,
    runtimeImportBoundaries
  );
  assertNoSynthesizedNamespaces(packageRoot);
  assertNoTopLevelAwait(packageRoot, packageJson);
  assertNoRuntimeImportCycles(packageRoot, knownImportCycles);

  assertNoPrivatePlateDeclarationBrands(packageRoot);
}

export function assertPackageRuntimeImportBoundaries(
  packageRoot = process.cwd(),
  { runtimeImportBoundaries = [] } = {}
) {
  const packageJson = JSON.parse(
    readFileSync(join(packageRoot, 'package.json'), 'utf-8')
  );

  assertRuntimeImportBoundaries(
    packageRoot,
    packageJson,
    runtimeImportBoundaries
  );
  assertNoSynthesizedNamespaces(packageRoot);
  assertNoTopLevelAwait(packageRoot, packageJson);
}

export function findTopLevelAwaitInAst(ast) {
  let found = null;

  const visit = (node) => {
    if (!node || typeof node !== 'object' || found) return;
    if (topLevelAwaitBoundaryTypes.has(node.type)) return;

    if (
      node.type === 'AwaitExpression' ||
      (node.type === 'ForOfStatement' && node.await)
    ) {
      found = {
        column: node.loc?.start?.column ?? 0,
        line: node.loc?.start?.line ?? 0,
        type: node.type,
      };
      return;
    }

    for (const [key, value] of Object.entries(node)) {
      if (key === 'loc' || key === 'start' || key === 'end') continue;
      if (Array.isArray(value)) {
        for (const child of value) {
          if (child && typeof child.type === 'string') visit(child);
        }
      } else if (value && typeof value.type === 'string') {
        visit(value);
      }
    }
  };

  visit(ast.program);

  return found;
}

export function findTopLevelAwaitInSource(source, filePath) {
  if (!source.includes('await')) return null;

  return findTopLevelAwaitInAst(parseRuntimeModule(source, filePath));
}

function getPackageBinDistTargets(packageJson) {
  const targets =
    typeof packageJson.bin === 'string'
      ? [packageJson.bin]
      : Object.values(packageJson.bin ?? {});

  return new Set(
    targets
      .filter((target) => typeof target === 'string')
      .map((target) => target.replace(/^\.\//u, ''))
  );
}

// Top-level await makes a module and every static ESM importer async, which
// triggers Safari/WebKit initialization races on concurrently imported chunks
// and breaks synchronous require(esm) in Node.
function assertNoTopLevelAwait(packageRoot, packageJson) {
  const distRoot = join(packageRoot, 'dist');
  if (!existsSync(distRoot)) return;

  const hasRuntimeExports = Object.values(packageJson.exports ?? {})
    .flatMap(readRuntimeTargets)
    .some((target) => runtimeExtensionPattern.test(target));
  if (!hasRuntimeExports) return;

  const binTargets = getPackageBinDistTargets(packageJson);
  const violations = [];

  for (const rawFile of readdirSync(distRoot, { recursive: true })) {
    const file = rawFile.split(sep).join('/');
    if (!runtimeExtensionPattern.test(file)) continue;

    const distPath = `dist/${file}`;
    if (binTargets.has(distPath)) continue;

    const source = readFileSync(join(distRoot, file), 'utf-8');
    const hit = findTopLevelAwaitInSource(source, distPath);
    if (hit) {
      violations.push(`${distPath}:${hit.line}:${hit.column + 1}`);
    }
  }

  if (violations.length > 0) {
    throw new Error(
      `Library runtime modules cannot contain top-level await (turns every static importer into an async ESM module):\n${violations
        .map((entry) => `- ${entry}`)
        .join(
          '\n'
        )}\nLoad optional peers synchronously or behind an explicit async boundary instead.`
    );
  }
}

function assertNoSynthesizedNamespaces(packageRoot) {
  const distRoot = join(packageRoot, 'dist');
  if (!existsSync(distRoot)) return;

  const sources = readdirSync(distRoot, { recursive: true })
    .map((file) => file.split(sep).join('/'))
    .filter((file) => runtimeExtensionPattern.test(file))
    .map((file) => [file, readFileSync(join(distRoot, file), 'utf-8')]);
  const builders = sources.filter(([, source]) =>
    [...source.matchAll(rolldownRuntimeImportPattern)].some((match) =>
      match[1].split(',').some((name) => namespaceHelpers.has(name.trim()))
    )
  );

  if (builders.length === 0) return;

  const files = builders.map(([file]) => `dist/${file}`).join(', ');
  const reached = [
    ...new Set(
      sources.flatMap(([, source]) =>
        [...source.matchAll(namespaceMemberPattern)].map((match) => match[1])
      )
    ),
  ].sort((a, b) => a.localeCompare(b));

  throw new Error(
    `Runtime modules build namespace objects that defeat consumer tree shaking: ${files}.\nRe-export by name each value an importer reaches through \`export * from\` an external package: ${reached.join(', ')}`
  );
}

function readTypesTargets(value) {
  if (!value || typeof value !== 'object') return [];

  return Object.entries(value).flatMap(([key, nestedValue]) =>
    key === 'types' && typeof nestedValue === 'string'
      ? [nestedValue]
      : readTypesTargets(nestedValue)
  );
}

const toTypesTarget = (runtimeTarget) =>
  runtimeExtensionPattern.test(runtimeTarget)
    ? runtimeTarget.replace(runtimeExtensionPattern, '.d.ts')
    : null;

function isMainModule() {
  const entrypoint = process.argv[1];

  return !!entrypoint && resolve(entrypoint) === fileURLToPath(import.meta.url);
}

if (isMainModule()) {
  try {
    assertPackageBuildArtifacts(resolve(process.argv[2] ?? '.'));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    console.error(
      'Fix: rebuild the package (`pnpm turbo run build --filter=<pkg>`) and verify package.json exports match dist artifacts.'
    );
    process.exit(1);
  }
}
