#!/usr/bin/env node

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  entrypointDags,
  resolvePublicEntrypoint,
} from '../entrypoints/entrypoint-dag.mjs';

const scriptPath = fileURLToPath(import.meta.url);
const scriptDir = path.dirname(scriptPath);
const repoRoot = path.resolve(scriptDir, '..', '..');
const workspacePackageDir = path.join(repoRoot, 'packages');
const changesetDir = path.join(repoRoot, '.changeset');
const lockfilePath = path.join(repoRoot, 'pnpm-lock.yaml');
const workspaceConfigPath = path.join(repoRoot, 'pnpm-workspace.yaml');
const DEPENDENCY_SECTIONS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
];

const unquoteYamlScalar = (raw) => {
  const trimmed = raw.trim();
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replaceAll("''", "'");
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return JSON.parse(trimmed);
  }
  return trimmed;
};

export const parseWorkspacePackagePatterns = (workspaceYaml) => {
  const patterns = [];
  let inPackages = false;

  for (const line of workspaceYaml.replaceAll('\r\n', '\n').split('\n')) {
    if (/^\S/u.test(line)) {
      inPackages = line.trim() === 'packages:';
      continue;
    }
    if (!inPackages) continue;
    const match = /^\s*-\s+(.+?)\s*$/u.exec(line);
    if (match) patterns.push(unquoteYamlScalar(match[1]));
  }

  return patterns;
};

const readAllWorkspaceManifests = async (root = repoRoot) => {
  const manifests = [];
  const rootManifestPath = path.join(root, 'package.json');
  manifests.push({
    importerKey: '.',
    packageJson: JSON.parse(await readFile(rootManifestPath, 'utf-8')),
    packageJsonPath: rootManifestPath,
  });

  const workspaceYaml = await readFile(
    root === repoRoot
      ? workspaceConfigPath
      : path.join(root, 'pnpm-workspace.yaml'),
    'utf-8'
  );
  const seen = new Set(['.']);

  for (const pattern of parseWorkspacePackagePatterns(workspaceYaml)) {
    if (pattern.endsWith('/*')) {
      const parent = pattern.slice(0, -2);
      const parentDir = path.join(root, parent);
      const entries = await readdir(parentDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const importerKey = `${parent}/${entry.name}`;
        if (seen.has(importerKey)) continue;
        const packageJsonPath = path.join(
          parentDir,
          entry.name,
          'package.json'
        );
        try {
          const packageJson = JSON.parse(
            await readFile(packageJsonPath, 'utf-8')
          );
          seen.add(importerKey);
          manifests.push({ importerKey, packageJson, packageJsonPath });
        } catch {
          // Ignore directories without a readable package.json.
        }
      }
      continue;
    }

    if (seen.has(pattern)) continue;
    const packageJsonPath = path.join(root, pattern, 'package.json');
    try {
      const packageJson = JSON.parse(await readFile(packageJsonPath, 'utf-8'));
      seen.add(pattern);
      manifests.push({ importerKey: pattern, packageJson, packageJsonPath });
    } catch {
      // Ignore entries without a readable package.json.
    }
  }

  return manifests.sort((a, b) => a.importerKey.localeCompare(b.importerKey));
};

export const parsePnpmLockfileImporters = (lockfileContent) => {
  const importers = new Map();
  let inImporters = false;
  let currentImporter = null;
  let currentSection = null;
  let currentDependency = null;

  for (const line of lockfileContent.replaceAll('\r\n', '\n').split('\n')) {
    if (/^\S/u.test(line)) {
      if (inImporters) break;
      inImporters = line.trim() === 'importers:';
      continue;
    }
    if (!inImporters || !line.trim() || line.trimStart().startsWith('#')) {
      continue;
    }

    const importerMatch = /^ {2}([^\s].*?):(?:\s*\{\})?\s*$/u.exec(line);
    if (importerMatch) {
      const importerKey = unquoteYamlScalar(importerMatch[1]);
      currentImporter = {
        dependencies: {},
        devDependencies: {},
        optionalDependencies: {},
      };
      importers.set(importerKey, currentImporter);
      currentSection = null;
      currentDependency = null;
      continue;
    }

    if (!currentImporter) continue;

    const sectionMatch = /^ {4}([^\s].*?):(?:\s*\{\})?\s*$/u.exec(line);
    if (sectionMatch) {
      const section = unquoteYamlScalar(sectionMatch[1]);
      currentSection = DEPENDENCY_SECTIONS.includes(section) ? section : null;
      currentDependency = null;
      continue;
    }

    if (!currentSection) continue;

    const depMatch = /^ {6}([^\s].*?):\s*$/u.exec(line);
    if (depMatch) {
      currentDependency = unquoteYamlScalar(depMatch[1]);
      continue;
    }

    if (!currentDependency) continue;

    const specifierMatch = /^ {8}specifier:\s*(.+?)\s*$/u.exec(line);
    if (specifierMatch) {
      currentImporter[currentSection][currentDependency] = unquoteYamlScalar(
        specifierMatch[1]
      );
    }
  }

  return importers;
};

