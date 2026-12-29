import {
  selectionRoot,
  type DocumentValue,
  type EditorJsonValue,
  type Range,
  type SchemaIdentity,
  type Selection,
} from '../core';
import {
  prepareCommentAnchor,
  resolveCommentAnchor,
  type CommentAnchor,
  type CommentAnchors,
  type CommentRootStream,
} from '../interchange/comment-anchor.internal';
import { findAuthored, registerAuthored } from './authored.internal';
import {
  getEditorDocumentShapeIssueMessage,
  isEnvelopeInput,
  isPlainRecord,
  readDocumentRange,
  readDocumentRecord,
  readEnvelopeSource,
  readPersistedEnvelope,
  readStoredEditorDocument,
  rejectDocument,
  snapshotEditorJsonValue,
  splitHistoricalDocument,
  type EditorRecordIssue,
  type MigrationSelection,
  type MigrationStepSelection,
  type PersistedDocument,
} from './envelope.internal';
import { copyWellFormed, createDiagnostic } from './import-core.internal';
import type { ImportDiagnostic } from './import-types.internal';
import {
  compileMigrationSchema,
  fingerprintEditorDocumentValue,
  schemaFingerprint,
  defaultPlugins,
} from './migration-schema.internal';
import type {
  MigrationSchema,
  MigrationSchemaConfig,
} from './schema-builtins.internal';
import { assertUniqueElementIds } from './schema-fit.internal';
import {
  assertDetachedSelectionSupported,
  assertHistoricalSelection,
  computeDocumentChange,
  encodeMigratedAnchors,
  isConcreteSelection,
  mapDetachedStepSelection,
  mapLiveRanges,
  mapRangesThroughChange,
  mapStepRanges,
  readCoveringRange,
  resolveSelection,
  savedRangeOrNull,
  streamForDocumentRoot,
  type StructuralDocumentChange,
  uncrossedRange,
} from './selection.internal';
import { registerMigrationBindings } from './v54-context.internal';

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
  MigrationSchema,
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
  /** Where U+FFFD replaced malformed text of the input or of a step. */
  diagnostics: readonly ImportDiagnostic[];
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
  return schemaFingerprint({ plugins, schemaConfig: schema });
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
    options.plugins ?? defaultPlugins(),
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

  registerMigrationBindings(target, compiledSchema);
  if (compiledSchema.hasAuthored) {
    registerAuthored(target, compiledSchema);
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

  const diagnostics: ImportDiagnostic[] = [];
  const onMalformed: MalformedTextListener = (path, label) =>
    diagnostics.push(
      createDiagnostic(
        'malformed-text',
        path,
        'document',
        'lossy',
        `${label} has a lone UTF-16 surrogate, which U+FFFD replaces.`
      )
    );
  const resolvedInput = resolveMigrationInput(
    input,
    options.source,
    migrations.id,
    current,
    onMalformed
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
      onMalformed,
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
      diagnostics: Object.freeze(diagnostics),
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

type RunnerMigrationTarget = Readonly<{
  plugins?: readonly unknown[];
  schema: Pick<
    MigrationSchema,
    | 'assertDocument'
    | 'element'
    | 'fitDocument'
    | 'identity'
    | 'isInline'
    | 'property'
  >;
}>;

type MigrationAuthority = Readonly<{
  schema: MigrationSchema;
  target: RunnerMigrationTarget;
}>;

type LegacyFields = Readonly<Record<string, EditorJsonValue>>;

type MalformedTextListener = (path: string, label: string) => void;

const STEP_RESULT_FIELDS = Object.freeze({
  document: 'required',
  legacy: 'optional',
  mapRanges: 'optional',
  mapSelection: 'optional',
} as const);

const assertVersion = (version: number, owner: string) => {
  if (!Number.isSafeInteger(version) || version < 0) {
    throw new TypeError(`${owner} must be a non-negative safe integer.`);
  }
};

const parseMigrationSteps = <TSteps extends Readonly<Record<number, unknown>>>(
  rawSteps: TSteps,
  targetVersion: number
): TSteps =>
  Object.freeze(
    Object.fromEntries(
      Object.entries(rawSteps).map(([rawVersion, migration]) => {
        if (rawVersion.trim().length === 0) {
          throw new TypeError(
            'Document migration step version must be a non-negative safe integer.'
          );
        }
        const version = Number(rawVersion);

        assertVersion(version, 'Document migration step version');
        if (version > targetVersion) {
          throw new Error(
            `Document migration step ${version} exceeds target version ${targetVersion}.`
          );
        }
        if (typeof migration !== 'function') {
          throw new TypeError(
            `Document migration step ${version} must be a function.`
          );
        }

        return [version, migration];
      })
    )
  ) as TSteps;

const resolveMigrationInput = (
  input: unknown,
  sourceOption: 'current' | number | undefined,
  migrationId: string,
  current: SchemaIdentity,
  onMalformed: MalformedTextListener
) => {
  if (current.kind !== 'named') {
    throw new Error('Document migrations require a named current schema.');
  }

  let fallbackSource: number | undefined;

  if (sourceOption !== undefined) {
    fallbackSource =
      sourceOption === 'current' ? current.version : sourceOption;
    assertVersion(fallbackSource, 'Raw document source version');
    if (fallbackSource > current.version) {
      throw new Error(
        `Document schema version ${fallbackSource} is newer than current version ${current.version}.`
      );
    }
  }

  const owned = snapshotEditorJsonValue(
    input,
    'Document migration input',
    onMalformed
  );

  if (isEnvelopeInput(owned)) {
    const persisted = readPersistedEnvelope(owned);
    const source = readEnvelopeSource(persisted.schema, migrationId, current);
    const split = splitHistoricalDocument(
      persisted.document,
      'Persisted document'
    );

    return {
      ...split,
      compatibleSourceSchema:
        source === current.version ? persisted.schema : undefined,
      hasSelection: Object.hasOwn(persisted, 'selection'),
      selection: persisted.selection as MigrationStepSelection | undefined,
      source,
    };
  }

  if (fallbackSource === undefined) {
    throw new Error('Raw document input requires explicit source intent.');
  }
  const split = splitHistoricalDocument(
    Array.isArray(owned) ? { children: owned } : owned,
    'Raw document'
  );

  return {
    ...split,
    compatibleSourceSchema: undefined,
    hasSelection: false,
    selection: undefined,
    source: fallbackSource,
  };
};

const resolveInitialCommentRanges = (
  document: DocumentValue,
  schema: MigrationSchema,
  anchors: CommentAnchors | undefined,
  inputRanges: Readonly<Record<string, Range>> | undefined
): Readonly<{
  commentIds: string[] | undefined;
  preservedUnresolved: Map<string, CommentAnchor>;
  ranges: ReadonlyArray<Range | null> | undefined;
}> => {
  const preservedUnresolved = new Map<string, CommentAnchor>();

  if (anchors !== undefined) {
    const entries = Object.entries(anchors);
    const currentRevision = fingerprintEditorDocumentValue(document);
    const streams = new Map<string, CommentRootStream | null>();
    const ranges = entries.map(([id, raw]) => {
      let validAnchor: CommentAnchor;

      try {
        validAnchor = copyWellFormed(
          prepareCommentAnchor(raw)
        ) as CommentAnchor;
      } catch {
        return null;
      }
      const stream = streamForDocumentRoot(
        document,
        schema,
        validAnchor.root,
        streams
      );
      const resolved = stream
        ? resolveCommentAnchor(stream, validAnchor, {
            allowTier3: true,
            currentRevision,
            root: validAnchor.root,
          })
        : null;

      if (resolved) return resolved.range;
      preservedUnresolved.set(id, validAnchor);

      return null;
    });

    return {
      commentIds: entries.map(([id]) => id),
      preservedUnresolved,
      ranges,
    };
  }
  if (inputRanges !== undefined) {
    const entries = Object.entries(inputRanges);

    return {
      commentIds: entries.map(([id]) => id),
      preservedUnresolved,
      ranges: entries.map(([, range]) =>
        savedRangeOrNull(range, document, schema)
      ),
    };
  }

  return { commentIds: undefined, preservedUnresolved, ranges: undefined };
};

const runMigrationStep = (params: {
  readonly authority: MigrationAuthority;
  readonly document: DocumentValue;
  readonly legacy: LegacyFields;
  readonly migration: (context: {
    readonly document: DocumentValue;
    readonly from: number;
    readonly legacy: LegacyFields;
    readonly target: RunnerMigrationTarget;
    readonly to: number;
  }) => unknown;
  readonly onMalformed: MalformedTextListener;
  readonly ranges: ReadonlyArray<Range | null> | undefined;
  readonly selection: MigrationStepSelection | undefined;
  readonly to: number;
}) => {
  const { authority, legacy: prevLegacy, migration, onMalformed, to } = params;
  const before = params.document;
  const label = `Document migration step ${to} document`;
  const result = readDocumentRecord(
    migration({
      document: before,
      from: to - 1,
      legacy: prevLegacy,
      target: authority.target,
      to,
    }),
    STEP_RESULT_FIELDS,
    (issue: EditorRecordIssue): never => {
      const stepLabel = `Document migration step ${to} result`;

      if (issue.kind === 'field') {
        throw new TypeError(
          `${stepLabel} field "${issue.field}" is not supported.`
        );
      }
      if (issue.kind === 'missing') {
        throw new TypeError(`${stepLabel} field "${issue.field}" is required.`);
      }
      throw new TypeError(`${stepLabel} must be a plain data object.`);
    }
  );

  const { mapRanges: mapRangesFn, mapSelection: mapper } = result;

  if (mapper !== undefined && typeof mapper !== 'function') {
    throw new Error(
      `Document migration step ${to} mapSelection must be a function.`
    );
  }
  if (mapRangesFn !== undefined && typeof mapRangesFn !== 'function') {
    throw new Error(
      `Document migration step ${to} mapRanges must be a function.`
    );
  }

  const nextDoc = readStoredEditorDocument(
    snapshotEditorJsonValue(result.document, label, onMalformed),
    rejectDocument(label)
  );
  let nextLegacy = prevLegacy;

  if (result.legacy !== undefined) {
    const snapped = snapshotEditorJsonValue(
      result.legacy,
      `Document migration step ${to} legacy`,
      onMalformed
    );

    if (!isPlainRecord(snapped)) {
      throw new Error(
        `Document migration step ${to} legacy must be an object.`
      );
    }
    nextLegacy = snapped as LegacyFields;
  }

  let change: StructuralDocumentChange | undefined;
  const changeOf = () => (change ??= computeDocumentChange(before, nextDoc));
  let nextSelection = params.selection;

  if (isConcreteSelection(nextSelection)) {
    const original = nextSelection;
    let hasMapped = false;
    let cachedMapped: Selection | null = null;
    const getMapped = () => {
      if (!hasMapped) {
        cachedMapped = mapDetachedStepSelection(
          authority.schema,
          original,
          changeOf(),
          before,
          nextDoc
        );
        hasMapped = true;
      }

      return cachedMapped;
    };

    nextSelection = mapper
      ? (
          mapper as (ctx: {
            readonly mappedSelection: Selection | null;
            readonly selection: Exclude<Selection, null>;
          }) => MigrationStepSelection | undefined
        )(
          Object.freeze({
            get mappedSelection() {
              return getMapped();
            },
            selection: original,
          })
        )
      : getMapped();
    if (nextSelection === undefined) {
      throw new Error(
        `Document migration step ${to} selection mapper must return a selection or null.`
      );
    }
    nextSelection = snapshotEditorJsonValue(
      nextSelection,
      `Document migration step ${to} selection`
    );
    assertHistoricalSelection(authority.schema, nextSelection, nextDoc);
  }

  return {
    document: nextDoc,
    legacy: nextLegacy,
    ranges: params.ranges
      ? mapStepRanges(
          to,
          params.ranges,
          mapRangesFn as
            | ((context: {
                readonly ranges: readonly Range[];
              }) => ReadonlyArray<Range | null>)
            | undefined,
          changeOf,
          nextDoc,
          authority.schema
        )
      : undefined,
    selection: nextSelection,
  };
};

const completeDocument = (
  authority: MigrationAuthority,
  document: DocumentValue,
  selection: MigrationStepSelection | undefined,
  hasSelection: boolean,
  ranges: ReadonlyArray<Range | null> | undefined,
  elementIds: 'fill' | 'mint',
  compatibleSourceSchema?: SchemaIdentity
) => {
  assertUniqueElementIds(document);
  const live = ranges?.flatMap((range) => (range ? [range] : [])) ?? [];
  const runComplete = () => {
    const fitted =
      isConcreteSelection(selection) || live.length > 0
        ? authority.schema.fitDocumentAndMapPositions(document, {
            elementIds,
            ranges: live,
            ...(compatibleSourceSchema ? { report: true } : {}),
            ...(isConcreteSelection(selection)
              ? {
                  selection: {
                    root: selectionRoot(selection) ?? 'main',
                    selection,
                  },
                }
              : {}),
          })
        : compatibleSourceSchema
          ? {
              ...authority.schema.fitDocumentWithReport(document, {
                elementIds,
              }),
              ranges: [],
            }
          : {
              document: authority.schema.fitDocument(document, { elementIds }),
              ranges: [],
            };
    let mappedRanges: ReadonlyArray<Range | null> | undefined =
      ranges &&
      mapLiveRanges(ranges, fitted.ranges, (range, value) =>
        readCoveringRange(
          uncrossedRange(range, value ?? null),
          fitted.document,
          'Migrated range',
          authority.schema
        )
      );
    const repairedResult = findAuthored(authority.target)?.repairWithChange(
      fitted.document,
      { elementIds }
    );
    const repaired = repairedResult?.document ?? fitted.document;

    if (mappedRanges && repairedResult && !repairedResult.change.empty) {
      mappedRanges = mapRangesThroughChange(
        authority.schema,
        mappedRanges,
        repairedResult.change,
        fitted.document,
        repaired
      );
    }
    const resolved = resolveSelection(
      isConcreteSelection(selection) ? fitted.selection : selection,
      repaired
    );

    return {
      completed: repaired,
      fitted: fitted.document,
      repaired,
      repairs: fitted.repairs,
      resolved,
      result: Object.freeze({
        document: repaired,
        ranges: mappedRanges,
        ...(hasSelection ? { selection: resolved } : {}),
      }),
    };
  };

  const out = compatibleSourceSchema
    ? authority.schema.verifyCompatiblePersistedLoad(
        compatibleSourceSchema,
        () => {
          const inner = runComplete();

          return { ...inner, inputRecords: document.records, result: inner };
        }
      )
    : runComplete();

  if (!compatibleSourceSchema && out.repaired !== out.fitted) {
    authority.schema.assertDocument(out.completed);
  }
  if (out.resolved !== undefined) {
    assertDetachedSelectionSupported(
      authority.schema,
      out.resolved,
      out.completed
    );
  }

  return out.result;
};
