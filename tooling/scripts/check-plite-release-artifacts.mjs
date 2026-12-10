#!/usr/bin/env node

import { spawn, spawnSync } from 'node:child_process';
import {
  constants as fsConstants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { builtinModules } from 'node:module';
import { availableParallelism, tmpdir } from 'node:os';
import {
  dirname,
  join,
  posix as posixPath,
  relative,
  resolve,
  sep,
} from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse } from '@babel/parser';

import { ensureRegistry } from '../../apps/www/scripts/registry-cache.mjs';
import {
  entrypointDags,
  getPublicEntrypointRuntimeRows,
  resolvePublicEntrypoint,
} from '../entrypoints/entrypoint-dag.mjs';
import { createSsrRuntimeProofSource } from '../entrypoints/entrypoint-runtime.mjs';
import {
  DOCS_DIR,
  docsIndexHeading,
  listPlateSkillFiles,
  PLATE_SKILL_DIR,
  PLATE_SKILL_PATH,
} from './build-package-docs.mjs';
import {
  PLATE_DOM_EXPORTS,
  PLATE_FACADE_DIFFS,
} from './plate-facade-diffs.mjs';

export { PLATE_DOM_EXPORTS, PLATE_FACADE_DIFFS };

const { findRawJsxTags } =
  await import('../../apps/www/src/lib/docs-markdown.ts');

const compareStrings = (left, right) => {
  if (left < right) return -1;
  if (left > right) return 1;

  return 0;
};

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDirectory, '..', '..');
const temporaryRoot = join(repoRoot, '.tmp');
const typescriptCompiler = join(repoRoot, 'node_modules', '.bin', 'tsc');
const typescript5Compiler = join(
  repoRoot,
  'node_modules',
  'typescript5',
  'bin',
  'tsc'
);
const namedExportBlockPattern = /\bexport\s*\{([^}]*)\}/g;
const directNamedExportPattern =
  /\bexport\s+(?:async\s+)?(?:const|function|class|let|var)\s+([A-Za-z_$][\w$]*)/g;
const diagnosticStartPattern = /^(?:(.+?)\(\d+,\d+\): )?error TS\d+:/;
const identifierPattern = /^[A-Za-z_$][\w$]*$/;
const javascriptExtensionPattern = /\.(?:c|m)?js$/;
const leadingDotSlashPattern = /^\.\//;
const exportAliasPattern = /\s+as\s+/;
const builtins = new Set([
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
]);
const isFile = (filePath) =>
  existsSync(filePath) && statSync(filePath).isFile();

export const MIN_PACKED_README_BYTES = 500;
const readmeHeadingPattern = /^#\s+\S/m;
const readmeUsageSectionPattern = /^##\s+(?!license\b)\S/im;
const readmeCodeFencePattern = /```[\w-]*\r?\n[\s\S]*?\S[\s\S]*?\r?\n```/;
const readmeInstallCommandPattern =
  /\b(?:npm\s+i(?:nstall)?|pnpm\s+(?:add|dlx)|npx|bun(?:x|\s+add)|yarn\s+(?:add|dlx))\b/i;

export const PLITE_RELEASE_PACKAGES = [
  {
    allowedPlateRuntime: [],
    directory: 'packages/plitejs',
    docs: DOCS_DIR,
    name: 'plitejs',
    readme: { minBytes: MIN_PACKED_README_BYTES, verifyExports: true },
  },
  {
    allowedPlateRuntime: ['platejs'],
    directory: 'packages/test',
    name: '@platejs/test',
    readme: { minBytes: MIN_PACKED_README_BYTES, requireInstall: true },
  },
  {
    allowedPlateRuntime: ['platejs'],
    directory: 'packages/cli',
    name: '@platejs/cli',
    readme: { minBytes: MIN_PACKED_README_BYTES, requireInstall: true },
  },
  {
    allowedPlateRuntime: ['plitejs'],
    directory: 'packages/platejs',
    docs: DOCS_DIR,
    name: 'platejs',
    readme: {
      minBytes: MIN_PACKED_README_BYTES,
      requireInstall: true,
      verifyExports: true,
    },
    skills: listPlateSkillFiles().map((rel) => `${PLATE_SKILL_DIR}/${rel}`),
  },
];

const PLITE_PACKAGE_BOUNDARY_NAMES = new Set(['plitejs', 'platejs']);

const getPlitePackageBoundaryContracts = () =>
  PLITE_RELEASE_PACKAGES.filter(({ name }) =>
    PLITE_PACKAGE_BOUNDARY_NAMES.has(name)
  );

export function getPublicExports(packageJson) {
  const packageExports = packageJson.exports;

  if (!packageExports || typeof packageExports !== 'object') return [];

  return Object.entries(packageExports).map(([subpath, value]) => ({
    importTarget: readConditionalTarget(value, ['import', 'default']),
    specifier:
      subpath === '.'
        ? packageJson.name
        : `${packageJson.name}/${subpath.replace(leadingDotSlashPattern, '')}`,
    subpath,
    typesTarget: readPublicTypesTarget(value),
  }));
}

const getEntrypointRuntimeMetadata = (specifier) => {
  const target = resolvePublicEntrypoint(specifier);

  if (!target) return null;

  const entrypoint =
    entrypointDags[target.packageName].entrypoints[target.entrypointName];

  return {
    runtime: entrypoint.runtime,
    runtimeProof: entrypoint.runtimeProof,
    runtimeProofPeers: entrypoint.runtimeProofPeers ?? [],
  };
};