export const validatePnpmLockfileImporters = (
  workspaceManifests,
  lockfileContent,
  root = repoRoot
) => {
  const offenders = [];
  const importers = parsePnpmLockfileImporters(lockfileContent);

  if (importers.size === 0) {
    return ['pnpm-lock.yaml: missing importers section'];
  }

  const manifestByKey = new Map(
    workspaceManifests.map((manifest) => [manifest.importerKey, manifest])
  );

  for (const [importerKey, manifest] of manifestByKey) {
    const relPath = path.relative(root, manifest.packageJsonPath);
    const lockImporter = importers.get(importerKey);
    if (!lockImporter) {
      offenders.push(
        `${relPath}: workspace importer '${importerKey}' is missing from pnpm-lock.yaml`
      );
      continue;
    }

    const optionalDeps = manifest.packageJson.optionalDependencies ?? {};

    for (const section of DEPENDENCY_SECTIONS) {
      const manifestDeps = manifest.packageJson[section] ?? {};
      const lockDeps = lockImporter[section] ?? {};

      for (const [dep, specifier] of Object.entries(manifestDeps)) {
        if (section === 'dependencies' && dep in optionalDeps) continue;
        if (!(dep in lockDeps)) {
          offenders.push(
            `${relPath}: ${section}.${dep}=${specifier} is missing from pnpm-lock.yaml`
          );
        } else if (lockDeps[dep] !== specifier) {
          offenders.push(
            `${relPath}: ${section}.${dep} is ${specifier} in package.json but ${lockDeps[dep]} in pnpm-lock.yaml`
          );
        }
      }

      for (const [dep, specifier] of Object.entries(lockDeps)) {
        const presentInManifest =
          dep in manifestDeps &&
          !(section === 'dependencies' && dep in optionalDeps);
        if (!presentInManifest) {
          offenders.push(
            `${relPath}: ${section}.${dep}=${specifier} remains in pnpm-lock.yaml after removal from package.json`
          );
        }
      }
    }
  }

  for (const importerKey of importers.keys()) {
    if (!manifestByKey.has(importerKey)) {
      offenders.push(
        `pnpm-lock.yaml: stale importer '${importerKey}' has no workspace package.json`
      );
    }
  }

  return offenders;
};

const readWorkspacePackageManifests = async (
  packageDir = workspacePackageDir
) => {
  const workspacePackages = [];
  const entries = await readdir(packageDir, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;

    const packageJsonPath = path.join(packageDir, entry.name, 'package.json');

    try {
      const packageJson = JSON.parse(await readFile(packageJsonPath, 'utf-8'));

      workspacePackages.push({ packageJson, packageJsonPath });
    } catch {
      // Ignore workspace entries without a readable package manifest.
    }
  }

  return workspacePackages;
};

