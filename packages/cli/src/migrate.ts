import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { EditorSchemaContractDiff } from 'platejs/labs/compiler';

import { replaceArtifacts } from './artifacts/journal';
import { getNodeEnd, getNodeStart, parseSource, walkAst } from './codemod/ast';
import { applyCodemodEdits } from './codemod/splice';
import type { CodemodEdit } from './codemod/types';
import { compilePreparedEditors, prepareEditors } from './generate';
import {
  SCHEMA_TYPES_END_MARKER,
  SCHEMA_TYPES_START_MARKER,
} from './render-types';
import { JSON_VALUE_REF_PATTERN } from './shared/type-format';
import type { NativeTypeScriptSession } from './typescript';

type PlateCompilerModule = Pick<
  typeof import('platejs/labs/compiler'),
  'diffEditorSchemaContracts' | 'readEditorSchemaContract'
>;

const PLATE_COMPILER_SPECIFIER = 'platejs/labs/compiler';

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
    : `${body}\nexport type Document = Readonly<Omit<DocumentJSON, 'children'> & { readonly children: Value }>;`;
};

const schemaTypesSnapshot = (source: string) => {
  const generated = extractSchemaTypesBody(source);
  const edits: CodemodEdit[] = [];

  // Committed schemas can predate the node rename. Preserve literal tags and property names.
  if (generated.includes('extends Text {')) {
    walkAst(parseSource(generated, 'schema.ts'), (node, { parent }) => {
      if (
        node.type === 'Identifier' &&
        (node.name === 'Element' || node.name === 'Text') &&
        (parent?.type === 'TSTypeReference' ||
          parent?.type === 'TSExpressionWithTypeArguments')
      ) {
        edits.push({
          end: getNodeEnd(node),
          replacement: `${node.name}Node`,
          start: getNodeStart(node),
        });
      }
    });
  }
  const body = applyCodemodEdits(generated, edits);
  const imports = [
    'DocumentJSON',
    'ElementNode',
    ...(JSON_VALUE_REF_PATTERN.test(body) ? ['Json'] : []),
    'TextNode',
  ].join(', ');

  return `/* Generated schema type snapshot. Do not edit. */\nimport type { ${imports} } from 'platejs';\n\n${body}\n`;
};

const migrationDirectoryName = (version: number, name: string) => {
  if (!MIGRATION_NAME_PATTERN.test(name)) {
    throw new Error(
      'Plate migration names must be lowercase kebab-case identifiers.'
    );
  }

  return `v${version}-${name}`;
};

export const createEditorMigration = async (
  entry: string,
  name: string,
  options: CreateMigrationOptions = {},
  session?: NativeTypeScriptSession
): Promise<EditorMigrationArtifacts> => {
  const cwd = resolve(options.cwd ?? process.cwd());
  const [prepared] = await prepareEditors([entry], cwd);
  const readCommitted =
    options.readCommittedFile ?? ((path: string) => readGitFile(path, cwd));
  const previousSchemaSource = readCommitted(prepared.schemaPath);
  const previousTypesSource = readCommitted(prepared.typesPath);
  let previousInput: unknown;

  try {
    previousInput = JSON.parse(previousSchemaSource);
  } catch {
    throw new Error(
      `Committed Plate schema artifact is not valid JSON: ${prepared.schemaPath}`
    );
  }
  const { diffEditorSchemaContracts, readEditorSchemaContract } =
    await loadPlateCompiler(prepared.entryPath);
  const previous = readEditorSchemaContract(previousInput);

  if (!previous) {
    throw new Error(
      `Committed Plate schema artifact is invalid: ${prepared.schemaPath}`
    );
  }
  const diff = diffEditorSchemaContracts(previous, prepared.schema);

  if (diff.changes.length === 0) {
    throw new Error(
      'Plate cannot scaffold a migration without schema changes.'
    );
  }
  const from = previous.identity;
  const to = prepared.schema.identity;

  if (
    from.kind !== 'named' ||
    to.kind !== 'named' ||
    from.id !== to.id ||
    typeof from.version !== 'number' ||
    to.version !== from.version + 1
  ) {
    throw new Error(
      diff.requiresMigration
        ? 'Migration-required schema changes need the same named schema id and the next consecutive version (from.version + 1).'
        : 'Plate migrations require the same named schema id and the next consecutive version (from.version + 1); same-version compatible changes do not need a migration.'
    );
  }

  const directory = join(
    dirname(prepared.entryPath),
    'migrations',
    migrationDirectoryName(to.version, name)
  );
  const fromTypesPath = join(directory, 'from.ts');
  const toTypesPath = join(directory, 'to.ts');
  const migrationPath = join(directory, 'migration.ts');
  const paths = [fromTypesPath, toTypesPath, migrationPath];
  const fromTypes = schemaTypesSnapshot(previousTypesSource);
  const [compiled] = await compilePreparedEditors([prepared], cwd, session);
  const toTypes = schemaTypesSnapshot(compiled.typesSource);
  const migration = `import type { DocumentMigration } from 'platejs/migrations';\n\nimport type { Document as FromDocument } from './from';\nimport type { Document as ToDocument } from './to';\n\n/** Add this target-version step to the application document migration chain. */\nexport const migrate: DocumentMigration<\n  FromDocument,\n  ToDocument,\n  ${from.version},\n  ${to.version}\n> = ({ document, legacy }) => {\n  // Return { document }, plus legacy (remaining top-level fields) and mapRanges when comments must follow changed text.\n  void document;\n  void legacy;\n  throw new Error('Implement schema migration: ${name}');\n};\n`;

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
