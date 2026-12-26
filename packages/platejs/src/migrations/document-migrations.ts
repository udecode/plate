import type { DocumentValue, EditorJsonValue, Range } from '../core';
import type {
  CommentAnchor,
  CommentAnchors,
} from '../interchange/comment-anchor.internal';
import {
  assertVersion,
  completeDocument,
  type MigrationAuthority,
  parseMigrationSteps,
  resolveInitialCommentRanges,
  resolveMigrationInput,
  runMigrationStep,
} from './document-migrations-runner.internal';
import { registerDocumentMigrationAuthoredCapability } from './documentMigrationAuthored.internal';
import {
  assertHistoricalSelection,
  encodeMigratedAnchors,
} from './documentMigrationSelection.internal';
import { registerMigrationBindings } from './documentMigrationTarget.internal';
import {
  getEditorDocumentShapeIssueMessage,
  type MigrationSelection,
  type PersistedDocument,
  readDocumentRange,
  snapshotEditorJsonValue,
} from './migration-envelope.internal';
import type {
  CompiledMigrationSchema,
  MigrationSchemaConfig,
} from './migration-schema-types.internal';
import {
  compileMigrationSchema,
  computeMigrationSchemaFingerprint,
  getDefaultShorthandPlugins,
} from './migration-schema.internal';

export type { CommentAnchor, CommentAnchors };
export { readDocumentRange };

/** Named schema identifier and version configuration for document migrations. */
export type DocumentSchemaConfig = MigrationSchemaConfig &
  Readonly<{ id: string; version: number }>;

type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends ReadonlyArray<infer TItem>
    ? ReadonlyArray<DeepReadonly<TItem>>
    : T extends object
      ? { readonly [TKey in keyof T]: DeepReadonly<T[TKey]> }
      : T;

/** Schema validation and normalization adapter consumed during document migrations. */
export type DocumentMigrationSchema = Pick<
  CompiledMigrationSchema,
  | 'assertDocument'
  | 'element'
  | 'fitDocument'
  | 'identity'
  | 'isInline'
  | 'property'
>;

/** Immutable current-schema facts available to historical migration steps. */
export type DocumentMigrationTarget = Readonly<{
  plugins?: readonly unknown[];
  schema: DocumentMigrationSchema;
}>;

/** Original and automatically mapped selection handed to a migration step's `mapSelection` hook. */
export type DocumentMigrationSelectionContext = Readonly<{
  mappedSelection: MigrationSelection | null;
  selection: Exclude<MigrationSelection, null>;
}>;

/**
 * Legacy saved ranges by thread id (for migrating pre-V2 ranges such as
 * `extractLegacyCommentRanges` output).
 */
export type DocumentMigrationRanges = Readonly<Record<string, Range>>;

/**
 * Migrated V2 comment anchors by thread id; `null` when an input range or
 * anchor collapsed, was invalid, or no longer covers content.
 */
export type MigratedDocumentAnchors = Readonly<
  Record<string, CommentAnchor | null>
>;

/** The ranges still mapped before a step, in order, each in the root it names. */
export type DocumentMigrationRangesContext = Readonly<{
  ranges: readonly Range[];
}>;

/** Stored top-level fields outside `children`, `meta`, `roots` and `records`. */
export type DocumentMigrationLegacy = Readonly<Record<string, EditorJsonValue>>;

/**
 * A migration document admits only `children`, `meta`, `roots` and `records`;
 * any other key fails to compile with a message naming the `legacy` channel.
 */
export type ClosedMigrationDocument<TDocument> = {
  readonly [TKey in keyof TDocument]: TKey extends keyof DocumentValue
    ? TDocument[TKey]
    : `Return top-level field "${TKey & string}" in legacy`;
};

/** Output returned by a migration step including the migrated document and mappers. */
export type DocumentMigrationStepResult<
  ToDocument extends DocumentValue = DocumentValue,
  TLegacy extends DocumentMigrationLegacy = DocumentMigrationLegacy,
> = Readonly<{
  document: ToDocument;
  legacy?: TLegacy;
  mapRanges?: (
    context: DocumentMigrationRangesContext
  ) => ReadonlyArray<Range | null>;
  mapSelection?: (
    context: DocumentMigrationSelectionContext
  ) => MigrationSelection | null;
}>;

/** Context passed into a single versioned document migration function. */
export type DocumentMigrationContext<
  FromDocument extends DocumentValue = DocumentValue,
  FromVersion extends number = number,
  ToVersion extends number = number,
  TLegacy extends DocumentMigrationLegacy = DocumentMigrationLegacy,
> = Readonly<{
  document: DeepReadonly<FromDocument>;
  from: FromVersion;
  legacy: TLegacy;
  target: DocumentMigrationTarget;
  to: ToVersion;
}>;