export const validateWorkspacePackageManifests = (
  workspacePackages,
  root = repoRoot
) => {
  const offenders = [];
  const workspacePackageNames = new Set(
    workspacePackages.map(({ packageJson }) => packageJson.name)
  );

  for (const { packageJson, packageJsonPath } of workspacePackages) {
    const packageLabel = `${packageJson.name} (${path.relative(
      root,
      packageJsonPath
    )})`;
    const plateDependency = packageJson.dependencies?.platejs;
    const plateDev = packageJson.devDependencies?.platejs;
    const platePeer = packageJson.peerDependencies?.platejs;
    const isPublicPlatePackage =
      packageJson.name?.startsWith('@platejs/') && !packageJson.private;

    if (packageJson.name !== 'platejs' && plateDependency) {
      offenders.push(
        `${packageLabel}: platejs is a shared host and must not be a normal dependency; declare an explicit peer plus devDependencies.platejs=workspace:^`
      );
    }

    if (isPublicPlatePackage || platePeer || plateDev) {
      if (!platePeer || platePeer.startsWith('workspace:')) {
        offenders.push(
          `${packageLabel}: expected an explicit peerDependencies.platejs compatibility range; found ${String(
            platePeer
          )}`
        );
      }

      if (plateDev !== 'workspace:^') {
        offenders.push(
          `${packageLabel}: expected devDependencies.platejs=workspace:^; found ${String(
            plateDev
          )}`
        );
      }
    }

    if (packageJson.name === 'platejs' || packageJson.name === 'plitejs') {
      const csstypeRange = packageJson.dependencies?.csstype;

      if (csstypeRange && /^\d/u.test(csstypeRange)) {
        offenders.push(
          `${packageLabel}: dependencies.csstype must be a semver range (for example "^${csstypeRange}"), not an exact pin "${csstypeRange}", so it deduplicates with @types/react's csstype range`
        );
      }
    }

    if (packageJson.name !== 'platejs' && packageJson.name !== 'plitejs') {
      const pliteDeclaration = [
        ['dependencies', packageJson.dependencies?.plitejs],
        ['devDependencies', packageJson.devDependencies?.plitejs],
        ['peerDependencies', packageJson.peerDependencies?.plitejs],
      ].find(([, value]) => value);

      if (pliteDeclaration) {
        offenders.push(
          `${packageLabel}: only platejs may declare plitejs; found ${pliteDeclaration[0]}.plitejs=${pliteDeclaration[1]}`
        );
      }
    }
  }

  const umbrellaPackage = workspacePackages.find(
    ({ packageJson }) => packageJson.name === 'platejs'
  );

  if (!umbrellaPackage) {
    offenders.push('platejs: missing packages/platejs/package.json');

    return offenders;
  }

  const { packageJson, packageJsonPath } = umbrellaPackage;

  if (packageJson.dependencies?.plitejs !== 'workspace:*') {
    offenders.push(
      `platejs (${path.relative(
        root,
        packageJsonPath
      )}): expected dependencies.plitejs=workspace:* so prereleases publish an exact runtime version; found ${String(
        packageJson.dependencies?.plitejs
      )}`
    );
  }

  for (const [dependencyName, dependencyRange] of Object.entries(
    packageJson.dependencies ?? {}
  )) {
    if (!workspacePackageNames.has(dependencyName)) continue;
    if (dependencyName === 'plitejs') continue;

    offenders.push(
      `platejs (${path.relative(
        root,
        packageJsonPath
      )}): absorbed Plate code must not remain a workspace dependency; found dependencies.${dependencyName}=${String(
        dependencyRange
      )}`
    );
  }

  return offenders;
};

const CHANGESET_FILENAME_PATTERN = /^[a-z][a-z0-9-]*\.md$/u;
const CHANGESET_FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---/u;
const CHANGESET_QUOTED_ENTRY_PATTERN =
  /^(?:"([^"]+)"|'([^']+)')\s*:\s*(major|minor|patch|none)$/u;
