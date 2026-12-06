import {
  assertDetachedSelectionSupported,
  assertEditorDocumentContainers,
  completePersistedDocumentFields,
  createDetachedEditorSchema,
  type Descendant,
  DocumentChange,
  EDITOR_DOCUMENT_FIELDS,
  type EditorDocumentShapeIssue,
  type EditorDocumentValue,
  type EditorJsonValue,
  type EditorSchemaIdentity,
  type EditorStateField,
  type EditorStateSchemaApi,
  ElementApi,
  fingerprintEditorDocumentValue,
  getEditorDocumentShapeIssueMessage,
  isEnvelopeInput,
  isSchemaLens,
  MAIN_ROOT_KEY,
  type NativeAuthoredDocumentCapability,
  type Path,
  type PersistedDocument,
  type PersistedSelection,
  type Point,
  type Range,
  readDocumentRecord,
  readPersistedEnvelope,
  readStoredEditorDocument,
  rejectEditorRecord,
  type RuntimePluginReference,
  type SchemaLens,
  type Selection,
  SelectionApi,
  snapshotEditorJsonValue,
  translateDocumentWithSchemaLens,
  withMintingFitDocument,
} from '../facade';
import {
  buildCommentRootStream,
  type CommentAnchor,
  type CommentAnchors,
  type CommentRootStream,
  encodeCommentAnchorFromStream,
  prepareCommentAnchor,
  resolveCommentAnchor,
} from '../internal/comments/comment-anchor.internal';
import type { EditorApplicationSchema } from '../lib/editor/editorApplicationSchema';
import { compilePlateEditorTarget } from '../lib/editor/withPlite';
import {
  findDocumentMigrationAuthoredCapability,
  registerDocumentMigrationAuthoredCapability,
} from './documentMigrationAuthored.internal';
import {
  assertHistoricalSelection,
  isConcreteSelection,
  landSelectionMarks,
  mapDetachedStepSelection,
  mapLiveRanges,
  mapRangesThroughChange,
  mapStepRanges,
  readCoveringRange,
  resolveSelection,
  savedRangeOrNull,
  textAt,
  uncrossedRange,
} from './documentMigrationSelection.internal';
import { registerMigrationBindings } from './documentMigrationTarget.internal';

type NamedEditorApplicationSchema = EditorApplicationSchema &
  Readonly<{ id: string; version: number }>;

type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends ReadonlyArray<infer TItem>
    ? ReadonlyArray<DeepReadonly<TItem>>
    : T extends object
      ? { readonly [TKey in keyof T]: DeepReadonly<T[TKey]> }
      : T;

export type DocumentMigrationSchema = Pick<
  EditorStateSchemaApi,
  | 'assertDocument'
  | 'element'
  | 'fitDocument'
  | 'identity'
  | 'isInline'
  | 'property'
>;

/** Immutable current-schema facts available to historical migration steps. */
export type DocumentMigrationTarget = Readonly<{
  schema: DocumentMigrationSchema;
}>;

export type DocumentMigrationSelectionContext = Readonly<{
  mappedSelection: Selection;
  selection: Exclude<Selection, null>;
}>;

/**
 * Legacy saved ranges by thread id (for migrating pre-V2 ranges such as
 * `extractLegacyCommentRanges` output). A range's points name the root it
 * covers, and a point that names none is in the primary root.
 */
export type DocumentMigrationRanges = Readonly<Record<string, Range>>;

/**
 * Migrated V2 comment anchors by thread id; `null` when an input range or
 * anchor collapsed, was invalid, or no longer covers content. Structurally
 * valid unresolved V2 anchors are preserved unchanged.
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
  readonly [TKey in keyof TDocument]: TKey extends keyof EditorDocumentValue
    ? TDocument[TKey]
    : `Return top-level field "${TKey & string}" in legacy`;
};

export type DocumentMigrationStepResult<
  ToDocument extends EditorDocumentValue & ClosedMigrationDocument<ToDocument> =
    EditorDocumentValue,
> = Readonly<{
  document: ToDocument;
  /** Legacy fields left to lift. Omitted, the step's input passes on. */
  legacy?: DocumentMigrationLegacy;
  /**
   * Map every range in one call, returning one range or `null` per range in
   * order. A returned range keeps its input's root, or it maps to `null`.
   * Omitted, every range maps to `null` when the step changes the document.
   */
  mapRanges?: (
    context: DocumentMigrationRangesContext
  ) => ReadonlyArray<Range | null>;
  mapSelection?: (context: DocumentMigrationSelectionContext) => Selection;
}>;

export type DocumentMigrationContext<
  FromDocument extends EditorDocumentValue &
    ClosedMigrationDocument<FromDocument> = EditorDocumentValue,
  FromVersion extends number = number,
  ToVersion extends number = number,
