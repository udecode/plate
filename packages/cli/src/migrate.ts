import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import type {
  EditorSchemaContract,
  EditorSchemaContractDiff,
} from 'platejs/compiler';

import { compileEditor, replaceArtifacts } from './generate';
import {
  SCHEMA_TYPES_END_MARKER,
  SCHEMA_TYPES_START_MARKER,
} from './render-types';

type PlateCompilerModule = Pick<
  typeof import('platejs/compiler'),
  'diffEditorSchemaContracts' | 'readEditorSchemaContract'
>;

const PLATE_COMPILER_SPECIFIER = 'platejs/compiler';

const loadPlateCompiler = async (
  entryPath: string
): Promise<PlateCompilerModule> => {
  for (const base of [entryPath, import.meta.url]) {
    try {
      const resolved = createRequire(base).resolve(PLATE_COMPILER_SPECIFIER);

      return (await import(
        pathToFileURL(resolved).href
      )) as PlateCompilerModule;
    } catch {
      // Try next resolution base.
    }
  }

  throw new Error(
    'Plate migrations require `platejs` installed in the target project.'
  );
};

const EDITOR_JSON_VALUE_REF_PATTERN = /\bEditorJsonValue\b/;
const FINGERPRINT_PREFIX_PATTERN = /^.*:/;
const MIGRATION_NAME_PATTERN = /^[a-z][a-z0-9-]*$/;

export type CreateMigrationOptions = Readonly<{
  cwd?: string;
  /**
   * Test boundary for committed-file reads.
   *
   * @internal
   */
  readCommittedFile?: (path: string) => string;
}>;

export type EditorMigrationArtifacts = Readonly<{
  diff: EditorSchemaContractDiff;
  directory: string;
  migrationPath: string;
  paths: readonly string[];
}>;

const readGitFile = (path: string, cwd: string) => {
  try {
    const root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const repositoryPath = relative(root, path).replaceAll('\\', '/');

    if (repositoryPath.startsWith('../')) throw new Error('outside repository');

    return execFileSync('git', ['show', `HEAD:${repositoryPath}`], {
      cwd: root,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    throw new Error(
      `Plate migrations require a committed generated artifact: ${path}`
    );
  }
};

const extractSchemaTypesBody = (source: string): string => {
  const lines = source.split(/\r?\n/);
  const startLine = lines.indexOf(SCHEMA_TYPES_START_MARKER);
  const endLine = lines.lastIndexOf(SCHEMA_TYPES_END_MARKER);

  if (startLine !== -1 && endLine > startLine) {
    return lines
      .slice(startLine + 1, endLine)
      .join('\n')
      .trim();
  }

  const start = source.indexOf('export interface EditorText');
  const end = source.indexOf('\nexport type Schema =');

  if (start === -1 || end < start) {
    throw new Error('Invalid generated editor type artifact.');
  }
  const body = source.slice(start, end).trim();

  return body.includes('export type Document =')
    ? body
    : `${body}\nexport type Document = EditorDocumentValue<Value>;`;
};

const schemaTypesSnapshot = (source: string, fingerprint?: string) => {
  const body = extractSchemaTypesBody(source);
  const imports = [
    'EditorDocumentValue',
    ...(EDITOR_JSON_VALUE_REF_PATTERN.test(body) ? ['EditorJsonValue'] : []),
    'Element',
    'Text',
  ].join(', ');
  const footer =
    fingerprint === undefined
      ? ''
      : `\n\nexport const fingerprint = ${JSON.stringify(fingerprint)};`;

  return `/* Generated schema type snapshot. Do not edit. */\nimport type { ${imports} } from 'platejs';\n\n${body}${footer}\n`;
};

const migrationDirectoryName = (schema: EditorSchemaContract, name: string) => {
  if (!MIGRATION_NAME_PATTERN.test(name)) {
    throw new Error(
      'Plate migration names must be lowercase kebab-case identifiers.'
    );
  }
  const version =
    schema.identity.kind === 'named'
      ? `v${schema.identity.version}`
      : schema.fingerprint.replace(FINGERPRINT_PREFIX_PATTERN, '').slice(0, 12);

  return `${version}-${name}`;
};

export const createEditorMigration = async (
  entry: string,
  name: string,
  options: CreateMigrationOptions = {}
): Promise<EditorMigrationArtifacts> => {
  const cwd = resolve(options.cwd ?? process.cwd());
  const compiled = await compileEditor(entry, { cwd });
  const readCommitted =
    options.readCommittedFile ?? ((path: string) => readGitFile(path, cwd));
  const previousSchemaSource = readCommitted(compiled.schemaPath);
  const previousTypesSource = readCommitted(compiled.typesPath);
  let previousInput: unknown;

  try {
    previousInput = JSON.parse(previousSchemaSource);
  } catch {
    throw new Error(
      `Committed Plate schema artifact is not valid JSON: ${compiled.schemaPath}`
    );
  }
  const { diffEditorSchemaContracts, readEditorSchemaContract } =
    await loadPlateCompiler(compiled.entryPath);
  const previous = readEditorSchemaContract(previousInput);

  if (!previous) {
    throw new Error(
      `Committed Plate schema artifact is invalid: ${compiled.schemaPath}`
    );
  }
  const diff = diffEditorSchemaContracts(previous, compiled.schema);

  if (diff.changes.length === 0) {
    throw new Error(
      'Plate cannot scaffold a migration without schema changes.'
    );
  }
  if (diff.requiresMigration) {
    const from = previous.identity;
    const to = compiled.schema.identity;

    if (
      from.kind !== 'named' ||
      to.kind !== 'named' ||
      from.id !== to.id ||
      to.version <= from.version
    ) {
      throw new Error(
        'Migration-required schema changes need the same named schema id and a higher version.'
      );
    }
  }

  const directory = join(
    dirname(compiled.entryPath),
    'migrations',
    migrationDirectoryName(compiled.schema, name)
  );
  const fromTypesPath = join(directory, 'from.ts');
  const toTypesPath = join(directory, 'to.ts');
  const migrationPath = join(directory, 'migration.ts');
  const paths = [fromTypesPath, toTypesPath, migrationPath];
  const fromTypes = schemaTypesSnapshot(
    previousTypesSource,
    previous.fingerprint
  );
  const toTypes = schemaTypesSnapshot(compiled.typesSource);
  const fromVersion =
    previous.identity.kind === 'named' ? previous.identity.version : 'number';
  const toVersion =
    compiled.schema.identity.kind === 'named'
      ? compiled.schema.identity.version
      : 'number';
  const migration = `import type { DocumentMigration } from 'platejs/migrations';\n\nimport type { Document as FromDocument } from './from';\nimport type { Document as ToDocument } from './to';\n\n/** Add this target-version step to the application document migration chain. */\nexport const migrate: DocumentMigration<\n  FromDocument,\n  ToDocument,\n  ${fromVersion},\n  ${toVersion}\n> = ({ document, legacy }) => {\n  // Return { document }, plus legacy (remaining top-level fields) and mapRanges when comments must follow changed text.\n  void document;\n  void legacy;\n  throw new Error('Implement schema migration: ${name}');\n};\n`;

  replaceArtifacts(
    [
      { content: fromTypes, path: fromTypesPath },
      { content: toTypes, path: toTypesPath },
      { content: migration, path: migrationPath },
    ],
    {
      requireAbsentMessage: `Plate migration already exists: ${directory}`,
    }
  );

  return Object.freeze({
    diff,
    directory,
    migrationPath,
    paths: Object.freeze(paths),
  });
};
