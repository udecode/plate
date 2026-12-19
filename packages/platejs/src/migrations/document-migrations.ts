import {
  type AnyPlugin,
  computeSchemaFingerprint,
  createKit,
  type Descendant,
  type DocumentValue,
  type EditorJsonValue,
  ElementApi,
  MAIN_ROOT_KEY,
  type Point,
  type Range,
  RangeApi,
  type Selection,
  SelectionApi,
  TextApi,
} from '../core';
import {
  buildCommentRootStream,
  type CommentAnchor,
  type CommentAnchors,
  type CommentRootStream,
  encodeCommentAnchorFromStream,
  prepareCommentAnchor,
  resolveCommentAnchor,
} from './comment-anchor.internal';
import {
  findDocumentMigrationAuthoredCapability,
  registerDocumentMigrationAuthoredCapability,
} from './documentMigrationAuthored.internal';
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
  uncrossedRange,
} from './documentMigrationSelection.internal';
import { registerMigrationBindings } from './documentMigrationTarget.internal';
import { migrateV54 } from './migrate-v54';
import {
  assertDetachedSelectionSupported,
  assertEditorDocumentContainers,
  type CompiledMigrationSchema,
  compileMigrationSchema,
  computeDocumentChange,
  EDITOR_DOCUMENT_FIELDS,
  type EditorDocumentShapeIssue,
  type EditorDocumentValue,
  type EditorRecordIssue,
  type EditorSchemaIdentity,
  fingerprintEditorDocumentValue,
  getEditorDocumentShapeIssueMessage,
  isEnvelopeInput,
  isPlainRecord,
  type MigrationSchemaConfig,
  type MigrationSelection,
  type PersistedDocument,
  type PersistedSelection,
  readDocumentRange,
  readDocumentRecord,
  readPersistedEnvelope,
  readStoredEditorDocument,
  snapshotEditorJsonValue,
  type StructuralDocumentChange,
} from './migration-schema.internal';

export type { CommentAnchor, CommentAnchors };
export { readDocumentRange };

/** Named schema identifier and version configuration for document migrations. */
export type DocumentSchemaConfig = MigrationSchemaConfig &
  Readonly<{
    id: string;
    version: number;
  }>;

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
export type MigratedDocumentAnchors<
  TValue extends CommentAnchor | Range = CommentAnchor,
> = Readonly<Record<string, TValue | null>>;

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

/** Declarative version-to-version document migration step definition. */
export interface DocumentMigrationStep {
  readonly fromVersion: number;
  readonly migrate: (doc: DocumentValue) => DocumentValue;
  readonly toVersion: number;
}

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
  TAnchorValue extends CommentAnchor | Range = CommentAnchor,
> = Readonly<{
  applied: readonly number[];
  readonly doc: EditorDocumentValue;
  readonly migrated: boolean;
  output: PersistedDocument;
  source: number;
  readonly version: number;
}> &
  (undefined extends TComments
    ? unknown
    : Readonly<{ anchors: MigratedDocumentAnchors<TAnchorValue> }>);

type MigrationAuthority = Readonly<{
  legacyDefaultMode: boolean;
  linearSteps?: readonly DocumentMigrationStep[];
  schema: CompiledMigrationSchema;
  target: DocumentMigrationTarget;
}>;

const migrationAuthorities = new WeakMap<object, MigrationAuthority>();

const DEFAULT_SHORTHAND_PLUGINS = [
  'paragraph',
  'heading',
  'blockquote',
  'codeBlock',
  'link',
  'horizontalRule',
  'callout',
  'columnGroup',
  'column',
  'date',
  'details',
  'detailsSummary',
  'footnote',
  'footnoteDefinition',
  'image',
  'video',
  'audio',
  'file',
  'mediaEmbed',
  'mention',
  'table',
  'tableRow',
  'tableCell',
  'toc',
  'equation',
  'inlineEquation',
  'script',
  'indent',
  'list',
  'textAlign',
  'lineHeight',
  'color',
  'backgroundColor',
  'fontFamily',
  'fontSize',
  'bold',
  'italic',
  'underline',
  'strikethrough',
  'code',
  'highlight',
  'kbd',
].map((key) => ({ key }));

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

