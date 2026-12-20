import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  AGGREGATE_ARTIFACT_NAMES,
  buildRegistryChangelogEntryFileEvents,
  checkRegistryChangelogArtifacts,
  inferRegistryHints,
  materializeRegistryChangelogAggregatesFromDir,
  writeRegistryChangelogAggregates,
  writeRegistryChangelogEvents,
} from './ui-changelog/ui-changelog-artifacts.mjs';
import {
  DATE_ONLY_PATTERN,
  DEFAULT_OUT_DIR,
  DEFAULT_REGISTRY_ROOT,
  DEFAULT_SOURCE,
  REGISTRY_CHANGELOG_ENTRY_ID_PATTERN,
  REGISTRY_CHANGELOG_KIND_VALUES,
  createRegistryChangelogEntrySource,
  listFiles,
  parseRegistryChangelogEntryFiles,
  relativePath,
} from './ui-changelog/ui-changelog-parser.mjs';

const OXFMT_CONFIG_PATH = fileURLToPath(
  new URL('../../oxfmt.config.ts', import.meta.url)
);

export {
  AGGREGATE_ARTIFACT_NAMES,
  buildRegistryChangelogEntryFileEvents,
  checkRegistryChangelogArtifacts,
  createRegistryChangelogEntrySource,
  inferRegistryHints,
  materializeRegistryChangelogAggregatesFromDir,
  parseRegistryChangelogEntryFiles,
  writeRegistryChangelogEvents,
};

const BOOL_FLAGS = {
  '--aggregates': 'aggregates',
  '--check': 'check',
  '--write': 'write',
};
const VALUE_FLAGS = {
  '--date': 'date',
  '--items': 'items',
  '--kind': 'kind',
  '--new': 'newEntryId',
  '--out-dir': 'outDir',
  '--registry-root': 'registryRoot',
  '--source': 'source',
  '--summary': 'summary',
};

const assertPositiveInteger = (value, label) => {
  const parsed = Number.parseInt(value, 10);

  if (!Number.isInteger(parsed) || parsed <= 0 || String(parsed) !== value) {
    throw new Error(`${label} must be a positive integer`);
  }

  return parsed;
};