function assertPackedRuntimeCoverage(packedPackages) {
  const expected = getPublicEntrypointRuntimeRows().map(
    ({ specifier }) => specifier
  );
  const actual = packedPackages
    .flatMap(({ publicExports }) =>
      publicExports
        .filter(({ runtime }) => runtime !== undefined)
        .map(({ specifier }) => specifier)
    )
    .sort(compareStrings);

  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Packed runtime entrypoints differ from the canonical DAG. Expected ${expected.join(', ')}; received ${actual.join(', ')}.`
    );
  }
}

function readFileImportSpecifiers(filePath, kind, specifierCache) {
  const cacheKey = `${kind}:${filePath}`;
  if (specifierCache?.has(cacheKey)) {
    return specifierCache.get(cacheKey);
  }
  const source = readFileSync(filePath, 'utf-8');
  const specifiers =
    kind === 'types'
      ? collectDeclarationImportSpecifiers(source)
      : collectImportSpecifiers(source);
  specifierCache?.set(cacheKey, specifiers);
  return specifiers;
}

export function collectPublicExportOptionalPeers({
  kinds = ['runtime', 'types'],
  packageExport,
  packedPackage,
  packedPackages,
  specifierCache,
}) {
  const packedByName = new Map(
    packedPackages.map((item) => [item.packageJson.name, item])
  );
  const requiredPeers = new Set();
  const seen = new Set();
  const queue = [];

  const enqueueTarget = (owner, target, kind) => {
    if (!target) return;

    queue.push({
      filePath: resolvePackageTarget(owner.packageDirectory, target),
      kind,
      owner,
    });
  };

  if (kinds.includes('runtime')) {
    enqueueTarget(packedPackage, packageExport.importTarget, 'runtime');
  }
  if (kinds.includes('types')) {
    enqueueTarget(packedPackage, packageExport.typesTarget, 'types');
  }

  while (queue.length > 0) {
    const current = queue.shift();
    const seenKey = `${current.owner.packageJson.name}:${current.kind}:${current.filePath}`;

    if (seen.has(seenKey)) continue;
    seen.add(seenKey);

    const specifiers = readFileImportSpecifiers(
      current.filePath,
      current.kind,
      specifierCache
    );

    for (const specifier of specifiers) {
      if (specifier.startsWith('.')) {
        const absoluteTarget = resolve(dirname(current.filePath), specifier);
        const declarationTarget = absoluteTarget.replace(
          javascriptExtensionPattern,
          '.d.ts'
        );
        const candidates =
          current.kind === 'types'
            ? [
                declarationTarget,
                `${absoluteTarget}.d.ts`,
                join(absoluteTarget, 'index.d.ts'),
              ]
            : [
                absoluteTarget,
                `${absoluteTarget}.js`,
                join(absoluteTarget, 'index.js'),
              ];
        const target = candidates.find(isFile);

        if (target) {
          queue.push({ ...current, filePath: target });
        }
        continue;
      }
      if (specifier.startsWith('#')) {
        const resolved = resolvePackageSubpathImport(
          current.owner.packageJson,
          specifier
        );

        if (resolved) {
          const targets =
            current.kind === 'types'
              ? [readPublicTypesTarget(resolved.value)]
                  .filter(Boolean)
                  .map((target) =>
                    resolved.substitution === null
                      ? target
                      : target.replaceAll('*', resolved.substitution)
                  )
              : collectSubpathImportRuntimeTargets(
                  resolved.value,
                  resolved.substitution
                );

          for (const target of targets) {
            if (target.startsWith('.')) {
              enqueueTarget(current.owner, target, current.kind);
              continue;
            }
            if (
              target.startsWith('/') ||
              target.startsWith('#') ||
              target.includes(':')
            ) {
              continue;
            }
            const dependencyName = getDependencyName(target);
            const optionalPeers = getOptionalPeerNames(
              current.owner.packageJson
            );

            if (optionalPeers.has(dependencyName)) {
              requiredPeers.add(dependencyName);
            }
          }
        }
        continue;
      }
      if (specifier.startsWith('/') || specifier.includes(':')) continue;

      const dependencyName = getDependencyName(specifier);
      const optionalPeers = getOptionalPeerNames(current.owner.packageJson);

      if (optionalPeers.has(dependencyName)) {
        requiredPeers.add(dependencyName);
      }

      const packedDependency = packedByName.get(dependencyName);

      if (packedDependency) {
        const dependencyExport = packedDependency.publicExports.find(
          (item) => item.specifier === specifier
        );

        if (!dependencyExport) {
          throw new Error(
            `${current.owner.packageJson.name} imports unexported packed entrypoint ${specifier}.`
          );
        }

        enqueueTarget(
          packedDependency,
          current.kind === 'types'
            ? dependencyExport.typesTarget
            : dependencyExport.importTarget,
          current.kind
        );
        continue;
      }

      const typePackage = dependencyName.startsWith('@')
        ? `@types/${dependencyName.slice(1).replace('/', '__')}`
        : `@types/${dependencyName}`;

      if (optionalPeers.has(typePackage)) {
        requiredPeers.add(typePackage);
      }
    }
  }

  return [...requiredPeers].sort(compareStrings);
}

function getOptionalPeerNames(packageJson) {
  return new Set(
    Object.entries(packageJson.peerDependenciesMeta ?? {})
      .filter(([, metadata]) => metadata?.optional === true)
      .map(([name]) => name)
  );
}

function collectAllowedProofPackages({
  packedPackage,
  packedPackages,
  requiredOptionalPackages,
}) {
  const packedByName = new Map(
    packedPackages.map((item) => [item.packageJson.name, item])
  );
  const requiredOptional = new Set(requiredOptionalPackages);
  const allowed = new Set(requiredOptional);
  const queue = [packedPackage.packageJson.name];
  const visited = new Set();

  while (queue.length > 0) {
    const packageName = queue.shift();

    if (visited.has(packageName)) continue;
    visited.add(packageName);
    allowed.add(packageName);

    const current = packedByName.get(packageName);

    if (!current) continue;

    const optionalPeers = getOptionalPeerNames(current.packageJson);
    const requiredDependencies = [
      ...Object.keys(current.packageJson.dependencies ?? {}),
      ...Object.keys(current.packageJson.peerDependencies ?? {}).filter(
        (name) => !optionalPeers.has(name) || requiredOptional.has(name)
      ),
    ];

    for (const dependencyName of requiredDependencies) {
      allowed.add(dependencyName);
      if (packedByName.has(dependencyName)) {
        queue.push(dependencyName);
      }
    }
  }

  return allowed;
}

export function createPackedPublicExportPeerProofs(
  packedPackages,
  { specifierCache = new Map() } = {}
) {
  const allOptionalPeers = new Set(
    packedPackages.flatMap(({ packageJson }) => [
      ...getOptionalPeerNames(packageJson),
    ])
  );
  const declarationPackageNames = packedPackages.map(
    ({ packageJson }) => packageJson.name
  );
  const groups = new Map();

  for (const packedPackage of packedPackages) {
    for (const packageExport of packedPackage.publicExports) {
      if (
        packageExport.subpath === './package.json' ||
        !javascriptExtensionPattern.test(packageExport.importTarget ?? '')
      ) {
        continue;
      }

      const requiredOptionalPackages = collectPublicExportOptionalPeers({
        packageExport,
        packedPackage,
        packedPackages,
        specifierCache,
      });
      const key = `${packedPackage.packageJson.name}:${packageExport.runtime}:${requiredOptionalPackages.join(',')}`;
      const existing = groups.get(key);

      if (existing) {
        existing.specifiers.push(packageExport.specifier);
        continue;
      }

      const allowedPackages = collectAllowedProofPackages({
        packedPackage,
        packedPackages,
        requiredOptionalPackages,
      });
      const typePackages = ['@types/node'];

      if (allowedPackages.has('react')) typePackages.push('@types/react');
      if (allowedPackages.has('react-dom')) {
        typePackages.push('@types/react-dom');
      }

      groups.set(key, {
        declarationPackageNames,
        forbiddenPackages: [...allOptionalPeers]
          .filter((name) => !allowedPackages.has(name))
          .sort(compareStrings),
        packageNames: [packedPackage.packageJson.name],
        requiredOptionalPackages,
        runtime: packageExport.runtime,
        specifiers: [packageExport.specifier],
        typePackages,
      });
    }
  }

  return [...groups.values()].sort((left, right) =>
    compareStrings(left.specifiers[0], right.specifiers[0])
  );
}

export function createPackedHeadlessRuntimeProofs(
  packedPackages,
  { specifierCache = new Map() } = {}
) {
  const allOptionalPeers = new Set(
    packedPackages.flatMap(({ packageJson }) => [
      ...getOptionalPeerNames(packageJson),
    ])
  );
  const declarationPackageNames = packedPackages.map(
    ({ packageJson }) => packageJson.name
  );
  const groups = new Map();

  for (const packedPackage of packedPackages) {
    for (const packageExport of packedPackage.publicExports) {
      if (
        packageExport.runtime !== 'headless' ||
        !javascriptExtensionPattern.test(packageExport.importTarget ?? '')
      ) {
        continue;
      }

      const requiredOptionalPackages = collectPublicExportOptionalPeers({
        kinds: ['runtime'],
        packageExport,
        packedPackage,
        packedPackages,
        specifierCache,
      });
      const key = `${packedPackage.packageJson.name}:${requiredOptionalPackages.join(',')}`;
      const existing = groups.get(key);

      if (existing) {
        existing.specifiers.push(packageExport.specifier);
        existing.runtimeProofs.push(packageExport.runtimeProof ?? null);
        existing.runtimeProofPeers.push(packageExport.runtimeProofPeers ?? []);
        continue;
      }

      const allowedPackages = collectAllowedProofPackages({
        packedPackage,
        packedPackages,
        requiredOptionalPackages,
      });

      groups.set(key, {
        declarationPackageNames,
        forbiddenPackages: [...allOptionalPeers]
          .filter((name) => !allowedPackages.has(name))
          .sort(compareStrings),
        packageNames: [packedPackage.packageJson.name],
        requiredOptionalPackages,
        runtime: 'headless',
        runtimeProofPeers: [packageExport.runtimeProofPeers ?? []],
        runtimeProofs: [packageExport.runtimeProof ?? null],
        specifiers: [packageExport.specifier],
        typecheck: false,
        typePackages: [],
      });
    }
  }

  return [...groups.values()].sort((left, right) =>
    compareStrings(left.specifiers[0], right.specifiers[0])
  );
}

function filterTypeScriptConsumerDiagnostics(
  output,
  consumerDirectory,
  packageNames
) {
  const kept = [];
  let keepCurrent = false;
  const packagePaths = packageNames?.map((packageName) =>
    join('node_modules', ...packageName.split('/'))
  );

  for (const line of output.split('\n')) {
    const match = line.match(diagnosticStartPattern);

    if (match) {
      const filePath = match[1];

      if (!filePath) {
        keepCurrent = true;
      } else {
        const relativePath = relative(
          consumerDirectory,
          resolve(consumerDirectory, filePath)
        );
        const isConsumerPath =
          relativePath !== '..' &&
          !relativePath.startsWith(`..${sep}`) &&
          !relativePath.startsWith(sep);
        keepCurrent =
          isConsumerPath &&
          (!packagePaths ||
            relativePath === 'consumer.ts' ||
            packagePaths.some(
              (packagePath) =>
                relativePath === packagePath ||
                relativePath.startsWith(`${packagePath}${sep}`)
            ));
      }
    }

    if (keepCurrent) kept.push(line);
  }

  return kept.join('\n').trim();
}

export function parseRuntimeExportNames(source) {
  const names = new Set();

  for (const match of source.matchAll(namedExportBlockPattern)) {
    for (const item of match[1].split(',')) {
      const tokens = item.trim().split(exportAliasPattern);
      const name = tokens.at(-1)?.trim();

      if (name && name !== 'default' && identifierPattern.test(name)) {
        names.add(name);
      }
    }
  }

  for (const match of source.matchAll(directNamedExportPattern)) {
    names.add(match[1]);
  }

  return [...names].sort(compareStrings);
}

export function collectExternalImports(source) {
  return collectImportSpecifiers(source).filter(
    (specifier) =>
      !specifier.startsWith('.') &&
      !specifier.startsWith('/') &&
      !specifier.startsWith('#') &&
      !specifier.includes(':')
  );
}

function collectAstImportSpecifiers(source, plugins = []) {
  const root = parse(source, {
    plugins,
    sourceType: 'module',
  });
  const imports = new Set();

  const visit = (node) => {
    if (!node || typeof node !== 'object') return;

    if (
      (node.type === 'ImportDeclaration' ||
        node.type === 'ExportNamedDeclaration' ||
        node.type === 'ExportAllDeclaration') &&
      node.source?.type === 'StringLiteral'
    ) {
      imports.add(node.source.value);
    } else if (
      node.type === 'CallExpression' &&
      node.callee?.type === 'Import' &&
      node.arguments?.[0]?.type === 'StringLiteral'
    ) {
      imports.add(node.arguments[0].value);
    } else if (
      node.type === 'CallExpression' &&
      node.callee?.type === 'Identifier' &&
      node.callee.name === 'require' &&
      node.arguments?.[0]?.type === 'StringLiteral'
    ) {
      imports.add(node.arguments[0].value);
    } else if (
      node.type === 'ImportExpression' &&
      node.source?.type === 'StringLiteral'
    ) {
      imports.add(node.source.value);
    } else if (
      node.type === 'TSImportType' &&
      node.argument?.type === 'StringLiteral'
    ) {
      imports.add(node.argument.value);
    }

    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else visit(value);
    }
  };

  visit(root);
  return [...imports].sort(compareStrings);
}

function collectImportSpecifiers(source) {
  return collectAstImportSpecifiers(source);
}

function collectDeclarationImportSpecifiers(source) {
  return collectAstImportSpecifiers(source, ['typescript']);
}

function auditPackedDocs({ docs, files, packageJson }) {
  const indexPath = `${docs}/llms.txt`;
  const index = files.find((file) => normalizePackedPath(file) === indexPath);

  if (!index) {
    return [
      `${indexPath} is missing, so the release would ship without its docs`,
    ];
  }

  const errors = [];
  const heading = docsIndexHeading(packageJson);
  const packedFiles = new Set(files.map(normalizePackedPath));
  const pages = [...index.source.matchAll(/\]\(([^)]+\.md)\)/g)].map(
    ([, page]) => page
  );

  if (index.source.split('\n', 1)[0] !== heading) {
    errors.push(`${indexPath} must open with "${heading}"`);
  }
  if (pages.length === 0) errors.push(`${indexPath} lists no pages`);
  for (const page of pages) {
    if (!packedFiles.has(`${docs}/${page}`)) {
      errors.push(`${indexPath} lists ${page}, which the package lacks`);
    }
    if (
      packageJson.name === 'platejs' &&
      (page === 'plite.md' || page.startsWith('plite/'))
    ) {
      errors.push(
        `${indexPath} lists Plite page ${page}, violating the Plate/Plite boundary`
      );
    }
  }

  for (const file of files) {
    const packedPath = normalizePackedPath(file);
    if (!packedPath.startsWith(`${docs}/`) || !packedPath.endsWith('.md')) {
      continue;
    }

    if (
      packageJson.name === 'platejs' &&
      (packedPath === `${docs}/plite.md` ||
        packedPath.startsWith(`${docs}/plite/`))
    ) {
      errors.push(
        `${packedPath} must not be packed in platejs (Plite belongs in plitejs)`
      );
    }

    const leakedTags = findRawJsxTags(file.source ?? '');
    if (leakedTags.length > 0) {
      errors.push(
        `${packedPath} leaks raw JSX tag(s) in packed Markdown: ${leakedTags.map((tag) => `<${tag}>`).join(', ')}`
      );
    }
  }

  return errors;
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const readmePascalCaseSymbolPattern = /^[A-Z][A-Za-z0-9]*[a-z][A-Za-z0-9]*$/;
const readmeCodeBlockPattern = /```([\w-]*)\r?\n([\s\S]*?)\r?\n```/g;
const readmeImportSpecifiersPattern =
  /\bimport\s+(?:type\s+)?\{([^}]+)\}\s+from\s+['"]([^'"]+)['"]/g;
const readmeUseClausePattern =
  /\bUse\s+((?:`[^`]+`(?:\s*,\s*(?:and\s+|or\s+)?|\s+and\s+|\s+or\s+))*`[^`]+`)/g;
const readmeInlineCodePattern = /`([^`\r\n]+)`/g;
const readmeCallableIdentifierPattern = /^([A-Za-z_$][\w$]*)\s*\(/;
const readmeStaticMemberPattern = /^([A-Z][A-Za-z0-9]*[a-z][A-Za-z0-9]*)\./;
const readmeJsFenceLanguages = new Set([
  '',
  'js',
  'jsx',
  'mjs',
  'mts',
  'ts',
  'tsx',
]);

function collectBindingIdentifiers(pattern, names) {
  if (!pattern || typeof pattern !== 'object') return;
  if (pattern.type === 'Identifier') {
    names.add(pattern.name);
    return;
  }
  if (pattern.type === 'AssignmentPattern') {
    collectBindingIdentifiers(pattern.left, names);
    return;
  }
  if (pattern.type === 'RestElement') {
    collectBindingIdentifiers(pattern.argument, names);
    return;
  }
  if (pattern.type === 'ArrayPattern') {
    for (const element of pattern.elements) {
      collectBindingIdentifiers(element, names);
    }
    return;
  }
  if (pattern.type === 'ObjectPattern') {
    for (const prop of pattern.properties) {
      if (prop.type === 'RestElement') {
        collectBindingIdentifiers(prop.argument, names);
      } else {
        collectBindingIdentifiers(prop.value, names);
      }
    }
  }
}

function resolvePackedModulePath(filesByPath, fromPath, specifier, kind) {
  const base = posixPath.normalize(
    posixPath.join(posixPath.dirname(fromPath), specifier)
  );
  const declarationBase = base.replace(javascriptExtensionPattern, '.d.ts');
  const candidates =
    kind === 'types'
      ? [
          declarationBase,
          `${base}.d.ts`,
          `${base}/index.d.ts`,
          `${base}.ts`,
          `${base}.tsx`,
          `${base}/index.ts`,
          `${base}/index.tsx`,
        ]
      : [
          base,
          `${base}.js`,
          `${base}/index.js`,
          `${base}.ts`,
          `${base}.tsx`,
          `${base}/index.ts`,
          `${base}/index.tsx`,
        ];

  return candidates.find((candidate) => filesByPath.has(candidate)) ?? null;
}

function collectPackedModuleExportNames(
  filesByPath,
  entryPath,
  kind,
  visited = new Set()
) {
  const names = new Set();
  let hasExternalStar = false;

  const visit = (currentPath) => {
    const visitKey = `${kind}:${currentPath}`;
    if (visited.has(visitKey)) return;
    visited.add(visitKey);

    const file = filesByPath.get(currentPath);
    if (!file) return;

    const isDts = currentPath.endsWith('.d.ts');
    const isTypeScript =
      kind === 'types' ||
      isDts ||
      currentPath.endsWith('.ts') ||
      currentPath.endsWith('.tsx');
    const plugins = isTypeScript ? [['typescript', { dts: isDts }], 'jsx'] : [];
    const ast = parse(file.source ?? '', {
      plugins,
      sourceType: 'module',
    });

    for (const statement of ast.program.body) {
      if (statement.type === 'ExportNamedDeclaration') {
        const { declaration, specifiers } = statement;
        if (declaration) {
          if (declaration.type === 'VariableDeclaration') {
            for (const declarator of declaration.declarations) {
              collectBindingIdentifiers(declarator.id, names);
            }
          } else if (declaration.id?.type === 'Identifier') {
            names.add(declaration.id.name);
          }
        }
        for (const specifier of specifiers ?? []) {
          const { exported } = specifier;
          if (exported?.type === 'Identifier') {
            names.add(exported.name);
          } else if (exported?.type === 'StringLiteral') {
            names.add(exported.value);
          }
        }
      } else if (statement.type === 'ExportAllDeclaration') {
        const source = statement.source?.value;
        if (typeof source !== 'string') continue;
        if (source.startsWith('.')) {
          const resolved = resolvePackedModulePath(
            filesByPath,
            currentPath,
            source,
            kind
          );
          if (resolved) visit(resolved);
        } else {
          hasExternalStar = true;
        }
      }
    }
  };

  visit(entryPath);

  return { hasExternalStar, names };
}

function extractCitedSymbol(rawToken) {
  const token = rawToken.trim();
  if (identifierPattern.test(token)) return token;
  const callable = token.match(readmeCallableIdentifierPattern);
  if (callable) return callable[1];
  const staticMember = token.match(readmeStaticMemberPattern);
  if (staticMember) return staticMember[1];

  return null;
}

function auditReadmePackageReferences({
  files,
  packageJson,
  source,
  verifyExports = false,
}) {
  if (!packageJson?.name || !packageJson.exports) return [];

  const errors = [];
  const packageName = packageJson.name;
  const publicExports = getPublicExports(packageJson);
  const exportsBySpecifier = new Map(
    publicExports.map((item) => [item.specifier, item])
  );
  const filesByPath = new Map(
    files.map((file) => [normalizePackedPath(file), file])
  );
  const entrypointExportCache = new Map();

  const getEntrypointExports = (specifier) => {
    if (entrypointExportCache.has(specifier)) {
      return entrypointExportCache.get(specifier);
    }

    const packageExport = exportsBySpecifier.get(specifier);
    if (!packageExport) return null;

    const targets = [
      { kind: 'runtime', target: packageExport.importTarget },
      { kind: 'types', target: packageExport.typesTarget },
    ];
    const names = new Set();
    let hasPackedTarget = false;
    let hasExternalStar = false;

    for (const { kind, target } of targets) {
      if (!target) continue;
      const packedPath = normalizePackedPath(target);
      if (!filesByPath.has(packedPath)) continue;
      hasPackedTarget = true;
      const collected = collectPackedModuleExportNames(
        filesByPath,
        packedPath,
        kind
      );
      for (const name of collected.names) names.add(name);
      if (collected.hasExternalStar) hasExternalStar = true;
    }

    const result = hasPackedTarget ? { hasExternalStar, names } : null;
    entrypointExportCache.set(specifier, result);

    return result;
  };

  const checkSubpathSpecifier = (specifier, seenSubpaths) => {
    if (seenSubpaths.has(specifier)) return;
    seenSubpaths.add(specifier);

    const subpath = `./${specifier.slice(packageName.length + 1)}`;
    if (subpath === './internal') {
      errors.push(
        `README.md references private bridge "${specifier}", which is not public API`
      );
      return;
    }
    if (!exportsBySpecifier.has(specifier)) {
      errors.push(
        `README.md references "${specifier}", which is absent from ${packageName} package.json exports`
      );
    }
  };

  const checkSymbolExport = (specifier, symbol, seenSymbols) => {
    const key = `${specifier}#${symbol}`;
    if (seenSymbols.has(key)) return;
    seenSymbols.add(key);

    const entrypointExports = getEntrypointExports(specifier);
    if (!entrypointExports) return;
    if (entrypointExports.names.has(symbol)) return;
    if (entrypointExports.hasExternalStar) return;

    errors.push(
      `README.md cites "${symbol}" from "${specifier}", which is not exported by the packed entrypoint`
    );
  };

  const seenSubpaths = new Set();
  const seenSymbols = new Set();
  const escapedName = escapeRegExp(packageName);
  const inlineSubpathPattern = new RegExp(
    `(?:^|[^\\w/.-])(\`${escapedName}/([A-Za-z0-9._/-]+)\`|['"]${escapedName}/([A-Za-z0-9._/-]+)['"])`,
    'gm'
  );

  for (const match of source.matchAll(inlineSubpathPattern)) {
    const subpath = match[2] ?? match[3];
    if (
      !subpath ||
      subpath.includes('*') ||
      subpath.endsWith('/') ||
      subpath.startsWith('dist/')
    ) {
      continue;
    }
    checkSubpathSpecifier(`${packageName}/${subpath}`, seenSubpaths);
  }

  for (const fenceMatch of source.matchAll(readmeCodeBlockPattern)) {
    const language = (fenceMatch[1] ?? '').toLowerCase();
    const blockSource = fenceMatch[2] ?? '';
    if (!readmeJsFenceLanguages.has(language)) continue;

    for (const importMatch of blockSource.matchAll(
      readmeImportSpecifiersPattern
    )) {
      const specifier = importMatch[2];
      if (
        specifier !== packageName &&
        !specifier.startsWith(`${packageName}/`)
      ) {
        continue;
      }
      if (specifier !== packageName) {
        checkSubpathSpecifier(specifier, seenSubpaths);
      }

      for (const rawItem of importMatch[1].split(',')) {
        const cleaned = rawItem
          .trim()
          .replace(/^type\s+/, '')
          .split(exportAliasPattern)[0]
          ?.trim();
        if (cleaned && identifierPattern.test(cleaned)) {
          checkSymbolExport(specifier, cleaned, seenSymbols);
        }
      }
    }
  }

  if (!verifyExports) return errors;

  const proseOnly = source.replace(readmeCodeBlockPattern, '');
  const fromSubpathPattern = new RegExp(
    `\\bfrom\\s+\`(${escapedName}(?:/[A-Za-z0-9._/-]+)?)\``
  );
  const tableRowPattern = new RegExp(
    `^\\|\\s*\`(${escapedName}(?:/[A-Za-z0-9._/-]+)?)\`\\s*\\|([^|\\r\\n]+)\\|`,
    'gm'
  );

  for (const rowMatch of proseOnly.matchAll(tableRowPattern)) {
    const specifier = rowMatch[1];
    const description = rowMatch[2];
    if (specifier.includes('*')) continue;

    for (const codeMatch of description.matchAll(readmeInlineCodePattern)) {
      const symbol = extractCitedSymbol(codeMatch[1]);
      if (symbol) checkSymbolExport(specifier, symbol, seenSymbols);
    }
  }

  const proseWithoutTables = proseOnly
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith('|'))
    .join('\n');

  for (const sentence of proseWithoutTables.split(
    /(?<=[.!?])\s+|\r?\n\r?\n+/
  )) {
    const fromMatch = sentence.match(fromSubpathPattern);
    const targetSpecifier = fromMatch?.[1] ?? packageName;

    if (fromMatch) {
      for (const codeMatch of sentence.matchAll(readmeInlineCodePattern)) {
        const raw = codeMatch[1].trim();
        if (raw === targetSpecifier) continue;
        const symbol = extractCitedSymbol(raw);
        if (symbol) checkSymbolExport(targetSpecifier, symbol, seenSymbols);
      }
    }

    for (const useMatch of sentence.matchAll(readmeUseClausePattern)) {
      for (const codeMatch of useMatch[1].matchAll(readmeInlineCodePattern)) {
        const symbol = extractCitedSymbol(codeMatch[1]);
        if (symbol) checkSymbolExport(targetSpecifier, symbol, seenSymbols);
      }
    }

    for (const codeMatch of sentence.matchAll(readmeInlineCodePattern)) {
      const symbol = extractCitedSymbol(codeMatch[1]);
      if (symbol && readmePascalCaseSymbolPattern.test(symbol)) {
        checkSymbolExport(targetSpecifier, symbol, seenSymbols);
      }
    }
  }

  return errors;
}

export function auditPackedReadme({
  files,
  minBytes = MIN_PACKED_README_BYTES,
  packageJson,
  requireInstall = false,
  verifyExports = false,
}) {
  const readme = files.find(
    (file) => normalizePackedPath(file).toLowerCase() === 'readme.md'
  );

  if (!readme) {
    return ['README.md is missing from the packed release'];
  }

  const source = readme.source ?? '';
  const bytes = Buffer.byteLength(source.trim(), 'utf-8');
  const errors = [];

  if (bytes < minBytes) {
    errors.push(
      `README.md is ${bytes} bytes (minimum ${minBytes} bytes); replace the stub with real package documentation`
    );
  }

  if (!readmeHeadingPattern.test(source)) {
    errors.push('README.md must include a top-level "# <Title>" heading');
  }

  if (!readmeCodeFencePattern.test(source)) {
    errors.push(
      'README.md must include at least one fenced code block with usage or install commands'
    );
  }

  if (requireInstall) {
    if (!readmeUsageSectionPattern.test(source)) {
      errors.push(
        'README.md must include at least one non-License "## <Section>" heading for install or usage'
      );
    }

    if (!readmeInstallCommandPattern.test(source)) {
      errors.push(
        'README.md must include an install or CLI command snippet (npm, pnpm, npx, bun, or yarn)'
      );
    }
  }

  errors.push(
    ...auditReadmePackageReferences({
      files,
      packageJson,
      source,
      verifyExports,
    })
  );

  return errors;
}

export function auditEdgeSafeExports({ edgeSafeSubpaths, files, packageJson }) {
  const resolvedSubpaths = new Set(
    edgeSafeSubpaths ??
      Object.entries(entrypointDags[packageJson.name]?.entrypoints ?? {})
        .filter(
          ([, entrypoint]) =>
            entrypoint.public !== false && entrypoint.edgeSafe === true
        )
        .map(([name]) => (name === 'root' ? '.' : `./${name}`))
  );

  if (resolvedSubpaths.size === 0) return [];

  const filesByPath = new Map(
    files.map((file) => [normalizePackedPath(file), file])
  );
  const errors = [];

  for (const packageExport of getPublicExports(packageJson)) {
    if (!resolvedSubpaths.has(packageExport.subpath)) continue;
    if (!packageExport.importTarget) continue;

    const entryPath = packageExport.importTarget.replace(
      leadingDotSlashPattern,
      ''
    );
    const queue = [entryPath];
    const visited = new Set();

    while (queue.length > 0) {
      const currentPath = queue.shift();
      if (visited.has(currentPath)) continue;
      visited.add(currentPath);

      const file = filesByPath.get(currentPath);
      if (!file) continue;

      const specifiers =
        file.runtimeSpecifiers ?? collectImportSpecifiers(file.source ?? '');

      for (const specifier of specifiers) {
        if (specifier.startsWith('.')) {
          const base = posixPath.normalize(
            posixPath.join(posixPath.dirname(currentPath), specifier)
          );
          const candidate = [base, `${base}.js`, `${base}/index.js`].find(
            (target) => filesByPath.has(target)
          );

          if (!candidate) {
            errors.push(
              `${packageExport.specifier} (${currentPath}): unresolved relative import "${specifier}" in edgeSafe closure`
            );
            continue;
          }

          if (!visited.has(candidate)) queue.push(candidate);
          continue;
        }

        let effectiveSpecifier = specifier;

        if (specifier.startsWith('#')) {
          const resolved = resolvePackageSubpathImport(packageJson, specifier);
          const rawTarget = resolved
            ? readConditionalTarget(resolved.value, [
                'workerd',
                'worker',
                'import',
                'default',
              ])
            : null;
          const concreteTarget =
            rawTarget && resolved.substitution !== null
              ? rawTarget.replaceAll('*', resolved.substitution)
              : rawTarget;

          if (!concreteTarget) {
            errors.push(
              `${packageExport.specifier} (${currentPath}): unresolved subpath import "${specifier}" in edgeSafe closure`
            );
            continue;
          }

          if (concreteTarget.startsWith('.')) {
            const normalized = normalizePackedPath(concreteTarget);

            if (!filesByPath.has(normalized)) {
              errors.push(
                `${packageExport.specifier} (${currentPath}): unresolved subpath import "${specifier}" in edgeSafe closure`
              );
              continue;
            }

            if (!visited.has(normalized)) queue.push(normalized);
            continue;
          }

          effectiveSpecifier = concreteTarget;
        }

        const dependencyName = getDependencyName(effectiveSpecifier);
        const isBuiltin =
          effectiveSpecifier.startsWith('node:') ||
          builtins.has(effectiveSpecifier) ||
          builtins.has(dependencyName);
        if (!isBuiltin) {
          const resolvedExternal = resolvePublicEntrypoint(
            effectiveSpecifier,
            entrypointDags
          );
          const targetEntrypoint = resolvedExternal
            ? entrypointDags[resolvedExternal.packageName]?.entrypoints[
                resolvedExternal.entrypointName
              ]
            : undefined;
          if (
            resolvedExternal &&
            resolvedExternal.packageName !== packageJson.name &&
            targetEntrypoint?.edgeSafe === true
          ) {
            continue;
          }
        }
        const kind = isBuiltin ? 'Node builtin' : 'external dependency';

        errors.push(
          `${packageExport.specifier} (${currentPath}): edgeSafe entrypoint forbids ${kind} import "${effectiveSpecifier}"`
        );
      }
    }
  }

  return errors;
}

export function auditPackedPackage({
  allowedPlateRuntime,
  docs,
  edgeSafeSubpaths,
  files,
  packageJson,
  readme,
  skills = [],
}) {
  const errors = [];
  const packedFiles = new Set(files.map(normalizePackedPath));
  const publicExports = getPublicExports(packageJson);

  if (packageJson.type !== 'module') {
    errors.push('package must declare type=module');
  }

  if (packageJson.sideEffects !== false) {
    errors.push('package sideEffects must be false');
  }

  if (publicExports.length === 0) {
    errors.push('package must declare explicit exports');
  }

  for (const packageExport of publicExports) {
    if (packageExport.subpath.includes('*')) {
      errors.push(
        `${packageExport.subpath}: wildcard exports cannot be exhaustively consumed`
      );
      continue;
    }

    const isMetadata = packageExport.subpath === './package.json';

    if (!packageExport.importTarget) {
      errors.push(`${packageExport.subpath}: missing import/default target`);
    } else {
      auditPackedTarget({
        errors,
        label: `${packageExport.subpath} import`,
        packedFiles,
        target: packageExport.importTarget,
      });
    }

    if (!isMetadata && !packageExport.typesTarget) {
      errors.push(`${packageExport.subpath}: missing types target`);
    } else if (packageExport.typesTarget) {
      auditPackedTarget({
        errors,
        label: `${packageExport.subpath} types`,
        packedFiles,
        target: packageExport.typesTarget,
      });
    }
  }

  const rootExport = publicExports.find(({ subpath }) => subpath === '.');

  if (rootExport) {
    for (const field of ['main', 'module']) {
      if (packageJson[field] !== rootExport.importTarget) {
        errors.push(`${field} must match the root import target`);
      }
    }

    if (packageJson.types !== rootExport.typesTarget) {
      errors.push('types must match the root types target');
    }
  }

  const runtimeDeclarations = new Set([
    ...Object.keys(packageJson.dependencies ?? {}),
    ...Object.keys(packageJson.optionalDependencies ?? {}),
    ...Object.keys(packageJson.peerDependencies ?? {}),
  ]);
  const allowedPlatePackages = new Set(allowedPlateRuntime);
  const usedDependencies = new Set();

  const auditExternalRuntimeImport = (specifier) => {
    const dependencyName = getDependencyName(specifier);

    if (builtins.has(specifier) || builtins.has(dependencyName)) return;

    usedDependencies.add(dependencyName);

    if (!runtimeDeclarations.has(dependencyName)) {
      errors.push(
        `${specifier}: built runtime import is absent from dependencies/peerDependencies`
      );
    }

    if (
      (dependencyName === 'plitejs' ||
        dependencyName === 'platejs' ||
        dependencyName.startsWith('@platejs/')) &&
      dependencyName !== packageJson.name &&
      !allowedPlatePackages.has(dependencyName)
    ) {
      errors.push(
        `${specifier}: violates the ${packageJson.name} package direction`
      );
    }
  };

  const auditSubpathRuntimeTarget = (label, target) => {
    if (target.startsWith('.') || target.startsWith('/')) {
      auditPackedTarget({
        errors,
        label,
        packedFiles,
        target,
      });
    } else if (!target.includes(':') && !target.startsWith('#')) {
      auditExternalRuntimeImport(target);
    }
  };

  if (
    packageJson.imports &&
    typeof packageJson.imports === 'object' &&
    !Array.isArray(packageJson.imports)
  ) {
    for (const [subpath, value] of Object.entries(packageJson.imports)) {
      if (!subpath.startsWith('#')) {
        errors.push(`${subpath}: package imports key must start with "#"`);
        continue;
      }

      if (subpath.includes('*')) continue;

      const targets = collectSubpathImportRuntimeTargets(value);

      if (targets.length === 0) {
        errors.push(`${subpath}: missing runtime import target`);
        continue;
      }

      for (const target of targets) {
        auditSubpathRuntimeTarget(`${subpath} import`, target);
      }
    }
  }

  for (const specifier of collectPackedExternalImports(files)) {
    auditExternalRuntimeImport(specifier);
  }

  for (const specifier of collectPackedSubpathImports(files)) {
    const resolved = resolvePackageSubpathImport(packageJson, specifier);

    if (!resolved) {
      errors.push(
        `${specifier}: built runtime subpath import is absent from package.json imports`
      );
      continue;
    }

    const targets = collectSubpathImportRuntimeTargets(
      resolved.value,
      resolved.substitution
    );

    if (targets.length === 0) {
      errors.push(
        `${specifier}: built runtime subpath import resolves to no runtime target`
      );
      continue;
    }

    if (resolved.substitution !== null) {
      for (const target of targets) {
        auditSubpathRuntimeTarget(`${specifier} import`, target);
      }
    }
  }

  const declarationImportsByFile = files
    .filter((file) => file.path.endsWith('.d.ts'))
    .map((file) => ({
      file,
      specifiers:
        file.declarationSpecifiers ??
        collectDeclarationImportSpecifiers(file.source),
    }));

  for (const { file, specifiers } of declarationImportsByFile) {
    for (const specifier of specifiers) {
      if (specifier.startsWith('#')) {
        const resolved = resolvePackageSubpathImport(packageJson, specifier);

        if (!resolved) {
          errors.push(
            `${file.path}: declaration subpath import ${specifier} is absent from package.json imports`
          );
          continue;
        }

        const rawTypesTarget = readPublicTypesTarget(resolved.value);
        const typesTarget =
          rawTypesTarget && resolved.substitution !== null
            ? rawTypesTarget.replaceAll('*', resolved.substitution)
            : rawTypesTarget;

        if (!typesTarget) {
          errors.push(
            `${file.path}: declaration subpath import ${specifier} resolves to no types target`
          );
          continue;
        }

        if (typesTarget.startsWith('.') || typesTarget.startsWith('/')) {
          auditPackedTarget({
            errors,
            label: `${file.path} ${specifier} types`,
            packedFiles,
            target: typesTarget,
          });
        } else if (!typesTarget.includes(':') && !typesTarget.startsWith('#')) {
          const dependencyName = getDependencyName(typesTarget);
          if (!builtins.has(typesTarget) && !builtins.has(dependencyName)) {
            usedDependencies.add(dependencyName);
          }
        }
        continue;
      }

      if (
        specifier.startsWith('.') ||
        specifier.startsWith('/') ||
        specifier.includes(':')
      ) {
        continue;
      }
      const dependencyName = getDependencyName(specifier);

      if (builtins.has(specifier) || builtins.has(dependencyName)) continue;

      usedDependencies.add(dependencyName);
    }
  }

  for (const dependencyName of Object.keys(packageJson.dependencies ?? {}).sort(
    compareStrings
  )) {
    const typesTarget = getTypesTargetPackage(dependencyName);
    const isUsed =
      usedDependencies.has(dependencyName) ||
      (typesTarget !== null && usedDependencies.has(typesTarget));

    if (!isUsed) {
      errors.push(
        `${dependencyName}: declared in dependencies but unused by packed runtime and declaration imports`
      );
    }
  }

  errors.push(...auditDeclarationImports(files, declarationImportsByFile));
  errors.push(
    ...auditEdgeSafeExports({ edgeSafeSubpaths, files, packageJson })
  );

  if (docs) errors.push(...auditPackedDocs({ docs, files, packageJson }));

  if (readme) {
    errors.push(
      ...auditPackedReadme({
        files,
        packageJson,
        ...(typeof readme === 'object' ? readme : {}),
      })
    );
  }

  for (const skillPath of skills) {
    if (!packedFiles.has(skillPath)) {
      errors.push(
        `${skillPath} is missing, so the release would ship without its bundled skill`
      );
    }
  }

  if (skills.includes(PLATE_SKILL_PATH) && packedFiles.has(PLATE_SKILL_PATH)) {
    const skillEntry = files.find((file) => file.path === PLATE_SKILL_PATH);
    const refMatches = (skillEntry?.source ?? '').matchAll(
      /\]\((references\/[^)#\s]+)\)/g
    );

    for (const match of refMatches) {
      const refPath = `${PLATE_SKILL_DIR}/${match[1]}`;
      if (!packedFiles.has(refPath)) {
        errors.push(
          `${refPath} is linked by ${PLATE_SKILL_PATH} but missing from the packed release`
        );
      }
    }
  }

  return errors;
}

export function createConsumerSources(packages) {
  const typeImports = [];
  const runtimeImports = [];
  const bareImports = [];
  const namedImports = [];
  let importIndex = 0;

  for (const packedPackage of packages) {
    for (const packageExport of packedPackage.publicExports) {
      const alias = `packageExport${importIndex}`;

      if (packageExport.subpath === './package.json') {
        const jsonImport = `import ${alias} from ${JSON.stringify(packageExport.specifier)} with { type: 'json' };`;
        typeImports.push(jsonImport, `void ${alias}.name;`);
        runtimeImports.push(jsonImport, `void ${alias}.name;`);
        importIndex += 1;
        continue;
      }

      if (!javascriptExtensionPattern.test(packageExport.importTarget ?? '')) {
        typeImports.push(
          `import * as ${alias} from ${JSON.stringify(packageExport.specifier)};`,
          `void ${alias};`
        );
        importIndex += 1;
        continue;
      }

      typeImports.push(
        `import * as ${alias} from ${JSON.stringify(packageExport.specifier)};`,
        `void ${alias};`
      );
      packageExport.runtimeExportNames.forEach((name, runtimeIndex) => {
        const runtimeAlias = `${alias}Runtime${runtimeIndex}`;

        typeImports.push(
          `import { ${name} as ${runtimeAlias} } from ${JSON.stringify(packageExport.specifier)};`,
          `void ${runtimeAlias};`
        );
      });
      runtimeImports.push(
        `import * as ${alias} from ${JSON.stringify(packageExport.specifier)};`,
        `Object.values(${alias}).forEach((value) => void value);`
      );
      bareImports.push(`import ${JSON.stringify(packageExport.specifier)};`);

      const namedExport = packageExport.runtimeExportNames[0];

      if (namedExport) {
        namedImports.push(
          `import { ${namedExport} as unused${importIndex} } from ${JSON.stringify(packageExport.specifier)};`
        );
      }

      importIndex += 1;
    }
  }

  const consumesPliteRoot = packages.some((packedPackage) =>
    packedPackage.publicExports.some(
      (packageExport) =>
        packageExport.specifier === 'plitejs' && packageExport.subpath === '.'
    )
  );

  if (consumesPliteRoot) {
    typeImports.push(createPliteSchemaConsumerSource({ typed: true }));
    runtimeImports.push(createPliteSchemaConsumerSource({ typed: false }));
    runtimeImports.push(createPliteRuntimeIdentityConsumerSource());
  }

  const consumesPlateRoot = packages.some((packedPackage) =>
    packedPackage.publicExports.some(
      (packageExport) =>
        packageExport.specifier === 'platejs' && packageExport.subpath === '.'
    )
  );

  if (consumesPlateRoot) {
    typeImports.push(createPlateSchemaConsumerSource({ typed: true }));
    typeImports.push(createPlatePortalConsumerSource());
    runtimeImports.push(createPlateSchemaConsumerSource({ typed: false }));
    runtimeImports.push(createPlateRuntimeIdentityConsumerSource());
  }

  const runtimeRows = packages.flatMap((packedPackage) =>
    packedPackage.publicExports
      .filter((packageExport) => packageExport.runtime !== undefined)
      .map(({ runtime, runtimeProof, specifier }) => ({
        runtime,
        runtimeProof,
        specifier,
      }))
  );

  const sentinel = 'globalThis.__EDITOR_RELEASE_ARTIFACT_SENTINEL__ = 1;';

  return {
    bare: [...bareImports, sentinel, ''].join('\n'),
    baseline: `${sentinel}\n`,
    named: [...namedImports, sentinel, ''].join('\n'),
    namedImportCount: namedImports.length,
    runtime: [...runtimeImports, ''].join('\n'),
    runtimeRows,
    ssr: createSsrRuntimeProofSource(runtimeRows),
    types: [...typeImports, ''].join('\n'),
  };
}

function createPliteRuntimeIdentityConsumerSource() {
  return [
    "import { strictEqual as releaseIdentityEqual } from 'node:assert/strict';",
    "import * as releaseRoot from 'plitejs';",
    "import { dom as createReleaseDOMPlugin } from 'plitejs/dom';",
    "import * as releaseLayout from 'plitejs/pagination';",
    "import * as releaseLayoutReact from 'plitejs/pagination/react';",
    "import * as releaseReact from 'plitejs/react';",
    '',
    'releaseIdentityEqual(releaseRoot.definePlugin, releaseReact.definePlugin);',
    'releaseIdentityEqual(releaseRoot.schema, releaseReact.schema);',
    'releaseIdentityEqual(',
    '  releaseLayout.pageSettingsCodec,',
    '  releaseLayoutReact.pageSettingsCodec',
    ');',
    'const releaseDOMPlugin = createReleaseDOMPlugin();',
    'const releaseReactPlugin = releaseReact.react({',
    '  dom: releaseDOMPlugin,',
    '});',
    'releaseIdentityEqual(',
    '  releaseReactPlugin.dependencies[0],',
    '  releaseDOMPlugin',
    ');',
  ].join('\n');
}

function createPlateRuntimeIdentityConsumerSource() {
  return [
    "import { deepStrictEqual as releasePlateDeepEqual, strictEqual as releasePlateIdentityEqual } from 'node:assert/strict';",
    "import * as releasePliteRoot from 'plitejs';",
    "import * as releasePliteAuthored from 'plitejs/authored';",
    "import * as releasePliteCompiler from 'plitejs/compiler';",
    "import * as releasePliteContext from 'plitejs/context';",
    "import * as releasePliteDiff from 'plitejs/diff';",
    "import * as releasePliteDOM from 'plitejs/dom';",
    "import * as releasePliteHistory from 'plitejs/history';",
    "import * as releasePliteHyperscript from 'plitejs/hyperscript';",
    "import * as releasePliteInterchange from 'plitejs/interchange';",
    "import * as releasePliteLayout from 'plitejs/pagination';",
    "import * as releasePliteLayoutReact from 'plitejs/pagination/react';",
    "import * as releasePliteReact from 'plitejs/react';",
    "import * as releasePliteReactVirtualized from 'plitejs/react/virtualized';",
    "import * as releasePliteSearch from 'plitejs/search';",
    "import * as releasePliteSpatial from 'plitejs/spatial';",
    "import * as releasePliteSync from 'plitejs/sync';",
    "import * as releasePliteSyncCloudflare from 'plitejs/sync/cloudflare';",
    "import * as releasePliteSyncLocal from 'plitejs/sync/local';",
    "import * as releasePliteSyncPostgres from 'plitejs/sync/postgres';",
    "import * as releasePliteSyncReact from 'plitejs/sync/react';",
    "import * as releasePliteSyncServer from 'plitejs/sync/server';",
    "import * as releasePliteTesting from 'plitejs/testing';",
    "import * as releasePliteTestingSim from 'plitejs/testing/sim';",
    "import * as releasePliteTimeline from 'plitejs/timeline';",
    "import * as releasePliteWorker from 'plitejs/worker';",
    "import * as releasePliteWorkspace from 'plitejs/workspace';",
    "import * as releasePliteWorkspaceBlobs from 'plitejs/workspace/blobs';",
    "import * as releasePliteWorkspaceContext from 'plitejs/workspace/context';",
    "import * as releasePliteWorkspaceDiagnostics from 'plitejs/workspace/diagnostics';",
    "import * as releasePliteWorkspaceFs from 'plitejs/workspace/fs';",
    "import * as releasePliteWorkspaceHistory from 'plitejs/workspace/history';",
    "import * as releasePliteWorkspaceLocal from 'plitejs/workspace/local';",
    "import * as releasePliteWorkspaceMultiBuffer from 'plitejs/workspace/multibuffer';",
    "import * as releasePliteWorkspaceQuery from 'plitejs/workspace/query';",
    "import * as releasePliteWorkspaceReact from 'plitejs/workspace/react';",
    "import * as releasePliteWorkspaceSearch from 'plitejs/workspace/search';",
    "import * as releasePliteWorkspaceServer from 'plitejs/workspace/server';",
    "import * as releasePliteWorkspaceSkeleton from 'plitejs/workspace/skeleton';",
    "import * as releasePliteWorkspaceTransclusion from 'plitejs/workspace/transclusion';",
    "import * as releasePlateRoot from 'platejs';",
    "import * as releasePlateAuthored from 'platejs/authored';",
    "import * as releasePlateCompiler from 'platejs/compiler';",
    "import * as releasePlateContext from 'platejs/context';",
    "import * as releasePlateDiff from 'platejs/diff';",
    "import * as releasePlateDOM from 'platejs/dom';",
    "import * as releasePlateHistory from 'platejs/history';",
    "import * as releasePlateHyperscript from 'platejs/hyperscript';",
    "import * as releasePlateInterchange from 'platejs/interchange';",
    "import * as releasePlateLayout from 'platejs/pagination';",
    "import * as releasePlateLayoutReact from 'platejs/pagination/react';",
    "import * as releasePlateReact from 'platejs/react';",
    "import * as releasePlateReactVirtualized from 'platejs/react/virtualized';",
    "import * as releasePlateSearch from 'platejs/search';",
    "import * as releasePlateSpatial from 'platejs/spatial';",
    "import * as releasePlateSync from 'platejs/sync';",
    "import * as releasePlateSyncCloudflare from 'platejs/sync/cloudflare';",
    "import * as releasePlateSyncLocal from 'platejs/sync/local';",
    "import * as releasePlateSyncPostgres from 'platejs/sync/postgres';",
    "import * as releasePlateSyncReact from 'platejs/sync/react';",
    "import * as releasePlateSyncServer from 'platejs/sync/server';",
    "import * as releasePlateTesting from 'platejs/testing';",
    "import * as releasePlateTestingSim from 'platejs/testing/sim';",
    "import * as releasePlateTimeline from 'platejs/timeline';",
    "import * as releasePlateWorker from 'platejs/worker';",
    "import * as releasePlateWorkspace from 'platejs/workspace';",
    "import * as releasePlateWorkspaceBlobs from 'platejs/workspace/blobs';",
    "import * as releasePlateWorkspaceContext from 'platejs/workspace/context';",
    "import * as releasePlateWorkspaceDiagnostics from 'platejs/workspace/diagnostics';",
    "import * as releasePlateWorkspaceFs from 'platejs/workspace/fs';",
    "import * as releasePlateWorkspaceHistory from 'platejs/workspace/history';",
    "import * as releasePlateWorkspaceLocal from 'platejs/workspace/local';",
    "import * as releasePlateWorkspaceMultiBuffer from 'platejs/workspace/multibuffer';",
    "import * as releasePlateWorkspaceQuery from 'platejs/workspace/query';",
    "import * as releasePlateWorkspaceReact from 'platejs/workspace/react';",
    "import * as releasePlateWorkspaceSearch from 'platejs/workspace/search';",
    "import * as releasePlateWorkspaceServer from 'platejs/workspace/server';",
    "import * as releasePlateWorkspaceSkeleton from 'platejs/workspace/skeleton';",
    "import * as releasePlateWorkspaceTransclusion from 'platejs/workspace/transclusion';",
    '',
    'const releaseFacadeDiff = (substrate, facade) => ({',
    '  dropped: Object.keys(substrate)',
    '    .filter((name) => !(name in facade))',
    '    .sort(),',
    '  rebound: Object.keys(substrate)',
    '    .filter((name) => name in facade && substrate[name] !== facade[name])',
    '    .sort(),',
    '});',
    `releasePlateDeepEqual(releaseFacadeDiff(releasePliteRoot, releasePlateRoot), ${JSON.stringify(PLATE_FACADE_DIFFS.platejs)});`,
    `releasePlateDeepEqual(releaseFacadeDiff(releasePliteAuthored, releasePlateAuthored), ${JSON.stringify(PLATE_FACADE_DIFFS['platejs/authored'])});`,
    `releasePlateDeepEqual(releaseFacadeDiff(releasePliteReact, releasePlateReact), ${JSON.stringify(PLATE_FACADE_DIFFS['platejs/react'])});`,
    `releasePlateDeepEqual(Object.keys(releasePlateDOM).sort(), ${JSON.stringify(PLATE_DOM_EXPORTS)});`,
    'for (const name of Object.keys(releasePlateDOM)) {',
    '  releasePlateIdentityEqual(releasePlateDOM[name], releasePliteDOM[name]);',
    '}',
    'for (const [substrate, facade] of [',
    '  [releasePliteCompiler, releasePlateCompiler],',
    '  [releasePliteContext, releasePlateContext],',
    '  [releasePliteDiff, releasePlateDiff],',
    '  [releasePliteHyperscript, releasePlateHyperscript],',
    '  [releasePliteInterchange, releasePlateInterchange],',
    '  [releasePliteLayout, releasePlateLayout],',
    '  [releasePliteSearch, releasePlateSearch],',
    '  [releasePliteSpatial, releasePlateSpatial],',
    '  [releasePliteSyncCloudflare, releasePlateSyncCloudflare],',
    '  [releasePliteSyncPostgres, releasePlateSyncPostgres],',
    '  [releasePliteSyncServer, releasePlateSyncServer],',
    '  [releasePliteTesting, releasePlateTesting],',
    '  [releasePliteTestingSim, releasePlateTestingSim],',
    '  [releasePliteTimeline, releasePlateTimeline],',
    '  [releasePliteWorker, releasePlateWorker],',
    '  [releasePliteWorkspace, releasePlateWorkspace],',
    '  [releasePliteWorkspaceBlobs, releasePlateWorkspaceBlobs],',
    '  [releasePliteWorkspaceContext, releasePlateWorkspaceContext],',
    '  [releasePliteWorkspaceDiagnostics, releasePlateWorkspaceDiagnostics],',
    '  [releasePliteWorkspaceFs, releasePlateWorkspaceFs],',
    '  [releasePliteWorkspaceHistory, releasePlateWorkspaceHistory],',
    '  [releasePliteWorkspaceLocal, releasePlateWorkspaceLocal],',
    '  [releasePliteWorkspaceMultiBuffer, releasePlateWorkspaceMultiBuffer],',
    '  [releasePliteWorkspaceQuery, releasePlateWorkspaceQuery],',
    '  [releasePliteWorkspaceReact, releasePlateWorkspaceReact],',
    '  [releasePliteWorkspaceSearch, releasePlateWorkspaceSearch],',
    '  [releasePliteWorkspaceServer, releasePlateWorkspaceServer],',
    '  [releasePliteWorkspaceSkeleton, releasePlateWorkspaceSkeleton],',
    '  [releasePliteWorkspaceTransclusion, releasePlateWorkspaceTransclusion],',
    ']) {',
    '  releasePlateDeepEqual(releaseFacadeDiff(substrate, facade), {',
    '    dropped: [],',
    '    rebound: [],',
    '  });',
    '}',
    `releasePlateDeepEqual(releaseFacadeDiff(releasePliteHistory, releasePlateHistory), ${JSON.stringify(PLATE_FACADE_DIFFS['platejs/history'])});`,
    `releasePlateDeepEqual(releaseFacadeDiff(releasePliteLayoutReact, releasePlateLayoutReact), ${JSON.stringify(PLATE_FACADE_DIFFS['platejs/pagination/react'])});`,
    `releasePlateDeepEqual(releaseFacadeDiff(releasePliteReactVirtualized, releasePlateReactVirtualized), ${JSON.stringify(PLATE_FACADE_DIFFS['platejs/react/virtualized'])});`,
    `releasePlateDeepEqual(releaseFacadeDiff(releasePliteSync, releasePlateSync), ${JSON.stringify(PLATE_FACADE_DIFFS['platejs/sync'])});`,
    `releasePlateDeepEqual(releaseFacadeDiff(releasePliteSyncLocal, releasePlateSyncLocal), ${JSON.stringify(PLATE_FACADE_DIFFS['platejs/sync/local'])});`,
    `releasePlateDeepEqual(releaseFacadeDiff(releasePliteSyncReact, releasePlateSyncReact), ${JSON.stringify(PLATE_FACADE_DIFFS['platejs/sync/react'])});`,
    "releasePlateIdentityEqual(typeof releasePlateSync.SyncPlugin, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateSyncLocal.LocalSyncPlugin, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateSyncReact.SyncReactPlugin, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateLayoutReact.PaginationPlugin, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateLayoutReact.PaginationContent, 'function');",
    "releasePlateIdentityEqual(typeof releasePlateReactVirtualized.useGridWindow, 'function');",
    'releasePlateIdentityEqual(releasePlateRoot.definePlugin === releasePliteRoot.definePlugin, false);',
    'releasePlateIdentityEqual(releasePlateRoot.schema, releasePliteRoot.schema);',
    'releasePlateIdentityEqual(releasePlateReact.definePlugin === releasePliteReact.definePlugin, false);',
    'releasePlateIdentityEqual(releasePlateRoot.definePlugin === releasePlateReact.definePlugin, false);',
    'releasePlateIdentityEqual(releasePlateHistory.History, releasePliteHistory.History);',
    'releasePlateIdentityEqual(',
    '  releasePlateLayout.pageSettingsCodec,',
    '  releasePliteLayout.pageSettingsCodec',
    ');',
  ].join('\n');
}

function createPliteSchemaConsumerSource({ typed }) {
  return [
    "import { deepStrictEqual as releaseAssertDeepEqual, equal as releaseAssertEqual } from 'node:assert/strict';",
    'import {',
    '  createEditor as createReleaseEditor,',
    '  defineEditorSchema as defineReleaseEditorSchema,',
    '  property as releaseProperty,',
    '  schema as releaseSchemaApi,',
    "} from 'plitejs';",
    ...(typed
      ? [
          "import type { SchemaElementFor as ReleaseSchemaElementFor } from 'plitejs';",
        ]
      : []),
    '',
    "const ReleaseArtifactSchema = defineReleaseEditorSchema('schema:release-consumer', {",
    '  elements: {',
    '    paragraph: {',
    "      content: releaseSchemaApi.content.text({ default: 'text', min: 1 }),",
    '      properties: {',
    "        tone: releaseProperty.string({ default: 'body' }),",
    '      },',
    '    },',
    '  },',
    "  id: 'release-consumer-schema',",
    "  root: releaseSchemaApi.content.type('paragraph', {",
    "      default: { type: 'paragraph' },",
    '      min: 1,',
    '    }),',
    "  unknown: 'reject',",
    '  version: 1,',
    '});',
    'const releaseEditor = createReleaseEditor({',
    '  plugins: [ReleaseArtifactSchema],',
    '  initialValue: [',
    '    {',
    "      children: [{ text: 'installed tarball' }],",
    "      tone: 'body',",
    "      type: 'paragraph',",
    '    },',
    '  ],',
    '});',
    'const releaseIdentity = releaseEditor.read.schema.identity();',
    "if (releaseIdentity?.kind !== 'named') {",
    "  throw new Error('Expected a named release schema identity.');",
    '}',
    "releaseAssertEqual(releaseIdentity?.id, 'release-consumer-schema');",
    'releaseAssertEqual(releaseIdentity?.version, 1);',
    'const releaseParagraphHandle = releaseSchemaApi.handle.element(',
    '  ReleaseArtifactSchema,',
    "  'paragraph'",
    ');',
    'const releaseCanonicalParagraph =',
    '  releaseEditor.read.schema.create(releaseParagraphHandle);',
    typed
      ? "const releaseTypedParagraph: ReleaseSchemaElementFor<typeof ReleaseArtifactSchema, 'paragraph'> = releaseCanonicalParagraph;"
      : 'const releaseTypedParagraph = releaseCanonicalParagraph;',
    'const { id: releaseParagraphId, ...releaseParagraphFields } = releaseCanonicalParagraph;',
    "releaseAssertEqual(typeof releaseParagraphId === 'string' && releaseParagraphId.length > 0, true);",
    'releaseAssertDeepEqual(releaseParagraphFields, {',
    "  tone: 'body',",
    "  children: [{ text: '' }],",
    "  type: 'paragraph',",
    '});',
    'void releaseTypedParagraph;',
  ].join('\n');
}

function createPlateSchemaConsumerSource({ typed }) {
  return [
    "import { deepStrictEqual as releasePlateAssertDeepEqual, equal as releasePlateAssertEqual } from 'node:assert/strict';",
    'import {',
    '  createEditor as createReleaseBaseEditor,',
    '  definePlugin as defineReleaseBasePlugin,',
    '  property as releasePlateProperty,',
    '  schema as releasePlateSchemaApi,',
    "} from 'platejs';",
    '',
    "const ReleaseElementPlugin = defineReleaseBasePlugin('releaseArtifactElement', {",
    '  api: ({ store }) => ({',
    '    formatConfiguredLabel: () =>',
    "      store.get('prefix') + store.get('label'),",
    "    readConfiguredLabel: () => store.get('label'),",
    '  }),',
    '  initialState: {',
    "    label: 'draft',",
    "    prefix: 'draft:',",
    '  },',
    '  schema: {',
    '    element: {',
    "      content: releasePlateSchemaApi.content.text({ default: 'text', min: 1 }),",
    '      properties: {',
    "        tone: releasePlateProperty.string({ default: 'draft' }),",
    '      },',
    "      type: 'release-artifact-paragraph',",
    '    },',
    '  },',
    '});',
    "const ReleaseMarkPlugin = defineReleaseBasePlugin('releaseArtifactMark', {",
    '  schema: {',
    '    mark: {',
    "      key: 'release-artifact-strong',",
    '      property: releasePlateProperty.boolean({',
    '        default: false,',
    '        omitDefault: true,',
    '      }),',
    '    },',
    '  },',
    '});',
    "const ReleaseParentPlugin = defineReleaseBasePlugin('releaseArtifactParent', {",
    '  dependencies: [ReleaseElementPlugin, ReleaseMarkPlugin],',
    '});',
    ...(typed
      ? [
          "const releaseNestedElementName: 'releaseArtifactElement' =",
          '  ReleaseParentPlugin.dependencies[0].name;',
          "const releaseNestedMarkName: 'releaseArtifactMark' =",
          '  ReleaseParentPlugin.dependencies[1].name;',
          'const releaseConfiguredLabel: string = ReleaseElementPlugin.initialState.label;',
          'void releaseNestedElementName;',
          'void releaseNestedMarkName;',
          'void releaseConfiguredLabel;',
        ]
      : []),
    'const releasePlateEditor = createReleaseBaseEditor({',
    '  plugins: [ReleaseParentPlugin],',
    '  schema: {',
    "    id: 'release-consumer-plate-schema',",
    '    version: 1,',
    '  },',
    '  initialValue: [',
    '    {',
    "      children: [{ text: 'packed core' }],",
    "      tone: 'draft',",
    "      type: 'release-artifact-paragraph',",
    '    },',
    '  ],',
    '});',
    'const releaseHeldPlugin = releasePlateEditor.plugin(ReleaseElementPlugin);',
    'const releasePlateIdentityBefore =',
    '  releasePlateEditor.read.schema.identity();',
    "if (releasePlateIdentityBefore?.kind !== 'named') {",
    "  throw new Error('Expected a named Plate schema identity.');",
    '}',
    'const releasePlateElementBefore =',
    '  releasePlateEditor.read.schema.create(ReleaseElementPlugin);',
    ...(typed
      ? [
          "const releaseCreatedElementType: 'release-artifact-paragraph' = releasePlateElementBefore.type;",
          'const releaseCreatedElementTone: string | undefined =',
          '  releasePlateElementBefore.tone;',
          'void releaseCreatedElementType;',
          'void releaseCreatedElementTone;',
        ]
      : []),
    'const { id: releasePlateElementBeforeId, ...releasePlateElementBeforeFields } = releasePlateElementBefore;',
    "releasePlateAssertEqual(typeof releasePlateElementBeforeId === 'string' && releasePlateElementBeforeId.length > 0, true);",
    'releasePlateAssertDeepEqual(releasePlateElementBeforeFields, {',
    "  children: [{ text: '' }],",
    "  tone: 'draft',",
    "  type: 'release-artifact-paragraph',",
    '});',
    'releasePlateAssertEqual(',
    '  releasePlateEditor.read.schema.property({',
    "    key: 'release-artifact-strong',",
    "    placement: 'text',",
    '  })?.key,',
    "  'release-artifact-strong'",
    ');',
    'releasePlateAssertEqual(',
    '  releasePlateEditor.read.schema.property({',
    "    key: 'release-artifact-strong',",
    "    placement: 'text',",
    '  })?.placement,',
    "  'text'",
    ');',
    'releasePlateAssertEqual(releaseHeldPlugin.api.readConfiguredLabel(), "draft");',
    'releasePlateAssertEqual(',
    '  releaseHeldPlugin.api.formatConfiguredLabel(),',
    "  'draft:draft'",
    ');',
    'releaseHeldPlugin.store.set({',
    "    label: 'published',",
    "    prefix: 'published:',",
    '});',
    'const releasePlateIdentityAfter = releasePlateEditor.read.schema.identity();',
    "if (releasePlateIdentityAfter?.kind !== 'named') {",
    "  throw new Error('Expected a named Plate schema identity.');",
    '}',
    'const releasePlateElementAfter =',
    '  releasePlateEditor.read.schema.create(ReleaseElementPlugin);',
    'const { id: releasePlateElementAfterId, ...releasePlateElementAfterFields } = releasePlateElementAfter;',
    "releasePlateAssertEqual(typeof releasePlateElementAfterId === 'string' && releasePlateElementAfterId.length > 0, true);",
    'releasePlateAssertEqual(releasePlateElementAfterId === releasePlateElementBeforeId, false);',
    'releasePlateAssertDeepEqual(releasePlateElementAfterFields, {',
    "  children: [{ text: '' }],",
    "  tone: 'draft',",
    "  type: 'release-artifact-paragraph',",
    '});',
    'releasePlateAssertEqual(releasePlateIdentityAfter?.id, releasePlateIdentityBefore?.id);',
    'releasePlateAssertEqual(',
    '  releasePlateIdentityAfter?.fingerprint ===',
    '    releasePlateIdentityBefore?.fingerprint,',
    '  true',
    ');',
    "releasePlateAssertEqual(ReleaseElementPlugin.initialState.label, 'draft');",
    "releasePlateAssertEqual(releaseHeldPlugin.api.readConfiguredLabel(), 'published');",
    'releasePlateAssertEqual(',
    '  releaseHeldPlugin.api.formatConfiguredLabel(),',
    "  'published:published'",
    ');',
  ].join('\n');
}

function createPlatePortalConsumerSource() {
  return [
    'import {',
    '  BoldPlugin as ReleasePortalBoldPlugin,',
    '  IndentPlugin as ReleasePortalIndentPlugin,',
    '  LineHeightPlugin as ReleasePortalLineHeightPlugin,',
    '  ListPlugin as ReleasePortalListPlugin,',
    '  ParagraphPlugin as ReleasePortalParagraphPlugin,',
    '  TextAlignPlugin as ReleasePortalTextAlignPlugin,',
    '  useEditor as useReleasePortalEditor,',
    "} from 'platejs/react';",
    '',
    'const readReleasePortalNames = () => {',
    '  const editor = useReleasePortalEditor();',
    '  const names: readonly [',
    "    'paragraph',",
    "    'bold',",
    "    'textAlign',",
    "    'list',",
    "    'indent',",
    "    'lineHeight',",
    '  ] = [',
    '    editor.plugin(ReleasePortalParagraphPlugin).name,',
    '    editor.plugin(ReleasePortalBoldPlugin).name,',
    '    editor.plugin(ReleasePortalTextAlignPlugin).name,',
    '    editor.plugin(ReleasePortalListPlugin).name,',
    '    editor.plugin(ReleasePortalIndentPlugin).name,',
    '    editor.plugin(ReleasePortalLineHeightPlugin).name,',
    '  ];',
    '  return names;',
    '};',
    'void readReleasePortalNames;',
  ].join('\n');
}

function resolveReleaseArtifactConcurrency() {
  const fromEnv = Number(process.env.CHECK_CORES);
  if (Number.isInteger(fromEnv) && fromEnv > 0) {
    return Math.min(fromEnv, 8);
  }
  return Math.min(4, Math.max(1, availableParallelism()));
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runWorker = async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.max(1, Math.min(concurrency, items.length)) },
      runWorker
    )
  );
  return results;
}