const splitHistoricalDocument = (value: unknown, label: string) => {
  if (!isPlainRecord(value)) return rejectDocument(label)({ kind: 'record' });
  const entries = Object.entries(value);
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

function collectPluginElementTypes(
  plugins: readonly unknown[] | undefined
): string[] {
  const seenKeys = new Set<string>();
  const elementTypes: string[] = [];

  const visit = (item: unknown): void => {
    if (!item) return;
    if (Array.isArray(item)) {
      for (const child of item) visit(child);

      return;
    }
    if (typeof item !== 'object') return;
    const rec = item as Record<string, unknown>;
    const handle =
      rec.handle && typeof rec.handle === 'object'
        ? (rec.handle as Record<string, unknown>)
        : rec;
    const spec =
      handle.spec && typeof handle.spec === 'object'
        ? (handle.spec as Record<string, unknown>)
        : handle;
    const key = typeof spec.key === 'string' ? spec.key : '';

    if (key.length > 0) {
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
    }
    if (Array.isArray(spec.dependencies)) {
      for (const dep of spec.dependencies) visit(dep);
    }
    const rawSchema =
      spec.schema && typeof spec.schema === 'object'
        ? (spec.schema as Record<string, unknown>)
        : null;
    const rawElement =
      rawSchema && rawSchema.element && typeof rawSchema.element === 'object'
        ? (rawSchema.element as Record<string, unknown>)
        : null;
    const rawNode =
      spec.node && typeof spec.node === 'object'
        ? (spec.node as Record<string, unknown>)
        : null;

    if (!rawNode && !rawElement) return;
    const elType =
      typeof rawElement?.type === 'string' && rawElement.type.length > 0
        ? rawElement.type
        : typeof rawNode?.type === 'string' && rawNode.type.length > 0
          ? rawNode.type
          : key;

    if (elType.length > 0) elementTypes.push(elType);
  };

  visit(plugins);

  return elementTypes;
}

/** Computes a deterministic `fnv1a64:` schema fingerprint matching `createKit` and `createEditor`. */
export function fingerprintDocumentSchema(
  schema: {
    readonly id: string;
    readonly root?: unknown;
    readonly version: number;
  },
  plugins?: readonly unknown[]
): string {
  if (plugins && plugins.length > 0) {
    try {
      const kit = createKit(plugins as readonly AnyPlugin[], { schema });

      return kit.schema.identity().fingerprint ?? '';
    } catch {
      // fall back to lightweight element-type collector when non-plugin inputs are passed
    }
  }

  return computeSchemaFingerprint(collectPluginElementTypes(plugins), schema);
}

const completeDocument = (
  authority: MigrationAuthority,
  document: EditorDocumentValue,
  selection: PersistedSelection | undefined,
  hasSelection: boolean,
  ranges: ReadonlyArray<Range | null> | undefined,
  elementIds: 'fill' | 'mint',
  compatibleSourceSchema?: EditorSchemaIdentity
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
                    root: SelectionApi.root(selection) ?? 'main',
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
    const completed = repaired;
    const resolved = resolveSelection(fittedSelection, completed);

    return {
      completed,
      fitted: fitted.document,
      repaired,
      repairs: fitted.repairs,
      resolved,
      result: Object.freeze({
        document: completed,
        ranges: mappedRanges,
        ...(hasSelection ? { selection: resolved } : {}),
      }),
    };
  };

  if (compatibleSourceSchema) {
    const out = authority.schema.verifyCompatiblePersistedLoad(
      compatibleSourceSchema,
      () => {
        const inner = runComplete();

        return {
          completed: inner.completed,
          fitted: inner.fitted,
          inputRecords: document.records,
          repaired: inner.repaired,
          repairs: inner.repairs,
          result: inner,
        };
      }
    );

    if (out.resolved !== undefined) {
      assertDetachedSelectionSupported(
        authority.schema,
        out.resolved,
        out.completed
      );
    }

    return out.result;
  }

  const out = runComplete();

  if (out.repaired !== out.fitted || out.completed !== out.repaired) {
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

/**
 * Compile one named current target and its ordered historical migration chain.
 * Supports both pre-M6 / Space / Paper numbered step maps and linear step arrays.
 */
export function defineDocumentMigrations<
  const TSteps extends DocumentMigrationSteps = DocumentMigrationSteps,
  const TId extends string = string,
  const TVersion extends number = number,
>(
  input:
    | readonly DocumentMigrationStep[]
    | Readonly<{
        fingerprint?: string;
        plugins?: readonly unknown[];
        schema?: DocumentSchemaConfig &
          Readonly<{ id: TId; version: TVersion }>;
        steps: TSteps;
      }>
): DocumentMigrations<TSteps, TId, TVersion> {
  if (Array.isArray(input)) {
    const sorted = input.slice().sort((a, b) => a.fromVersion - b.fromVersion);
    const maxVersion = sorted.at(-1)?.toVersion ?? 1;
    const schema = compileMigrationSchema(DEFAULT_SHORTHAND_PLUGINS, {
      id: 'default',
      version: maxVersion,
    });
    const current = schema.identity();
    const target: DocumentMigrationTarget = Object.freeze({ schema });

    registerMigrationBindings(target, schema.modelBindings, schema);

    const definition = {
      id: 'default' as TId,
      steps: Object.freeze({}) as TSteps,
      version: maxVersion as TVersion,
    };

    Object.defineProperties(definition, {
      fingerprint: { enumerable: false, value: current.fingerprint ?? '' },
      target: { enumerable: false, value: target },
    });
    Object.freeze(definition);
    migrationAuthorities.set(
      definition,
      Object.freeze({
        legacyDefaultMode: true,
        linearSteps: sorted,
        schema,
        target,
      })
    );

    return definition;
  }

  const options = input as Readonly<{
    fingerprint?: string;
    plugins?: readonly unknown[];
    schema?: DocumentSchemaConfig;
    steps: TSteps;
  }>;

  if (options.schema !== undefined) {
    if (
      typeof options.schema.id !== 'string' ||
      options.schema.id.trim().length === 0
    ) {
      throw new TypeError('Document migrations require a named schema id.');
    }
    assertVersion(options.schema.version, 'Document migration target version');
  }

  const numericStepKeys = Object.keys(options.steps)
    .map(Number)
    .filter((n) => Number.isSafeInteger(n))
    .sort((a, b) => a - b);
  const maxStep = numericStepKeys.at(-1) ?? 0;
  const schemaId = options.schema?.id ?? 'default';
  const targetVersion = options.schema?.version ?? (maxStep || 1);
  const legacyDefaultMode = options.plugins === undefined;

  if (legacyDefaultMode) {
    for (let i = 1; i < numericStepKeys.length; i += 1) {
      if (numericStepKeys[i] !== numericStepKeys[i - 1] + 1) {
        throw new Error(
          `Version gap in defineDocumentMigrations: expected step ${numericStepKeys[i - 1] + 1}, got ${numericStepKeys[i]}`
        );
      }
    }
  }

  const schemaCfg: MigrationSchemaConfig = {
    ...options.schema,
    ...(options.fingerprint ? { fingerprint: options.fingerprint } : {}),
    id: schemaId,
    version: targetVersion,
  };
  const compiledSchema = compileMigrationSchema(
    legacyDefaultMode ? DEFAULT_SHORTHAND_PLUGINS : options.plugins,
    schemaCfg
  );
  const current = compiledSchema.identity();

  const steps = Object.fromEntries(
    Object.entries(options.steps).map(([rawVersion, migration]) => {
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
  ) as TSteps;

  const migrationSchema: DocumentMigrationSchema = Object.freeze({
    assertDocument: compiledSchema.assertDocument,
    element: compiledSchema.element,
    fitDocument: (doc) =>
      compiledSchema.fitDocument(doc, { elementIds: 'mint' }),
    identity: compiledSchema.identity,
    isInline: compiledSchema.isInline,
    property: compiledSchema.property,
  });
  const target: DocumentMigrationTarget = Object.freeze({
    ...(options.plugins ? { plugins: options.plugins } : {}),
    schema: migrationSchema,
  });

  registerMigrationBindings(
    target,
    compiledSchema.modelBindings,
    compiledSchema
  );
  if (compiledSchema.hasAuthored) {
    registerDocumentMigrationAuthoredCapability(target, compiledSchema);
  }

  const definition = {
    id: schemaId as TId,
    steps: Object.freeze(steps),
    version: targetVersion as TVersion,
  };

  Object.defineProperties(definition, {
    fingerprint: { enumerable: false, value: current.fingerprint ?? '' },
    ...(options.plugins
      ? { plugins: { enumerable: false, value: options.plugins } }
      : {}),
    ...(options.schema
      ? {
          schema: {
            enumerable: false,
            value: {
              ...options.schema,
              fingerprint: current.fingerprint ?? '',
              kind: 'named' as const,
            },
          },
        }
      : {}),
    target: { enumerable: false, value: target },
  });
  Object.freeze(definition);

  migrationAuthorities.set(
    definition,
    Object.freeze({
      legacyDefaultMode,
      schema: compiledSchema,
      target,
    })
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

  return source;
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
  schema: CompiledMigrationSchema,
  root: string | undefined,
  cache: Map<string, CommentRootStream | null>
): CommentRootStream | null => {
  const key = root ?? MAIN_ROOT_KEY;

  if (cache.has(key)) return cache.get(key) ?? null;
  const children = rootChildrenOf(document, root);
  const stream = children
    ? buildCommentRootStream(children, {
        isInline: (el) => schema.isInline(el),
        isOpaqueUnknown: (el) => schema.isOpaqueUnknownElement(el),
        isVoid: (el) => schema.isVoid(el),
      })
    : null;

  cache.set(key, stream);

  return stream;
};

const isPointValidInDoc = (doc: EditorDocumentValue, point: Point): boolean => {
  let nodes: readonly Descendant[] = doc.children;

  for (let i = 0; i < point.path.length; i += 1) {
    const idx = point.path[i];

    if (!Number.isSafeInteger(idx) || idx < 0 || idx >= nodes.length) {
      return false;
    }
    const cur = nodes[idx];

    if (i === point.path.length - 1) {
      return (
        TextApi.isText(cur) &&
        Number.isSafeInteger(point.offset) &&
        point.offset >= 0 &&
        point.offset <= cur.text.length
      );
    }
    if (!ElementApi.isElement(cur)) return false;
    nodes = cur.children;
  }

  return false;
};

/** Options specifying the migration plan, source version, and ranges/anchors to remap. */
export interface MigrateDocumentOptions<
  TAnchors extends CommentAnchors | DocumentMigrationRanges | undefined =
    undefined,
  TRanges extends DocumentMigrationRanges | undefined = undefined,
> {
  readonly anchors?: TAnchors;
  readonly migrations: DocumentMigrations;
  readonly ranges?: TRanges;
  readonly source?: 'current' | number;
}

/**
 * Convert one external document into the definition's exact current envelope,
 * mapping V2 `anchors` or legacy `ranges`, keyed by thread id, through every
 * step, the final minting fit, and authored admission repair, emitting V2
 * `anchors` stamped with the migrated document revision.
 */
export function migrateDocument<
  TAnchors extends CommentAnchors | DocumentMigrationRanges | undefined =
    undefined,
  TRanges extends DocumentMigrationRanges | undefined = undefined,
>(
  input: unknown,
  optionsOrVersion: MigrateDocumentOptions<TAnchors, TRanges> | number,
  legacyPlan?: DocumentMigrations
): DocumentMigrationResult<
  undefined extends TAnchors ? TRanges : TAnchors,
  undefined extends TAnchors
    ? CommentAnchor
    : TAnchors extends CommentAnchors
      ? CommentAnchor
      : CommentAnchor | Range
> {
  // Positional 3-arg overload: migrateDocument(doc, fromVersion, plan)
  if (typeof optionsOrVersion === 'number') {
    if (!legacyPlan) {
      throw new Error(
        'migrateDocument(doc, version, plan) requires a migration plan'
      );
    }

    return migrateDocument(input, {
      migrations: legacyPlan,
      source: optionsOrVersion,
    }) as DocumentMigrationResult<
      undefined extends TAnchors ? TRanges : TAnchors,
      undefined extends TAnchors
        ? CommentAnchor
        : TAnchors extends CommentAnchors
          ? CommentAnchor
          : CommentAnchor | Range
    >;
  }

  const options = optionsOrVersion;

  if (!options || !options.migrations) {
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
  // Shorthand envelope without schema object: { document, schemaVersion } (M2-8)
  const shorthandEnvelope =
    !envelope &&
    authority.legacyDefaultMode &&
    isPlainRecord(owned) &&
    Object.hasOwn(owned, 'document') &&
    !Object.hasOwn(owned, 'children') &&
    (typeof owned.schemaVersion === 'number' ||
      typeof owned.version === 'number');

  let historical: unknown;
  let selection: PersistedSelection | undefined;
  let hasSelection = false;
  let source: number;
  let compatibleSourceSchema: EditorSchemaIdentity | undefined;

  if (envelope) {
    const persisted = readPersistedEnvelope(owned);

    source = readEnvelopeSource(persisted.schema, migrations, current);
    if (source === current.version) {
      compatibleSourceSchema = persisted.schema;
    }
    historical = persisted.document;
    hasSelection = Object.hasOwn(persisted, 'selection');
    selection = persisted.selection as PersistedSelection | undefined;
  } else if (shorthandEnvelope) {
    const rec = owned;
    const ver =
      typeof rec.schemaVersion === 'number'
        ? rec.schemaVersion
        : (rec.version as number);

    assertVersion(ver, 'Raw document source version');
    if (ver > current.version) {
      throw new Error(
        `Document schema version ${ver} is newer than current version ${current.version}.`
      );
    }
    source = ver;
    historical = rec.document;
    if (Object.hasOwn(rec, 'selection')) {
      hasSelection = true;
      selection = rec.selection as PersistedSelection | undefined;
    }
  } else {
    let rawVersion: number | undefined;

    if (
      fallbackSource === undefined &&
      authority.legacyDefaultMode &&
      isPlainRecord(owned) &&
      typeof owned.version === 'number'
    ) {
      rawVersion = owned.version;
    }
    const resolvedSource = fallbackSource ?? rawVersion;

    if (resolvedSource === undefined) {
      throw new Error('Raw document input requires explicit source intent.');
    }
    source = resolvedSource;
    assertVersion(source, 'Raw document source version');
    if (source > current.version) {
      throw new Error(
        `Document schema version ${source} is newer than current version ${current.version}.`
      );
    }
    if (Array.isArray(owned)) {
      historical = { children: owned };
    } else if (rawVersion !== undefined && isPlainRecord(owned)) {
      const { version: _v, ...rest } = owned;

      historical = rest;
    } else {
      historical = owned;
    }
  }

  let { document, legacy } = splitHistoricalDocument(
    historical,
    envelope || shorthandEnvelope ? 'Persisted document' : 'Raw document'
  );

  // Linear step array mode (vNext phase2 tests)
  if (authority.linearSteps) {
    let curVersion = source;
    const applied: number[] = [];

    for (const step of authority.linearSteps) {
      if (step.fromVersion === curVersion) {
        document = readStoredEditorDocument(
          snapshotEditorJsonValue(
            step.migrate(document),
            `Document migration step ${step.toVersion} document`
          ),
          rejectDocument(`Document migration step ${step.toVersion} document`)
        );
        applied.push(step.toVersion);
        curVersion = step.toVersion;
      }
    }
    const completed = completeDocument(
      authority,
      document,
      selection,
      hasSelection,
      undefined,
      applied.length > 0 ? 'mint' : 'fill'
    );
    const output = snapshotEditorJsonValue(
      {
        document: completed.document,
        schema: current,
        ...(hasSelection ? { selection: completed.selection } : {}),
      },
      'Migrated document output'
    ) as PersistedDocument;

    const linearResult = {
      applied: Object.freeze(applied),
      output,
      source,
    };

    Object.defineProperties(linearResult, {
      doc: { enumerable: false, value: completed.document },
      migrated: { enumerable: false, value: applied.length > 0 },
      version: { enumerable: false, value: curVersion },
    });

    return Object.freeze(linearResult) as unknown as DocumentMigrationResult<
      undefined extends TAnchors ? TRanges : TAnchors,
      undefined extends TAnchors
        ? CommentAnchor
        : TAnchors extends CommentAnchors
          ? CommentAnchor
          : CommentAnchor | Range
    >;
  }

  const chain: Array<readonly [number, DocumentMigration]> = [];
  const stepNums = Object.keys(migrations.steps)
    .map(Number)
    .filter((n) => Number.isSafeInteger(n));
  const maxStep = stepNums.length > 0 ? Math.max(...stepNums) : 0;

  for (let to = source + 1; to <= current.version; to++) {
    const migration = migrations.steps[to];

    if (typeof migration !== 'function') {
      if (authority.legacyDefaultMode && to > maxStep) {
        break;
      }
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
  let rawAnchorsMode = false;
  let rawAnchorRanges: Array<Range | null> | undefined;

  if (options.anchors !== undefined) {
    const anchorEntries = Object.entries(options.anchors);

    commentIds = anchorEntries.map(([id]) => id);
    if (
      authority.legacyDefaultMode &&
      anchorEntries.length > 0 &&
      anchorEntries.every(([, raw]) => RangeApi.isRange(raw))
    ) {
      rawAnchorsMode = true;
      rawAnchorRanges = anchorEntries.map(([, raw]) => raw as Range);
    } else {
      const sourceRevision = fingerprintEditorDocumentValue(document);
      const sourceStreams = new Map<string, CommentRootStream | null>();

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
        preservedUnresolved.set(id, validAnchor);

        return null;
      });
    }
  } else if (options.ranges !== undefined) {
    const rangeEntries = Object.entries(options.ranges);

    commentIds = rangeEntries.map(([id]) => id);
    ranges = rangeEntries.map(([, range]) =>
      savedRangeOrNull(range, document, authority.schema)
    );
  }

  for (const [to, migration] of chain) {
    const before = document;
    const label = `Document migration step ${to} document`;
    const result = readDocumentRecord(
      migration({
        document: before,
        from: to - 1,
        legacy,
        target: authority.target,
        to,
      }),
      STEP_RESULT_FIELDS,
      (issue: EditorRecordIssue): never => {
        const stepLabel = `Document migration step ${to} result`;

        switch (issue.kind) {
          case 'field': {
            throw new TypeError(
              `${stepLabel} field "${issue.field}" is not supported.`
            );
          }
          case 'missing': {
            throw new TypeError(
              `${stepLabel} field "${issue.field}" is required.`
            );
          }
          case 'json':
          case 'record': {
            throw new TypeError(`${stepLabel} must be a plain data object.`);
          }
        }
      }
    );

    const mapper = result.mapSelection;
    const mapRangesFn = result.mapRanges;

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

      if (!isPlainRecord(nextLegacy)) {
        throw new Error(
          `Document migration step ${to} legacy must be an object.`
        );
      }
      legacy = nextLegacy as DocumentMigrationLegacy;
    }

    let change: StructuralDocumentChange | undefined;
    const after = document;
    const changeOf = () => (change ??= computeDocumentChange(before, after));

    if (isConcreteSelection(selection)) {
      const original = selection;
      let hasMapped = false;
      let cachedMapped: Selection | null = null;
      const getMappedSelection = () => {
        if (!hasMapped) {
          cachedMapped = mapDetachedStepSelection(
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
      ranges = mapStepRanges(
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
    chain.length > 0 || commentIds !== undefined ? 'mint' : 'fill',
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

  // A null prototype keeps a thread id such as "__proto__" as its own key.
  const migratedAnchors: Record<string, CommentAnchor | Range | null> =
    Object.create(null);

  if (commentIds) {
    if (rawAnchorsMode && rawAnchorRanges) {
      commentIds.forEach((id, index) => {
        const rawRange = rawAnchorRanges[index];
        const valid =
          rawRange &&
          isPointValidInDoc(completed.document, rawRange.anchor) &&
          isPointValidInDoc(completed.document, rawRange.focus)
            ? rawRange
            : null;

        Object.defineProperty(migratedAnchors, id, {
          configurable: true,
          enumerable: true,
          value: valid,
          writable: true,
        });
      });
    } else {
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
  }

  const result = {
    applied: Object.freeze(chain.map(([to]) => to)),
    output,
    source,
    ...(commentIds ? { anchors: Object.freeze(migratedAnchors) } : {}),
  };

  Object.defineProperties(result, {
    doc: { enumerable: false, value: completed.document },
    migrated: { enumerable: false, value: chain.length > 0 },
    version: { enumerable: false, value: current.version },
  });

  return Object.freeze(result) as unknown as DocumentMigrationResult<
    undefined extends TAnchors ? TRanges : TAnchors,
    undefined extends TAnchors
      ? CommentAnchor
      : TAnchors extends CommentAnchors
        ? CommentAnchor
        : CommentAnchor | Range
  >;
}

/** Convenience helper upgrading a raw v53/v54 DocumentValue directly into vNext format. */
export function migrateV54ToVNext(doc: DocumentValue): DocumentValue {
  const { document } = migrateV54({ document: doc });

  return {
    ...document,
    meta: {
      ...document.meta,
      schemaFormat: 'platejs-vnext',
    },
  };
}
