import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..'
);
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

export const readAllWorkspaceManifests = async (root = repoRoot) => {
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
  // pnpm 12 can prepend a YAML boot document (`---`) for packageManagerDependencies;
  // the workspace project lockfile is always the final non-empty document.
  const projectDoc =
    lockfileContent
      .replaceAll('\r\n', '\n')
      .split(/^---[ \t]*$/mu)
      .map((doc) => doc.trim())
      .findLast(Boolean) ?? '';

  const importers = new Map();
  let inImporters = false;
  let currentImporter = null;
  let currentSection = null;
  let currentDependency = null;

  for (const line of projectDoc.split('\n')) {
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
