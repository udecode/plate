#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { relative } from 'node:path';

import { Command } from 'commander';

import { registerCodemodCommand } from './codemod';
import { registerDepsCommand } from './deps';
import { registerSkillsCommand } from './skills';
import { registerSyncCommand } from './sync';
import { formatVerifyHelp, runVerifyPassthrough } from './verify';

const DEFAULT_ENTRY = 'src/editor.ts';
const packageJson = createRequire(import.meta.url)('../package.json') as {
  version: string;
};
const displayPath = (path: string) => relative(process.cwd(), path) || '.';
const parseMigrationSource = (value: string): number | 'current' => {
  if (value === 'current') return value;
  const version = Number(value);

  if (!Number.isSafeInteger(version) || version < 0) {
    throw new Error(
      '--from must be a non-negative schema version or "current".'
    );
  }

  return version;
};

const program = new Command()
  .name('plate')
  .version(packageJson.version)
  .description(
    'Plate CLI for codemods, three-way UI sync, skills sync, security CI, dependency updates, document migrations, and optional schema contracts.'
  );

registerDepsCommand(program);
registerCodemodCommand(program);
registerSyncCommand(program);
registerSkillsCommand(program);

const verifyCommand = program
  .command('verify')
  .description(
    'Run Plate Business security and fuzzing suites via plate-verify (34 checks across 6 suites).'
  )
  .allowUnknownOption(true)
  .argument('[args...]', 'arguments forwarded to plate-verify');

verifyCommand.helpInformation = () => formatVerifyHelp();

program
  .command('generate')
  .description('Generate one or more exact editor contracts.')
  .argument('[entries...]', 'editor module files', [DEFAULT_ENTRY])
  .option('--check', 'fail when committed artifacts are stale')
  .action(async (entries: string[], options: Readonly<{ check?: boolean }>) => {
    const { generateEditors } = await import('./generate');
    const startedAt = performance.now();
    const results = await generateEditors(entries, { check: options.check });
    const elapsed = ((performance.now() - startedAt) / 1000).toFixed(2);
    const generated = results.filter(
      ({ status }) => status === 'generated'
    ).length;
    const verb = options.check
      ? 'Checked'
      : generated === 0
        ? 'Up to date'
        : 'Generated';

    process.stdout.write(
      `${verb} ${results.length} editor${results.length === 1 ? '' : 's'} in ${elapsed}s\n`
    );
    results.forEach(({ schemaPath, typesPath }) => {
      process.stdout.write(
        `  ${displayPath(typesPath)}\n  ${displayPath(schemaPath)}\n`
      );
    });
  });

const migrateCommand = program
  .command('migrate')
  .description('Create or run typed editor schema migrations.');

migrateCommand
  .command('new')
  .argument('<name>', 'lowercase kebab-case migration name')
  .option('--entry <path>', 'editor module file', DEFAULT_ENTRY)
  .action(async (name: string, options: Readonly<{ entry: string }>) => {
    const { createEditorMigration } = await import('./migrate');
    const result = await createEditorMigration(options.entry, name);

    process.stdout.write(
      `Created migration ${displayPath(result.directory)}\n`
    );
    result.paths.forEach((path) => {
      process.stdout.write(`  ${displayPath(path)}\n`);
    });
  });

migrateCommand
  .command('run')
  .description(
    'Dry-run, check, or write document migrations to the current schema.'
  )
  .argument('[files...]', 'JSON document files', [])
  .option('--entry <path>', 'editor module file', DEFAULT_ENTRY)
  .option(
    '--export <name>',
    'named export holding defineDocumentMigrations(...)',
    'EditorMigrations'
  )
  .option('--check', 'exit nonzero when files require migration')
  .option(
    '--from <version>',
    'source schema version for raw documents without an envelope, or "current"',
    parseMigrationSource
  )
  .option('--stdin', 'read one JSON document from standard input')
  .option('--write', 'atomically replace changed files')
  .action(
    async (
      files: string[],
      options: Readonly<{
        check?: boolean;
        entry: string;
        export: string;
        from?: number | 'current';
        stdin?: boolean;
        write?: boolean;
      }>
    ) => {
      const { runEditorMigrationInput, runEditorMigrations } =
        await import('./run-migration');
      const runOptions = {
        check: options.check,
        exportName: options.export,
        from: options.from,
        write: options.write,
      };
      if (options.stdin) {
        if (files.length > 0) {
          throw new Error(
            'plate migrate run --stdin cannot include file paths.'
          );
        }
        if (options.write) {
          throw new Error('plate migrate run --stdin cannot use --write.');
        }
        const result = await runEditorMigrationInput(
          options.entry,
          readFileSync(0, 'utf-8'),
          runOptions
        );

        if (options.check) {
          process.stderr.write(
            `${result.changed ? 'change' : 'current'} stdin${result.applied.length > 0 ? ` (${result.applied.join(' -> ')})` : ''}\n`
          );
          if (result.changed) process.exitCode = 1;
        } else {
          process.stdout.write(result.outputText);
        }

        return;
      }
      const result = await runEditorMigrations(
        options.entry,
        files,
        runOptions
      );
      const verb = options.write
        ? 'Migrated'
        : options.check
          ? 'Checked'
          : 'Would migrate';

      process.stdout.write(
        `${verb} ${result.changed} of ${result.files.length} document${result.files.length === 1 ? '' : 's'}\n`
      );
      result.files.forEach(({ applied, changed, path }) => {
        process.stdout.write(
          `  ${changed ? 'change' : 'current'} ${displayPath(path)}${applied.length > 0 ? ` (${applied.join(' -> ')})` : ''}\n`
        );
      });
      if (options.check && result.changed > 0) process.exitCode = 1;
    }
  );

if (process.argv[2] === 'verify') {
  runVerifyPassthrough(process.argv.slice(3))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      process.stderr.write(
        `${error instanceof Error ? error.message : String(error)}\n`
      );
      process.exitCode = 2;
    });
} else {
  program.parseAsync().catch((error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`
    );
    process.exitCode = 1;
  });
}