async function packConsumer(workDirectory, packageContracts) {
  const consumerDirectory = join(workDirectory, 'consumer');
  const tarballDirectory = join(workDirectory, 'tarballs');

  ensureDirectory(consumerDirectory);
  ensureDirectory(tarballDirectory);
  ensureDirectory(join(consumerDirectory, 'node_modules'));
  writeJson(join(consumerDirectory, 'package.json'), {
    name: 'plite-release-artifact-consumer',
    private: true,
    type: 'module',
  });

  if (
    process.env.PLATE_SKIP_PACKAGE_DOCS !== '1' &&
    packageContracts.some((packageContract) => Boolean(packageContract.docs))
  ) {
    ensureRegistry(join(repoRoot, 'apps', 'www'), { quiet: true });
  }

  const packedPackages = await Promise.all(
    packageContracts.map((packageContract) =>
      packAndInstallPackageAsync({
        consumerDirectory,
        packageContract,
        tarballDirectory,
      })
    )
  );

  return {
    consumerDirectory,
    packedPackages,
  };
}

async function checkPliteReleaseArtifacts({
  keep = false,
  packageBoundariesOnly = false,
} = {}) {
  ensureDirectory(temporaryRoot);

  const workDirectory = mkdtempSync(
    join(temporaryRoot, 'plite-release-artifacts-')
  );
  const isolatedConsumerRoot = mkdtempSync(
    join(tmpdir(), 'plite-release-consumers-')
  );
  const concurrency = resolveReleaseArtifactConcurrency();
  const specifierCache = new Map();

  try {
    const { consumerDirectory, packedPackages } = await packConsumer(
      workDirectory,
      packageBoundariesOnly
        ? getPlitePackageBoundaryContracts()
        : PLITE_RELEASE_PACKAGES
    );
    if (!packageBoundariesOnly) {
      assertPackedRuntimeCoverage(packedPackages);
    }
    const peerProofs = createPackedPublicExportPeerProofs(packedPackages, {
      specifierCache,
    });
    const provenHeadlessSpecifiers = new Set();
    const headlessRuntimeIsolationSpecifiers = new Set();
    const transitivePeerOverlaps = new Set();

    const peerResults = await runWithConcurrency(
      peerProofs,
      concurrency,
      (proof, index) =>
        verifyIsolatedPackedConsumerAsync({
          ...proof,
          directory: join(isolatedConsumerRoot, `public-export-${index}`),
          packedPackages,
        })
    );

    for (const [index, proof] of peerProofs.entries()) {
      const result = peerResults[index];

      result.transitivePeerOverlaps.forEach((name) =>
        transitivePeerOverlaps.add(name)
      );
      if (proof.runtime === 'headless') {
        const target = ['react', 'react-dom'].some(
          (name) =>
            proof.requiredOptionalPackages.includes(name) ||
            result.transitivePeerOverlaps.includes(name)
        )
          ? headlessRuntimeIsolationSpecifiers
          : provenHeadlessSpecifiers;

        proof.specifiers.forEach((specifier) => target.add(specifier));
      }
    }

    if (packageBoundariesOnly) {
      console.log(
        `Verified ${peerProofs.length} exact direct optional-peer closures across every packed Plite and Plate JavaScript export.`
      );
      printTransitivePeerOverlaps(transitivePeerOverlaps);
      return;
    }

    const headlessProofs = createPackedHeadlessRuntimeProofs(packedPackages, {
      specifierCache,
    }).filter(({ specifiers }) =>
      specifiers.some((specifier) =>
        headlessRuntimeIsolationSpecifiers.has(specifier)
      )
    );
    const expectedHeadlessSpecifiers = getPublicEntrypointRuntimeRows()
      .filter(({ runtime }) => runtime === 'headless')
      .map(({ specifier }) => specifier);
    const headlessResults = await runWithConcurrency(
      headlessProofs,
      concurrency,
      (proof, index) =>
        verifyIsolatedPackedConsumerAsync({
          ...proof,
          directory: join(isolatedConsumerRoot, `headless-${index}`),
          packedPackages,
        })
    );
    for (const [index, proof] of headlessProofs.entries()) {
      const result = headlessResults[index];

      if (
        ['react', 'react-dom'].some(
          (name) =>
            proof.requiredOptionalPackages.includes(name) ||
            result.transitivePeerOverlaps.includes(name)
        )
      ) {
        throw new Error(
          `${proof.specifiers.join(', ')} is classified headless but loads React.`
        );
      }
      proof.specifiers.forEach((specifier) =>
        provenHeadlessSpecifiers.add(specifier)
      );
    }

    const provenHeadless = [...provenHeadlessSpecifiers].sort(compareStrings);

    if (
      JSON.stringify(provenHeadless) !==
      JSON.stringify(expectedHeadlessSpecifiers)
    ) {
      throw new Error(
        `Headless packed proof differs from the canonical DAG. Expected ${expectedHeadlessSpecifiers.join(', ')}; received ${provenHeadless.join(', ')}.`
      );
    }

    linkConsumerDependencies({ consumerDirectory, packedPackages });
    const errors = [];

    for (const packedPackage of packedPackages) {
      errors.push(
        ...auditInstalledPackage({
          packageContract: packedPackage.packageContract,
          packageDirectory: packedPackage.packageDirectory,
          packageJson: packedPackage.packageJson,
          specifierCache,
        }).map((error) => `${packedPackage.packageJson.name}: ${error}`)
      );
    }

    const sources = createConsumerSources(packedPackages);
    const bundleExternals = getConsumerBundleExternals(
      packedPackages,
      specifierCache
    );

    if (sources.namedImportCount === 0) {
      errors.push('No runtime named exports were found in packed artifacts.');
    }

    writeFileSync(join(consumerDirectory, 'consumer.ts'), sources.types);
    writeFileSync(join(consumerDirectory, 'baseline.mjs'), sources.baseline);
    writeFileSync(join(consumerDirectory, 'bare.mjs'), sources.bare);
    writeFileSync(join(consumerDirectory, 'named.mjs'), sources.named);
    writeFileSync(join(consumerDirectory, 'runtime.mjs'), sources.runtime);
    writeFileSync(join(consumerDirectory, 'ssr.mjs'), sources.ssr);
    writeTypeScriptConfigs(consumerDirectory);

    const cliPackage = packedPackages.find(
      ({ packageJson }) => packageJson.name === '@platejs/cli'
    );
    const cliBinPath = cliPackage
      ? resolvePackageTarget(
          cliPackage.packageDirectory,
          cliPackage.packageJson.bin?.plate ?? './dist/bin.js'
        )
      : null;
    const bundles = {};
    const finalTasks = [
      {
        label: 'NodeNext declaration consumer',
        run: () =>
          runTypeScriptConsumerAsync(
            consumerDirectory,
            'tsconfig.nodenext.json'
          ),
      },
      {
        label: 'Bundler declaration consumer',
        run: () =>
          runTypeScriptConsumerAsync(
            consumerDirectory,
            'tsconfig.bundler.json'
          ),
      },
      {
        label: 'TypeScript 5 Bundler declaration consumer',
        run: () =>
          runTypeScriptConsumerAsync(
            consumerDirectory,
            'tsconfig.bundler.json',
            {
              command: typescript5Compiler,
            }
          ),
      },
      {
        label: 'Node import consumer',
        run: () =>
          runCommandAsync(process.execPath, ['runtime.mjs'], {
            cwd: consumerDirectory,
          }),
      },
      {
        label: 'SSR runtime consumer',
        run: () =>
          runCommandAsync(process.execPath, ['ssr.mjs'], {
            cwd: consumerDirectory,
          }),
      },
      ...(cliBinPath
        ? [
            {
              label: 'packed @platejs/cli NodeNext consumer',
              run: () =>
                verifyPackedCliGenerateAsync({
                  cliBinPath,
                  consumerDirectory,
                  module: 'NodeNext',
                  moduleResolution: 'NodeNext',
                  name: 'cli-nodenext',
                }),
            },
            {
              label: 'packed @platejs/cli Bundler consumer',
              run: () =>
                verifyPackedCliGenerateAsync({
                  cliBinPath,
                  consumerDirectory,
                  module: 'ESNext',
                  moduleResolution: 'Bundler',
                  name: 'cli-bundler',
                }),
            },
          ]
        : []),
      ...['baseline', 'bare', 'named'].map((name) => ({
        label: null,
        run: async () => {
          bundles[name] = await bundleConsumerEntryAsync(
            consumerDirectory,
            `${name}.mjs`,
            bundleExternals
          );
        },
      })),
    ];

    let dceError = null;
    await runWithConcurrency(finalTasks, concurrency, async (task) => {
      if (task.label) {
        await captureProofAsync(errors, task.label, task.run);
        return;
      }
      try {
        await task.run();
      } catch (error) {
        dceError ??= error;
      }
    });

    captureProof(errors, 'bare and named DCE', () => {
      if (dceError) throw dceError;

      if (normalizeBundle(bundles.bare) !== normalizeBundle(bundles.baseline)) {
        throw new Error(
          'Unused bare imports did not collapse to the baseline bundle.'
        );
      }

      if (
        normalizeBundle(bundles.named) !== normalizeBundle(bundles.baseline)
      ) {
        throw new Error(
          'Unused named imports did not collapse to the baseline bundle.'
        );
      }
    });
    if (errors.length > 0) {
      throw new Error(errors.join('\n\n'));
    }

    console.log(
      `Verified ${packedPackages.length} packed release packages, ${packedPackages.reduce((count, item) => count + item.publicExports.length, 0)} public subpaths, runtime/declaration export parity, NodeNext/Bundler declarations, package direction, and bare/named DCE.`
    );
    const runtimeCounts = Object.fromEntries(
      ['headless', 'ssr', 'client'].map((runtime) => [
        runtime,
        sources.runtimeRows.filter((row) => row.runtime === runtime).length,
      ])
    );
    console.log(
      `Verified Node import for ${sources.runtimeRows.length} runtime entrypoints, React-free headless execution for ${runtimeCounts.headless}, and DOM-free SSR rendering for ${runtimeCounts.ssr}.`
    );
    console.log(
      `Verified ${peerProofs.length} exact direct optional-peer closures across every packed JavaScript export.`
    );
    printTransitivePeerOverlaps(transitivePeerOverlaps);
  } finally {
    if (keep) {
      console.log(`Kept release artifact fixture at ${workDirectory}`);
    } else {
      rmSync(workDirectory, { force: true, recursive: true });
    }
    rmSync(isolatedConsumerRoot, { force: true, recursive: true });
  }
}

