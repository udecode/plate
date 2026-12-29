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
  fingerprintEditorDocumentValue,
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
import { assertUniqueElementIds } from './schema-fit.internal';
import {
  compileMigrationSchema,
  defaultPlugins,
  schemaFingerprint,
  type MigrationSchema,
  type MigrationSchemaConfig,
} from './schema-plugins.internal';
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
  uncrossedRange,
  type StructuralDocumentChange,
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

/** Legacy saved ranges by thread id (for migrating pre-V2 ranges such as `extractLegacyCommentRanges` output). */
export type DocumentMigrationRanges = Readonly<Record<string, Range>>;

/** Migrated V2 comment anchors by thread id; `null` when an input range or anchor collapsed, was invalid, or no longer covers content. */
export type MigratedDocumentAnchors = Readonly<
  Record<string, CommentAnchor | null>
>;

/** The ranges still mapped before a step, in order, each in the root it names. */
export type DocumentMigrationRangesContext = Readonly<{
  ranges: readonly Range[];
}>;

/** Stored top-level fields outside `children`, `meta`, `roots` and `records`. */
export type DocumentMigrationLegacy = Readonly<Record<string, EditorJsonValue>>;

/** A migration document admits only `children`, `meta`, `roots` and `records`; any other key fails to compile with a message naming the `legacy` channel. */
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

type MigrationAuthority = Readonly<{
  schema: MigrationSchema;
  target: DocumentMigrationTarget;
}>;
type LegacyFields = Readonly<Record<string, EditorJsonValue>>;
type MalformedListener = (path: string, label: string) => void;

const authorities = new WeakMap<object, MigrationAuthority>();
const STEP_FIELDS = Object.freeze({
  document: 'required',
  legacy: 'optional',
  mapRanges: 'optional',
  mapSelection: 'optional',
} as const);

const assertVersion = (v: number, owner: string) => {
  if (!Number.isSafeInteger(v) || v < 0) {
    throw new TypeError(`${owner} must be a non-negative safe integer.`);
  }
};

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
    !options.schema.id.trim()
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
  const compiled = compileMigrationSchema(options.plugins ?? defaultPlugins(), {
    ...options.schema,
    ...(options.fingerprint ? { fingerprint: options.fingerprint } : {}),
    id: schemaId,
    version: targetVersion,
  });
  const steps = Object.freeze(
    Object.fromEntries(
      Object.entries(options.steps).map(([rawV, fn]) => {
        if (!rawV.trim()) {
          throw new TypeError(
            'Document migration step version must be a non-negative safe integer.'
          );
        }
        const v = Number(rawV);
        assertVersion(v, 'Document migration step version');
        if (v > targetVersion) {
          throw new Error(
            `Document migration step ${v} exceeds target version ${targetVersion}.`
          );
        }
        if (typeof fn !== 'function') {
          throw new TypeError(
            `Document migration step ${v} must be a function.`
          );
        }
        return [v, fn];
      })
    )
  ) as TSteps;

  const target: DocumentMigrationTarget = Object.freeze({
    ...(options.plugins ? { plugins: options.plugins } : {}),
    schema: Object.freeze({
      assertDocument: compiled.assertDocument,
      element: compiled.element,
      fitDocument: (doc: DocumentValue) =>
        compiled.fitDocument(doc, { elementIds: 'mint' }),
      identity: compiled.identity,
      isInline: compiled.isInline,
      property: compiled.property,
    }),
  });
  registerMigrationBindings(target, compiled);
  if (compiled.hasAuthored) registerAuthored(target, compiled);

  const fp = compiled.identity().fingerprint ?? '';
  const definition = Object.freeze(
    Object.defineProperties(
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
    )
  );
  authorities.set(definition, Object.freeze({ schema: compiled, target }));
  return definition;
}

