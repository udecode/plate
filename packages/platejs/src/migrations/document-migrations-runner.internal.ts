import {
  type DocumentValue,
  type EditorJsonValue,
  type Range,
  type SchemaIdentity,
  type Selection,
  selectionRoot,
} from '../core';
import {
  type CommentAnchor,
  type CommentAnchors,
  type CommentRootStream,
  prepareCommentAnchor,
  resolveCommentAnchor,
} from '../interchange/comment-anchor.internal';
import { findDocumentMigrationAuthoredCapability } from './documentMigrationAuthored.internal';
import {
  assertHistoricalSelection,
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
} from './documentMigrationSelection.internal';
import {
  type EditorRecordIssue,
  isEnvelopeInput,
  isPlainRecord,
  type MigrationStepSelection,
  readDocumentRecord,
  readEnvelopeSource,
  readPersistedEnvelope,
  readStoredEditorDocument,
  rejectDocument,
  snapshotEditorJsonValue,
  splitHistoricalDocument,
} from './migration-envelope.internal';
import type { CompiledMigrationSchema } from './migration-schema-types.internal';
import { assertUniqueElementIds } from './migration-schema-validate.internal';
import { fingerprintEditorDocumentValue } from './migration-schema.internal';
import {
  assertDetachedSelectionSupported,
  computeDocumentChange,
  type StructuralDocumentChange,
} from './migration-selection-map.internal';

export type RunnerMigrationTarget = Readonly<{
  plugins?: readonly unknown[];
  schema: Pick<
    CompiledMigrationSchema,
    | 'assertDocument'
    | 'element'
    | 'fitDocument'
    | 'identity'
    | 'isInline'
    | 'property'
  >;
}>;

export type MigrationAuthority = Readonly<{
  schema: CompiledMigrationSchema;
  target: RunnerMigrationTarget;
}>;

type LegacyFields = Readonly<Record<string, EditorJsonValue>>;

const STEP_RESULT_FIELDS = Object.freeze({
  document: 'required',
  legacy: 'optional',
  mapRanges: 'optional',
  mapSelection: 'optional',
} as const);

export const assertVersion = (version: number, owner: string) => {
  if (!Number.isSafeInteger(version) || version < 0) {
    throw new TypeError(`${owner} must be a non-negative safe integer.`);
  }
};

export const parseMigrationSteps = <
  TSteps extends Readonly<Record<number, unknown>>,
>(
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

export const resolveMigrationInput = (
  input: unknown,
  sourceOption: 'current' | number | undefined,
  migrationId: string,
  current: SchemaIdentity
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

  const owned = snapshotEditorJsonValue(input, 'Document migration input');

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

export const resolveInitialCommentRanges = (
  document: DocumentValue,
  schema: CompiledMigrationSchema,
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
        validAnchor = prepareCommentAnchor(raw);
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

export const runMigrationStep = (params: {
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
  readonly ranges: ReadonlyArray<Range | null> | undefined;
  readonly selection: MigrationStepSelection | undefined;
  readonly to: number;
}) => {
  const { authority, legacy: prevLegacy, migration, to } = params;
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
    snapshotEditorJsonValue(result.document, label),
    rejectDocument(label)
  );
  let nextLegacy = prevLegacy;

  if (result.legacy !== undefined) {
    const snapped = snapshotEditorJsonValue(
      result.legacy,
      `Document migration step ${to} legacy`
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

export const completeDocument = (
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
    const repairedResult = findDocumentMigrationAuthoredCapability(
      authority.target
    )?.repairWithChange(fitted.document, { elementIds });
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