const CHANGESET_ANY_PACKAGE_PATTERN =
  /^\s*(?:['"]([^'"]+)['"]|([^\s:'"]+))\s*:/u;
const CORE_NO_MINOR_PACKAGES = new Set(['platejs', 'plitejs']);

const readShippedChangesetIds = async (directory = changesetDir) => {
  try {
    const pre = JSON.parse(
      await readFile(path.join(directory, 'pre.json'), 'utf-8')
    );
    return new Set(Array.isArray(pre?.changesets) ? pre.changesets : []);
  } catch {
    return new Set();
  }
};

const readChangesetFiles = async (directory = changesetDir) => {
  const files = [];
  const entries = await readdir(directory, { withFileTypes: true });

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    if (entry.name === 'README.md') continue;

    const changesetPath = path.join(directory, entry.name);
    files.push({
      changesetPath,
      content: await readFile(changesetPath, 'utf-8'),
      id: entry.name.slice(0, -'.md'.length),
      name: entry.name,
    });
  }

  return files;
};

export const validateUnreleasedChangesetContracts = (
  changesetFiles,
  shippedIds = new Set(),
  root = repoRoot
) => {
  const offenders = [];

  for (const { changesetPath, content, id, name } of changesetFiles) {
    if (shippedIds.has(id)) continue;

    const rel = path.relative(root, changesetPath);

    if (!CHANGESET_FILENAME_PATTERN.test(name)) {
      offenders.push(
        `${rel}: invalid changeset filename; use lowercase letters, digits, and hyphens.`
      );
    }

    const frontmatter = content.match(CHANGESET_FRONTMATTER_PATTERN)?.[1];
    if (!frontmatter) {
      offenders.push(`${rel}: missing YAML frontmatter.`);
      continue;
    }

    const entries = frontmatter
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    if (entries.length !== 1) {
      offenders.push(
        `${rel}: changeset must declare exactly one package per file (found ${entries.length}); split into one .changeset/*.md file per package.`
      );
    }

    for (const entry of entries) {
      const match = entry.match(CHANGESET_QUOTED_ENTRY_PATTERN);
      if (!match) {
        offenders.push(
          `${rel}: invalid changeset frontmatter "${entry}"; quote the package name and use major|minor|patch|none (for example "'platejs': patch").`
        );
        continue;
      }

      const packageName = match[1] ?? match[2];
      const bump = match[3];
      if (CORE_NO_MINOR_PACKAGES.has(packageName) && bump === 'minor') {
        offenders.push(
          `${rel}: core package ${packageName} must not use minor; use patch (or major for real breaking changes).`
        );
      }
    }
  }

  return offenders;
};

export const validateChangesetPackageDeclarations = (
  declarations,
  workspacePackages,
  root = repoRoot
) => {
  const workspacePackageNames = new Set(
    workspacePackages.map(({ packageJson }) => packageJson.name)
  );

  return declarations.flatMap(({ changesetPath, packageName }) =>
    workspacePackageNames.has(packageName)
      ? []
      : [
          `${path.relative(
            root,
            changesetPath
          )}: changeset targets missing workspace package ${packageName}`,
        ]
  );
};

const JAVASCRIPT_EXTENSION_PATTERN = /\.(?:c|m)?js$/u;

const readImportExportTarget = (value) => {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return null;

  for (const condition of ['import', 'default']) {
    const target = readImportExportTarget(value[condition]);
    if (target) return target;
  }

  return null;
};

export const validateEntrypointDagExports = (
  workspacePackages,
  dags = entrypointDags,
  root = repoRoot
) => {
  const offenders = [];

  for (const { packageJson, packageJsonPath } of workspacePackages) {
    const definition = dags[packageJson.name];
    if (!definition) continue;

    const relativePath = path.relative(root, packageJsonPath);
    const declaredSpecifiers = new Set();

    for (const [subpath, value] of Object.entries(packageJson.exports ?? {})) {
      if (subpath === './package.json') continue;
      const importTarget = readImportExportTarget(value);
      if (!importTarget || !JAVASCRIPT_EXTENSION_PATTERN.test(importTarget)) {
        continue;
      }

      const specifier =
        subpath === '.'
          ? packageJson.name
          : `${packageJson.name}/${subpath.replace(/^\.\//u, '')}`;
      declaredSpecifiers.add(specifier);

      if (!resolvePublicEntrypoint(specifier, dags)) {
        offenders.push(
          `${relativePath}: ${specifier} is absent from the canonical entrypoint runtime DAG (register it in tooling/entrypoints/dag/ or remove the export)`
        );
      }
    }

    for (const [entrypointName, entrypoint] of Object.entries(
      definition.entrypoints
    )) {
      if (entrypoint.public === false) continue;
      const specifier =
        entrypointName === 'root'
          ? packageJson.name
          : `${packageJson.name}/${entrypointName}`;

      if (!declaredSpecifiers.has(specifier)) {
        offenders.push(
          `${relativePath}: canonical public entrypoint ${specifier} is missing from package.json exports`
        );
      }
    }
  }

  return offenders;
};

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  const [
    workspacePackages,
    workspaceManifests,
    changesetFiles,
    shippedChangesetIds,
    lockfileContent,
  ] = await Promise.all([
    readWorkspacePackageManifests(),
    readAllWorkspaceManifests(),
    readChangesetFiles(),
    readShippedChangesetIds(),
    readFile(lockfilePath, 'utf-8'),
  ]);
  const changesetDeclarations = changesetFiles.flatMap(
    ({ changesetPath, content }) => {
      const frontmatter = content.match(CHANGESET_FRONTMATTER_PATTERN)?.[1];
      const declarations = [];
      for (const line of frontmatter?.split(/\r?\n/) ?? []) {
        const match = line.match(CHANGESET_ANY_PACKAGE_PATTERN);
        const packageName = match?.[1] ?? match?.[2];
        if (packageName) declarations.push({ changesetPath, packageName });
      }
      return declarations;
    }
  );
  const offenders = [
    ...validateWorkspacePackageManifests(workspacePackages),
    ...validateEntrypointDagExports(workspacePackages),
    ...validateChangesetPackageDeclarations(
      changesetDeclarations,
      workspacePackages
    ),
    ...validateUnreleasedChangesetContracts(
      changesetFiles,
      shippedChangesetIds
    ),
    ...validatePnpmLockfileImporters(workspaceManifests, lockfileContent),
  ];

  if (offenders.length > 0) {
    console.error(offenders.join('\n'));
    console.error(
      'Invariant: workspace package manifests must declare valid workspace:* dependencies, match pnpm-lock.yaml, and every unreleased changeset must declare one quoted workspace package (no minor on platejs/plitejs).'
    );
    console.error(
      'Fix: update the flagged package.json or .changeset/*.md file (or run pnpm install --no-frozen-lockfile to sync pnpm-lock.yaml) and rerun pnpm test:manifests.'
    );
    process.exit(1);
  }

  console.log(
    'Verified Plate package dependency ownership, pnpm-lock.yaml sync, and changeset contracts'
  );
}