async function verifyIsolatedPackedConsumerAsync({
  declarationPackageNames,
  directory,
  forbiddenPackages,
  omittedPackages,
  packageNames,
  packedPackages,
  requiredOptionalPackages,
  runtime,
  runtimeProofPeers = [],
  runtimeProofs = [],
  specifiers,
  typecheck = true,
  typePackages,
}) {
  ensureDirectory(join(directory, 'node_modules'));
  writeJson(join(directory, 'package.json'), {
    name: 'plite-isolated-release-consumer',
    private: true,
    type: 'module',
  });

  const packedByName = new Map(
    packedPackages.map((packedPackage) => [
      packedPackage.packageJson.name,
      packedPackage,
    ])
  );
  const requiredOptional = new Set(requiredOptionalPackages);
  const queue = [...packageNames];
  const installed = new Set();
  const dependencyRequests = typePackages.map((name) => ({
    fromDirectory: repoRoot,
    name,
  }));

  while (queue.length > 0) {
    const packageName = queue.shift();

    if (installed.has(packageName)) continue;

    const packedPackage = packedByName.get(packageName);

    if (!packedPackage) {
      throw new Error(`Missing packed package ${packageName}.`);
    }

    const destination = join(
      directory,
      'node_modules',
      ...packageName.split('/')
    );
    ensureDirectory(dirname(destination));
    cloneDirectory(packedPackage.packageDirectory, destination, {
      skipRelativePaths: new Set([DOCS_DIR, PLATE_SKILL_DIR]),
    });
    installed.add(packageName);

    const optionalPeers = getOptionalPeerNames(packedPackage.packageJson);
    const requiredDependencies = new Set([
      ...Object.keys(packedPackage.packageJson.dependencies ?? {}),
      ...Object.keys(packedPackage.packageJson.peerDependencies ?? {}).filter(
        (name) => !optionalPeers.has(name) || requiredOptional.has(name)
      ),
    ]);

    for (const dependencyName of requiredDependencies) {
      if (packedByName.has(dependencyName)) {
        queue.push(dependencyName);
        continue;
      }

      dependencyRequests.push({
        allowForbiddenTransitives:
          optionalPeers.has(dependencyName) &&
          requiredOptional.has(dependencyName),
        fromDirectory: join(repoRoot, packedPackage.packageContract.directory),
        name: dependencyName,
      });
    }
  }

  const dependencyClosure = materializeResolvedDependencyClosure({
    destinationNodeModules: join(directory, 'node_modules'),
    forbiddenPackages,
    omittedPackages,
    requests: dependencyRequests,
    requiredOptionalPackages,
  });

  const source = [
    ...(runtime === 'headless'
      ? [
          "import { equal as runtimeEqual } from 'node:assert/strict';",
          ...(runtimeProofs.includes('plate-plugin')
            ? [
                "import { createEditor as createPlateProofEditor } from 'platejs';",
                "import { isNominalPluginDescriptor as isPlateProofPlugin } from 'platejs/compiler';",
              ]
            : []),
          "runtimeEqual(typeof globalThis.document, 'undefined');",
          "runtimeEqual(typeof globalThis.window, 'undefined');",
        ]
      : []),
    ...specifiers.flatMap((specifier, index) => [
      `import * as packageExport${index} from ${JSON.stringify(specifier)};`,
      `Object.values(packageExport${index}).forEach((value) => void value);`,
      ...(runtimeProofs[index] === 'plate-plugin'
        ? [
            ...(runtimeProofPeers[index] ?? []).map(
              (peer, peerIndex) =>
                `import * as packageExport${index}Peer${peerIndex} from ${JSON.stringify(peer)};`
            ),
            `const platePlugins${index} = Object.values(packageExport${index}).filter(isPlateProofPlugin);`,
            `runtimeEqual(platePlugins${index}.length > 0, true);`,
            `createPlateProofEditor({ plugins: [...platePlugins${index}, ${(
              runtimeProofPeers[index] ?? []
            )
              .map(
                (_, peerIndex) =>
                  `...Object.values(packageExport${index}Peer${peerIndex}).filter(isPlateProofPlugin)`
              )
              .join(', ')}] });`,
          ]
        : []),
    ]),
  ].join('\n');

  writeFileSync(join(directory, 'consumer.ts'), `${source}\n`);
  writeFileSync(join(directory, 'runtime.mjs'), `${source}\n`);
  writeTypeScriptConfigs(directory);
  await Promise.all([
    ...(typecheck
      ? [
          runTypeScriptConsumerAsync(directory, 'tsconfig.nodenext.json', {
            packageNames: declarationPackageNames,
          }),
          runTypeScriptConsumerAsync(directory, 'tsconfig.bundler.json', {
            packageNames: declarationPackageNames,
          }),
        ]
      : []),
    runCommandAsync(process.execPath, ['runtime.mjs'], { cwd: directory }),
  ]);

  return dependencyClosure;
}