> = Readonly<{
  document: DeepReadonly<FromDocument>;
  from: FromVersion;
  /** Legacy top-level fields no earlier step lifted. */
  legacy: DocumentMigrationLegacy;
  target: DocumentMigrationTarget;
  to: ToVersion;
}>;

export type DocumentMigration<
  FromDocument extends EditorDocumentValue &
    ClosedMigrationDocument<FromDocument> = EditorDocumentValue,
  ToDocument extends EditorDocumentValue & ClosedMigrationDocument<ToDocument> =
    EditorDocumentValue,
  FromVersion extends number = number,
  ToVersion extends number = number,
> = {
  bivarianceHack(
    context: DocumentMigrationContext<FromDocument, FromVersion, ToVersion>
  ): DocumentMigrationStepResult<ToDocument>;
}['bivarianceHack'];

/** One versioned migration step: either an imperative `DocumentMigration` function or a declarative `SchemaLens`. */
export type DocumentMigrationStep = DocumentMigration | SchemaLens;

type DocumentMigrationSteps = Readonly<Record<number, DocumentMigrationStep>>;

declare const documentMigrationsBrand: unique symbol;

/** Expected historical schema fingerprints keyed by source version. */
export type DocumentMigrationSourceFingerprints = Readonly<
  Record<number, string | readonly string[]>
>;

/** Opaque, precompiled migration definition. */
export type DocumentMigrations<
  TSteps extends DocumentMigrationSteps = DocumentMigrationSteps,
  TId extends string = string,
  TVersion extends number = number,
> = Readonly<{
  [documentMigrationsBrand]: true;
  fingerprint: string;
  id: TId;
  sourceFingerprints: DocumentMigrationSourceFingerprints;
  steps: TSteps;
  version: TVersion;
}>;

/** The migrated envelope, plus migrated V2 `anchors` when `anchors` or `ranges` was passed. */
export type DocumentMigrationResult<
  TComments extends CommentAnchors | DocumentMigrationRanges | undefined =
    undefined,
> = Readonly<{
  applied: readonly number[];
  output: PersistedDocument;
  source: number;
}> &
  (undefined extends TComments
    ? unknown
    : Readonly<{ anchors: MigratedDocumentAnchors }>);

type MigrationInput<TMigration> = TMigration extends SchemaLens
  ? EditorDocumentValue
  : TMigration extends DocumentMigration<infer TInput>
    ? TInput
    : never;

type MigrationOutput<TMigration> = TMigration extends SchemaLens
  ? EditorDocumentValue
  : TMigration extends DocumentMigration<EditorDocumentValue, infer TOutput>
    ? TOutput
    : never;

type MigrationFrom<TMigration> =
  TMigration extends DocumentMigration<
    EditorDocumentValue,
    EditorDocumentValue,
    infer TFrom
  >
    ? TFrom
    : number;

type MigrationTo<TMigration> =
  TMigration extends DocumentMigration<
    EditorDocumentValue,
    EditorDocumentValue,
    number,
    infer TTo
  >
    ? TTo
    : number;

type Digit = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';
type PreviousDigit = {
  '0': '9';
  '1': '0';
  '2': '1';
  '3': '2';
  '4': '3';
  '5': '4';
  '6': '5';
  '7': '6';
  '8': '7';
  '9': '8';
};
type StringCharacters<
  Input extends string,
  Output extends readonly string[] = readonly [],
> = Input extends `${infer Head}${infer Tail}`
  ? StringCharacters<Tail, readonly [...Output, Head]>
  : Output;
type DecrementDigits<Input extends readonly string[]> = Input extends readonly [
  ...infer Prefix extends readonly string[],
  infer Last extends Digit,
]
  ? Last extends '0'
    ? readonly [...DecrementDigits<Prefix>, '9']
    : readonly [...Prefix, PreviousDigit[Last]]
  : readonly [];
type JoinCharacters<Input extends readonly string[]> = Input extends readonly [
  infer Head extends string,
  ...infer Tail extends readonly string[],
]
  ? `${Head}${JoinCharacters<Tail>}`
  : '';
type TrimLeadingZeros<Input extends string> = Input extends `0${infer Rest}`
  ? Rest extends ''
    ? '0'
    : TrimLeadingZeros<Rest>
  : Input;
type PreviousVersion<Version extends number> = Version extends 0
  ? never
  : TrimLeadingZeros<
        JoinCharacters<DecrementDigits<StringCharacters<`${Version}`>>>
      > extends `${infer Previous extends number}`
    ? Previous
    : never;

type CanFeed<TOutput, TInput> = [TOutput] extends [TInput] ? true : false;

