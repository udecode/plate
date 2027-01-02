import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..'
);
const changesetDir = path.join(repoRoot, '.changeset');

const CHANGESET_FILENAME_PATTERN = /^[a-z][a-z0-9-]*\.md$/u;
const CHANGESET_FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---/u;
const CHANGESET_QUOTED_ENTRY_PATTERN =
  /^(?:"([^"]+)"|'([^']+)')\s*:\s*(major|minor|patch|none)$/u;
const CHANGESET_ANY_PACKAGE_PATTERN =
  /^\s*(?:['"]([^'"]+)['"]|([^\s:'"]+))\s*:/u;
const PRE_ANNOUNCEMENT_NO_MAJOR_PACKAGES = new Set(['platejs', '@platejs/cli']);

export const readShippedChangesetIds = async (directory = changesetDir) => {
  try {
    const pre = JSON.parse(
      await readFile(path.join(directory, 'pre.json'), 'utf-8')
    );
    return new Set(Array.isArray(pre?.changesets) ? pre.changesets : []);
  } catch {
    return new Set();
  }
};

export const readChangesetFiles = async (directory = changesetDir) => {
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

export const extractChangesetDeclarations = (changesetFiles) =>
  changesetFiles.flatMap(({ changesetPath, content }) => {
    const frontmatter = content.match(CHANGESET_FRONTMATTER_PATTERN)?.[1];
    const declarations = [];
    for (const line of frontmatter?.split(/\r?\n/) ?? []) {
      const match = line.match(CHANGESET_ANY_PACKAGE_PATTERN);
      const packageName = match?.[1] ?? match?.[2];
      if (packageName) declarations.push({ changesetPath, packageName });
    }
    return declarations;
  });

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
      if (
        PRE_ANNOUNCEMENT_NO_MAJOR_PACKAGES.has(packageName) &&
        bump === 'major'
      ) {
        offenders.push(
          `${rel}: pre-announcement v54 allows breaking changes via minor (not major) on ${packageName}; use minor for breaking changes and patch for non-breaking changes until v54 is publicly announced.`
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