function cloneDirectory(
  source,
  destination,
  { prefix = '', skipNodeModules = false, skipRelativePaths } = {}
) {
  ensureDirectory(destination);

  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (skipNodeModules && entry.name === 'node_modules') continue;

    const relativeEntry = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (skipRelativePaths?.has(relativeEntry)) continue;

    const srcPath = join(source, entry.name);
    const dstPath = join(destination, entry.name);
    const resolvedSrc = entry.isSymbolicLink()
      ? realpathSync(srcPath)
      : srcPath;
    const stat = entry.isSymbolicLink() ? statSync(resolvedSrc) : null;

    if (entry.isDirectory() || stat?.isDirectory()) {
      cloneDirectory(resolvedSrc, dstPath, {
        prefix: relativeEntry,
        skipNodeModules,
        skipRelativePaths,
      });
    } else if (entry.isFile() || stat?.isFile()) {
      try {
        copyFileSync(resolvedSrc, dstPath, fsConstants.COPYFILE_FICLONE);
      } catch {
        copyFileSync(resolvedSrc, dstPath);
      }
    }
  }
}

export function materializeResolvedDependencyClosure({
  destinationNodeModules,
  forbiddenPackages,
  omittedPackages = [],
  requests,
  requiredOptionalPackages = [],
}) {
  const forbidden = new Set(forbiddenPackages);
  const allowedForbiddenTransitives = new Set();
  const omitted = new Set(omittedPackages);
  const packageNodes = new Map();
  const requiredOptional = new Set(requiredOptionalPackages);
  const rootSources = new Map();
  const transitiveSources = new Map();
  const queue = requests.map((request) => ({
    ...request,
    root: true,
    via: [request.name],
  }));
  const copyResolvedPackage = (source, destination) => {
    cloneDirectory(source, destination, { skipNodeModules: true });
  };

  while (queue.length > 0) {
    const request = queue.shift();

    if (omitted.has(request.name)) continue;

    const source = resolveInstalledDependencyDirectory(
      request.name,
      request.fromDirectory
    );

    if (!source) {
      if (request.optional) continue;

      throw new Error(
        `${request.name} is unavailable for isolated dependency proof.`
      );
    }

    if (forbidden.has(request.name)) {
      if (!request.allowForbiddenTransitives) {
        throw new Error(
          `${request.name} is reachable through the isolated dependency closure via ${request.via.join(' -> ')}.`
        );
      }

      allowedForbiddenTransitives.add(request.name);
    }

    if (request.root) {
      const existingSource = rootSources.get(request.name);

      if (existingSource && existingSource !== source) {
        throw new Error(
          `${request.name} resolves to multiple versions in the isolated dependency closure.`
        );
      }

      rootSources.set(request.name, source);
    } else if (!transitiveSources.has(request.name)) {
      transitiveSources.set(request.name, source);
    }

    if (request.parentSource) {
      packageNodes
        .get(request.parentSource)
        .dependencies.set(request.name, source);
    }

    if (packageNodes.has(source)) continue;

    const packageJson = readJson(join(source, 'package.json'));
    const optionalPeers = getOptionalPeerNames(packageJson);
    packageNodes.set(source, {
      dependencies: new Map(),
      source,
    });

    for (const name of new Set([
      ...Object.keys(packageJson.dependencies ?? {}),
      ...Object.keys(packageJson.peerDependencies ?? {}).filter(
        (peerName) =>
          !optionalPeers.has(peerName) || requiredOptional.has(peerName)
      ),
    ])) {
      queue.push({
        allowForbiddenTransitives: request.allowForbiddenTransitives,
        fromDirectory: source,
        name,
        parentSource: source,
        via: [...request.via, name],
      });
    }

    for (const name of Object.keys(packageJson.optionalDependencies ?? {})) {
      queue.push({
        allowForbiddenTransitives: request.allowForbiddenTransitives,
        fromDirectory: source,
        name,
        optional: true,
        parentSource: source,
        via: [...request.via, name],
      });
    }
  }

  const hoistedSources = new Map(rootSources);
  for (const [name, source] of transitiveSources) {
    if (
      !hoistedSources.has(name) &&
      !forbidden.has(name) &&
      !existsSync(join(destinationNodeModules, ...name.split('/')))
    ) {
      hoistedSources.set(name, source);
    }
  }

  for (const [name, source] of hoistedSources) {
    const destination = join(destinationNodeModules, ...name.split('/'));
    ensureDirectory(dirname(destination));
    copyResolvedPackage(source, destination);
  }

  const installNestedOverrides = (source, destination, availableSources) => {
    const packageNode = packageNodes.get(source);

    if (!packageNode) return;

    for (const [name, dependencySource] of packageNode.dependencies) {
      if (availableSources.get(name) === dependencySource) continue;

      const dependencyDestination = join(
        destination,
        'node_modules',
        ...name.split('/')
      );
      ensureDirectory(dirname(dependencyDestination));
      copyResolvedPackage(dependencySource, dependencyDestination);

      const nestedSources = new Map(availableSources);
      nestedSources.set(name, dependencySource);
      installNestedOverrides(
        dependencySource,
        dependencyDestination,
        nestedSources
      );
    }
  };

  for (const [name, source] of hoistedSources) {
    installNestedOverrides(
      source,
      join(destinationNodeModules, ...name.split('/')),
      hoistedSources
    );
  }

  assertPhysicalDependencyTree(
    destinationNodeModules,
    new Set(
      [...forbidden].filter(
        (packageName) => !allowedForbiddenTransitives.has(packageName)
      )
    )
  );

  return {
    transitivePeerOverlaps: [...allowedForbiddenTransitives].sort(
      compareStrings
    ),
  };
}