type IncompatibleMigrationVersion<TSteps extends DocumentMigrationSteps> = {
  [Version in keyof TSteps]: Version extends number
    ? number extends MigrationTo<TSteps[Version]>
      ? never
      : MigrationTo<TSteps[Version]> extends Version
        ? Version extends MigrationTo<TSteps[Version]>
          ? number extends MigrationFrom<TSteps[Version]>
            ? never
            : MigrationFrom<TSteps[Version]> extends PreviousVersion<Version>
              ? MigrationFrom<TSteps[Version]> extends keyof TSteps
                ? CanFeed<
                    MigrationOutput<TSteps[MigrationFrom<TSteps[Version]>]>,
                    MigrationInput<TSteps[Version]>
                  > extends true
                  ? never
                  : Version
                : never
              : Version
          : Version
        : Version
    : never;
}[keyof TSteps];

// keyof a union keeps only shared keys; distributing sees each returned
// document's own.
type ExtraField<TDocument> = TDocument extends unknown
  ? Exclude<keyof TDocument, keyof EditorDocumentValue>
  : never;

// Inferring `document` straight from a union of results merges the branches
// into their common supertype, so infer the whole result and distribute.
type ExtraResultField<TResult> =
  TResult extends Readonly<{
    document: infer TDocument;
  }>
    ? ExtraField<TDocument>
    : never;

type ExtraDocumentField<TMigration> = TMigration extends (
  ...args: never[]
) => infer TResult
  ? ExtraResultField<TResult>
  : never;

/** Close an inferred step's returned document, which no generic argument checks. */
type MigrationClosure<TSteps extends DocumentMigrationSteps> = [
  ExtraDocumentField<TSteps[keyof TSteps]>,
] extends [never]
  ? unknown
  : Readonly<{
      __migrationStepDocument: `Return top-level field "${ExtraDocumentField<TSteps[keyof TSteps]> & string}" in legacy`;
    }>;

type MigrationContinuity<TSteps extends DocumentMigrationSteps> = [
  IncompatibleMigrationVersion<TSteps>,
] extends [never]
  ? unknown
  : Readonly<{
      __migrationStepInputMustAcceptPreviousOutput: IncompatibleMigrationVersion<TSteps>;
    }>;

type MigrationAuthority = Readonly<{
  authored?: NativeAuthoredDocumentCapability;
  fields: ReadonlyArray<EditorStateField<any>>;
  schema: ReturnType<typeof createDetachedEditorSchema>;
  target: DocumentMigrationTarget;
}>;

const migrationAuthorities = new WeakMap<object, MigrationAuthority>();

const assertVersion = (version: number, owner: string) => {
  if (!Number.isSafeInteger(version) || version < 0) {
    throw new TypeError(`${owner} must be a non-negative safe integer.`);
  }
};

const STEP_RESULT_FIELDS = Object.freeze({
  document: 'required',
  legacy: 'optional',
  mapRanges: 'optional',
  mapSelection: 'optional',
} satisfies Record<keyof DocumentMigrationStepResult, 'optional' | 'required'>);

const rejectDocument =
  (label: string) =>
  (issue: EditorDocumentShapeIssue): never => {
    throw new Error(`${label}: ${getEditorDocumentShapeIssueMessage(issue)}`);
  };

const isJsonRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const splitHistoricalDocument = (value: unknown, label: string) => {
  if (!isJsonRecord(value)) return rejectDocument(label)({ kind: 'record' });
  const entries = Object.entries(value);
  // fromEntries defines own keys, so a stored "__proto__" field stays data.
  const document = Object.fromEntries(
    entries.filter(([field]) => Object.hasOwn(EDITOR_DOCUMENT_FIELDS, field))
  );
  const legacy = Object.fromEntries(
    entries.filter(([field]) => !Object.hasOwn(EDITOR_DOCUMENT_FIELDS, field))
  );

  assertEditorDocumentContainers(document, rejectDocument(label));

  return {
    document: Object.freeze(document) as EditorDocumentValue,
    legacy: Object.freeze(legacy) as DocumentMigrationLegacy,
  };
};

const assertUniqueElementIds = (value: EditorDocumentValue): void => {
  const seen = new Map<
    string,
    Readonly<{ path: readonly number[]; root: string }>
  >();
  const visit = (
    nodes: readonly Descendant[],
    root: string,
    prefix: readonly number[]
  ) => {
    nodes.forEach((node, index) => {
      if (!ElementApi.isElement(node)) return;
      const path = [...prefix, index];

      if (typeof node.id === 'string' && node.id.length > 0) {
        const existing = seen.get(node.id);

        if (existing) {
          throw new Error(
            `Duplicate element ID "${node.id}" at ${existing.root}:[${existing.path}] and ${root}:[${path}].`
          );
        }
        seen.set(node.id, { path, root });
      }
      visit(node.children, root, path);
    });
  };

  visit(value.children, 'main', []);
  for (const [root, children] of Object.entries(value.roots ?? {})) {
    visit(children, root, []);
  }
};