/** Function upgrading a document from one schema version to the next. */
export type DocumentMigration<
  FromDocument extends DocumentValue = DocumentValue,
  ToDocument extends DocumentValue = DocumentValue,
  FromVersion extends number = number,
  ToVersion extends number = number,
  TLegacy extends DocumentMigrationLegacy = DocumentMigrationLegacy,
> = {
  bivarianceHack(
    context: DocumentMigrationContext<
      FromDocument,
      FromVersion,
      ToVersion,
      TLegacy
    >
  ): DocumentMigrationStepResult<ToDocument, TLegacy>;
}['bivarianceHack'];

type DocumentMigrationSteps = Readonly<Record<number, DocumentMigration>>;

declare const documentMigrationsBrand: unique symbol;

/** Opaque, precompiled migration definition. */
export type DocumentMigrations<
  TSteps extends DocumentMigrationSteps = DocumentMigrationSteps,
  TId extends string = string,
  TVersion extends number = number,
> = Readonly<{
  [documentMigrationsBrand]?: true;
  readonly fingerprint?: string;
  readonly id: TId;
  readonly plugins?: readonly unknown[];
  readonly schema?: DocumentSchemaConfig;
  readonly steps: TSteps;
  readonly target?: DocumentMigrationTarget;
  readonly version: TVersion;
}>;

/** The migrated envelope, plus migrated V2 `anchors` when `anchors` or `ranges` was passed. */
export type DocumentMigrationResult<
  TComments extends CommentAnchors | DocumentMigrationRanges | undefined =
    undefined,
> = Readonly<{
  applied: readonly number[];
  readonly doc: DocumentValue;
  readonly migrated: boolean;
  output: PersistedDocument;
  source: number;
  readonly version: number;
}> &
  (undefined extends TComments
    ? unknown
    : Readonly<{ anchors: MigratedDocumentAnchors }>);

/** Options specifying the migration plan, source version, and ranges/anchors to remap. */
export interface MigrateDocumentOptions<
  TAnchors extends CommentAnchors | undefined = undefined,
  TRanges extends DocumentMigrationRanges | undefined = undefined,
> {
  readonly anchors?: TAnchors;
  readonly migrations: DocumentMigrations;
  readonly ranges?: TRanges;
  readonly source?: 'current' | number;
}

const migrationAuthorities = new WeakMap<object, MigrationAuthority>();

/** Computes a deterministic `fnv1a64:` schema fingerprint matching `createEditor`. */
export function fingerprintDocumentSchema(
  schema: {
    readonly id: string;
    readonly root?: unknown;
    readonly version: number;
  },
  plugins?: readonly unknown[]
): string {
  return computeMigrationSchemaFingerprint({ plugins, schemaConfig: schema });
}

/** Compile one named current target and its ordered historical migration chain. */
export function defineDocumentMigrations<
  const TSteps extends DocumentMigrationSteps = DocumentMigrationSteps,
  const TId extends string = string,
  const TVersion extends number = number,
>(
  options: Readonly<{
    fingerprint?: string;
    plugins?: readonly unknown[];
    schema: DocumentSchemaConfig & Readonly<{ id: TId; version: TVersion }>;
    steps: TSteps;
  }>
): DocumentMigrations<TSteps, TId, TVersion> {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError(
      'defineDocumentMigrations requires an options object with { schema, steps }.'
    );
  }
  if (
    !options.schema ||
    typeof options.schema !== 'object' ||
    typeof options.schema.id !== 'string' ||
    options.schema.id.trim().length === 0
  ) {
    throw new TypeError('Document migrations require a named schema id.');
  }
  assertVersion(options.schema.version, 'Document migration target version');
  if (
    !options.steps ||
    typeof options.steps !== 'object' ||
    Array.isArray(options.steps)
  ) {
    throw new TypeError('Document migrations require a steps map.');
  }

  const { id: schemaId, version: targetVersion } = options.schema;
  const compiledSchema = compileMigrationSchema(
    options.plugins ?? getDefaultShorthandPlugins(),
    {
      ...options.schema,
      ...(options.fingerprint ? { fingerprint: options.fingerprint } : {}),
      id: schemaId,
      version: targetVersion,
    }
  );
  const current = compiledSchema.identity();
  const steps = parseMigrationSteps(options.steps, targetVersion);
  const target: DocumentMigrationTarget = Object.freeze({
    ...(options.plugins ? { plugins: options.plugins } : {}),
    schema: Object.freeze({
      assertDocument: compiledSchema.assertDocument,
      element: compiledSchema.element,
      fitDocument: (doc: DocumentValue) =>
        compiledSchema.fitDocument(doc, { elementIds: 'mint' }),
      identity: compiledSchema.identity,
      isInline: compiledSchema.isInline,
      property: compiledSchema.property,
    }),
  });

  registerMigrationBindings(
    target,
    compiledSchema.modelBindings,
    compiledSchema
  );
  if (compiledSchema.hasAuthored) {
    registerDocumentMigrationAuthoredCapability(target, compiledSchema);
  }

  const fp = current.fingerprint ?? '';
  const definition = Object.defineProperties(
    { id: schemaId, steps, version: targetVersion },
    {
      fingerprint: { enumerable: false, value: fp },
      ...(options.plugins
        ? { plugins: { enumerable: false, value: options.plugins } }
        : {}),
      schema: {
        enumerable: false,
        value: { ...options.schema, fingerprint: fp, kind: 'named' as const },
      },
      target: { enumerable: false, value: target },
    }
  );

  Object.freeze(definition);
  migrationAuthorities.set(
    definition,
    Object.freeze({ schema: compiledSchema, target })
  );

  return definition;
}