function printTransitivePeerOverlaps(overlaps) {
  if (overlaps.size === 0) return;

  console.log(
    `Required optional peers bring these sibling peers transitively: ${[...overlaps].sort(compareStrings).join(', ')}.`
  );
}

function resolveInstalledDependencyDirectory(packageName, fromDirectory) {
  let directory = resolve(fromDirectory);

  while (true) {
    const candidate = join(
      directory,
      'node_modules',
      ...packageName.split('/')
    );

    if (existsSync(candidate)) return realpathSync(candidate);

    const parent = dirname(directory);

    if (parent === directory) return undefined;

    directory = parent;
  }
}

function assertPhysicalDependencyTree(directory, forbiddenPackages) {
  const queue = [directory];

  while (queue.length > 0) {
    const current = queue.shift();

    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const absolutePath = join(current, entry.name);

      if (entry.isSymbolicLink()) {
        throw new Error(
          `${relative(directory, absolutePath)} links outside the isolated dependency tree.`
        );
      }

      if (entry.isDirectory()) {
        queue.push(absolutePath);
        continue;
      }

      if (!entry.isFile() || entry.name !== 'package.json') continue;

      const packageName = readJson(absolutePath).name;

      if (forbiddenPackages.has(packageName)) {
        throw new Error(
          `${packageName} is present in the isolated dependency tree.`
        );
      }
    }
  }
}