const completeDocument = (
  authority: MigrationAuthority,
  document: EditorDocumentValue,
  selection: PersistedSelection | undefined,
  hasSelection: boolean,
  ranges: ReadonlyArray<Range | null> | undefined,
  elementIds: 'fill' | 'mint'
) => {
  assertUniqueElementIds(document);
  const live = ranges?.flatMap((range) => (range ? [range] : [])) ?? [];
  const fitted =
    isConcreteSelection(selection) || live.length > 0
      ? authority.schema.fitDocumentAndMapPositions(document, {
          elementIds,
          ranges: live,
          ...(isConcreteSelection(selection)
            ? {
                selection: {
                  root: SelectionApi.root(selection) ?? 'main',
                  selection,
                },
              }
            : {}),
        })
      : {
          document: authority.schema.fitDocument(document, {
            elementIds,
          }),
          ranges: [],
        };
  const fittedSelection = isConcreteSelection(selection)
    ? fitted.selection
    : selection;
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
  // A migrated document loads, so its pending changes get the spares a load
  // stores, and surviving comment ranges map across any admission repair.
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
  const completed = completePersistedDocumentFields(repaired, authority.fields);
  const resolved = resolveSelection(fittedSelection, completed);

  if (repaired !== fitted.document || completed !== repaired) {
    authority.schema.assertDocument(completed);
  }
  if (resolved !== undefined) {
    assertDetachedSelectionSupported(authority.schema, resolved, completed);
  }

  return Object.freeze({
    document: completed,
    ranges: mappedRanges,
    ...(hasSelection ? { selection: resolved } : {}),
  });
};

/** Compile one named current target and its exact historical migration chain. */
export const defineDocumentMigrations = <
  const TPlugins extends readonly RuntimePluginReference[],
  const TSchema extends NamedEditorApplicationSchema,
  const TSteps extends DocumentMigrationSteps,
>(
  options: Readonly<{
    /**
     * Expected compiled fingerprint for `schema.version`. When provided,
     * `defineDocumentMigrations` fails fast if a plugin or schema change alters
     * the compiled fingerprint without bumping `schema.version`.
     */
    fingerprint?: string;
    plugins: TPlugins;
    schema: TSchema;
    sourceFingerprints?: DocumentMigrationSourceFingerprints;
    steps: TSteps;
  }> &
    MigrationClosure<TSteps> &
    MigrationContinuity<TSteps>
): DocumentMigrations<TSteps, TSchema['id'], TSchema['version']> => {
  if (!options.schema.id) {
    throw new TypeError('Document migrations require a named schema id.');
  }
  assertVersion(options.schema.version, 'Document migration target version');

  const compiled = compilePlateEditorTarget({
    plugins: options.plugins,
    schema: options.schema,
  });
  const schema = createDetachedEditorSchema(
    compiled.schema,
    undefined,
    compiled.authored?.admission
  );
  const current = schema.identity();

  if (
    current.kind !== 'named' ||
    current.id !== options.schema.id ||
    current.version !== options.schema.version
  ) {
    throw new Error(
      'Compiled migration target does not match its named schema.'
    );
  }
  if (options.fingerprint !== undefined) {
    if (
      typeof options.fingerprint !== 'string' ||
      options.fingerprint.length === 0
    ) {
      throw new TypeError(
        'Document migration fingerprint must be a non-empty string.'
      );
    }
    if (options.fingerprint !== current.fingerprint) {
      throw new Error(
        `Schema fingerprint mismatch for ${current.id}@${current.version}. Expected ${options.fingerprint}, compiled ${current.fingerprint}. Increment schema.version to ${current.version + 1}, register "${options.fingerprint}" in sourceFingerprints[${current.version}], add step ${current.version + 1}, and update fingerprint to "${current.fingerprint}".`
      );
    }
  }

  const steps = Object.fromEntries(
    Object.entries(options.steps).map(([rawVersion, migration]) => {
      const version = Number(rawVersion);

      assertVersion(version, 'Document migration step version');
      if (version > current.version) {
        throw new Error(
          `Document migration step ${version} exceeds target version ${current.version}.`
        );
      }
      if (typeof migration !== 'function' && !isSchemaLens(migration)) {
        throw new TypeError(
          `Document migration step ${version} must be a function or SchemaLens.`
        );
      }

      return [version, migration];
    })
  ) as TSteps;
  const sourceFingerprints = Object.fromEntries(
    Object.entries(options.sourceFingerprints ?? {}).map(
      ([rawVersion, fingerprint]) => {
        const version = Number(rawVersion);

        assertVersion(version, 'Document migration source version');
        if (version >= current.version) {
          throw new Error(
            `Document migration source fingerprint ${version} must precede target version ${current.version}.`
          );
        }
        if (typeof fingerprint === 'string') {
          if (fingerprint.length === 0) {
            throw new TypeError(
              `Document migration source fingerprint ${version} must be a non-empty string.`
            );
          }

          return [version, fingerprint];
        }
        if (Array.isArray(fingerprint) && fingerprint.length > 0) {
          const normalized: string[] = [];
          let valid = true;

          for (const entry of fingerprint) {
            if (typeof entry !== 'string' || entry.length === 0) {
              valid = false;
              break;
            }
            normalized.push(entry);
          }

          if (valid) {
            return [version, Object.freeze(normalized)];
          }
        }

        throw new TypeError(
          `Document migration source fingerprint ${version} must be a non-empty string or non-empty array of non-empty strings.`
        );
      }
    )
  );
  const migrationSchema = withMintingFitDocument(schema);
  const target = Object.freeze({
    schema: migrationSchema,
  }) satisfies DocumentMigrationTarget;
  registerMigrationBindings(target, compiled.modelBindings, compiled.schema);
  if (compiled.authored) {
    registerDocumentMigrationAuthoredCapability(
      target,
      compiled.authored,
      compiled.schema
    );
  }
  const definition = Object.freeze({
    fingerprint: current.fingerprint,
    id: current.id,
    sourceFingerprints: Object.freeze(sourceFingerprints),
    steps: Object.freeze(steps),
    version: current.version,
  }) as DocumentMigrations<TSteps, TSchema['id'], TSchema['version']>;

  migrationAuthorities.set(
    definition,
    Object.freeze({
      ...(compiled.authored ? { authored: compiled.authored } : {}),
      fields: compiled.fields,
      schema,
      target,
    })
  );

  return definition;
};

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

