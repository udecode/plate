import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_OUT_DIR, relativePath } from './ui-changelog-parser.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const OXFMT_CONFIG_PATH = path.join(REPO_ROOT, 'oxfmt.config.ts');
const REGISTRY_CHANGELOG_PUBLIC_PATH = '/registry/changelog';

export const resolveBunBin = () => {
  const nativeBun = path.join(REPO_ROOT, 'node_modules/bun/bin/bun.exe');
  if (fs.existsSync(nativeBun)) return nativeBun;
  const localBun = path.join(REPO_ROOT, 'node_modules/.bin/bun');
  return fs.existsSync(localBun) ? localBun : 'bun';
};

export const AGGREGATE_ARTIFACT_NAMES = new Set([
  'components.json',
  'index.json',
]);

const getJsonFileNames = (outDir) =>
  fs.existsSync(outDir)
    ? fs
        .readdirSync(outDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
        .map((entry) => entry.name)
        .sort()
    : [];

const buildRegistryChangelogIndexes = (outputs) => {
  const sortedOutputs = [...outputs].sort((a, b) =>
    b.entry.change.date.localeCompare(a.entry.change.date)
  );
  const index = {
    schemaVersion: 1,
    events: sortedOutputs.map(({ entry }) => ({
      id: entry.id,
      href: `${REGISTRY_CHANGELOG_PUBLIC_PATH}/${entry.id}.json`,
      status: entry.status,
      kind: entry.kind,
      summary: entry.summary,
      change: entry.change,
      release: entry.release,
      targets: entry.targets.map((target) => target.name),
      entries: entry.entries.length,
      diagnostics: entry.diagnostics.map(({ code, severity }) => ({
        code,
        severity,
      })),
    })),
  };
  const components = {
    schemaVersion: 1,
    components: {},
  };

  for (const { entry } of sortedOutputs) {
    for (const target of entry.targets) {
      components.components[target.name] ??= [];
      components.components[target.name].push(entry.id);
    }
  }

  return { components, index };
};

export function writeRegistryChangelogAggregates(outputs, outDir) {
  const { components, index } = buildRegistryChangelogIndexes(outputs);
  const aggregateOutputs = [
    { entry: index, targetPath: path.join(outDir, 'index.json') },
    { entry: components, targetPath: path.join(outDir, 'components.json') },
  ];
  const writtenPaths = [];

  fs.mkdirSync(outDir, { recursive: true });
  for (const output of aggregateOutputs) {
    const serialized = `${JSON.stringify(output.entry, null, 2)}\n`;
    const existing = fs.existsSync(output.targetPath)
      ? fs.readFileSync(output.targetPath, 'utf-8')
      : null;

    if (existing !== serialized) {
      fs.writeFileSync(output.targetPath, serialized);
      writtenPaths.push(output.targetPath);
    }
  }

  return writtenPaths;
}

export function materializeRegistryChangelogAggregatesFromDir(
  outDir = DEFAULT_OUT_DIR
) {
  const outputs = getJsonFileNames(outDir)
    .filter((name) => !AGGREGATE_ARTIFACT_NAMES.has(name))
    .map((name) => {
      const targetPath = path.join(outDir, name);

      return {
        entry: JSON.parse(fs.readFileSync(targetPath, 'utf-8')),
        targetPath,
      };
    });

  return {
    eventCount: outputs.length,
    writtenPaths: writeRegistryChangelogAggregates(outputs, outDir),
  };
}

const pruneStaleRegistryChangelogEvents = (
  outputs,
  outDir,
  { ignoreNames = new Set() } = {}
) => {
  if (!outDir || !fs.existsSync(outDir)) return [];

  const expectedPaths = new Set(
    outputs.map((output) => path.resolve(output.targetPath))
  );
  const removedPaths = [];

  for (const entry of fs.readdirSync(outDir, { withFileTypes: true })) {
    if (
      !entry.isFile() ||
      !entry.name.endsWith('.json') ||
      ignoreNames.has(entry.name)
    ) {
      continue;
    }
    const filePath = path.resolve(outDir, entry.name);

    if (expectedPaths.has(filePath)) continue;
    fs.unlinkSync(filePath);
    removedPaths.push(filePath);
  }

  return removedPaths;
};

export function writeRegistryChangelogEvents(
  outputs,
  { format = false, ignoreNames = new Set(), pruneOutDir = null } = {}
) {
  const removedPaths = pruneStaleRegistryChangelogEvents(outputs, pruneOutDir, {
    ignoreNames,
  });

  for (const output of outputs) {
    fs.mkdirSync(path.dirname(output.targetPath), { recursive: true });
    fs.writeFileSync(
      output.targetPath,
      `${JSON.stringify(output.entry, null, 2)}\n`
    );
  }

  if (format && outputs.length > 0) {
    execFileSync(
      resolveBunBin(),
      [
        'fmt',
        '--no-script',
        '-c',
        OXFMT_CONFIG_PATH,
        '--write',
        ...outputs.map((output) => output.targetPath),
      ],
      { stdio: 'ignore' }
    );
  }

  return { removedPaths };
}

export function checkRegistryChangelogArtifacts(
  outputs,
  outDir,
  { format = true, ignoreNames = new Set() } = {}
) {
  const expectedByName = new Map();
  for (const output of outputs) {
    const name = path.basename(output.targetPath);
    if (!ignoreNames.has(name)) expectedByName.set(name, output);
  }
  const expectedNames = [...expectedByName.keys()].sort((a, b) =>
    a.localeCompare(b)
  );
  const actualNames = getJsonFileNames(outDir).filter(
    (name) => !ignoreNames.has(name)
  );

  const failures = [];
  const formatCandidates = [];

  for (const name of expectedNames) {
    const output = expectedByName.get(name);
    const actualPath = path.join(outDir, name);

    if (!fs.existsSync(actualPath)) {
      failures.push(`Missing ${relativePath(actualPath)}`);
      continue;
    }

    const actualRaw = fs.readFileSync(actualPath, 'utf-8');
    if (!format) {
      const expectedRaw = `${JSON.stringify(output.entry, null, 2)}\n`;
      if (actualRaw !== expectedRaw) {
        failures.push(`Out of date ${relativePath(actualPath)}`);
      }
      continue;
    }

    let structurallyEqual = false;
    try {
      structurallyEqual =
        JSON.stringify(JSON.parse(actualRaw)) === JSON.stringify(output.entry);
    } catch {
      structurallyEqual = false;
    }

    if (!structurallyEqual) {
      failures.push(`Out of date ${relativePath(actualPath)}`);
      continue;
    }

    formatCandidates.push({ actualPath, actualRaw, name, output });
  }

  if (format && formatCandidates.length > 0) {
    const fmtCheck = spawnSync(
      resolveBunBin(),
      [
        'fmt',
        '--no-script',
        '-c',
        OXFMT_CONFIG_PATH,
        '--check',
        ...formatCandidates.map((item) => item.actualPath),
      ],
      { stdio: 'ignore' }
    );

    if (fmtCheck.status !== 0) {
      // Formatting drift found: format only structurally matching candidates in
      // a temp directory so exact `Out of date <path>` diagnostics stay identical.
      const tempOutDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'registry-changelog-check-')
      );
      try {
        const tempOutputs = formatCandidates.map((item) => ({
          entry: item.output.entry,
          targetPath: path.join(tempOutDir, item.name),
        }));
        writeRegistryChangelogEvents(tempOutputs, {
          format: true,
          pruneOutDir: tempOutDir,
        });
        for (const item of formatCandidates) {
          const expectedFormatted = fs.readFileSync(
            path.join(tempOutDir, item.name),
            'utf-8'
          );
          if (item.actualRaw !== expectedFormatted) {
            failures.push(`Out of date ${relativePath(item.actualPath)}`);
          }
        }
      } finally {
        fs.rmSync(tempOutDir, { force: true, recursive: true });
      }
    }
  }

  for (const name of actualNames) {
    if (!expectedByName.has(name)) {
      failures.push(`Stale ${relativePath(path.join(outDir, name))}`);
    }
  }

  return failures;
}