const readDefinition = (migrations: DocumentMigrations): MigrationAuthority => {
  const authority =
    migrations && typeof migrations === 'object'
      ? migrationAuthorities.get(migrations)
      : undefined;

  if (!authority) {
    throw new TypeError(
      'Document migrations must come from defineDocumentMigrations in this runtime.'
    );
  }

  return authority;
};

/**
 * Convert one external document into the definition's exact current envelope,
 * mapping V2 `anchors` or legacy `ranges`, keyed by thread id, through every
 * step, the final minting fit, and authored admission repair, emitting V2
 * `anchors` stamped with the migrated document revision.
 */
export function migrateDocument<
  TAnchors extends CommentAnchors | undefined = undefined,
  TRanges extends DocumentMigrationRanges | undefined = undefined,
>(
  input: unknown,
  options: MigrateDocumentOptions<TAnchors, TRanges>
): DocumentMigrationResult<undefined extends TAnchors ? TRanges : TAnchors> {
  if (!options || typeof options !== 'object' || !options.migrations) {
    throw new TypeError('migrateDocument requires { migrations }.');
  }
  if (options.anchors !== undefined && options.ranges !== undefined) {
    throw new Error('migrateDocument cannot accept both anchors and ranges.');
  }
  const authority = readDefinition(options.migrations);
  const { migrations } = options;
  const current = authority.schema.identity();

  if (current.kind !== 'named') {
    throw new Error('Document migrations require a named current schema.');
  }

  const resolvedInput = resolveMigrationInput(
    input,
    options.source,
    migrations.id,
    current
  );
  const { compatibleSourceSchema, hasSelection, source } = resolvedInput;
  let { document, legacy, selection } = resolvedInput;
  const chain: Array<readonly [number, DocumentMigration]> = [];

  for (let to = source + 1; to <= current.version; to += 1) {
    const migration = migrations.steps[to];

    if (typeof migration !== 'function') {
      throw new Error(
        `Missing document migration step ${to} for ${migrations.id}@${source}->${current.version}.`
      );
    }
    chain.push(Object.freeze([to, migration] as const));
  }

  assertHistoricalSelection(authority.schema, selection, document);

  const initialComments = resolveInitialCommentRanges(
    document,
    authority.schema,
    options.anchors,
    options.ranges
  );
  let { ranges } = initialComments;

  for (const [to, migration] of chain) {
    ({ document, legacy, ranges, selection } = runMigrationStep({
      authority,
      document,
      legacy,
      migration,
      ranges,
      selection,
      to,
    }));
  }

  const [unlifted] = Object.keys(legacy);

  if (unlifted !== undefined) {
    throw new Error(
      chain.length === 0
        ? getEditorDocumentShapeIssueMessage({ field: unlifted, kind: 'field' })
        : `Migrated document field "${unlifted}" was not lifted by any migration step.`
    );
  }

  const completed = completeDocument(
    authority,
    document,
    selection,
    hasSelection,
    ranges,
    chain.length > 0 || initialComments.commentIds !== undefined
      ? 'mint'
      : 'fill',
    compatibleSourceSchema
  );
  const output = snapshotEditorJsonValue(
    {
      document: completed.document,
      schema: current,
      ...(hasSelection ? { selection: completed.selection } : {}),
    },
    'Migrated document output'
  ) as PersistedDocument;

  const result = Object.defineProperties(
    {
      applied: Object.freeze(chain.map(([to]) => to)),
      output,
      source,
      ...(initialComments.commentIds
        ? {
            anchors: encodeMigratedAnchors(
              completed.document,
              authority.schema,
              initialComments.commentIds,
              completed.ranges,
              initialComments.preservedUnresolved
            ),
          }
        : {}),
    },
    {
      doc: { enumerable: false, value: completed.document },
      migrated: { enumerable: false, value: chain.length > 0 },
      version: { enumerable: false, value: current.version },
    }
  );

  return Object.freeze(result) as unknown as DocumentMigrationResult<
    undefined extends TAnchors ? TRanges : TAnchors
  >;
}