const matchesExpectedFingerprint = (
  actual: string,
  expected: string | readonly string[] | undefined
) =>
  typeof expected === 'string'
    ? actual === expected
    : Array.isArray(expected)
      ? expected.includes(actual)
      : false;

const readEnvelopeSource = (
  identity: EditorSchemaIdentity,
  migrations: DocumentMigrations,
  current: EditorSchemaIdentity
) => {
  if (identity.kind !== 'named' || identity.id !== migrations.id) {
    throw new Error('Persisted document schema has the wrong named lineage.');
  }
  const source = identity.version;

  if (current.kind !== 'named') {
    throw new Error('Document migrations require a named current schema.');
  }
  if (source > current.version) {
    throw new Error(
      `Document schema version ${source} is newer than current version ${current.version}.`
    );
  }
  const expected =
    source === current.version
      ? current.fingerprint
      : migrations.sourceFingerprints[source];

  if (!matchesExpectedFingerprint(identity.fingerprint, expected)) {
    if (source === current.version) {
      throw new Error(
        `Unknown schema fingerprint for ${migrations.id}@${source}. Got ${identity.fingerprint}, expected ${current.fingerprint}. Increment schema.version and register the previous fingerprint in sourceFingerprints.`
      );
    }

    throw new Error(
      `Unknown schema fingerprint for ${migrations.id}@${source}. Got ${identity.fingerprint}.`
    );
  }

  return source;
};

const tagDocumentElementsForLensTracking = (
  doc: EditorDocumentValue
): EditorDocumentValue => {
  let seq = 0;
  const tagNodes = (nodes: readonly Descendant[]): Descendant[] =>
    nodes.map((node) => {
      if (!ElementApi.isElement(node)) return node;
      const trackId = `__plm_track_${seq}`;

      seq += 1;

      return {
        ...node,
        children: tagNodes(node.children),
        id: trackId,
      };
    });

  return {
    ...doc,
    children: tagNodes(doc.children) as EditorDocumentValue['children'],
    ...(doc.roots
      ? {
          roots: Object.fromEntries(
            Object.entries(doc.roots).map(([root, children]) => [
              root,
              tagNodes(children) as EditorDocumentValue['children'],
            ])
          ),
        }
      : {}),
  };
};

const buildElementIdPathsByRoot = (
  doc: EditorDocumentValue
): ReadonlyMap<string, ReadonlyMap<string, Path>> => {
  const byRoot = new Map<string, Map<string, Path>>();
  const visit = (
    nodes: readonly Descendant[],
    prefix: readonly number[],
    out: Map<string, Path>
  ) => {
    nodes.forEach((node, index) => {
      if (!ElementApi.isElement(node)) return;
      const path = [...prefix, index];

      if (typeof node.id === 'string' && node.id.length > 0) {
        out.set(node.id, path);
      }
      visit(node.children, path, out);
    });
  };

  const mainMap = new Map<string, Path>();

  visit(doc.children, [], mainMap);
  byRoot.set(MAIN_ROOT_KEY, mainMap);

  if (doc.roots) {
    for (const [root, children] of Object.entries(doc.roots)) {
      const rootMap = new Map<string, Path>();

      visit(children, [], rootMap);
      byRoot.set(root, rootMap);
    }
  }

  return byRoot;
};