const resolveInput = (
  input: unknown,
  sourceOpt: 'current' | number | undefined,
  migrationId: string,
  current: SchemaIdentity,
  onMalformed: MalformedListener
) => {
  if (current.kind !== 'named') {
    throw new Error('Document migrations require a named current schema.');
  }
  let fallback: number | undefined;
  if (sourceOpt !== undefined) {
    fallback = sourceOpt === 'current' ? current.version : sourceOpt;
    assertVersion(fallback, 'Raw document source version');
    if (fallback > current.version) {
      throw new Error(
        `Document schema version ${fallback} is newer than current version ${current.version}.`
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
    return {
      ...splitHistoricalDocument(persisted.document, 'Persisted document'),
      compatibleSourceSchema:
        source === current.version ? persisted.schema : undefined,
      hasSelection: Object.hasOwn(persisted, 'selection'),
      selection: persisted.selection as MigrationStepSelection | undefined,
      source,
    };
  }
  if (fallback === undefined) {
    throw new Error('Raw document input requires explicit source intent.');
  }
  return {
    ...splitHistoricalDocument(
      Array.isArray(owned) ? { children: owned } : owned,
      'Raw document'
    ),
    compatibleSourceSchema: undefined,
    hasSelection: false,
    selection: undefined,
    source: fallback,
  };
};

const resolveInitialComments = (
  doc: DocumentValue,
  schema: MigrationSchema,
  anchors?: CommentAnchors,
  inputRanges?: Readonly<Record<string, Range>>
) => {
  const preservedUnresolved = new Map<string, CommentAnchor>();
  if (anchors !== undefined) {
    const entries = Object.entries(anchors);
    const currentRevision = fingerprintEditorDocumentValue(doc);
    const streams = new Map<string, CommentRootStream | null>();
    const ranges = entries.map(([id, raw]) => {
      let valid: CommentAnchor;
      try {
        valid = copyWellFormed(prepareCommentAnchor(raw)) as CommentAnchor;
      } catch {
        return null;
      }
      const stream = streamForDocumentRoot(doc, schema, valid.root, streams);
      const res = stream
        ? resolveCommentAnchor(stream, valid, {
            allowTier3: true,
            currentRevision,
            root: valid.root,
          })
        : null;
      if (res) return res.range;
      preservedUnresolved.set(id, valid);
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
      ranges: entries.map(([, r]) => savedRangeOrNull(r, doc, schema)),
    };
  }
  return { commentIds: undefined, preservedUnresolved, ranges: undefined };
};

const runStep = (
  authority: MigrationAuthority,
  before: DocumentValue,
  prevLegacy: LegacyFields,
  migration: DocumentMigration,
  to: number,
  selection: MigrationStepSelection | undefined,
  ranges: ReadonlyArray<Range | null> | undefined,
  onMalformed: MalformedListener
) => {
  const label = `Document migration step ${to} document`;
  const result = readDocumentRecord(
    migration({
      document: before,
      from: to - 1,
      legacy: prevLegacy,
      target: authority.target,
      to,
    }),
    STEP_FIELDS,
    (issue: EditorRecordIssue): never => {
      const s = `Document migration step ${to} result`;
      if (issue.kind === 'field') {
        throw new TypeError(`${s} field "${issue.field}" is not supported.`);
      }
      if (issue.kind === 'missing') {
        throw new TypeError(`${s} field "${issue.field}" is required.`);
      }
      throw new TypeError(`${s} must be a plain data object.`);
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
  let nextSelection = selection;

  if (isConcreteSelection(nextSelection)) {
    const original = nextSelection;
    let hasMapped = false;
    let cached: Selection | null = null;
    const getMapped = () => {
      if (!hasMapped) {
        cached = mapDetachedStepSelection(
          authority.schema,
          original,
          changeOf(),
          before,
          nextDoc
        );
        hasMapped = true;
      }
      return cached;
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
    ranges: ranges
      ? mapStepRanges(
          to,
          ranges,
          mapRangesFn as
            | ((ctx: {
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
  const authority =
    options.migrations && typeof options.migrations === 'object'
      ? authorities.get(options.migrations)
      : undefined;
  if (!authority) {
    throw new TypeError(
      'Document migrations must come from defineDocumentMigrations in this runtime.'
    );
  }
  const { migrations } = options;
  const current = authority.schema.identity();
  if (current.kind !== 'named') {
    throw new Error('Document migrations require a named current schema.');
  }

  const diagnostics: ImportDiagnostic[] = [];
  const onMalformed: MalformedListener = (path, label) =>
    diagnostics.push(
      createDiagnostic(
        'malformed-text',
        path,
        'document',
        'lossy',
        `${label} has a lone UTF-16 surrogate, which U+FFFD replaces.`
      )
    );

  const resolved = resolveInput(
    input,
    options.source,
    migrations.id,
    current,
    onMalformed
  );
  const { compatibleSourceSchema, hasSelection, source } = resolved;
  let { document, legacy, selection } = resolved;
  const chain: Array<readonly [number, DocumentMigration]> = [];
  for (let to = source + 1; to <= current.version; to++) {
    const fn = migrations.steps[to];
    if (typeof fn !== 'function') {
      throw new Error(
        `Missing document migration step ${to} for ${migrations.id}@${source}->${current.version}.`
      );
    }
    chain.push(Object.freeze([to, fn] as const));
  }

  assertHistoricalSelection(authority.schema, selection, document);
  const initialComments = resolveInitialComments(
    document,
    authority.schema,
    options.anchors,
    options.ranges
  );
  let ranges: ReadonlyArray<Range | null> | undefined = initialComments.ranges;

  for (const [to, fn] of chain) {
    ({ document, legacy, ranges, selection } = runStep(
      authority,
      document,
      legacy,
      fn,
      to,
      selection,
      ranges,
      onMalformed
    ));
  }

  const [unlifted] = Object.keys(legacy);
  if (unlifted !== undefined) {
    throw new Error(
      chain.length === 0
        ? getEditorDocumentShapeIssueMessage({ field: unlifted, kind: 'field' })
        : `Migrated document field "${unlifted}" was not lifted by any migration step.`
    );
  }

  assertUniqueElementIds(document);
  const elementIds: 'fill' | 'mint' =
    chain.length > 0 || initialComments.commentIds !== undefined
      ? 'mint'
      : 'fill';
  const live = ranges?.filter((r): r is Range => r !== null) ?? [];
  const runComplete = () => {
    const fitted =
      isConcreteSelection(selection) || live.length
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
      mapLiveRanges(ranges, fitted.ranges, (r, v) =>
        readCoveringRange(
          uncrossedRange(r, v ?? null),
          fitted.document,
          'Migrated range',
          authority.schema
        )
      );
    const repairedRes = findAuthored(authority.target)?.repairWithChange(
      fitted.document,
      { elementIds }
    );
    const repaired = repairedRes?.document ?? fitted.document;
    if (mappedRanges && repairedRes && !repairedRes.change.empty) {
      mappedRanges = mapRangesThroughChange(
        authority.schema,
        mappedRanges,
        repairedRes.change,
        fitted.document,
        repaired
      );
    }
    const sel = resolveSelection(
      isConcreteSelection(selection) ? fitted.selection : selection,
      repaired
    );
    return {
      completed: repaired,
      fitted: fitted.document,
      repaired,
      repairs: fitted.repairs,
      resolved: sel,
      result: Object.freeze({
        document: repaired,
        ranges: mappedRanges,
        ...(hasSelection ? { selection: sel } : {}),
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

  const completed = out.result;
  const output = snapshotEditorJsonValue(
    {
      document: completed.document,
      schema: current,
      ...(hasSelection ? { selection: completed.selection } : {}),
    },
    'Migrated document output'
  ) as PersistedDocument;

  return Object.freeze(
    Object.defineProperties(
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
    )
  ) as unknown as DocumentMigrationResult<
    undefined extends TAnchors ? TRanges : TAnchors
  >;
}