async function packAndInstallPackageAsync({
  consumerDirectory,
  packageContract,
  tarballDirectory,
}) {
  const packageSourceDirectory = join(repoRoot, packageContract.directory);
  const packResult = await runCommandAsync(
    'pnpm',
    ['pack', '--json', '--pack-destination', tarballDirectory],
    { cwd: packageSourceDirectory }
  );
  // pnpm prints the prepack banner to stdout ahead of the JSON.
  const packMetadata = JSON.parse(
    packResult.stdout.slice(packResult.stdout.search(/^\{/m))
  );
  const packageDirectory = join(
    consumerDirectory,
    'node_modules',
    ...packageContract.name.split('/')
  );

  ensureDirectory(packageDirectory);
  await runCommandAsync(
    'tar',
    [
      '-xzf',
      packMetadata.filename,
      '-C',
      packageDirectory,
      '--strip-components=1',
    ],
    { cwd: repoRoot }
  );

  const packageJson = readJson(join(packageDirectory, 'package.json'));

  if (packageJson.name !== packageContract.name) {
    throw new Error(
      `${packageContract.directory}: expected ${packageContract.name}, found ${String(packageJson.name)}`
    );
  }

  const publicExports = getPublicExports(packageJson).map((packageExport) => {
    if (
      !packageExport.importTarget ||
      packageExport.subpath === './package.json' ||
      !javascriptExtensionPattern.test(packageExport.importTarget)
    ) {
      return { ...packageExport, runtimeExportNames: [] };
    }

    const runtimeMetadata = getEntrypointRuntimeMetadata(
      packageExport.specifier
    );

    if (!runtimeMetadata && packageContract.name in entrypointDags) {
      throw new Error(
        `${packageExport.specifier} is absent from the canonical entrypoint runtime DAG.`
      );
    }

    const targetPath = resolvePackageTarget(
      packageDirectory,
      packageExport.importTarget
    );

    return {
      ...packageExport,
      ...runtimeMetadata,
      runtimeExportNames: parseRuntimeExportNames(
        readFileSync(targetPath, 'utf-8')
      ),
    };
  });

  return {
    packageContract,
    packageDirectory,
    packageJson,
    publicExports,
  };
}

export function auditInstalledPackage({
  packageContract,
  packageDirectory,
  packageJson,
  specifierCache,
}) {
  const files = walkFiles(packageDirectory).map((absolutePath) => {
    const isJs = absolutePath.endsWith('.js');
    const isDts = absolutePath.endsWith('.d.ts');
    const isText =
      isJs ||
      isDts ||
      absolutePath.endsWith('.txt') ||
      absolutePath.endsWith('.md');
    const source = isText ? readFileSync(absolutePath, 'utf-8') : '';
    const runtimeSpecifiers = isJs
      ? readFileSpecifiersWithSource(
          absolutePath,
          'runtime',
          source,
          specifierCache
        )
      : undefined;
    const declarationSpecifiers = isDts
      ? readFileSpecifiersWithSource(
          absolutePath,
          'types',
          source,
          specifierCache
        )
      : undefined;

    return {
      declarationSpecifiers,
      path: relative(packageDirectory, absolutePath).split(sep).join('/'),
      runtimeSpecifiers,
      source,
    };
  });

  return auditPackedPackage({
    allowedPlateRuntime: packageContract.allowedPlateRuntime,
    docs: packageContract.docs,
    files,
    packageJson,
    readme: packageContract.readme,
    skills: packageContract.skills,
  });
}

function readFileSpecifiersWithSource(filePath, kind, source, specifierCache) {
  const cacheKey = `${kind}:${filePath}`;
  if (specifierCache?.has(cacheKey)) {
    return specifierCache.get(cacheKey);
  }
  const specifiers =
    kind === 'types'
      ? collectDeclarationImportSpecifiers(source)
      : collectImportSpecifiers(source);
  specifierCache?.set(cacheKey, specifiers);
  return specifiers;
}

function collectPackedExternalImports(files) {
  const imports = new Set();

  for (const file of files) {
    if (!file.path.endsWith('.js')) continue;

    const specifiers =
      file.runtimeSpecifiers ?? collectImportSpecifiers(file.source);
    for (const specifier of specifiers) {
      if (
        !specifier.startsWith('.') &&
        !specifier.startsWith('/') &&
        !specifier.startsWith('#') &&
        !specifier.includes(':')
      ) {
        imports.add(specifier);
      }
    }
  }

  return [...imports].sort(compareStrings);
}

function collectPackedSubpathImports(files) {
  const imports = new Set();

  for (const file of files) {
    if (!file.path.endsWith('.js')) continue;

    const specifiers =
      file.runtimeSpecifiers ?? collectImportSpecifiers(file.source);
    for (const specifier of specifiers) {
      if (specifier.startsWith('#')) {
        imports.add(specifier);
      }
    }
  }

  return [...imports].sort(compareStrings);
}

function auditDeclarationImports(files, declarationImportsByFile) {
  const packedFiles = new Set(files.map(normalizePackedPath));
  const errors = [];
  const entries =
    declarationImportsByFile ??
    files
      .filter((file) => file.path.endsWith('.d.ts'))
      .map((file) => ({
        file,
        specifiers:
          file.declarationSpecifiers ??
          collectDeclarationImportSpecifiers(file.source),
      }));

  for (const { file, specifiers } of entries) {
    for (const specifier of specifiers) {
      if (!specifier.startsWith('.')) continue;

      if (
        !javascriptExtensionPattern.test(specifier) &&
        !specifier.endsWith('.json')
      ) {
        errors.push(
          `${file.path}: relative declaration import ${specifier} needs an explicit runtime extension`
        );
        continue;
      }

      const declarationTarget = normalizePackedPath(
        join(
          dirname(file.path),
          specifier.replace(javascriptExtensionPattern, '.d.ts')
        )
      );
      const runtimeTarget = normalizePackedPath(
        join(dirname(file.path), specifier)
      );

      if (
        !packedFiles.has(declarationTarget) &&
        !packedFiles.has(runtimeTarget)
      ) {
        errors.push(
          `${file.path}: relative declaration import ${specifier} has no packed target`
        );
      }
    }
  }

  if (errors.length <= 12) return errors;

  return [
    ...errors.slice(0, 12),
    `${errors.length - 12} more invalid relative declaration imports`,
  ];
}

function linkConsumerDependencies({ consumerDirectory, packedPackages }) {
  const installedPackageNames = new Set(
    packedPackages.map(({ packageJson }) => packageJson.name)
  );

  for (const packedPackage of packedPackages) {
    const dependencies = new Set([
      ...Object.keys(packedPackage.packageJson.dependencies ?? {}),
      ...Object.keys(packedPackage.packageJson.optionalDependencies ?? {}),
      ...Object.keys(packedPackage.packageJson.peerDependencies ?? {}),
    ]);

    for (const dependencyName of dependencies) {
      if (installedPackageNames.has(dependencyName)) continue;

      const sourcePackageDirectory = join(
        repoRoot,
        packedPackage.packageContract.directory
      );
      const candidates = [
        join(
          sourcePackageDirectory,
          'node_modules',
          ...dependencyName.split('/')
        ),
        join(repoRoot, 'node_modules', ...dependencyName.split('/')),
      ];
      const source = candidates.find(existsSync);

      if (!source) continue;

      const destination = join(
        consumerDirectory,
        'node_modules',
        ...dependencyName.split('/')
      );

      if (existsSync(destination)) continue;

      ensureDirectory(dirname(destination));
      symlinkSync(realpathSync(source), destination, 'junction');
    }
  }
}

function getConsumerBundleExternals(packedPackages, specifierCache) {
  const packedPackageNames = new Set(
    packedPackages.map(({ packageJson }) => packageJson.name)
  );
  const externals = new Set();

  for (const packedPackage of packedPackages) {
    for (const file of walkFiles(packedPackage.packageDirectory)) {
      if (!file.endsWith('.js')) continue;

      for (const specifier of readFileImportSpecifiers(
        file,
        'runtime',
        specifierCache
      )) {
        if (
          !specifier.startsWith('.') &&
          !specifier.startsWith('/') &&
          !specifier.startsWith('#') &&
          !specifier.includes(':') &&
          !packedPackageNames.has(getDependencyName(specifier))
        ) {
          externals.add(specifier);
        }
      }
    }
  }

  return [...externals].sort(compareStrings);
}

function auditPackedTarget({ errors, label, packedFiles, target }) {
  if (!target.startsWith('./') || target.includes('..')) {
    errors.push(`${label}: target must stay inside the package`);
    return;
  }

  const packedPath = normalizePackedPath(target);

  if (!packedFiles.has(packedPath)) {
    errors.push(`${label}: missing packed file ${packedPath}`);
  }
}

function readConditionalTarget(value, conditions) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return null;

  for (const condition of conditions) {
    const target = readConditionalTarget(value[condition], conditions);

    if (target) return target;
  }

  return null;
}