const remapLensPointByElementId = (
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  point: Point,
  root: string | undefined,
  afterIdPaths: ReadonlyMap<string, ReadonlyMap<string, Path>>
): Point | null => {
  const beforeChildren = rootChildrenOf(before, root);
  const afterChildren = rootChildrenOf(after, root);
  const rootMap = afterIdPaths.get(root ?? MAIN_ROOT_KEY);

  if (!beforeChildren || !afterChildren || !rootMap) return null;

  let nodes: readonly Descendant[] = beforeChildren;
  let anchorId: string | null = null;
  let anchorDepth = -1;

  for (let depth = 0; depth < point.path.length; depth += 1) {
    const node = nodes[point.path[depth]];

    if (!node) return null;
    if (ElementApi.isElement(node)) {
      if (typeof node.id === 'string' && node.id.length > 0) {
        anchorId = node.id;
        anchorDepth = depth;
      }
      nodes = node.children;
    } else {
      break;
    }
  }

  if (anchorId === null) return null;
  const targetElementPath = rootMap.get(anchorId);

  if (!targetElementPath) return null;
  const nextPath: Path = [
    ...targetElementPath,
    ...point.path.slice(anchorDepth + 1),
  ];
  const leaf = textAt(afterChildren, nextPath);

  if (!leaf || point.offset < 0 || point.offset > leaf.text.length) {
    return null;
  }

  return {
    offset: point.offset,
    path: nextPath,
    ...(point.root !== undefined ? { root: point.root } : {}),
  };
};

const remapLensSelectionByElementId = (
  schema: MigrationAuthority['schema'],
  selection: Exclude<Selection, null>,
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  afterIdPaths: ReadonlyMap<string, ReadonlyMap<string, Path>>
): Selection | undefined => {
  const root = SelectionApi.root(selection);

  if (SelectionApi.isText(selection)) {
    const anchor = remapLensPointByElementId(
      before,
      after,
      selection.anchor,
      root,
      afterIdPaths
    );
    const focus = remapLensPointByElementId(
      before,
      after,
      selection.focus,
      root,
      afterIdPaths
    );

    if (!anchor || !focus) return undefined;

    return landSelectionMarks(
      schema,
      SelectionApi.text(
        { anchor, focus },
        selection.affinity !== undefined
          ? { affinity: selection.affinity }
          : undefined
      ),
      selection.marks,
      after
    );
  }

  return undefined;
};

const remapLensRangesByElementId = (
  schema: MigrationAuthority['schema'],
  ranges: ReadonlyArray<Range | null>,
  trackBefore: EditorDocumentValue,
  rawBefore: EditorDocumentValue,
  after: EditorDocumentValue,
  afterIdPaths: ReadonlyMap<string, ReadonlyMap<string, Path>>,
  changeOf: () => DocumentChange
): ReadonlyArray<Range | null> => {
  let fallbackRanges: ReadonlyArray<Range | null> | null = null;
  const getFallback = (): ReadonlyArray<Range | null> => {
    fallbackRanges ??= mapRangesThroughChange(
      schema,
      ranges,
      changeOf(),
      rawBefore,
      after
    );

    return fallbackRanges;
  };

  return ranges.map((range, index) => {
    if (!range) return null;
    const root = SelectionApi.root(range);
    const anchor = remapLensPointByElementId(
      trackBefore,
      after,
      range.anchor,
      root,
      afterIdPaths
    );
    const focus = remapLensPointByElementId(
      trackBefore,
      after,
      range.focus,
      root,
      afterIdPaths
    );

    if (!anchor || !focus) return getFallback()[index] ?? null;

    return savedRangeOrNull({ anchor, focus }, after, schema);
  });
};

const rootChildrenOf = (
  document: EditorDocumentValue,
  root: string | undefined
): readonly Descendant[] | null => {
  if (root === undefined || root === MAIN_ROOT_KEY) return document.children;
  const { roots } = document;

  return roots && Object.hasOwn(roots, root) ? (roots[root] ?? null) : null;
};

const streamForDocumentRoot = (
  document: EditorDocumentValue,
  schema: MigrationAuthority['schema'],
  root: string | undefined,
  cache: Map<string, CommentRootStream | null>
): CommentRootStream | null => {
  const key = root ?? MAIN_ROOT_KEY;
  if (cache.has(key)) return cache.get(key) ?? null;
  const children = rootChildrenOf(document, root);
  const stream = children
    ? buildCommentRootStream(children, {
        isInline: (el) => schema.isInline(el),
        isVoid: (el) => schema.isVoid(el),
      })
    : null;
  cache.set(key, stream);

  return stream;
};

/**
 * Convert one external document into the definition's exact current envelope,
 * mapping V2 `anchors` or legacy `ranges`, keyed by thread id, through every
 * step, the final minting fit, and authored admission repair, emitting V2
 * `anchors` stamped with the migrated document revision.
 *
 * A persisted envelope always migrates from its verified schema identity;
 * `source` supplies the version for raw legacy documents without an envelope.
 */