const assertStringValue = (value, label) => {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${label} must be a non-empty string`);
  }

  return value.trim();
};

function parseArgs(argv) {
  const args = {
    aggregates: false,
    check: false,
    date: null,
    items: null,
    kind: 'behavior',
    limit: null,
    newEntryId: null,
    outDir: DEFAULT_OUT_DIR,
    registryRoot: DEFAULT_REGISTRY_ROOT,
    source: DEFAULT_SOURCE,
    summary: null,
    write: false,
  };
  const iterator = argv[Symbol.iterator]();

  for (const arg of iterator) {
    if (Object.hasOwn(BOOL_FLAGS, arg)) {
      args[BOOL_FLAGS[arg]] = true;
      continue;
    }
    const nextValue = () => {
      const next = iterator.next();

      if (next.done) throw new Error(`${arg} requires a value`);

      return next.value;
    };

    if (arg === '--limit') {
      args.limit = assertPositiveInteger(nextValue(), '--limit');
      continue;
    }
    if (Object.hasOwn(VALUE_FLAGS, arg)) {
      args[VALUE_FLAGS[arg]] = nextValue();
      continue;
    }

    throw new Error(`Unknown argument: ${arg}`);
  }

  return args;
}

function validateArgs(args) {
  if (
    args.aggregates &&
    (args.check || args.write || args.limit || args.newEntryId)
  ) {
    throw new Error(
      '--aggregates cannot be combined with --check, --write, --limit, or --new.'
    );
  }
  if (args.write && args.limit) {
    throw new Error(
      '--write cannot be combined with --limit because partial writes would produce incomplete changelog artifacts.'
    );
  }
  if (args.check && args.write) {
    throw new Error('--check cannot be combined with --write.');
  }
  if (args.check && args.limit) {
    throw new Error(
      '--check cannot be combined with --limit because partial checks would report valid generated changelog artifacts as stale.'
    );
  }
  if (!args.newEntryId) return;

  if (args.check || args.write || args.limit) {
    throw new Error(
      '--new cannot be combined with --check, --write, or --limit.'
    );
  }
  if (!REGISTRY_CHANGELOG_ENTRY_ID_PATTERN.test(args.newEntryId)) {
    throw new Error('--new id must use YYYY-MM-DD-short-slug format.');
  }
  if (args.date && !DATE_ONLY_PATTERN.test(args.date)) {
    throw new Error('--date must use YYYY-MM-DD format.');
  }
  if (!REGISTRY_CHANGELOG_KIND_VALUES.has(args.kind)) {
    throw new Error(
      `--kind must be one of ${[...REGISTRY_CHANGELOG_KIND_VALUES].join(', ')}.`
    );
  }
  if (path.extname(args.source)) {
    throw new Error('--source must be a directory when used with --new.');
  }
  assertStringValue(args.summary, '--summary');
  assertStringValue(args.items, '--items');
}

function printUsage() {
  console.log(`Usage:
  node tooling/scripts/generate-ui-changelog-entries.mjs [--limit 10] [--write]
  node tooling/scripts/generate-ui-changelog-entries.mjs --check
  node tooling/scripts/generate-ui-changelog-entries.mjs --aggregates
  node tooling/scripts/generate-ui-changelog-entries.mjs --new <id> --summary "<summary>" --items <item-a,item-b> [--kind fix]

Options:
  --source <path>         MDX changelog entry directory. Defaults to ${DEFAULT_SOURCE}
  --out-dir <path>        JSON output directory. Defaults to ${DEFAULT_OUT_DIR}
  --registry-root <path>  Registry source root. Defaults to ${DEFAULT_REGISTRY_ROOT}
  --limit <n>             Limit source changelog entries.
  --new <id>              Create a new registry changelog entry source file.
  --summary <text>        Summary for --new.
  --items <ids>           Comma-separated registry item ids for --new.
  --kind <kind>           Entry kind for --new. Defaults to behavior.
  --date <YYYY-MM-DD>     Entry date for --new. Defaults to the date prefix in --new id.
  --aggregates            Materialize gitignored index.json and components.json from tracked event JSON files.
  --check                 Verify tracked generated event JSON is current and materialize gitignored aggregates.
  --write                 Write files. Omit for a dry run.`);
}

const isDirectory = (filePath) => {
  try {
    return fs.statSync(filePath).isDirectory();
  } catch {
    return false;
  }
};

function main() {
  const args = parseArgs(process.argv.slice(2));

  validateArgs(args);

  if (args.aggregates) {
    const { eventCount, writtenPaths } =
      materializeRegistryChangelogAggregatesFromDir(args.outDir);

    console.log(
      writtenPaths.length > 0
        ? `Materialized ${writtenPaths.length} registry changelog aggregate files from ${eventCount} tracked events.`
        : `Registry changelog aggregates are up to date (${eventCount} tracked events).`
    );

    return;
  }

  if (args.newEntryId) {
    const targetPath = createRegistryChangelogEntrySource({
      date: args.date,
      id: args.newEntryId,
      items: args.items,
      kind: args.kind,
      sourceDir: args.source,
      summary: args.summary,
    });

    // The scaffold's JSON frontmatter is not the repository format, so lint
    // would fail on every new entry.
    execFileSync(
      'pnpm',
      [
        'exec',
        'bun',
        'fmt',
        '--no-script',
        '-c',
        OXFMT_CONFIG_PATH,
        '--write',
        targetPath,
      ],
      {
        stdio: 'ignore',
      }
    );
    console.log(`Created ${relativePath(targetPath)}`);

    return;
  }

  if (!isDirectory(args.source)) {
    throw new Error(
      `--source must point to an MDX entry directory (got ${args.source}).`
    );
  }

  const registryFiles = listFiles(args.registryRoot);
  const registryDefinitions = registryFiles
    .filter((filePath) => path.basename(filePath).startsWith('registry-'))
    .filter((filePath) => filePath.endsWith('.ts'))
    .map((filePath) => ({
      content: fs.readFileSync(filePath, 'utf-8'),
      path: filePath,
    }));
  const sourceEntries = parseRegistryChangelogEntryFiles(args.source);
  const selectedEntries = args.limit
    ? sourceEntries.slice(0, args.limit)
    : sourceEntries;
  const outputs = buildRegistryChangelogEntryFileEvents(selectedEntries, {
    outDir: args.outDir,
    registryDefinitions,
    registryFiles,
    registryRoot: args.registryRoot,
  });
  const readArtifact = (targetPath) =>
    fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf-8') : null;
  let changedPaths = [];

  if (args.write) {
    const before = outputs.map((output) => readArtifact(output.targetPath));
    const { removedPaths } = writeRegistryChangelogEvents(outputs, {
      format: true,
      ignoreNames: AGGREGATE_ARTIFACT_NAMES,
      pruneOutDir: args.outDir,
    });
    writeRegistryChangelogAggregates(outputs, args.outDir);
    changedPaths = outputs
      .filter(
        (output, index) => readArtifact(output.targetPath) !== before[index]
      )
      .map((output) => output.targetPath);

    for (const removedPath of removedPaths) {
      console.log(`Removed stale ${relativePath(removedPath)}`);
    }
  }

  if (args.check) {
    const failures = checkRegistryChangelogArtifacts(outputs, args.outDir, {
      ignoreNames: AGGREGATE_ARTIFACT_NAMES,
    });

    if (failures.length > 0) {
      console.error('Registry changelog artifacts are out of date:');
      for (const failure of failures) console.error(`- ${failure}`);
      console.error(
        'Fix: run `node tooling/scripts/generate-ui-changelog-entries.mjs --write` (or `pnpm generate`).'
      );
      process.exitCode = 1;

      return;
    }

    // Materialize gitignored aggregate files on demand once tracked per-event
    // JSON files pass freshness checks, matching build-registry.mts overlays.
    writeRegistryChangelogAggregates(outputs, args.outDir);
  }

  console.log(
    `${args.write ? 'Wrote' : args.check ? 'Checked' : 'Would write'} ${
      outputs.length
    } registry changelog events from ${selectedEntries.length} source entries.`
  );

  if (args.check) return;
  if (args.write) {
    console.log(
      `Changed ${changedPaths.length} ${changedPaths.length === 1 ? 'file' : 'files'}.`
    );
  }

  for (const targetPath of args.write
    ? changedPaths
    : outputs.map((output) => output.targetPath)) {
    console.log(relativePath(targetPath));
  }

  if (!args.write) {
    console.log(
      'Nothing was written. Pass --write to write these files, or --check to compare them with the generated output.'
    );
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    printUsage();
    process.exitCode = 1;
  }
}