function readPublicTypesTarget(value) {
  if (typeof value === 'string') {
    if (javascriptExtensionPattern.test(value)) {
      return value.replace(javascriptExtensionPattern, '.d.ts');
    }

    return value.endsWith('.json') ? value : null;
  }

  return readConditionalTarget(value, ['types']);
}

function resolvePackageSubpathImport(packageJson, specifier) {
  const packageImports = packageJson?.imports;

  if (
    !packageImports ||
    typeof packageImports !== 'object' ||
    Array.isArray(packageImports) ||
    !specifier.startsWith('#')
  ) {
    return null;
  }

  if (Object.hasOwn(packageImports, specifier)) {
    return {
      key: specifier,
      substitution: null,
      value: packageImports[specifier],
    };
  }

  let bestMatch = null;

  for (const [key, value] of Object.entries(packageImports)) {
    if (!key.startsWith('#')) continue;
    const wildcardIndex = key.indexOf('*');
    if (wildcardIndex === -1 || key.includes('*', wildcardIndex + 1)) {
      continue;
    }

    const prefix = key.slice(0, wildcardIndex);
    const suffix = key.slice(wildcardIndex + 1);

    if (
      specifier.startsWith(prefix) &&
      specifier.endsWith(suffix) &&
      specifier.length >= prefix.length + suffix.length &&
      (!bestMatch ||
        prefix.length > bestMatch.prefixLength ||
        (prefix.length === bestMatch.prefixLength &&
          suffix.length > bestMatch.suffixLength))
    ) {
      bestMatch = {
        key,
        prefixLength: prefix.length,
        substitution: specifier.slice(
          prefix.length,
          specifier.length - suffix.length
        ),
        suffixLength: suffix.length,
        value,
      };
    }
  }

  return bestMatch
    ? {
        key: bestMatch.key,
        substitution: bestMatch.substitution,
        value: bestMatch.value,
      }
    : null;
}

function collectSubpathImportRuntimeTargets(value, substitution = null) {
  const targets = new Set();
  const visit = (current) => {
    if (typeof current === 'string') {
      targets.add(
        substitution === null ? current : current.replaceAll('*', substitution)
      );
      return;
    }

    if (Array.isArray(current)) {
      for (const item of current) visit(item);
      return;
    }

    if (!current || typeof current !== 'object') return;

    for (const [condition, nested] of Object.entries(current)) {
      if (condition === 'types') continue;
      visit(nested);
    }
  };

  visit(value);

  return [...targets].sort(compareStrings);
}

function getDependencyName(specifier) {
  const parts = specifier.split('/');

  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

function getTypesTargetPackage(dependencyName) {
  if (!dependencyName.startsWith('@types/')) return null;

  const target = dependencyName.slice('@types/'.length);

  return target.includes('__') ? `@${target.replace('__', '/')}` : target;
}

function normalizePackedPath(value) {
  const path = typeof value === 'string' ? value : value.path;

  return path.replace(leadingDotSlashPattern, '').split(sep).join('/');
}

function resolvePackageTarget(packageDirectory, target) {
  const absolutePath = resolve(packageDirectory, target);

  if (!absolutePath.startsWith(`${packageDirectory}${sep}`)) {
    throw new Error(`${target}: package export escapes its package`);
  }

  return absolutePath;
}

function writeTypeScriptConfigs(consumerDirectory) {
  const common = {
    compilerOptions: {
      allowSyntheticDefaultImports: true,
      esModuleInterop: true,
      jsx: 'react-jsx',
      lib: ['ESNext', 'DOM', 'DOM.Iterable'],
      noEmit: true,
      resolveJsonModule: true,
      skipLibCheck: false,
      strict: true,
      target: 'ES2022',
      types: ['node'],
    },
    files: ['./consumer.ts'],
  };

  writeJson(join(consumerDirectory, 'tsconfig.nodenext.json'), {
    ...common,
    compilerOptions: {
      ...common.compilerOptions,
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
    },
  });
  writeJson(join(consumerDirectory, 'tsconfig.bundler.json'), {
    ...common,
    compilerOptions: {
      ...common.compilerOptions,
      module: 'ESNext',
      moduleResolution: 'Bundler',
    },
  });
}

function handleTypeScriptConsumerResult({
  args,
  command,
  consumerDirectory,
  packageNames,
  result,
}) {
  if (result.error) throw result.error;
  if (result.status === 0) return;

  const output = [result.stdout.trim(), result.stderr.trim()]
    .filter(Boolean)
    .join('\n');

  if (!output.split('\n').some((line) => diagnosticStartPattern.test(line))) {
    throw new Error(
      `${command} ${args.join(' ')} exited with ${result.status ?? result.signal} before printing a diagnostic\n${truncateOutput(output)}`
    );
  }

  const ownedDiagnostics = filterTypeScriptConsumerDiagnostics(
    output,
    consumerDirectory,
    packageNames
  );

  if (!ownedDiagnostics) return;

  throw new Error(
    `${command} ${args.join(' ')} exited with ${result.status}\n${truncateOutput(ownedDiagnostics)}`
  );
}

export function runTypeScriptConsumer(
  consumerDirectory,
  configName,
  { command = typescriptCompiler, packageNames } = {}
) {
  const args = ['-p', configName, '--pretty', 'false', '--noErrorTruncation'];
  const result = spawnSync(command, args, {
    cwd: consumerDirectory,
    encoding: 'utf-8',
    env: {
      ...process.env,
      CI: 'true',
    },
    stdio: 'pipe',
  });

  handleTypeScriptConsumerResult({
    args,
    command,
    consumerDirectory,
    packageNames,
    result,
  });
}

async function runTypeScriptConsumerAsync(
  consumerDirectory,
  configName,
  { command = typescriptCompiler, packageNames } = {}
) {
  const args = ['-p', configName, '--pretty', 'false', '--noErrorTruncation'];
  const result = await spawnAsync(command, args, {
    cwd: consumerDirectory,
    env: {
      ...process.env,
      CI: 'true',
    },
  });

  handleTypeScriptConsumerResult({
    args,
    command,
    consumerDirectory,
    packageNames,
    result,
  });
}

async function verifyPackedCliGenerateAsync({
  cliBinPath,
  consumerDirectory,
  module,
  moduleResolution,
  name,
}) {
  const projectDirectory = join(consumerDirectory, name);
  const entryPath = join(projectDirectory, 'editor.ts');
  const typesPath = join(projectDirectory, 'editor.generated.ts');
  const schemaPath = join(projectDirectory, 'editor.schema.json');

  ensureDirectory(projectDirectory);
  writeJson(join(projectDirectory, 'package.json'), {
    name: `plite-release-${name}`,
    private: true,
    type: 'module',
  });
  writeJson(join(projectDirectory, 'tsconfig.json'), {
    compilerOptions: {
      jsx: 'react-jsx',
      module,
      moduleResolution,
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      target: 'ES2022',
    },
    include: ['./**/*'],
  });
  writeFileSync(
    entryPath,
    [
      "import { definePlugin, property, schema as s } from 'platejs';",
      '',
      "const ParagraphPlugin = definePlugin('paragraph', {",
      '  schema: {',
      '    element: {',
      "      content: s.content.text({ default: 'text', min: 1 }),",
      '      properties: {',
      '        meta: property.json({',
      '          validate: (value: unknown): value is { tag: string } =>',
      "            typeof value === 'object' && value !== null && 'tag' in value,",
      '          validationVersion: 1,',
      '        }),',
      '      },',
      "      type: 'paragraph',",
      '    },',
      '  },',
      '});',
      '',
      'export const EditorKit = [ParagraphPlugin] as const;',
      '',
    ].join('\n')
  );

  await runCommandAsync(
    process.execPath,
    [cliBinPath, 'generate', 'editor.ts'],
    {
      cwd: projectDirectory,
    }
  );

  if (!existsSync(typesPath) || !existsSync(schemaPath)) {
    throw new Error(
      `${name}: packed @platejs/cli generate did not write editor.generated.ts and editor.schema.json.`
    );
  }

  const generatedTypes = readFileSync(typesPath, 'utf-8');
  const generatedSchema = readFileSync(schemaPath, 'utf-8');

  if (!generatedTypes.includes('readonly meta?: { readonly tag: string; };')) {
    throw new Error(
      `${name}: generated types did not materialize the JSON property shape.`
    );
  }

  const typesMtime = statSync(typesPath).mtimeMs;
  const schemaMtime = statSync(schemaPath).mtimeMs;

  await runCommandAsync(
    process.execPath,
    [cliBinPath, 'generate', '--check', 'editor.ts'],
    { cwd: projectDirectory }
  );

  if (
    statSync(typesPath).mtimeMs !== typesMtime ||
    statSync(schemaPath).mtimeMs !== schemaMtime ||
    readFileSync(typesPath, 'utf-8') !== generatedTypes ||
    readFileSync(schemaPath, 'utf-8') !== generatedSchema
  ) {
    throw new Error(
      `${name}: packed @platejs/cli generate --check rewrote clean artifacts.`
    );
  }

  const staleTypes = `${generatedTypes}\n// stale-release-check\n`;
  writeFileSync(typesPath, staleTypes);

  const staleResult = await spawnAsync(
    process.execPath,
    [cliBinPath, 'generate', '--check', 'editor.ts'],
    {
      cwd: projectDirectory,
      env: {
        ...process.env,
        CI: 'true',
      },
    }
  );

  if (staleResult.error) throw staleResult.error;
  if (staleResult.status !== 1) {
    throw new Error(
      `${name}: expected generate --check on stale artifact to exit 1, received ${staleResult.status ?? staleResult.signal}.`
    );
  }
  if (readFileSync(typesPath, 'utf-8') !== staleTypes) {
    throw new Error(
      `${name}: packed @platejs/cli generate --check rewrote a stale artifact.`
    );
  }
}

async function bundleConsumerEntryAsync(
  consumerDirectory,
  entryName,
  externals
) {
  const outputDirectory = join(
    consumerDirectory,
    `bundle-${entryName.replace(/\W+/g, '-')}`
  );

  const externalArguments = externals.flatMap((specifier) => [
    '--external',
    specifier,
  ]);

  await runCommandAsync(
    join(repoRoot, 'node_modules', '.bin', 'tsdown'),
    [
      entryName,
      '--no-config',
      '--format',
      'esm',
      '--platform',
      'node',
      '--out-dir',
      outputDirectory,
      '--tsconfig',
      'tsconfig.bundler.json',
      '--minify',
      '--logLevel',
      'error',
      ...externalArguments,
    ],
    { cwd: consumerDirectory }
  );

  const outputs = walkFiles(outputDirectory).filter((file) =>
    javascriptExtensionPattern.test(file)
  );

  if (outputs.length !== 1) {
    throw new Error(
      `${entryName}: expected one bundled JavaScript output, found ${outputs.length}`
    );
  }

  return readFileSync(outputs[0], 'utf-8');
}

function normalizeBundle(source) {
  return source.replace(/\/\/# sourceMappingURL=.*$/gm, '').trim();
}

function walkFiles(directory, files = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolutePath = join(directory, entry.name);

    if (entry.isDirectory()) {
      walkFiles(absolutePath, files);
    } else if (entry.isFile()) {
      files.push(absolutePath);
    }
  }

  return files;
}

function ensureDirectory(directory) {
  if (!existsSync(directory)) {
    mkdirSync(directory, { recursive: true });
  }

  if (!statSync(directory).isDirectory()) {
    throw new Error(`${directory} is not a directory`);
  }
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf-8'));
}

function writeJson(filePath, value) {
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function spawnAsync(command, args, { cwd, env }) {
  return new Promise((resolveResult) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdoutChunks = [];
    const stderrChunks = [];

    child.stdout?.on('data', (chunk) => stdoutChunks.push(chunk));
    child.stderr?.on('data', (chunk) => stderrChunks.push(chunk));
    child.once('error', (error) => {
      resolveResult({
        error,
        signal: null,
        status: null,
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
        stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
      });
    });
    child.once('close', (status, signal) => {
      resolveResult({
        error: null,
        signal,
        status,
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
        stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
      });
    });
  });
}

async function runCommandAsync(command, args, { cwd }) {
  const result = await spawnAsync(command, args, {
    cwd,
    env: {
      ...process.env,
      CI: 'true',
    },
  });

  if (result.error) throw result.error;

  if (result.status !== 0) {
    const output = [result.stdout.trim(), result.stderr.trim()]
      .filter(Boolean)
      .join('\n');

    throw new Error(
      [
        `${command} ${args.join(' ')} exited with ${result.status}`,
        truncateOutput(output),
      ]
        .filter(Boolean)
        .join('\n')
    );
  }

  return result;
}

function captureProof(errors, label, proof) {
  try {
    proof();
    console.log(`Verified ${label}.`);
  } catch (error) {
    errors.push(
      `${label}:\n${error instanceof Error ? error.message : String(error)}`
    );
  }
}

async function captureProofAsync(errors, label, proof) {
  try {
    await proof();
    console.log(`Verified ${label}.`);
  } catch (error) {
    errors.push(
      `${label}:\n${error instanceof Error ? error.message : String(error)}`
    );
  }
}

function truncateOutput(output, maxLength = 6000) {
  if (output.length <= maxLength) return output;

  const half = Math.floor(maxLength / 2);

  return `${output.slice(0, half)}\n... ${output.length - maxLength} characters omitted ...\n${output.slice(-half)}`;
}

function isMainModule() {
  const entrypoint = process.argv[1];

  return !!entrypoint && resolve(entrypoint) === fileURLToPath(import.meta.url);
}

if (isMainModule()) {
  try {
    await checkPliteReleaseArtifacts({
      keep: process.argv.includes('--keep'),
      packageBoundariesOnly: process.argv.includes('--package-boundaries-only'),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