export const migrateDocument = <
  TAnchors extends CommentAnchors | undefined = undefined,
  TRanges extends DocumentMigrationRanges | undefined = undefined,
>(
  input: unknown,
  options: Readonly<{
    anchors?: TAnchors;
    migrations: DocumentMigrations;
    ranges?: TRanges;
    source?: number | 'current';
  }>
): DocumentMigrationResult<undefined extends TAnchors ? TRanges : TAnchors> => {
  if (options.anchors !== undefined && options.ranges !== undefined) {
    throw new Error('migrateDocument cannot accept both anchors and ranges.');
  }
  const authority = readDefinition(options.migrations);
  const { migrations } = options;
  const current = authority.schema.identity();
  if (current.kind !== 'named') {
    throw new Error('Document migrations require a named current schema.');
  }
  let fallbackSource: number | undefined;

  if (options.source !== undefined) {
    fallbackSource =
      options.source === 'current' ? current.version : options.source;
    assertVersion(fallbackSource, 'Raw document source version');
    if (fallbackSource > current.version) {
      throw new Error(
        `Document schema version ${fallbackSource} is newer than current version ${current.version}.`
      );
    }
  }
  const owned = snapshotEditorJsonValue(input, 'Document migration input');
  const envelope = isEnvelopeInput(owned);
  let historical: unknown;
  let selection: PersistedSelection | undefined;
  let hasSelection = false;
  let source: number;

  if (envelope) {
    const persisted = readPersistedEnvelope(owned);

    source = readEnvelopeSource(persisted.schema, migrations, current);
    historical = persisted.document;
    hasSelection = Object.hasOwn(persisted, 'selection');
    selection = persisted.selection as PersistedSelection | undefined;
  } else {
    if (fallbackSource === undefined) {
      throw new Error('Raw document input requires explicit source intent.');
    }
    source = fallbackSource;
    historical = Array.isArray(owned) ? { children: owned } : owned;
  }

  let { document, legacy } = splitHistoricalDocument(
    historical,
    envelope ? 'Persisted document' : 'Raw document'
  );

  const chain: Array<readonly [number, DocumentMigrationStep]> = [];

  for (let to = source + 1; to <= current.version; to++) {
    const migration = migrations.steps[to];

    if (typeof migration !== 'function' && !isSchemaLens(migration)) {
      throw new Error(
        `Missing document migration step ${to} for ${migrations.id}@${source}->${current.version}.`
      );
    }
    chain.push(Object.freeze([to, migration] as const));
  }

  assertHistoricalSelection(authority.schema, selection, document);

  const preservedUnresolved = new Map<string, CommentAnchor>();
  let commentIds: string[] | undefined;
  let ranges: ReadonlyArray<Range | null> | undefined;

  if (options.anchors !== undefined) {
    const anchorEntries = Object.entries(options.anchors);
    const sourceRevision = fingerprintEditorDocumentValue(document);
    const sourceStreams = new Map<string, CommentRootStream | null>();

    commentIds = anchorEntries.map(([id]) => id);
    ranges = anchorEntries.map(([id, raw]) => {
      let validAnchor: CommentAnchor;
      try {
        validAnchor = prepareCommentAnchor(raw);
      } catch {
        return null;
      }
      const stream = streamForDocumentRoot(
        document,
        authority.schema,
        validAnchor.root,
        sourceStreams
      );
      const resolved = stream
        ? resolveCommentAnchor(stream, validAnchor, {
            allowTier3: true,
            currentRevision: sourceRevision,
            root: validAnchor.root,
          })
        : null;

      if (resolved) return resolved.range;
      // Preserve structurally valid unresolved V2 anchors instead of erasing them.
      preservedUnresolved.set(id, validAnchor);

      return null;
    });
  } else if (options.ranges !== undefined) {
    const rangeEntries = Object.entries(options.ranges);

    commentIds = rangeEntries.map(([id]) => id);
    ranges = rangeEntries.map(([, range]) =>
      savedRangeOrNull(range, document, authority.schema)
    );
  }

  for (const [to, migration] of chain) {
    const before = document;
    const isLensStep = isSchemaLens(migration);
    const label = `Document migration step ${to} document`;
    let mapper: unknown;
    let mapRangesFn: unknown;

    let lensTrackBefore: EditorDocumentValue | null = null;
    let lensAfterIdPaths: ReadonlyMap<
      string,
      ReadonlyMap<string, Path>
    > | null = null;

    if (isLensStep) {
      const translated = translateDocumentWithSchemaLens(before, migration);
      const merged =
        before.meta !== undefined
          ? { ...translated, meta: before.meta }
          : translated;

      document = readStoredEditorDocument(
        snapshotEditorJsonValue(merged, label),
        rejectDocument(label)
      );
      if (isConcreteSelection(selection) || Boolean(ranges)) {
        lensTrackBefore = tagDocumentElementsForLensTracking(before);
        const taggedAfter = translateDocumentWithSchemaLens(
          lensTrackBefore,
          migration
        );

        lensAfterIdPaths = buildElementIdPathsByRoot(
          taggedAfter as EditorDocumentValue
        );
      }
    } else {
      const result = readDocumentRecord(
        migration({
          document: before,
          from: to - 1,
          legacy,
          target: authority.target,
          to,
        }),
        STEP_RESULT_FIELDS,
        rejectEditorRecord(`Document migration step ${to} result`)
      );

      mapper = result.mapSelection;
      mapRangesFn = result.mapRanges;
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
      document = readStoredEditorDocument(
        snapshotEditorJsonValue(result.document, label),
        rejectDocument(label)
      );
      if (result.legacy !== undefined) {
        const nextLegacy = snapshotEditorJsonValue(
          result.legacy,
          `Document migration step ${to} legacy`
        );

        if (!isJsonRecord(nextLegacy)) {
          throw new Error(
            `Document migration step ${to} legacy must be an object.`
          );
        }
        legacy = nextLegacy as DocumentMigrationLegacy;
      }
    }

    let change: DocumentChange | undefined;
    const after = document;
    const changeOf = () => (change ??= DocumentChange.between(before, after));

    if (isConcreteSelection(selection)) {
      const original = selection;
      let hasMapped = false;
      let cachedMapped: Selection = null;
      const getMappedSelection = () => {
        if (!hasMapped) {
          const lensMapped =
            lensTrackBefore && lensAfterIdPaths
              ? remapLensSelectionByElementId(
                  authority.schema,
                  original,
                  lensTrackBefore,
                  document,
                  lensAfterIdPaths
                )
              : undefined;

          cachedMapped =
            lensMapped !== undefined
              ? lensMapped
              : mapDetachedStepSelection(
                  authority.schema,
                  original,
                  changeOf(),
                  before,
                  document
                );
          hasMapped = true;
        }

        return cachedMapped;
      };

      selection = mapper
        ? (mapper as DocumentMigrationStepResult['mapSelection'])?.(
            Object.freeze({
              get mappedSelection() {
                return getMappedSelection();
              },
              selection: original,
            })
          )
        : getMappedSelection();
      if (selection === undefined) {
        throw new Error(
          `Document migration step ${to} selection mapper must return a selection or null.`
        );
      }
      selection = snapshotEditorJsonValue(
        selection,
        `Document migration step ${to} selection`
      );
      assertHistoricalSelection(authority.schema, selection, document);
    }
    if (ranges) {
      ranges =
        isLensStep && lensTrackBefore && lensAfterIdPaths
          ? remapLensRangesByElementId(
              authority.schema,
              ranges,
              lensTrackBefore,
              before,
              document,
              lensAfterIdPaths,
              changeOf
            )
          : mapStepRanges(
              to,
              ranges,
              mapRangesFn as DocumentMigrationStepResult['mapRanges'],
              changeOf,
              document,
              authority.schema
            );
    }
  }

  const [unlifted] = Object.keys(legacy);

  if (unlifted !== undefined) {
    throw new Error(
      chain.length === 0
        ? getEditorDocumentShapeIssueMessage({ kind: 'field', field: unlifted })
        : `Migrated document field "${unlifted}" was not lifted by any migration step.`
    );
  }

  const completed = completeDocument(
    authority,
    document,
    selection,
    hasSelection,
    ranges,
    chain.length > 0 || commentIds !== undefined ? 'mint' : 'fill'
  );
  const output = snapshotEditorJsonValue(
    {
      document: completed.document,
      schema: current,
      ...(hasSelection ? { selection: completed.selection } : {}),
    },
    'Migrated document output'
  ) as PersistedDocument;

  // A null prototype keeps a thread id such as "__proto__" as its own key.
  const migratedAnchors: Record<string, CommentAnchor | null> =
    Object.create(null);

  if (commentIds) {
    const outputRevision = fingerprintEditorDocumentValue(completed.document);
    const outputStreams = new Map<string, CommentRootStream | null>();

    commentIds.forEach((id, index) => {
      const mapped = completed.ranges?.[index] ?? null;

      if (mapped) {
        const root = SelectionApi.root(mapped);
        const stream = streamForDocumentRoot(
          completed.document,
          authority.schema,
          root,
          outputStreams
        );

        migratedAnchors[id] = stream
          ? encodeCommentAnchorFromStream(stream, mapped, {
              revision: outputRevision,
              root,
            })
          : null;
      } else {
        migratedAnchors[id] = preservedUnresolved.get(id) ?? null;
      }
    });
  }

  return Object.freeze({
    applied: Object.freeze(chain.map(([to]) => to)),
    output,
    source,
    ...(commentIds ? { anchors: Object.freeze(migratedAnchors) } : {}),
  }) as DocumentMigrationResult<
    undefined extends TAnchors ? TRanges : TAnchors
  >;
};
