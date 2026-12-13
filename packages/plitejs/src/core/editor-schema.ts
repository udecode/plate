import type {
  ContentSlice,
  Descendant,
  DescendantIn,
  AnyEditor as Editor,
  EditorDocumentValue,
  EditorElementBehavior,
  EditorSchemaAssertDocumentOptions,
  EditorSchemaElement,
  EditorSchemaProperty,
  EditorSchemaPropertyQuery,
  EditorSchemaUnknownRecordsPolicy,
  EditorSchemaVocabulary,
  EditorStateSchemaApi,
  Element,
  NamedRootKey,
  Node,
  Path,
  RootKey,
  Selection,
  Text,
  Value,
} from '../interfaces';
import { ElementApi, NodeApi, TextApi } from '../interfaces';
import type { EditorJsonValue } from '../interfaces/json';
import type {
  EditorSchemaIdentity,
  PropertyValueDescriptor,
  SchemaPropertyHandle,
  SchemaPropertyLandingPolicy,
  SchemaTarget,
} from '../interfaces/schema';
import { failInvariant } from '../internal/fail-invariant';
import { getDefined } from '../internal/get-defined';
import {
  assertDocumentRootKey,
  isDocumentRootKey,
  readDocumentRootChildren,
  readNamedRootChildren,
} from '../internal/root-location';
import {
  getInternalDocumentChangeEntries,
  getInternalDocumentChangeRecords,
  getInternalDocumentRootChange,
  getV4RecordSteps,
  type DocumentChange,
  valueRootIndex,
  valueRootNodes,
} from './change/document-change';
import {
  DocumentIndex,
  type NodeList,
  rootIndexOf,
} from './change/document-index';
import { jsonEqual } from './change/json';
import {
  isFrozenWithRoots,
  lazyRootOf,
  visitRootNames,
} from './change/lazy-root';
import type { DocumentPropertyContext, RootChange } from './change/root-change';
import type { JsonNode } from './change/tokens';
import { normalizeSetValues } from './change/transform';
import { assertRecordMetaSet } from './change/v4/record-steps';
import { V4_RECORD_META_SET, V4_REGISTER_SET } from './change/v4/types';
import {
  cloneFrozen,
  freezeOwnedJsonValue,
  isOwnedJsonValue,
  isStructurallyImmutable,
  rememberDocumentNode,
} from './clone';
import { completeContent } from './content-completion';
import { ContentSlice as ContentSliceValue } from './content-slice';
import { getPropertyDefault } from './default-storage';
import {
  type DocumentAdmission,
  documentAdmissionPoint,
  onlyDocumentAdmission,
} from './document-admission';
import {
  createCompiledDocumentFitterDelegate,
  type FitDocumentOptions,
  type FitDocumentPositions,
  type FittedDocumentPositions,
  schemaHasCustomValidator,
} from './document-fit';
import {
  getEditorDocumentShapeIssueMessage,
  readEditorDocument,
  type EditorDocumentShapeIssue,
} from './document-shape';
import {
  copyCompiledEditorSchemaApi,
  getCompiledEditorSchemaFromApi,
  registerCompiledEditorSchemaApi,
} from './editor-runtime';
import { loadElementIds } from './element-id';
import {
  countElementOwnedRootBuilds,
  ensureElementOwnedRootIndex,
  findElementOwnedRootOwnerPath,
  forgetElementOwnedRootBuilds,
  getElementOwnedRootGrammarBindings,
  getElementOwnedRootGrammarEntries,
  getChangedElementOwnedRootKeys,
  getElementOwnedRootIssues,
  getElementOwnedRootKeys,
  getIntroducedElementOwnedRootIssues,
  rebaseElementOwnedRootIndex,
  schemaDeclaresSetRoots,
  type ElementOwnedRootBinding,
  type ElementOwnedRootGrammarEntry,
  type ElementOwnedRootIndex,
  type ElementOwnedRootIssue,
} from './element-owned-root-index';
import { lowerEditorElementType } from './owner-store';
import { assertCompatiblePostFitAdmission } from './persisted-compat';
import { assertSharedStateRecordSet } from './persisted-document';
import {
  getRegistryContributions,
  getPluginRegistry,
  type PluginRegistry,
} from './plugin-registry';
import { profileCoreDuration } from './profiling';
import { verdictOf } from './property-validity';
import {
  evaluateSchemaCanWrap,
  getActiveSchemaDefaultRoot,
  getEditorDocumentValue,
  withActiveSchemaReadScope,
} from './public-state';
import {
  validateRecordAgainstSet,
  validateRecordPatchDelta,
} from './record-schema';
import {
  getRecordSetVersion,
  getValueRecords,
  readRecord,
  recordSetIds,
} from './record-store';
import { assertValidElementId, isValidElementId } from './reserved-element-id';
import {
  emptyIndexedDocument,
  type OrphanedRootsInput,
  orphanedRoots,
  schemaHasContentRoots,
} from './root-ownership';
import {
  type CompiledEditorSchema,
  type CompiledSchemaContentProgram,
  type CompiledSchemaProperty,
  type CompiledSchemaTargetContext,
  createSchemaMismatchError,
  getCompiledPropertyCandidates,
  hasIncompatiblePersistedRepair,
  isWildcardSchemaRootName,
  matchesCompiledSchemaTarget,
  resolveCompiledSchemaProperty,
  resolveCompiledSchemaRoot,
  textPropertyExpandOf,
  toCompiledNodeContext,
  toCompiledTargetContext,
  unwrittenAs,
} from './schema-compiler';
import { matchesPropertyScalarKind } from './schema-compiler/property-kind';
import {
  createEditorSchemaValidationError,
  EditorSchemaValidationError,
  formatUnknownElementTypeMessage,
  type EditorSchemaValidationLocation,
} from './schema-validation';
import {
  createCompiledSliceFitterDelegate,
  type InternalSliceFitOptions,
  type InternalSlicePlacementFit,
  type InternalSlicePlacementsFitOptions,
  type InternalSlicePlacementsFitResult,
  type SliceFitRuntimeTargetOptions,
} from './slice-fit/compiled-slice-fitter';
import {
  type EditorSchemaFitReport,
  type EditorSchemaRepair,
  type RepresentationRepairEvent,
  type RepresentationRepairSink,
  type RootCanonicalizationPass,
  schemaModelLocation,
  schemaRepair,
} from './slice-fit/fit-report';
import type { FitInputPaths } from './slice-fit/provenance';
import { getCurrentUpdateTags } from './update-context';
import {
  areEditorJsonValuesEqual,
  assertEditorJsonValue,
  snapshotEditorJsonValue,
} from './value-codec';
import { countCoreWork } from './work';

/**
 * Asked only for a value its new place cannot hold: whether the node at
 * `path`, relative to the children being canonicalized, carried `key` from
 * a place that left it out, so the pass drops it.
 *
 * @internal
 */
type CarriedPropertyHook = (
  path: readonly number[],
  node: Readonly<Record<string, unknown>>,
  key: string,
  forbidsContentMarks?: boolean
) => boolean;

/**
 * A required property that nothing supplies. Only `createDeclarativeAndFill`
 * and `canonicalizeDeclarativePropertyRecord` without a `validationLocation`
 * throw it, so `refuseMissingProperty` returns `null` for it alone, and every
 * other failure still throws, a `missing-property` error from validation or
 * one from a generator included.
 */
class MissingPropertyError extends EditorSchemaValidationError {
  constructor(
    diagnostics: ConstructorParameters<typeof EditorSchemaValidationError>[0]
  ) {
    super(diagnostics);
    this.name = 'MissingPropertyError';
  }
}

const refuseMissingProperty = <T>(build: () => T): T | null => {
  try {
    return build();
  } catch (error) {
    if (error instanceof MissingPropertyError) return null;
    throw error;
  }
};

/**
 * A build under a mask that needs a generated element value the mask
 * covers, which a resolver tells apart from every other build failure.
 *
 * @internal
 */
export class ElementGenerationMaskedError extends Error {
  override name = 'ElementGenerationMaskedError';

  constructor() {
    super('A build under masked element generation needs a generated value.');
  }
}

/**
 * The generators a build may not run: every one, the ones of the properties
 * a set names, or none.
 */
let masked: 'every' | ReadonlySet<object> | null = null;

const withMask = <T>(mask: 'every' | ReadonlySet<object>, read: () => T): T => {
  const outer = masked;

  masked =
    outer === 'every' || mask === 'every'
      ? 'every'
      : outer
        ? new Set([...outer, ...mask])
        : mask;
  try {
    return read();
  } finally {
    masked = outer;
  }
};

/**
 * Builds under `read` run no generator: one that needs a generated element
 * value throws `ElementGenerationMaskedError`, and one that needs a text
 * value throws a schema refusal.
 *
 * @internal
 */
export const withoutGeneration = <T>(read: () => T): T =>
  withMask('every', read);

/**
 * Builds under `read` run every generator but those of `properties`, and
 * throw `ElementGenerationMaskedError` where they need one of theirs.
 *
 * @internal
 */
export const withoutGenerationOf = <T>(
  properties: ReadonlySet<object>,
  read: () => T
): T => (properties.size === 0 ? read() : withMask(properties, read));

let draws: Readonly<{
  descriptor: PropertyValueDescriptor;
  draw: () => string;
}> | null = null;

/** @internal */
export const withPropertyDraws = <T>(
  descriptor: PropertyValueDescriptor,
  draw: () => string,
  read: () => T
): T => {
  const outer = draws;

  draws = { descriptor, draw };
  try {
    return read();
  } finally {
    draws = outer;
  }
};

/**
 * A `MissingPropertyError` from a generator's own schema build, such as
 * `schema.create`, fails the outer build instead of refusing it.
 */
const generatePropertyValue = (
  property: Readonly<{ descriptor: PropertyValueDescriptor }>,
  placement: 'element' | 'text'
) => {
  if (masked === 'every' ? placement === 'element' : masked?.has(property)) {
    throw new ElementGenerationMaskedError();
  }
  if (masked === 'every') {
    throw new EditorSchemaValidationError(
      'An export cannot generate a property value.'
    );
  }
  if (draws?.descriptor === property.descriptor) return draws.draw();

  countCoreWork('generatorDraws');
  try {
    return property.descriptor.generate?.();
  } catch (error) {
    throw error instanceof MissingPropertyError
      ? new EditorSchemaValidationError(error.diagnostics, { cause: error })
      : error;
  }
};

type TextLandingPlace = Readonly<{
  path: Path;
  root: RootKey;
  value: EditorDocumentValue;
}>;

/** @internal */
export type DocumentRead = Readonly<{
  rootChildren: (root: RootKey) => readonly unknown[] | undefined;
  value: () => EditorDocumentValue;
}>;

/**
 * Schema implementation used only by the slice transaction owner.
 *
 * @internal
 */
export type InternalEditorSchemaApi<V extends Value = Value> =
  EditorStateSchemaApi<V> & {
    canContain: (parent: Element, child: Descendant) => boolean;
    canContainAt: (
      parent: Element | null,
      child: Descendant,
      index: number,
      root?: RootKey
    ) => boolean;
    canContainAtRoot: (child: Descendant, root?: RootKey) => boolean;
    canWrapChildren: (
      parent: Element | null,
      wrapper: Element,
      index?: number,
      root?: RootKey
    ) => boolean;
    holdsElementChildren: (
      parent: Element,
      children: readonly Descendant[],
      options?: Readonly<{ ancestors?: readonly Element[]; root?: RootKey }>
    ) => boolean;
    emptyTextDrops: (
      at: Readonly<{
        ancestors: readonly Element[];
        parent: Element | undefined;
        root: RootKey;
      }>
    ) => ((key: string, value: unknown) => boolean) | undefined;
    fitReportSink: (root: RootKey) => RepresentationRepairSink | undefined;
    /**
     * Build an element in its canonical empty form at a site: `ancestors` are
     * the elements it will sit in, immediate parent first.
     */
    createAt: (
      type: string,
      properties: Readonly<Record<string, unknown>> | undefined,
      site: Readonly<{ ancestors: readonly Element[]; root: RootKey }>
    ) => Element;
    /**
     * `createDefaultChild`, except that a default with a required property
     * nothing supplies is `null` instead of an error.
     */
    tryCreateDefaultChild: EditorStateSchemaApi<V>['createDefaultChild'];
    /**
     * Whether `fit` can land before child `at` of `children`, the children of
     * `parent` (null for a root), once the `removing` indexes leave. Checks the
     * content prefix, the landed positions and `max` on the children after the
     * transfer; `strict` checks landed blocks without the derived schema's
     * unknown-element allowance. A nested parent without a compiled content
     * program refuses.
     */
    canPlaceAt: (
      parent: Element | null,
      children: readonly Descendant[],
      fit: readonly Descendant[],
      at: number,
      options?: Readonly<{
        removing?: readonly number[];
        root?: RootKey;
        strict?: boolean;
      }>
    ) => boolean;
    /**
     * `canPlaceAt` at a slot path of `root`'s current document, except that a
     * non-void parent without a compiled content program enforces block-vs-inline
     * non-mixing over the post-removal child list. A missing parent refuses.
     */
    canPlaceAtPath: (
      at: Path,
      fit: readonly Descendant[],
      options?: Readonly<{ removing?: readonly number[]; root?: RootKey }>
    ) => boolean;
    /** Register one trusted immutable document installed by the runtime owner. */
    adoptDocumentBaseline: (value: EditorDocumentValue) => void;
    /** Validate any unvalidated roots of a projected document baseline. */
    ensureDocumentBaseline: (value: EditorDocumentValue) => void;
    cachedRootCounts: () => Readonly<{ frozen: number; ownership: number }>;
    /** Fit an external document and preserve one explicit selection through it. */
    fitDocumentWithSelection: <TValue extends Value>(
      value: EditorDocumentValue<TValue>,
      options: Readonly<{
        report?: boolean;
        root: RootKey;
        selection: NonNullable<Selection>;
      }>
    ) => Readonly<{
      document: EditorDocumentValue<V>;
      repairs?: readonly EditorSchemaRepair[];
      selection: NonNullable<Selection>;
    }>;
    fitDocument: <TValue extends Value>(
      value: EditorDocumentValue<TValue>,
      options?: FitDocumentOptions
    ) => EditorDocumentValue<V>;
    fitDocumentAndMapPositions: <TValue extends Value>(
      value: EditorDocumentValue<TValue>,
      options: FitDocumentPositions
    ) => FittedDocumentPositions<V>;
    /** Fit an external document and retain its committed semantic repairs. */
    fitDocumentWithReport: <TValue extends Value>(
      value: EditorDocumentValue<TValue>,
      options?: FitDocumentOptions
    ) => EditorSchemaFitReport<V>;
    /** Validate one detached slice without applying destination grammar. */
    assertContentSliceForSchema: (
      slice: unknown
    ) => asserts slice is ContentSlice<V>;
    canonicalizeTextPropertiesAt: (
      properties: Readonly<Record<string, unknown>>,
      path: Path,
      root?: RootKey,
      preferredKey?: string,
      /** The document `path` reads, the editor's own by default. */
      value?: EditorDocumentValue
    ) => Readonly<Record<string, unknown>>;
    /**
     * `canonicalizeTextPropertiesAt` for a text whose parent and ancestors
     * are given by type, nearest first, for a tree that is not the document.
     */
    canonicalizeTextPropertiesIn: (
      properties: Readonly<Record<string, unknown>>,
      types: readonly string[],
      root?: RootKey,
      preferredKey?: string
    ) => Readonly<Record<string, unknown>>;
    canonicalizeChildren: (
      children: readonly Descendant[],
      root: RootKey,
      ancestors: readonly Element[],
      dropMisplaced: boolean,
      baseline?: Readonly<{
        document: DocumentIndex;
        path: readonly number[];
        from: number;
        afterLength: number;
      }>,
      carried?: CarriedPropertyHook,
      skipChildrenNodes?: ReadonlySet<object>
    ) => readonly Descendant[];
    copyChildren: (
      children: readonly Descendant[],
      root: RootKey,
      ancestors?: readonly Element[]
    ) => readonly Descendant[];
    carryChildren: InternalEditorSchemaApi['copyChildren'];
    copyIfCarrying: InternalEditorSchemaApi['copyChildren'];
    /**
     * Throws an `EditorSchemaValidationError` unless `children`, placed
     * under `ancestors`, nearest first, in `root`, are valid with every
     * descendant: types, properties with their validators, and content.
     */
    validateChildrenAt: (
      children: readonly Descendant[],
      root: RootKey,
      ancestors: readonly Element[]
    ) => void;
    copyNodeAt: (node: Descendant, path: Path, root?: RootKey) => Descendant;
    acceptsPropertyValue: (
      descriptor: PropertyValueDescriptor,
      value: unknown
    ) => boolean;
    isOpaqueUnknownElement: (element: Element) => boolean;
    carryNodeAt: InternalEditorSchemaApi['copyNodeAt'];
    placeElementAt: (
      source: Element,
      options: Readonly<{ at: Path; root?: RootKey | undefined }>
    ) => Element | null;
    elementPropertiesForSplitAt: (
      element: Element,
      path: Path,
      root?: RootKey,
      children?: NodeList<Descendant>
    ) => Readonly<Record<string, unknown>>;
    elementPropertiesForSplitUnder: (
      element: Element,
      ancestors: readonly Element[],
      root?: RootKey
    ) => Readonly<Record<string, unknown>>;
    /**
     * Whether the element a split of `source` at `path` continues into,
     * written as `continuation`, keeps property `key` with `value`: the split
     * keeps it, the continuation's slot does not fix it and, when placement
     * changed the continuation's type, the type change keeps it. An
     * `undefined` value asks about the key alone. `children` is the root
     * `path` is in, for a draft that has moved away from the editor's
     * document.
     */
    elementSplitKeepsAt: (
      source: Element,
      continuation: Element,
      options: Readonly<{
        children: NodeList<Descendant>;
        path: Path;
        root: RootKey;
      }>
    ) => (key: string, value: unknown) => boolean;
    elementSplitKeepsIn: (
      source: Element,
      continuation: Element,
      options: Readonly<{
        continuationAncestors: readonly Element[];
        continuationIndex: number;
        root: RootKey;
        sourceAncestors: readonly Element[];
      }>
    ) => (key: string, value: unknown) => boolean;
    elementDeclaredPropertiesIn: (
      element: Element,
      options: Readonly<{ ancestors: readonly Element[]; root: RootKey }>
    ) => ReadonlyMap<string, unknown>;
    /**
     * `element` as changing its type to `type` at `path` leaves it: `type`
     * set, each of its own properties the change keeps with its validated
     * value, and each direct text child cut down to the properties it keeps.
     * Element children pass through. Returns `element` itself when `type` is
     * already its type, and a text child that loses nothing as the same
     * object.
     */
    elementForTypeChangeAt: (
      element: Element,
      type: string,
      path: Path,
      root: RootKey
    ) => Element;
    /**
     * The properties an empty text holding `properties` keeps at the text
     * place `at`. Each property whose target or value the place refuses
     * drops, a property the schema does not declare stays, and a canonical
     * default fills in unless the text stored at `at` holds another value.
     * No generated value is added. Throws when the place requires a property
     * that no kept property, default or generator supplies. Returns
     * `properties` itself when nothing changes.
     */
    landTextPropertiesAt: (
      properties: Readonly<Record<string, unknown>>,
      at: TextLandingPlace
    ) => Readonly<Record<string, unknown>>;
    landNodePropertiesAt: (
      change: Readonly<{
        properties: Readonly<Record<string, unknown>>;
        retype?: Readonly<{ type: string } & Record<string, unknown>>;
      }>,
      path: Path,
      root?: RootKey
    ) => Readonly<Record<string, unknown>>;
    /**
     * The properties, `type` included, that reset gives `element` at `at`
     * when it converts it to its slot's default: what the type change keeps,
     * the slot's own properties, and defaults or generated values for the
     * rest. A block already of that type also keeps each property that no
     * default or generator could restore. `null` when the slot has no
     * element default, when the default lacks a required property nothing
     * supplies, or when a type change leaves the block's content without one.
     */
    elementPropertiesForResetAt: (
      element: Element,
      at: Path,
      root?: RootKey
    ) => Partial<Element> | null;
    elementPropertyLanding: (
      element: Element,
      key: string,
      ancestors: readonly Element[],
      root: RootKey
    ) => SchemaPropertyLandingPolicy;
    fit: (slice: ContentSlice, options: InternalSliceFitOptions) => boolean;
    fitClosedBlock: (
      block: Element,
      options: Readonly<{ at: Path; root?: RootKey }>
    ) => Element | null;
    fitPlacements: (
      placements: readonly InternalSlicePlacementFit[],
      options: InternalSlicePlacementsFitOptions
    ) => InternalSlicePlacementsFitResult;
    fitContent: (
      slice: ContentSlice,
      options: Readonly<{ parent: Element; root?: RootKey }>
    ) => readonly Descendant[] | null;
    assertContentRoot: (value: EditorDocumentValue, root: RootKey) => void;
    fitDocumentRaw: <TValue extends Value>(
      input: EditorDocumentValue<TValue>
    ) => EditorDocumentValue<V>;
    fitDocumentRawWithReport: <TValue extends Value>(
      input: EditorDocumentValue<TValue>
    ) => EditorSchemaFitReport<V>;
    verifyCompatiblePersistedLoad: <TResult>(
      source: EditorSchemaIdentity,
      run: () => Readonly<{
        completed: EditorDocumentValue;
        fitted: EditorDocumentValue;
        inputRecords?: unknown;
        repaired: EditorDocumentValue;
        repairs?: ReadonlyArray<{ code: string; impact: string }>;
        result: TResult;
      }>
    ) => TResult;
    getElementContent: (type: string) => CompiledSchemaContentProgram | null;
    getElementOwnedRoots: (element: Element) => ReadonlyArray<
      Readonly<{
        content: CompiledSchemaContentProgram;
        ownership: import('../interfaces/schema').SchemaContentRootOwnership;
        root: NamedRootKey;
        slot: string;
      }>
    >;
    getOrphanedElementOwnedRoots: (
      input: OrphanedRootsInput
    ) => readonly NamedRootKey[];
    /**
     * Whether `root` is a content root whose owner declares
     * `structure: { kind: 'set' }`.
     */
    isSetRoot: (root: RootKey, read: DocumentRead) => boolean;
    holdsSetRoot: (type: string) => boolean;
    declaresSetRoots: () => boolean;
    findRootOwner: (
      root: RootKey,
      value: EditorDocumentValue
    ) => Readonly<{ path: Path; root: RootKey }> | null;
    readContentRootOwnerRoots: (
      value: EditorDocumentValue
    ) => ReadonlyMap<RootKey, readonly RootKey[]>;
    /** The grammars the blocks of `value` that name `root` declare for it. */
    readRootGrammars: (
      root: RootKey,
      value: EditorDocumentValue
    ) => ReadonlyArray<
      Readonly<{
        content: CompiledSchemaContentProgram;
        ownership: import('../interfaces/schema').SchemaContentRootOwnership;
      }>
    >;
    indexConstructedRoot: (
      input: Readonly<{
        after: DocumentIndex;
        before: DocumentIndex;
        change?: RootChange;
        root: RootKey;
      }>
    ) => void;
    getRootContent: (
      root?: RootKey,
      value?: EditorDocumentValue
    ) => CompiledSchemaContentProgram | null;
    holdsRootContent: (
      root: RootKey,
      children: readonly Descendant[],
      content: CompiledSchemaContentProgram
    ) => boolean;
    getTextPropertyAt: (
      key: string,
      path: Path,
      root?: RootKey
    ) => CompiledSchemaProperty | null;
    isTextPropertyAllowedAt: (
      key: string,
      path: Path,
      root?: RootKey,
      /** The document `path` reads, the editor's own by default. */
      value?: EditorDocumentValue
    ) => boolean;
    isSetValuedProperty: (
      node: JsonNode,
      key: string,
      context: DocumentPropertyContext
    ) => boolean;
    mergeTextPropertyAt: (
      key: string,
      previous: unknown,
      next: unknown,
      path: Path,
      root?: RootKey
    ) => unknown;
    textPropertiesForSplitAt: (
      text: Text,
      path: Path,
      root?: RootKey
    ) => Readonly<Record<string, unknown>>;
    validateTextPropertiesAtValue: (
      properties: Readonly<Record<string, unknown>>,
      path: Path,
      value: EditorDocumentValue,
      root?: RootKey
    ) => void;
    /** Validate one canonical change whose immutable baseline already has authority. */
    validateDocumentChange: (input: DocumentChangeValidationInput) => void;
    checkDocumentChange: (input: DocumentChangeValidationInput) => void;
    assertRecordChangeValid: (
      after: EditorDocumentValue,
      change: DocumentChange,
      options?: Readonly<{ allowUnknownRecords?: boolean }>
    ) => void;
    assertRecordSetsDeclared: (sets: Iterable<string>) => void;
  };

type DocumentChangeValidationInput = Readonly<{
  after: EditorDocumentValue;
  allowUnknownRecords?: boolean;
  before: EditorDocumentValue;
  change: DocumentChange;
  indexedAfter: ReadonlyMap<string, DocumentIndex>;
  indexedBefore: ReadonlyMap<string, DocumentIndex>;
}>;

const nodePropertiesEqual = (
  left: Readonly<Record<string, unknown>>,
  right: Readonly<Record<string, unknown>>,
  contentKey: 'children' | 'text',
  rightKeys: readonly string[]
) => {
  const leftKeys = Object.keys(left);

  if (
    leftKeys.length - (Object.hasOwn(left, contentKey) ? 1 : 0) !==
    rightKeys.length
  ) {
    return false;
  }
  for (const key of rightKeys) {
    if (!Object.hasOwn(left, key) || !jsonEqual(left[key], right[key])) {
      return false;
    }
  }

  return true;
};

export const contentProgramsEqual = (
  left: CompiledSchemaContentProgram | null,
  right: CompiledSchemaContentProgram | null
): boolean =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.allowsText === right.allowsText &&
    left.allowsUnknownElements === right.allowsUnknownElements &&
    left.min === right.min &&
    left.max === right.max &&
    left.allowedElementTypes.size === right.allowedElementTypes.size &&
    [...left.allowedElementTypes].every((type) =>
      right.allowedElementTypes.has(type)
    ) &&
    jsonEqual(left.defaultPlan, right.defaultPlan) &&
    jsonEqual(left.prefix, right.prefix) &&
    contentProgramsEqual(left.remainder ?? null, right.remainder ?? null));

const CONFLICTING_TEXT_KEY_INDEX = new WeakMap<
  CompiledEditorSchema['properties'],
  Readonly<{
    exact: ReadonlySet<string>;
    prefixes: readonly string[];
  }>
>();

const getConflictingTextKeyIndex = (
  properties: CompiledEditorSchema['properties']
) => {
  let cached = CONFLICTING_TEXT_KEY_INDEX.get(properties);

  if (cached) return cached;

  const conflictingIds = new Set<string>();

  for (const [id, conflicts] of properties.conflictsByPropertyId) {
    if (conflicts.size === 0) continue;
    conflictingIds.add(id);
    for (const conflictId of conflicts) {
      conflictingIds.add(conflictId);
    }
  }

  const exact = new Set<string>();
  const prefixes: string[] = [];

  if (conflictingIds.size > 0) {
    const { exact: exactLookup, prefixes: prefixLookup } =
      properties.lookup.text;

    for (const [key, ids] of exactLookup) {
      for (const id of ids) {
        if (conflictingIds.has(id)) {
          exact.add(key);
          break;
        }
      }
    }
    for (const entry of prefixLookup) {
      for (const id of entry.propertyIds) {
        if (conflictingIds.has(id)) {
          prefixes.push(entry.prefix);
          break;
        }
      }
    }
  }

  cached = Object.freeze({
    exact,
    prefixes: Object.freeze(prefixes),
  });
  CONFLICTING_TEXT_KEY_INDEX.set(properties, cached);

  return cached;
};

const canonicalizeCompiledExclusiveTextProperties = (
  schema: CompiledEditorSchema,
  source: Readonly<Record<string, unknown>>,
  context: CompiledSchemaTargetContext,
  preferredKey?: string
) => {
  if (schema.properties.conflictsByPropertyId.size === 0) return source;

  const conflictIndex = getConflictingTextKeyIndex(schema.properties);

  if (conflictIndex.exact.size === 0 && conflictIndex.prefixes.length === 0) {
    return source;
  }

  let conflictingKeyCount = 0;

  for (const key in source) {
    if (key === 'text' || !Object.hasOwn(source, key)) continue;
    let matchesConflict = conflictIndex.exact.has(key);

    if (!matchesConflict && conflictIndex.prefixes.length > 0) {
      for (const prefix of conflictIndex.prefixes) {
        if (key.startsWith(prefix)) {
          matchesConflict = true;
          break;
        }
      }
    }
    if (matchesConflict) {
      conflictingKeyCount += 1;
      if (conflictingKeyCount > 1) break;
    }
  }
  if (conflictingKeyCount <= 1) return source;

  const entries = Object.entries(source).map(([key, value]) => ({
    key,
    property: resolveCompiledSchemaProperty(schema, 'text', key, context),
    value,
  }));
  const preferredId = preferredKey
    ? resolveCompiledSchemaProperty(schema, 'text', preferredKey, context)?.id
    : undefined;
  const acceptedIds = new Set<string>();
  const acceptedKeys = new Set<string>();

  for (const entry of [...entries].sort((left, right) => {
    const leftPreferred = left.property?.id === preferredId ? 0 : 1;
    const rightPreferred = right.property?.id === preferredId ? 0 : 1;

    return (
      leftPreferred - rightPreferred ||
      (left.property?.id ?? left.key).localeCompare(
        right.property?.id ?? right.key
      ) ||
      left.key.localeCompare(right.key)
    );
  })) {
    const { property } = entry;
    const active =
      property && unwrittenAs(property.descriptor, entry.value) !== 'left-out';

    if (
      active &&
      [...acceptedIds].some((acceptedId) =>
        schema.properties.conflictsByPropertyId
          .get(acceptedId)
          ?.has(property.id)
      )
    ) {
      continue;
    }
    acceptedKeys.add(entry.key);
    if (active) acceptedIds.add(property.id);
  }

  if (acceptedKeys.size === entries.length) return source;

  return Object.freeze(
    Object.fromEntries(
      entries.flatMap(({ key, value }) =>
        acceptedKeys.has(key) ? [[key, value]] : []
      )
    )
  );
};

const getTextPropertyInParent = (
  schema: CompiledEditorSchema,
  key: string,
  parentContext: CompiledSchemaTargetContext | null
) => {
  if (parentContext) {
    return resolveCompiledSchemaProperty(schema, 'text', key, parentContext);
  }
  const candidates = getCompiledPropertyCandidates(schema, 'text', key);

  return candidates.length === 1 ? candidates[0] : null;
};

const getCompiledEmptyTextDrops = (
  schema: CompiledEditorSchema | null,
  context: CompiledSchemaTargetContext
) => {
  if (
    schema?.elements.byType.get(context.type)?.behavior.void ||
    (schema?.closedLocalWrites && !schema.elements.byType.has(context.type))
  ) {
    return undefined;
  }

  return (key: string, value: unknown) => {
    const property =
      schema &&
      getTextPropertyInParent(schema, key, context.type ? context : null);

    if (!property) return true;

    const { descriptor } = property;

    return !(
      property.role === 'metadata' ||
      descriptor.required ||
      descriptor.generate !== undefined ||
      (Object.hasOwn(descriptor, 'default') &&
        areEditorJsonValuesEqual(descriptor.default, value))
    );
  };
};

type SchemaPropertyBuckets = Readonly<{
  elementDefaultedByType: Map<string, readonly CompiledSchemaProperty[]>;
  elementRequiredByType: Map<string, readonly CompiledSchemaProperty[]>;
  textDefaultedByParentType: Map<string, readonly CompiledSchemaProperty[]>;
  textRequiredByParentType: Map<string, readonly CompiledSchemaProperty[]>;
}>;

const SCHEMA_PROPERTY_BUCKETS = new WeakMap<
  CompiledEditorSchema,
  SchemaPropertyBuckets
>();

const buildPropertyBuckets = (
  schema: CompiledEditorSchema,
  allowedByType: ReadonlyMap<string, Iterable<string>>,
  predicate: (property: CompiledSchemaProperty) => boolean
) => {
  const result = new Map<string, readonly CompiledSchemaProperty[]>();

  for (const [type, allowedIds] of allowedByType) {
    let matched: CompiledSchemaProperty[] | null = null;

    for (const id of allowedIds) {
      const property = schema.properties.byId.get(id);

      if (
        !property ||
        typeof property.key !== 'string' ||
        !predicate(property)
      ) {
        continue;
      }
      matched ??= [];
      matched.push(property);
    }
    if (matched) result.set(type, matched);
  }

  return result;
};

const getSchemaPropertyBuckets = (
  schema: CompiledEditorSchema
): SchemaPropertyBuckets => {
  let buckets = SCHEMA_PROPERTY_BUCKETS.get(schema);

  if (!buckets) {
    const isDefaulted = (property: CompiledSchemaProperty) =>
      (Object.hasOwn(property.descriptor, 'default') ||
        property.descriptor.generate !== undefined) &&
      !property.descriptor.omitDefault;
    const isRequired = (property: CompiledSchemaProperty) =>
      property.descriptor.required;

    buckets = {
      elementDefaultedByType: buildPropertyBuckets(
        schema,
        schema.properties.elementAllowedByType,
        isDefaulted
      ),
      elementRequiredByType: buildPropertyBuckets(
        schema,
        schema.properties.elementAllowedByType,
        isRequired
      ),
      textDefaultedByParentType: buildPropertyBuckets(
        schema,
        schema.properties.textAllowedByParentType,
        isDefaulted
      ),
      textRequiredByParentType: buildPropertyBuckets(
        schema,
        schema.properties.textAllowedByParentType,
        isRequired
      ),
    };
    SCHEMA_PROPERTY_BUCKETS.set(schema, buckets);
  }

  return buckets;
};

const fillDefaultedProperties = (
  schema: CompiledEditorSchema,
  placement: 'element' | 'text',
  context: CompiledSchemaTargetContext,
  output: Record<string, unknown>,
  valueOf: (property: CompiledSchemaProperty, key: string) => unknown
) => {
  const buckets = getSchemaPropertyBuckets(schema);
  const candidates =
    placement === 'element'
      ? buckets.elementDefaultedByType.get(context.type)
      : buckets.textDefaultedByParentType.get(context.type);

  if (!candidates) return;

  for (const property of candidates) {
    const key = property.key as string;

    if (
      Object.hasOwn(output, key) ||
      !matchesCompiledSchemaTarget(schema, property.target, context)
    ) {
      continue;
    }
    output[key] = valueOf(property, key);
  }
};

/** @internal */
export const readEmptyText = (
  schema: CompiledEditorSchema,
  ancestors: ReadonlyArray<Readonly<Record<string, unknown>>>,
  root?: string
): Readonly<Record<string, unknown>> | null => {
  const context = toCompiledNodeContext({ text: '' }, ancestors, root);
  const output: Record<string, unknown> = { text: '' };
  let generated = false;

  fillDefaultedProperties(schema, 'text', context, output, (property) => {
    generated ||= !!property.descriptor.generate;

    return property.descriptor.default;
  });

  return generated
    ? null
    : canonicalizeCompiledExclusiveTextProperties(schema, output, context);
};

export const canonicalizeCompiledTextProperties = <
  T extends Readonly<Record<string, unknown>>,
>(
  schema: CompiledEditorSchema,
  text: T,
  context: CompiledSchemaTargetContext
): T => {
  const drops =
    text.text === '' ? getCompiledEmptyTextDrops(schema, context) : undefined;
  const kept =
    drops &&
    Object.entries(text).filter(
      ([key, value]) => key === 'text' || !drops(key, value)
    );

  return canonicalizeCompiledExclusiveTextProperties(
    schema,
    kept && kept.length < Object.keys(text).length
      ? Object.fromEntries(kept)
      : text,
    context
  ) as T;
};

const getElementType = (element: { type?: unknown }) =>
  typeof element.type === 'string' && element.type.length > 0
    ? element.type
    : null;

const getValidationNodeType = (node: Descendant) =>
  NodeApi.isText(node) ? 'text' : (getElementType(node) ?? undefined);

const toSchemaValidationLocation = (
  root: RootKey,
  path: readonly number[],
  nodeType?: string,
  ancestors: readonly Element[] = []
): EditorSchemaValidationLocation => {
  const ancestorTypes = ancestors.flatMap((ancestor) => {
    const type = getElementType(ancestor);

    return type ? [type] : [];
  });

  return {
    ...(ancestorTypes.length > 0 ? { ancestorTypes } : {}),
    ...(nodeType === undefined ? {} : { nodeType }),
    ...(ancestorTypes[0] ? { parentType: ancestorTypes[0] } : {}),
    path,
    root: root === 'main' ? null : root,
  };
};

const canonicalizePropertyValue = (
  owner: string,
  descriptor: PropertyValueDescriptor,
  value: unknown
): EditorJsonValue => {
  let canonical: EditorJsonValue;

  if (descriptor.kind === 'set') {
    if (!Array.isArray(value)) {
      throw new EditorSchemaValidationError(`${owner} must be an array.`);
    }

    const itemDescriptor = (
      descriptor as PropertyValueDescriptor & {
        item: PropertyValueDescriptor;
      }
    ).item;

    canonical = normalizeSetValues(
      value.map((item) =>
        canonicalizePropertyValue(owner, itemDescriptor, item)
      )
    );
  } else {
    if (
      value === null ||
      typeof value === 'boolean' ||
      typeof value === 'string' ||
      (typeof value === 'number' &&
        Number.isFinite(value) &&
        !Object.is(value, -0))
    ) {
      canonical = value;
    } else {
      try {
        canonical = snapshotEditorJsonValue(value, owner) as EditorJsonValue;
      } catch {
        throw new EditorSchemaValidationError(
          `${owner} must encode to JSON-compatible data.`
        );
      }
    }

    if (!matchesPropertyScalarKind(descriptor, canonical)) {
      throw new EditorSchemaValidationError(
        `${owner} must be ${descriptor.kind}.`
      );
    }
  }

  return canonical;
};

/**
 * A fresh generated value for an element property, as building an element
 * would store it. Under a generation mask it throws as that build would.
 *
 * @internal
 */
export const generateElementPropertyValue = (
  property: Readonly<{ descriptor: PropertyValueDescriptor; key: unknown }>
): EditorJsonValue =>
  canonicalizePropertyValue(
    `Editor element property "${String(property.key)}"`,
    property.descriptor,
    generatePropertyValue(property, 'element')
  );

const validatePropertyValue = (
  owner: string,
  descriptor: PropertyValueDescriptor,
  value: unknown
) => {
  const canonical = canonicalizePropertyValue(owner, descriptor, value);
  const validateCanonical = (
    currentDescriptor: PropertyValueDescriptor,
    current: EditorJsonValue
  ): void => {
    if (currentDescriptor.kind === 'set') {
      const itemDescriptor = (
        currentDescriptor as PropertyValueDescriptor & {
          item: PropertyValueDescriptor;
        }
      ).item;

      for (const item of current as readonly EditorJsonValue[]) {
        validateCanonical(itemDescriptor, item);
      }
    }

    if (
      currentDescriptor.validate &&
      !verdictOf(currentDescriptor.validate, current)
    ) {
      throw new EditorSchemaValidationError(
        `${owner} fails custom property validation.`
      );
    }
  };

  validateCanonical(descriptor, canonical);

  return canonical;
};

export const acceptsPropertyValue = (
  descriptor: PropertyValueDescriptor,
  value: unknown
) => {
  try {
    validatePropertyValue('Editor property', descriptor, value);

    return true;
  } catch (error) {
    if (error instanceof ElementGenerationMaskedError) throw error;

    return false;
  }
};

const getDocumentRoot = (value: EditorDocumentValue, root: string) =>
  readDocumentRootChildren(value, root) ?? [];

const getDocumentRootNodes = (value: EditorDocumentValue, root: string) =>
  valueRootNodes(value, root) as NodeList<Descendant>;

const editorRootLabel = (root: string) =>
  root === 'main' ? 'primary root' : `root "${root}"`;

const getDescendant = (
  children: NodeList<Descendant>,
  path: readonly number[]
): Descendant | null => {
  let descendants = children;
  let node: Descendant | undefined;

  for (const index of path) {
    node = descendants.at(index);
    if (!node) return null;
    descendants = ElementApi.isElement(node) ? node.children : [];
  }

  return node ?? null;
};

const getElementAncestors = (
  children: NodeList<Descendant>,
  path: readonly number[],
  options: Readonly<{ includeTarget?: boolean }> = {}
) => {
  const ancestors: Element[] = [];
  const limit = options.includeTarget ? path.length : path.length - 1;

  for (let depth = 1; depth <= limit; depth++) {
    const node = getDescendant(children, path.slice(0, depth));

    if (ElementApi.isElement(node)) ancestors.unshift(node);
  }

  return ancestors;
};

const INTERNAL_BY_API = new WeakMap<object, InternalEditorSchemaApi>();
const REPRESENTATION_EDITOR_BY_API = new WeakMap<object, Editor>();
type ValidationAuthority = Readonly<{ owner: object; revision: number }>;
const VALIDATED_BY_SCHEMA = new WeakMap<object, Map<number, WeakSet<object>>>();
const validationSetFor = (authority: ValidationAuthority, create: boolean) => {
  let byRevision = VALIDATED_BY_SCHEMA.get(authority.owner);

  if (!byRevision) {
    if (!create) return undefined;
    byRevision = new Map();
    VALIDATED_BY_SCHEMA.set(authority.owner, byRevision);
  }
  let set = byRevision.get(authority.revision);

  if (!set && create) {
    set = new WeakSet();
    byRevision.set(authority.revision, set);
  }

  return set;
};
const isRootValidatedBy = (
  children: object,
  authority: ValidationAuthority
) => {
  const roots = validationSetFor(authority, false);

  if (!roots) return false;
  if (roots.has(children)) return true;

  return (
    children instanceof DocumentIndex &&
    children.builtValue !== undefined &&
    roots.has(children.builtValue)
  );
};
const markRootValidatedBy = (
  children: object,
  authority: ValidationAuthority
) => {
  validationSetFor(authority, true)?.add(children);
};
const DEEP_FROZEN_NODES = new WeakSet<object>();
const isDeepFrozenNode = (node: Descendant): boolean => {
  const owned: boolean = isOwnedJsonValue(node);

  if (owned || DEEP_FROZEN_NODES.has(node)) return true;
  if (
    !Object.isFrozen(node) ||
    (!NodeApi.isText(node) &&
      (!isStructurallyImmutable(node.children) ||
        !node.children.every(isDeepFrozenNode)))
  ) {
    return false;
  }
  DEEP_FROZEN_NODES.add(node);

  return true;
};
// Deep-frozen top-level nodes a document assertion validated, per compiled
// schema and root: their content cannot change and that schema's validators are
// deterministic, so a later document sharing them validates only new nodes. A
// rebound validator compiles a new schema even when its identity is equal.
const VALIDATED_ROOT_NODES = new WeakMap<object, WeakMap<object, RootKey>>();
const SCHEMA_COPY_MODE = new WeakMap<
  CompiledEditorSchema,
  'full' | 'none' | 'reserved-id-only'
>();
const REFERENCED_KEYS = new WeakMap<
  CompiledEditorSchema,
  ReadonlySet<string>
>();
const referencedKeysOf = (schema: CompiledEditorSchema) => {
  let keys = REFERENCED_KEYS.get(schema);

  if (!keys) {
    keys = new Set(
      [...schema.properties.byId.values()].flatMap(({ references }) =>
        references ? [references.key] : []
      )
    );
    REFERENCED_KEYS.set(schema, keys);
  }

  return keys;
};
const rootNodes = (document: DocumentIndex) =>
  document.nodes as NodeList<Descendant>;

export { getCompiledEditorSchemaFromApi };

/** @internal */
export const getInternalEditorSchemaFromApi = (
  schemaApi: EditorStateSchemaApi
) => getDefined(INTERNAL_BY_API.get(schemaApi));

/**
 * The editor `schemaApi` completes and canonicalizes content through, which
 * reads only that schema, so a detached schema completes with no live editor.
 *
 * @internal
 */
export const getRepresentationEditorFromApi = (
  schemaApi: EditorStateSchemaApi
) => getDefined(REPRESENTATION_EDITOR_BY_API.get(schemaApi));

/**
 * Return a schema API view whose `fitDocument` always mints permanent element
 * IDs while preserving every internal capability and WeakMap registration.
 *
 * @internal
 */
export const withMintingFitDocument = <V extends Value = Value>(
  schemaApi: InternalEditorSchemaApi<V>
): InternalEditorSchemaApi<V> => {
  const wrapped = Object.freeze(
    Object.create(schemaApi, {
      fitDocument: {
        configurable: false,
        enumerable: true,
        value: (input: EditorDocumentValue<V>) =>
          schemaApi.fitDocument(input, { elementIds: 'mint' }),
      },
    })
  ) as InternalEditorSchemaApi<V>;
  const internal = INTERNAL_BY_API.get(schemaApi);
  const representation = REPRESENTATION_EDITOR_BY_API.get(schemaApi);

  copyCompiledEditorSchemaApi(schemaApi, wrapped);
  if (internal) INTERNAL_BY_API.set(wrapped, internal);
  if (representation) REPRESENTATION_EDITOR_BY_API.set(wrapped, representation);

  return wrapped;
};

/** @internal */
export const placeElementAt = (
  schemaApi: EditorStateSchemaApi,
  source: Element,
  options: Readonly<{ at: Path; root?: RootKey | undefined }>
) => getInternalEditorSchemaFromApi(schemaApi).placeElementAt(source, options);

/** @internal */
export const canPlaceBlocksAtPath = (
  schemaApi: EditorStateSchemaApi,
  at: Path,
  fit: readonly Descendant[],
  options: Readonly<{ removing?: readonly number[]; root?: RootKey }> = {}
) => getInternalEditorSchemaFromApi(schemaApi).canPlaceAtPath(at, fit, options);

/** @internal */
export const landNodePropertiesAt = (
  schemaApi: EditorStateSchemaApi,
  change: Parameters<InternalEditorSchemaApi['landNodePropertiesAt']>[0],
  path: Path,
  options: Readonly<{ root?: RootKey }> = {}
) =>
  getInternalEditorSchemaFromApi(schemaApi).landNodePropertiesAt(
    change,
    path,
    options.root
  );

const EDITOR_SCHEMA_API_CACHE = new WeakMap<
  Editor,
  InternalEditorSchemaApi<any>
>();

export const createEditorSchema = <V extends Value = Value>(
  getEditor: () => Editor<V>,
  getRegistryInput?: () => PluginRegistry<any>,
  getDocumentInput?: () => EditorDocumentValue<V>,
  detached = false
): InternalEditorSchemaApi<V> => {
  const isDefaultLiveSchema =
    !detached &&
    getRegistryInput === undefined &&
    getDocumentInput === undefined;

  const liveEditor = isDefaultLiveSchema ? getEditor() : undefined;

  if (liveEditor) {
    const cached = EDITOR_SCHEMA_API_CACHE.get(liveEditor);

    if (cached) return cached as InternalEditorSchemaApi<V>;
  }

  const getRegistry =
    getRegistryInput ?? (() => getPluginRegistry(getEditor()));
  const getDocument =
    getDocumentInput ?? (() => getEditorDocumentValue(getEditor()));
  const withSchemaDocumentScope = <T>(
    root: RootKey | undefined,
    read: (effectiveRoot: RootKey) => T
  ): T => {
    if (root !== undefined) assertDocumentRootKey(root);
    if (detached) return read(root ?? 'main');

    const editor = getEditor();

    return withActiveSchemaReadScope(editor, () =>
      read(root ?? getActiveSchemaDefaultRoot(editor))
    );
  };
  const getDeclarativeSchema = () => {
    const registry = getRegistry().schemaContributions;

    return registry.compiled;
  };
  const allowsUndeclaredRecordSet = (
    set: string,
    schema: CompiledEditorSchema,
    unknownRecords?: EditorSchemaUnknownRecordsPolicy
  ) =>
    !set.startsWith('authored-') &&
    (unknownRecords === 'preserve' ||
      (unknownRecords === undefined && schema.closedLocalWrites));
  const assertDeclaredRecordSets = (
    sets: Iterable<string>,
    schema: CompiledEditorSchema,
    unknownRecords?: EditorSchemaUnknownRecordsPolicy
  ) => {
    let toleratedUndeclared = false;

    for (const set of sets) {
      if (set === V4_REGISTER_SET || set === V4_RECORD_META_SET) continue;
      const spec = schema.recordSets.get(set);

      if (!spec) {
        if (!allowsUndeclaredRecordSet(set, schema, unknownRecords)) {
          throw createEditorSchemaValidationError(
            'invalid-document',
            `Undeclared record set "${set}" in editor schema.`,
            toSchemaValidationLocation('main', [])
          );
        }
        if (!schema.closedLocalWrites) toleratedUndeclared = true;
        continue;
      }
      if (spec.scope === 'session') {
        throw createEditorSchemaValidationError(
          'invalid-document',
          `Session record set "${set}" cannot appear in persisted document records.`,
          toSchemaValidationLocation('main', [])
        );
      }
    }

    return toleratedUndeclared;
  };
  const assertRecordChangeValid = (
    after: EditorDocumentValue,
    change: DocumentChange,
    schema: CompiledEditorSchema,
    options?: Readonly<{ allowUnknownRecords?: boolean }>
  ) => {
    const rawRecords = getInternalDocumentChangeRecords(change);
    const recordSteps = getV4RecordSteps(change);
    const afterStore = getValueRecords(after);

    assertDeclaredRecordSets(rawRecords.keys(), schema);
    for (const [setName, entries] of rawRecords) {
      const spec = schema.recordSets.get(setName);

      if (!spec) continue;
      if (spec.mutable) {
        throw createEditorSchemaValidationError(
          'invalid-document',
          `Mutable record set "${setName}" requires patch_record steps, not raw record ops.`,
          toSchemaValidationLocation('main', [])
        );
      }
      const afterVer = getRecordSetVersion(afterStore, setName);

      for (const [id, json] of entries) {
        if (json === null) continue;
        const rec = readRecord(afterVer, id);

        if (rec) {
          try {
            validateRecordAgainstSet(spec, setName, id, rec, {
              preserveRemotePlain: schema.closedLocalWrites,
            });
          } catch (error) {
            throw createEditorSchemaValidationError(
              'invalid-document',
              error instanceof Error ? error.message : String(error),
              toSchemaValidationLocation('main', [])
            );
          }
        }
      }
    }

    for (const step of recordSteps) {
      if (step.recordSet === V4_REGISTER_SET) continue;
      const spec = schema.recordSets.get(step.recordSet);

      if (!spec) {
        if (
          options?.allowUnknownRecords === true &&
          schema.closedLocalWrites &&
          !step.recordSet.startsWith('authored-')
        ) {
          continue;
        }
        throw createEditorSchemaValidationError(
          'invalid-document',
          `Undeclared record set "${step.recordSet}" in editor schema.`,
          toSchemaValidationLocation('main', [])
        );
      }
      if (spec.scope === 'session') {
        throw createEditorSchemaValidationError(
          'invalid-document',
          `Session record set "${step.recordSet}" cannot appear in DocumentChange.`,
          toSchemaValidationLocation('main', [])
        );
      }
      if (!spec.mutable) {
        throw createEditorSchemaValidationError(
          'invalid-document',
          `Immutable record set "${step.recordSet}" does not admit patch_record steps.`,
          toSchemaValidationLocation('main', [])
        );
      }
      try {
        if (step.action === 'patch') {
          validateRecordPatchDelta(spec, step.recordSet, step.id, step.delta);
        }
        const rec = readRecord(
          getRecordSetVersion(afterStore, step.recordSet),
          step.id
        );

        if (rec) {
          validateRecordAgainstSet(spec, step.recordSet, step.id, rec);
        }
      } catch (error) {
        throw createEditorSchemaValidationError(
          'invalid-document',
          error instanceof Error ? error.message : String(error),
          toSchemaValidationLocation('main', [])
        );
      }
    }
  };
  const getValidationAuthority = (): ValidationAuthority => {
    const schema = getDeclarativeSchema();

    return schema
      ? {
          owner: schema.hasCustomValidators ? schema : schema.identityMeta,
          revision: schema.revision,
        }
      : { owner: getRegistry(), revision: getRegistry().schemaRevision };
  };

  type RuntimeTargetOptions = SliceFitRuntimeTargetOptions;
  type RuntimeTextTargetOptions = RuntimeTargetOptions &
    Readonly<{ parent?: Element | null }>;

  let publicViewSchema: CompiledEditorSchema | null = null;
  let publicElementViews = new Map<string, EditorSchemaElement>();
  let publicPropertyViews = new Map<string, EditorSchemaProperty>();
  const ensurePublicViews = (schema: CompiledEditorSchema) => {
    if (publicViewSchema === schema) return;

    publicViewSchema = schema;
    publicElementViews = new Map();
    publicPropertyViews = new Map();
  };

  const toPublicContent = (
    content: CompiledSchemaContentProgram
  ): NonNullable<EditorSchemaElement['content']> =>
    Object.freeze({
      allowedElementTypes: Object.freeze(
        [...content.allowedElementTypes].sort((left, right) =>
          left.localeCompare(right)
        )
      ),
      allowsText: content.allowsText,
      allowsUnknownElements: content.allowsUnknownElements,
      default:
        content.defaultPlan?.kind === 'text'
          ? 'text'
          : content.defaultPlan?.kind === 'element'
            ? Object.freeze({
                ...(content.defaultPlan.properties
                  ? { properties: content.defaultPlan.properties }
                  : {}),
                type: content.defaultPlan.type,
              })
            : null,
      max: content.max,
      min: content.min,
      ...(content.prefix ? { prefix: content.prefix } : {}),
      ...(content.remainder
        ? { remainder: toPublicContent(content.remainder) }
        : {}),
    });

  const resolveElementTypeInput = (type: string): string =>
    typeof type === 'string' || detached
      ? type
      : (lowerEditorElementType(getEditor(), type) as string);

  const getPublicElement = (type: string): EditorSchemaElement | null => {
    const resolvedType = resolveElementTypeInput(type);
    const schema = getDeclarativeSchema();

    if (!schema) return null;
    ensurePublicViews(schema);
    const known = publicElementViews.get(resolvedType);

    if (known) return known;
    const element = schema.elements.byType.get(resolvedType);

    if (!element) return null;
    const value: EditorSchemaElement = Object.freeze({
      behavior: element.behavior,
      content: element.content ? toPublicContent(element.content) : null,
      contentRoots: Object.freeze(
        Object.fromEntries(
          [...element.contentRoots].map(([slot, root]) => [
            slot,
            Object.freeze({
              content: toPublicContent(root.content),
              ownership: root.ownership,
              ...(root.structure ? { structure: root.structure } : {}),
            }),
          ])
        )
      ),
      groups: Object.freeze([...element.groups].sort()),
      propertyIds: Object.freeze([...element.propertyIds].sort()),
      slice: element.slice,
      structure: element.structure,
      type: resolvedType,
    });

    publicElementViews.set(resolvedType, value);

    return value;
  };

  const toPublicProperty = (
    property: CompiledSchemaProperty
  ): EditorSchemaProperty => {
    const known = publicPropertyViews.get(property.id);

    if (known) return known;
    const value: EditorSchemaProperty = Object.freeze({
      exclusive: property.exclusiveGroupIds,
      id: property.id,
      key: property.key,
      lifecycle: Object.freeze({
        ...property.lifecycle,
        expand:
          property.placement === 'text'
            ? textPropertyExpandOf(property.lifecycle)
            : null,
        landing: property.lifecycle.landing ?? 'preserve',
      }),
      merge: property.merge,
      placement: property.placement,
      role: property.role,
      target: property.target,
      value: property.descriptor,
    });

    publicPropertyViews.set(property.id, value);

    return value;
  };

  const getPublicProperty = (
    input: SchemaPropertyHandle | EditorSchemaPropertyQuery
  ): EditorSchemaProperty | null => {
    const schema = getDeclarativeSchema();

    if (!schema) return null;
    if ('kind' in input) {
      const property = schema.properties.byId.get(input.id);

      return property ? toPublicProperty(property) : null;
    }
    const { ancestors = [], key, placement, root = null, type } = input;

    if (root === 'main') {
      throw new Error(
        'The primary schema root is implicit; omit root or pass null.'
      );
    }
    ensurePublicViews(schema);
    const candidates = getCompiledPropertyCandidates(schema, placement, key);
    const property = type
      ? resolveCompiledSchemaProperty(schema, placement, key, {
          ancestors,
          root,
          type,
        })
      : candidates.length === 1
        ? candidates[0]
        : null;

    return property ? toPublicProperty(property) : null;
  };

  const getDeclarativeRootProgram = (
    schema: CompiledEditorSchema,
    root: RootKey
  ) =>
    (root === 'main'
      ? schema.primaryRoot
      : resolveCompiledSchemaRoot(schema, root)
    )?.content;

  type OwnershipIndexEntry = Readonly<{
    index: ElementOwnedRootIndex;
    root: RootKey;
  }>;
  type DocumentOwnershipSummary = Readonly<{
    byChildRoot: ReadonlyMap<string, readonly ElementOwnedRootGrammarEntry[]>;
    indexes: readonly OwnershipIndexEntry[];
  }>;
  type ActiveDocumentOwnershipTracker = {
    currentRoot: RootKey | null;
    readBindings: (
      childRoot: string,
      value: EditorDocumentValue
    ) => readonly ElementOwnedRootGrammarEntry[];
    schema: CompiledEditorSchema;
    syncRoot: (root: RootKey, value: EditorDocumentValue) => void;
  };
  let activeOwnershipTracker: ActiveDocumentOwnershipTracker | null = null;

  const summarizeOwnershipIndexes = (
    indexes: readonly OwnershipIndexEntry[]
  ): DocumentOwnershipSummary => {
    const byChildRoot = new Map<string, ElementOwnedRootGrammarEntry[]>();

    for (const { index } of indexes) {
      if (!index.childRoots) continue;
      for (const [childRoot, bindings] of getElementOwnedRootGrammarEntries(
        index
      )) {
        if (bindings.length === 0) continue;
        const list = byChildRoot.get(childRoot);

        if (list) {
          list.push(...bindings);
        } else {
          byChildRoot.set(childRoot, [...bindings]);
        }
      }
    }

    return Object.freeze({ byChildRoot, indexes });
  };

  const documentOwnershipSummaries = new WeakMap<
    object,
    Readonly<{
      schema: CompiledEditorSchema;
      summary: DocumentOwnershipSummary;
    }>
  >();
  const getDocumentOwnershipSummary = (
    schema: CompiledEditorSchema,
    value: EditorDocumentValue
  ): DocumentOwnershipSummary => {
    const known = documentOwnershipSummaries.get(value);

    if (known?.schema === schema) return known.summary;

    forgetElementOwnedRootBuilds(schema, value.roots ?? {});

    const indexes = Object.freeze(
      ['main', ...visitRootNames(value.roots)].map((root) => ({
        index: ensureElementOwnedRootIndex(
          schema,
          root,
          valueRootIndex(value, root)
        ),
        root,
      }))
    );
    const summary = summarizeOwnershipIndexes(indexes);

    if (isFrozenWithRoots(value)) {
      documentOwnershipSummaries.set(value, { schema, summary });
    }

    return summary;
  };

  const withDocumentOwnershipTracker = <T>(
    initial: EditorDocumentValue,
    run: (
      beginRoot: (root: RootKey) => void,
      syncRoot: (root: RootKey, value: EditorDocumentValue) => void
    ) => T
  ): T => {
    const schema = getDeclarativeSchema();

    if (!schema || !schemaHasContentRoots(schema)) {
      return run(
        () => undefined,
        () => undefined
      );
    }

    const rootNodesMap = new Map<RootKey, readonly Descendant[]>();
    const rootIndexMap = new Map<RootKey, ElementOwnedRootIndex>();
    const byChildRoot = new Map<
      string,
      Map<RootKey, readonly ElementOwnedRootGrammarEntry[]>
    >();

    const updateRootIndex = (
      root: RootKey,
      nodes: readonly Descendant[],
      index: ElementOwnedRootIndex
    ) => {
      const previous = rootIndexMap.get(root) ?? null;

      rootNodesMap.set(root, nodes);
      rootIndexMap.set(root, index);
      if (previous === index) return;

      for (const childRoot of getChangedElementOwnedRootKeys(previous, index)) {
        const nextBindings = getElementOwnedRootGrammarBindings(
          index,
          childRoot
        );
        let ownersByRoot = byChildRoot.get(childRoot);

        if (nextBindings.length > 0) {
          if (!ownersByRoot) {
            ownersByRoot = new Map();
            byChildRoot.set(childRoot, ownersByRoot);
          }
          ownersByRoot.set(root, nextBindings);
        } else if (ownersByRoot) {
          ownersByRoot.delete(root);
          if (ownersByRoot.size === 0) byChildRoot.delete(childRoot);
        }
      }
    };

    const syncRoot = (root: RootKey, value: EditorDocumentValue) => {
      const nodes = (readDocumentRootChildren(value, root) ??
        []) as readonly Descendant[];

      if (rootNodesMap.get(root) === nodes) return;
      updateRootIndex(
        root,
        nodes,
        ensureElementOwnedRootIndex(schema, root, valueRootIndex(value, root))
      );
    };

    for (const root of ['main', ...visitRootNames(initial.roots)]) {
      syncRoot(root, initial);
    }

    const previousTracker = activeOwnershipTracker;
    const tracker: ActiveDocumentOwnershipTracker = {
      currentRoot: null,
      readBindings: (childRoot, value) => {
        syncRoot('main', value);
        if (tracker.currentRoot && tracker.currentRoot !== 'main') {
          syncRoot(tracker.currentRoot, value);
        }
        const ownersByRoot = byChildRoot.get(childRoot);

        if (!ownersByRoot || ownersByRoot.size === 0) return [];
        const bindings: ElementOwnedRootGrammarEntry[] = [];

        for (const list of ownersByRoot.values()) {
          bindings.push(...list);
        }

        return bindings;
      },
      schema,
      syncRoot,
    };

    activeOwnershipTracker = tracker;
    try {
      return run(
        (root) => {
          tracker.currentRoot = root;
        },
        (root, value) => {
          syncRoot(root, value);
        }
      );
    } finally {
      activeOwnershipTracker = previousTracker;
    }
  };

  const getDocumentOwnershipIndexes = (
    schema: CompiledEditorSchema,
    value: EditorDocumentValue
  ): readonly OwnershipIndexEntry[] =>
    getDocumentOwnershipSummary(schema, value).indexes;

  const getLiveDocumentOwnershipIndexes = (
    schema: CompiledEditorSchema,
    targetRoot: RootKey
  ): readonly OwnershipIndexEntry[] => {
    const editor = getEditor();
    const pending: RootKey[] = [
      'main',
      ...[...schema.roots.keys()].filter(
        (name) => !isWildcardSchemaRootName(name)
      ),
      ...(targetRoot === 'main' ? [] : [targetRoot]),
    ];
    const seen = new Set<RootKey>();
    const indexes: Array<{
      index: ElementOwnedRootIndex;
      root: RootKey;
    }> = [];

    for (const root of pending) {
      if (seen.has(root)) continue;
      seen.add(root);
      const children =
        root === 'main' ? editor.read.children() : editor.read.root(root);
      const index = ensureElementOwnedRootIndex(
        schema,
        root,
        DocumentIndex.fromLazyValue(children)
      );

      indexes.push({ index, root });
      for (const childRoot of getElementOwnedRootKeys(index)) {
        if (!seen.has(childRoot)) pending.push(childRoot);
      }
    }

    return Object.freeze(indexes);
  };

  const getProgramFromBindings = (
    bindings: readonly ElementOwnedRootGrammarEntry[] | undefined
  ) => {
    let projected: CompiledSchemaContentProgram | undefined;

    for (const binding of bindings ?? []) {
      if (projected && !contentProgramsEqual(projected, binding.content)) {
        return null;
      }
      projected = binding.content;
    }

    return projected;
  };

  const getDocumentRootProgram = (
    schema: CompiledEditorSchema,
    root: RootKey,
    value?: EditorDocumentValue
  ) => {
    const declared = getDeclarativeRootProgram(schema, root);

    if (declared || root === 'main') return declared;
    if (value) {
      const bindings =
        activeOwnershipTracker?.schema === schema
          ? activeOwnershipTracker.readBindings(root, value)
          : getDocumentOwnershipSummary(schema, value).byChildRoot.get(root);

      return getProgramFromBindings(bindings);
    }

    let projected: CompiledSchemaContentProgram | undefined;

    for (const { index } of getLiveDocumentOwnershipIndexes(schema, root)) {
      for (const binding of getElementOwnedRootGrammarBindings(index, root)) {
        if (projected && !contentProgramsEqual(projected, binding.content)) {
          return null;
        }
        projected = binding.content;
      }
    }

    return projected;
  };

  const matchesTargetWithOpenAncestorBoundary = (
    schema: CompiledEditorSchema,
    target: SchemaTarget | null,
    context: CompiledSchemaTargetContext
  ): boolean | 'unknown' => {
    if (!target) return true;

    switch (target.kind) {
      case 'type': {
        const current = target;

        return context.type === current.type;
      }
      case 'types': {
        const current = target;

        return current.types.includes(context.type);
      }
      case 'group': {
        const current = target;

        return (
          schema.elements.groups.get(current.group)?.has(context.type) ?? false
        );
      }
      case 'root': {
        const current = target;

        return context.root === current.root;
      }
      case 'parent': {
        const current = target;
        const [parent, ...ancestors] = context.ancestors ?? [];

        return parent
          ? matchesTargetWithOpenAncestorBoundary(schema, current.target, {
              ancestors,
              root: context.root,
              type: parent,
            })
          : 'unknown';
      }
      case 'not': {
        const current = target;
        const result = matchesTargetWithOpenAncestorBoundary(
          schema,
          current.target,
          context
        );

        return result === 'unknown' ? result : !result;
      }
      case 'and': {
        const current = target;
        let unknown = false;

        for (const child of current.targets) {
          const result = matchesTargetWithOpenAncestorBoundary(
            schema,
            child,
            context
          );

          if (result === false) return false;
          unknown ||= result === 'unknown';
        }

        return unknown ? 'unknown' : true;
      }
      case 'or': {
        const current = target;
        let unknown = false;

        for (const child of current.targets) {
          const result = matchesTargetWithOpenAncestorBoundary(
            schema,
            child,
            context
          );

          if (result === true) return true;
          unknown ||= result === 'unknown';
        }

        return unknown ? 'unknown' : false;
      }
    }

    return failInvariant('Unexpected schema target kind');
  };

  const DEFAULT_ELEMENT_BEHAVIOR: EditorElementBehavior = Object.freeze({
    atom: false,
    contentMarks: true,
    inline: false,
    isolating: false,
    markableVoid: false,
    object: false,
    ownsExit: false,
    readOnly: false,
    selectable: true,
    void: false,
  });

  const OPAQUE_UNKNOWN_ELEMENT_BEHAVIOR: EditorElementBehavior = Object.freeze({
    ...DEFAULT_ELEMENT_BEHAVIOR,
    atom: true,
    isolating: true,
    object: true,
    selectable: true,
  });

  const isOpaqueUnknownElement = (element: Element): boolean => {
    if (!hasDeclaredSchema()) return false;
    const schema = getDeclarativeSchema();

    if (!schema || !schema.closedLocalWrites) {
      return false;
    }
    const type = getElementType(element);

    return type !== null && !schema.elements.byType.has(type);
  };

  const getCompiledElement = (element: { type?: unknown }) => {
    const type = getElementType(element);

    return type
      ? (getDeclarativeSchema()?.elements.byType.get(type) ?? null)
      : null;
  };

  const getElementContent = (type: string) =>
    getDeclarativeSchema()?.elements.byType.get(type)?.content ?? null;

  const getRootContent = (
    root: RootKey = 'main',
    value: EditorDocumentValue = getDocument()
  ) => {
    const schema = getDeclarativeSchema();

    return schema
      ? (getDocumentRootProgram(schema, root, value) ?? null)
      : null;
  };

  const indexConstructedRoot: InternalEditorSchemaApi['indexConstructedRoot'] =
    ({ after, before, change, root }) => {
      const schema = getDeclarativeSchema();

      if (schema && hasContentRoots()) {
        rebaseElementOwnedRootIndex(schema, root, change, before, after);
      }
    };

  const getElementBehavior = (element: Element): EditorElementBehavior => {
    const compiled = getCompiledElement(element);

    if (compiled) return compiled.behavior;

    return hasDeclaredSchema() && getDeclarativeSchema()?.closedLocalWrites
      ? OPAQUE_UNKNOWN_ELEMENT_BEHAVIOR
      : DEFAULT_ELEMENT_BEHAVIOR;
  };

  const getElementContentRoots = (
    element: Element
  ): Readonly<Record<string, NamedRootKey>> => {
    const slots = getCompiledElement(element)?.contentRoots;

    if (!slots || slots.size === 0) return Object.freeze({});
    const { childRoots } = element as { childRoots?: unknown };

    if (typeof childRoots !== 'object' || childRoots === null) {
      return Object.freeze({});
    }

    return Object.freeze(
      Object.fromEntries(
        [...slots.keys()].flatMap((slot) => {
          const root = Object.hasOwn(childRoots, slot)
            ? (childRoots as Readonly<Record<string, unknown>>)[slot]
            : undefined;

          return typeof root === 'string' && root.length > 0 && root !== 'main'
            ? [[slot, root] as const]
            : [];
        })
      )
    );
  };

  const getElementOwnedRoots: InternalEditorSchemaApi['getElementOwnedRoots'] =
    (element) => {
      const contentRoots = getCompiledElement(element)?.contentRoots;
      const { childRoots } = element as { childRoots?: unknown };

      if (
        !contentRoots ||
        contentRoots.size === 0 ||
        typeof childRoots !== 'object' ||
        childRoots === null
      ) {
        return Object.freeze([]);
      }

      return Object.freeze(
        [...contentRoots].flatMap(([slot, declaration]) => {
          const root = Object.hasOwn(childRoots, slot)
            ? (childRoots as Readonly<Record<string, unknown>>)[slot]
            : undefined;

          return typeof root === 'string' && root.length > 0 && root !== 'main'
            ? [
                Object.freeze({
                  content: declaration.content,
                  ownership: declaration.ownership,
                  root,
                  slot,
                }),
              ]
            : [];
        })
      );
    };

  const hasContentRoots = () => {
    const schema = getDeclarativeSchema();

    return schema ? schemaHasContentRoots(schema) : false;
  };

  const rootOwnerBinding = (
    schema: CompiledEditorSchema,
    root: RootKey,
    value: EditorDocumentValue
  ) =>
    getDocumentOwnershipSummary(schema, value).byChildRoot.get(root)?.[0]
      ?.owner ?? null;

  const setRootAnswers = new Map<
    RootKey,
    Readonly<{
      ownerChildren: WeakRef<object>;
      ownerRoot: RootKey;
      schema: CompiledEditorSchema;
      set: boolean;
    }>
  >();

  const isSetRoot: InternalEditorSchemaApi['isSetRoot'] = (root, read) => {
    if (root === 'main') return false;
    const schema = getDeclarativeSchema();

    if (
      !schema ||
      !schemaDeclaresSetRoots(schema) ||
      resolveCompiledSchemaRoot(schema, root) !== undefined
    ) {
      return false;
    }
    const known = setRootAnswers.get(root);
    const knownChildren = known?.ownerChildren.deref();

    if (
      known?.schema === schema &&
      knownChildren !== undefined &&
      knownChildren === read.rootChildren(known.ownerRoot)
    ) {
      return known.set;
    }
    const owner = rootOwnerBinding(schema, root, read.value());
    const ownerChildren = owner
      ? read.rootChildren(owner.ownerRoot)
      : undefined;

    if (!owner || !ownerChildren) {
      setRootAnswers.delete(root);

      return false;
    }
    const set =
      schema.elements.byType.get(owner.ownerType)?.contentRoots.get(owner.slot)
        ?.structure?.kind === 'set';

    setRootAnswers.set(root, {
      ownerChildren: new WeakRef(ownerChildren),
      ownerRoot: owner.ownerRoot,
      schema,
      set,
    });

    return set;
  };

  const holdsSetRoot: InternalEditorSchemaApi['holdsSetRoot'] = (type) => {
    const schema = getDeclarativeSchema();

    if (!schema || !schemaDeclaresSetRoots(schema)) return false;

    return [
      ...(schema.elements.byType.get(type)?.contentRoots.values() ?? []),
    ].some((root) => root.structure?.kind === 'set');
  };

  const declaresSetRoots = () => {
    const schema = getDeclarativeSchema();

    return !!schema && schemaDeclaresSetRoots(schema);
  };

  const findRootOwner: InternalEditorSchemaApi['findRootOwner'] = (
    root,
    value
  ) => {
    const schema = getDeclarativeSchema();

    if (!schema || root === 'main') return null;
    const owner = rootOwnerBinding(schema, root, value);

    if (!owner) return null;
    const children = (readDocumentRootChildren(value, owner.ownerRoot) ??
      []) as readonly Descendant[];
    const path = findElementOwnedRootOwnerPath(children, owner);

    return path ? Object.freeze({ path, root: owner.ownerRoot }) : null;
  };

  const readContentRootOwnerRoots: InternalEditorSchemaApi['readContentRootOwnerRoots'] =
    (value) => {
      const schema = getDeclarativeSchema();

      if (!schema || !hasContentRoots()) return new Map();

      const ownerRoots = new Map<RootKey, RootKey[]>();

      for (const { index, root } of getDocumentOwnershipIndexes(
        schema,
        value
      )) {
        countCoreWork('ownershipIndexVisits');
        for (const childRoot of getElementOwnedRootKeys(index)) {
          const owners = ownerRoots.get(childRoot) ?? [];

          owners.push(root);
          ownerRoots.set(childRoot, owners);
        }
      }

      return ownerRoots;
    };

  const readRootGrammars: InternalEditorSchemaApi['readRootGrammars'] = (
    root,
    value
  ) => {
    const schema = getDeclarativeSchema();

    return schema && hasContentRoots()
      ? [
          ...(getDocumentOwnershipSummary(schema, value).byChildRoot.get(
            root
          ) ?? []),
        ]
      : [];
  };

  const getOrphanedElementOwnedRoots: InternalEditorSchemaApi['getOrphanedElementOwnedRoots'] =
    (input) => {
      const schema = getDeclarativeSchema();

      return schema ? orphanedRoots(schema, input) : Object.freeze([]);
    };

  const getElementSlicePolicy = (element: Element) =>
    getCompiledElement(element)?.slice ??
    Object.freeze({
      endMatter: false,
      plainText: false,
      preserveContext: false,
      replaceWhenCovered: true,
    });

  const allowsElementType = (parentType: string, childType: string) => {
    const resolvedParent = resolveElementTypeInput(parentType);
    const resolvedChild = resolveElementTypeInput(childType);
    const schema = getDeclarativeSchema();
    const content = schema?.elements.byType.get(resolvedParent)?.content;

    if (!schema || !content) return false;

    return (
      content.allowedElementTypes.has(resolvedChild) ||
      (content.allowsUnknownElements &&
        schema.unknown !== 'reject' &&
        !schema.elements.byType.has(resolvedChild))
    );
  };

  const isElementTypeInGroup = (type: string, group: string) =>
    getDeclarativeSchema()
      ?.elements.groups.get(group)
      ?.has(resolveElementTypeInput(type)) ?? false;

  const resolveElementProperty = (
    element: Element,
    property: string,
    options: RuntimeTargetOptions = {}
  ) => {
    const schema = getDeclarativeSchema();
    const type = getElementType(element);

    return schema && type
      ? resolveCompiledSchemaProperty(
          schema,
          'element',
          property,
          toCompiledTargetContext(type, options)
        )
      : null;
  };

  const getProperty = ((
    node: Element | Text,
    property: string | SchemaPropertyHandle<string>,
    options: RuntimeTargetOptions & Readonly<{ parent?: Element }> = {}
  ): unknown => {
    if (typeof property === 'string') {
      const key = property;
      const ownDescriptor = Object.getOwnPropertyDescriptor(node, key);
      const ownValue =
        ownDescriptor && 'value' in ownDescriptor
          ? ownDescriptor.value
          : undefined;

      if (ElementApi.isElement(node)) {
        if (ownValue !== undefined) return ownValue;
        const resolved = resolveElementProperty(node, key, options);

        return resolved ? getPropertyDefault(resolved) : undefined;
      }
      const schema = getDeclarativeSchema();
      const parentType = options.parent ? getElementType(options.parent) : null;
      const parentDisallowsContentMarks =
        !!schema &&
        !!parentType &&
        schema.elements.byType.get(parentType)?.behavior.contentMarks === false;

      if (parentDisallowsContentMarks) {
        const targetContext = toCompiledTargetContext(parentType, options);
        const resolved = resolveCompiledSchemaProperty(
          schema,
          'text',
          key,
          targetContext
        );

        if (resolved) {
          if (resolved.role === 'content') return undefined;

          return ownValue !== undefined
            ? ownValue
            : getPropertyDefault(resolved);
        }
        if (
          getCompiledPropertyCandidates(schema, 'text', key).some(
            (candidate) => candidate.role === 'content'
          )
        ) {
          return undefined;
        }
      }

      if (ownValue !== undefined) return ownValue;
      const resolved = schema
        ? options.parent
          ? resolveCompiledSchemaProperty(
              schema,
              'text',
              key,
              toCompiledTargetContext(parentType ?? '', options)
            )
          : (getCompiledPropertyCandidates(schema, 'text', key).find(
              (candidate) => candidate.target === null
            ) ?? null)
        : null;

      return resolved ? getPropertyDefault(resolved) : undefined;
    }

    const schema = getDeclarativeSchema();
    const resolved = schema?.properties.byId.get(property.id);

    if (
      !resolved ||
      resolved.placement !== property.placement ||
      typeof resolved.key !== 'string'
    ) {
      return undefined;
    }
    if (
      (resolved.placement === 'element' && !ElementApi.isElement(node)) ||
      (resolved.placement === 'text' && !NodeApi.isText(node))
    ) {
      return undefined;
    }
    const ownDescriptor = Object.getOwnPropertyDescriptor(node, resolved.key);
    const ownValue =
      ownDescriptor && 'value' in ownDescriptor
        ? ownDescriptor.value
        : undefined;
    if (resolved.placement === 'text' && !resolved.target) {
      const parentType = options.parent ? getElementType(options.parent) : null;

      if (
        resolved.role === 'content' &&
        parentType &&
        schema.elements.byType.get(parentType)?.behavior.contentMarks === false
      ) {
        return undefined;
      }

      return ownValue !== undefined ? ownValue : getPropertyDefault(resolved);
    }
    const type = ElementApi.isElement(node)
      ? getElementType(node)
      : options.parent
        ? getElementType(options.parent)
        : null;

    if (
      !type ||
      (resolved.placement === 'text' &&
        resolved.role === 'content' &&
        schema.elements.byType.get(type)?.behavior.contentMarks === false) ||
      !matchesCompiledSchemaTarget(
        schema,
        resolved.target,
        toCompiledTargetContext(type, options)
      )
    ) {
      return undefined;
    }
    return ownValue !== undefined ? ownValue : getPropertyDefault(resolved);
  }) as InternalEditorSchemaApi['getProperty'];

  const contentAllows = (
    schema: CompiledEditorSchema,
    content: CompiledSchemaContentProgram,
    child: Descendant
  ) =>
    NodeApi.isText(child)
      ? content.allowsText
      : content.allowedElementTypes.has(getElementType(child) ?? '') ||
        (content.allowsUnknownElements &&
          schema.unknown !== 'reject' &&
          !getCompiledElement(child));

  const validationContentAllows = (
    schema: CompiledEditorSchema,
    content: CompiledSchemaContentProgram,
    child: Descendant
  ) =>
    contentAllows(schema, content, child) ||
    (schema.unknown === 'preserve' &&
      !schema.closedLocalWrites &&
      !content.allowsText &&
      content.max !== 0 &&
      ElementApi.isElement(child) &&
      !getCompiledElement(child));

  const contentAllowsAt = (
    schema: CompiledEditorSchema,
    content: CompiledSchemaContentProgram,
    child: Descendant,
    index: number,
    options: RuntimeTargetOptions = {}
  ) => {
    const { prefix } = content;

    if (prefix && index < prefix.length) {
      const slot = prefix[index];

      return (
        ElementApi.isElement(child) &&
        getElementType(child) === slot.type &&
        Object.entries(slot.properties).every(([key, value]) =>
          jsonEqual(getProperty(child, key, options), value)
        )
      );
    }

    return validationContentAllows(schema, content.remainder ?? content, child);
  };

  const elementUsesInlineContent = (element: Element) => {
    const behavior = getElementBehavior(element);

    if (behavior.void) return false;
    const content = getCompiledElement(element)?.content;

    return content
      ? content.allowsText
      : element.children.some(
          (child) =>
            NodeApi.isText(child) ||
            (ElementApi.isElement(child) && getElementBehavior(child).inline)
        );
  };

  const canContain = (parent: Element, child: Descendant) => {
    const schema = getDeclarativeSchema();
    const content = getCompiledElement(parent)?.content;

    if (schema && content) return contentAllows(schema, content, child);

    return elementUsesInlineContent(parent)
      ? NodeApi.isText(child) ||
          (ElementApi.isElement(child) && getElementBehavior(child).inline)
      : ElementApi.isElement(child) && !getElementBehavior(child).inline;
  };

  const canContainAtRoot = (child: Descendant, root: RootKey = 'main') => {
    const schema = getDeclarativeSchema();
    const content = getRootContent(root);

    if (schema && content) return contentAllows(schema, content, child);

    return ElementApi.isElement(child) && !getElementBehavior(child).inline;
  };

  const canContainAt: InternalEditorSchemaApi<V>['canContainAt'] = (
    parent,
    child,
    index,
    root = 'main'
  ) => {
    const schema = getDeclarativeSchema();
    const content = parent
      ? getCompiledElement(parent)?.content
      : getRootContent(root);

    if (schema && content) {
      return contentAllowsAt(schema, content, child, index, {
        ancestors: parent ? [parent] : [],
        root,
      });
    }

    return parent ? canContain(parent, child) : canContainAtRoot(child, root);
  };

  const holdsRootContent: InternalEditorSchemaApi<V>['holdsRootContent'] = (
    root,
    children,
    content
  ) => {
    const schema = getDeclarativeSchema();

    if (!schema) return true;
    if (
      children.length < content.min ||
      (content.max !== null && children.length > content.max)
    ) {
      return false;
    }

    return children.every((child, index) =>
      contentAllowsAt(schema, content, child, index, { root })
    );
  };

  const holdsElementChildren: InternalEditorSchemaApi<V>['holdsElementChildren'] =
    (parent, children, options = {}) => {
      const schema = getDeclarativeSchema();
      const content = getCompiledElement(parent)?.content;

      if (!schema || !content) {
        return children.every((child) => canContain(parent, child));
      }

      if (
        children.length < content.min ||
        (content.max !== null && children.length > content.max)
      ) {
        return false;
      }

      const context = {
        ancestors: options.ancestors ?? [parent],
        root: options.root ?? 'main',
      };

      return children.every((child, index) =>
        contentAllowsAt(schema, content, child, index, context)
      );
    };

  const canWrapChildren: InternalEditorSchemaApi<V>['canWrapChildren'] = (
    parent,
    wrapper,
    index,
    root
  ) =>
    (index === undefined
      ? !!parent && canContain(parent, wrapper)
      : canContainAt(parent, wrapper, index, root)) &&
    wrapper.children.every((child) => canContain(wrapper, child));

  const canWrap: EditorStateSchemaApi<V>['canWrap'] = (element, options) =>
    evaluateSchemaCanWrap(getEditor(), element, options);

  const canPlaceIn = (
    ancestors: readonly Element[],
    children: NodeList<Descendant>,
    fit: readonly Descendant[],
    at: number,
    {
      removing = [],
      root = 'main',
      strict = false,
    }: Parameters<InternalEditorSchemaApi<V>['canPlaceAt']>[4] = {}
  ) => {
    const [parent = null] = ancestors;
    const schema = getDeclarativeSchema();
    const content = parent
      ? getCompiledElement(parent)?.content
      : getRootContent(root);

    if (!schema || !content) {
      return !parent && fit.every((child) => canContainAtRoot(child, root));
    }

    const removed = [...removing].sort((a, b) => a - b);
    const index = at - removed.filter((position) => position < at).length;
    const length = children.length - removed.length + fit.length;

    if (content.max !== null && length > content.max) return false;

    const remaining = (position: number) => {
      let original = position;

      for (const gone of removed) {
        if (gone <= original) original += 1;
      }

      return getDefined(children.at(original));
    };
    const childAt = (position: number) =>
      position < index
        ? remaining(position)
        : position < index + fit.length
          ? fit[position - index]
          : remaining(position - fit.length);
    const options = { ancestors, root };
    const prefixLength = content.prefix?.length ?? 0;
    // Nodes that shift across the prefix boundary change slot, so the window
    // runs past the prefix by as many positions as the transfer adds or removes.
    const shifted = Math.min(
      length,
      prefixLength > 0 ? prefixLength + fit.length + removed.length : 0
    );

    for (let position = 0; position < shifted; position++) {
      if (position >= index && position < index + fit.length) continue;
      if (
        !contentAllowsAt(schema, content, childAt(position), position, options)
      ) {
        return false;
      }
    }

    return fit.every((child, offset) => {
      const position = index + offset;

      return position < prefixLength || !strict
        ? contentAllowsAt(schema, content, child, position, options)
        : contentAllows(schema, content.remainder ?? content, child);
    });
  };

  const canPlaceAt: InternalEditorSchemaApi<V>['canPlaceAt'] = (
    parent,
    children,
    fit,
    at,
    options
  ) => canPlaceIn(parent ? [parent] : [], children, fit, at, options);

  const canPlaceAtPath: InternalEditorSchemaApi<V>['canPlaceAtPath'] = (
    at,
    fit,
    { removing, root = 'main' } = {}
  ) => {
    const index = at.at(-1);
    const ancestors = getSlotAncestors(at, root);

    if (index === undefined || !ancestors) return false;

    const [parent] = ancestors;

    if (parent && !getCompiledElement(parent)?.content) {
      if (getElementBehavior(parent).void) return false;

      const removedIndexes = new Set(removing);
      let expectedKind: 'block' | 'inline' | null = null;
      const acceptsChild = (child: Descendant) => {
        const kind =
          ElementApi.isElement(child) && !getElementBehavior(child).inline
            ? 'block'
            : 'inline';

        if (expectedKind === null) {
          expectedKind = kind;

          return true;
        }

        return expectedKind === kind;
      };

      for (let position = 0; position < parent.children.length; position += 1) {
        if (removedIndexes.has(position)) continue;
        if (!acceptsChild(parent.children[position])) return false;
      }

      return fit.every(acceptsChild);
    }

    return canPlaceIn(
      ancestors,
      parent?.children ?? getDocumentRootNodes(getDocument(), root),
      fit,
      index,
      { removing, root }
    );
  };

  const canPlace: EditorStateSchemaApi<V>['canPlace'] = (
    nodes,
    { at, replace, root }
  ) =>
    withSchemaDocumentScope(root, (effectiveRoot) =>
      canPlaceAtPath(at, nodes, {
        removing: replace ? at.slice(-1) : [],
        root: effectiveRoot,
      })
    );

  const EMPTY_CREATING_SET: ReadonlySet<string> = new Set();
  const EMPTY_REQUIRED_PROPS: readonly CompiledSchemaProperty[] = [];
  const requiredElementPropsBySchema = new WeakMap<
    CompiledEditorSchema,
    Map<string, readonly CompiledSchemaProperty[]>
  >();
  const getRequiredElementProperties = (
    schema: CompiledEditorSchema,
    type: string
  ): readonly CompiledSchemaProperty[] => {
    let byType = requiredElementPropsBySchema.get(schema);

    if (!byType) {
      byType = new Map();
      requiredElementPropsBySchema.set(schema, byType);
    }

    const cached = byType.get(type);

    if (cached) return cached;

    let required: CompiledSchemaProperty[] | null = null;

    for (const propertyId of schema.properties.elementAllowedByType.get(type) ??
      []) {
      const property = schema.properties.byId.get(propertyId);

      if (property?.descriptor.required && typeof property.key === 'string') {
        required ??= [];
        required.push(property);
      }
    }

    const result = required ?? EMPTY_REQUIRED_PROPS;

    byType.set(type, result);

    return result;
  };

  const defaultTemplateBySchema = new WeakMap<
    CompiledEditorSchema,
    Map<string, Element | null>
  >();

  const hasOwnKeys = (
    record: Readonly<Record<string, unknown>> | undefined
  ) => {
    if (!record) return false;
    for (const key in record) {
      if (Object.hasOwn(record, key)) return true;
    }

    return false;
  };

  const hasElementChild = (children: readonly Descendant[]) => {
    for (const child of children) {
      if (ElementApi.isElement(child)) return true;
    }

    return false;
  };

  const createDeclarativeAndFill = (
    schema: CompiledEditorSchema,
    type: string,
    properties?: Readonly<Record<string, unknown>>,
    creating: ReadonlySet<string> = EMPTY_CREATING_SET,
    options: RuntimeTargetOptions = {},
    filled?: readonly Descendant[]
  ): Element => {
    const compiled = schema.elements.byType.get(type);

    if (!compiled) {
      throw new Error(`Unknown editor element spec "${type}".`);
    }
    if (creating.has(type)) {
      throw new Error(
        `Recursive default content for editor element "${type}".`
      );
    }

    const canUseDefaultTemplate =
      !filled &&
      masked === null &&
      draws === null &&
      creating.size === 0 &&
      !options.ancestors?.length &&
      !options.path?.length &&
      (options.root === undefined || options.root === 'main') &&
      !hasOwnKeys(properties);

    if (canUseDefaultTemplate) {
      const cachedTemplate = defaultTemplateBySchema.get(schema)?.get(type);

      if (cachedTemplate) {
        const reservedId = schema.reservedElementId;
        const freshChildren = freezeOwnedJsonValue(
          cachedTemplate.children.map((child) =>
            freezeOwnedJsonValue({ ...child })
          )
        );

        return freezeOwnedJsonValue(
          reservedId
            ? {
                ...cachedTemplate,
                children: freshChildren,
                id: generatePropertyValue(reservedId, 'element'),
              }
            : {
                ...cachedTemplate,
                children: freshChildren,
              }
        ) as Element;
      }
    }

    if (properties?.type !== undefined && properties.type !== type) {
      throw new EditorSchemaValidationError(
        `Editor element construction for "${type}" cannot change its declared type.`
      );
    }

    const context = toCompiledTargetContext(type, options);
    const nextProperties: Record<string, unknown> = {};
    const reservedId = schema.reservedElementId;

    if (reservedId && (!properties || !Object.hasOwn(properties, 'id'))) {
      nextProperties.id = generatePropertyValue(reservedId, 'element');
    }

    for (const propertyId of compiled.construction.materializedPropertyIds) {
      const property = getDefined(schema.properties.byId.get(propertyId));

      if (
        typeof property.key !== 'string' ||
        !matchesCompiledSchemaTarget(schema, property.target, context) ||
        property.descriptor.omitDefault ||
        (properties !== undefined && Object.hasOwn(properties, property.key))
      ) {
        continue;
      }

      nextProperties[property.key] = property.descriptor.generate
        ? canonicalizePropertyValue(
            `Editor element property "${property.key}"`,
            property.descriptor,
            generatePropertyValue(property, 'element')
          )
        : property.descriptor.default;
    }

    const requiredProps = getRequiredElementProperties(schema, type);

    for (const property of requiredProps) {
      if (
        typeof property.key === 'string' &&
        matchesCompiledSchemaTarget(schema, property.target, context) &&
        (!properties || !Object.hasOwn(properties, property.key))
      ) {
        throw new MissingPropertyError(
          createEditorSchemaValidationError(
            'missing-property',
            `Editor element "${type}" requires property "${property.key}".`,
            {
              nodeType: type,
              path: options.path ?? [],
              root: options.root ?? null,
            },
            {
              property: {
                candidates: [property],
                key: property.key,
                placement: 'element',
              },
            }
          ).diagnostics
        );
      }
    }

    if (properties) {
      for (const [key, value] of Object.entries(properties)) {
        if (key === 'children' || key === 'type') continue;
        if (key === 'id' && reservedId) {
          assertValidElementId(value, {
            nodeType: type,
            path: options.path ?? [],
            root: options.root ?? null,
          });
          nextProperties.id = value;
          continue;
        }
        const candidates = getCompiledPropertyCandidates(
          schema,
          'element',
          key
        );
        const property = resolveCompiledSchemaProperty(
          schema,
          'element',
          key,
          context
        );

        if (!property) {
          if (candidates.length > 0 || schema.unknown === 'reject') {
            throw new EditorSchemaValidationError(
              candidates.length > 0
                ? `Editor element property "${key}" cannot target "${type}".`
                : `Unknown editor element property "${key}" on "${type}" in closed editor schema.`
            );
          }
          nextProperties[key] = snapshotEditorJsonValue(
            value,
            `Editor element "${type}" property "${key}"`
          );
          continue;
        }

        nextProperties[key] = validatePropertyValue(
          `Editor element "${type}" property "${key}"`,
          property.descriptor,
          value
        );
      }
    }

    const children: Descendant[] = [];
    const element = {
      ...nextProperties,
      children,
      type,
    } as Element;

    if (filled) {
      children.push(...filled);
    } else if (compiled.content) {
      const nextCreating = new Set(creating);

      nextCreating.add(type);
      const site = {
        ancestors: [element, ...(options.ancestors ?? [])],
        root: options.root,
      };

      children.push(
        ...completeContent({
          children: [],
          content: compiled.content,
          element: true,
          schema: {
            create: (childType, childProperties) =>
              createDeclarativeAndFill(
                schema,
                childType,
                childProperties,
                nextCreating,
                site
              ),
            fitsPrefix: () => false,
            isInline: (node) =>
              ElementApi.isElement(node) && getElementBehavior(node).inline,
          },
        }).children
      );
    }

    assertEditorJsonValue(element, `Editor element "${type}"`);

    const frozen = cloneFrozen(
      canonicalizeDeclarativeChildren(
        [element],
        schema,
        options.root ?? 'main',
        options.ancestors ?? [],
        false
      )[0] as Element
    );

    if (canUseDefaultTemplate) {
      let byType = defaultTemplateBySchema.get(schema);

      if (!byType) {
        byType = new Map();
        defaultTemplateBySchema.set(schema, byType);
      }

      if (!byType.has(type)) {
        let hasGeneratedProp = false;

        for (const propertyId of compiled.construction
          .materializedPropertyIds) {
          if (schema.properties.byId.get(propertyId)?.descriptor.generate) {
            hasGeneratedProp = true;
            break;
          }
        }
        if (!hasGeneratedProp) {
          for (const propertyId of schema.properties.textAllowedByParentType.get(
            type
          ) ?? []) {
            if (schema.properties.byId.get(propertyId)?.descriptor.generate) {
              hasGeneratedProp = true;
              break;
            }
          }
        }
        const canCacheTemplate =
          !hasGeneratedProp &&
          getRequiredElementProperties(schema, type).length === 0 &&
          !hasElementChild(frozen.children);

        byType.set(type, canCacheTemplate ? frozen : null);
      }
    }

    return frozen;
  };

  const create = ((
    element: string | Readonly<{ kind: 'schema-element'; type: string }>,
    properties?: Readonly<Record<string, unknown>>,
    creating: ReadonlySet<string> = new Set(),
    options: RuntimeTargetOptions = {}
  ): Element => {
    const lowered =
      typeof element === 'string' || detached
        ? element
        : lowerEditorElementType(getEditor(), element);
    const type =
      typeof lowered === 'string'
        ? lowered
        : (lowered as Readonly<{ type: string }>).type;
    const declarative = getDeclarativeSchema();

    if (!declarative) {
      throw new Error(`Unknown editor element type "${type}".`);
    }

    return createDeclarativeAndFill(
      declarative,
      type,
      properties,
      creating,
      options
    );
  }) as InternalEditorSchemaApi['create'];

  const emptyTextDrops: InternalEditorSchemaApi['emptyTextDrops'] = ({
    ancestors,
    parent,
    root,
  }) =>
    parent
      ? getCompiledEmptyTextDrops(
          getDeclarativeSchema(),
          toCompiledTargetContext(getElementType(parent) ?? '', {
            ancestors,
            root,
          })
        )
      : undefined;

  const createAt: InternalEditorSchemaApi['createAt'] = (
    type,
    properties,
    site
  ) => {
    const declarative = getDeclarativeSchema();

    if (!declarative) {
      throw new Error(`Unknown editor element type "${type}".`);
    }

    return createDeclarativeAndFill(
      declarative,
      type,
      properties,
      new Set(),
      site
    );
  };

  type DefaultSlot =
    | Readonly<{ kind: 'text' }>
    | Readonly<{
        kind: 'element';
        properties: Readonly<Record<string, unknown>> | undefined;
        schema: CompiledEditorSchema;
        site: Readonly<{ ancestors: readonly Element[]; root: RootKey }>;
        type: string;
      }>;

  const defaultSlotIn = (
    content: CompiledSchemaContentProgram | null | undefined,
    index: number,
    site: Readonly<{ ancestors: readonly Element[]; root: RootKey }>
  ): DefaultSlot | null => {
    const schema = getDeclarativeSchema();

    if (!schema || !content) return null;
    const slot = content.prefix?.[index];

    if (slot) {
      return {
        kind: 'element',
        properties: slot.properties,
        schema,
        site,
        type: slot.type,
      };
    }
    const plan = content.defaultPlan;

    if (plan?.kind === 'text') return { kind: 'text' };
    if (!plan) return null;

    return {
      kind: 'element',
      properties: plan.properties,
      schema,
      site,
      type: plan.type,
    };
  };

  const getSlotAncestors = (at: Path, root: RootKey) => {
    const ancestors =
      at.length > 1
        ? getElementAncestors(getDocumentRootNodes(getDocument(), root), at)
        : [];

    return ancestors.length === at.length - 1 ? ancestors : null;
  };

  const resolveDefaultSlot = (at: Path, root: RootKey) => {
    const index = at.at(-1);
    const ancestors = getSlotAncestors(at, root);

    if (index === undefined || !ancestors) return null;

    const [parent] = ancestors;
    const content = parent
      ? getCompiledElement(parent)?.content
      : getRootContent(root);

    return parent && !content
      ? defaultSlotIn(getRootContent(root), getDefined(at[0]), {
          ancestors: [],
          root,
        })
      : defaultSlotIn(content, index, { ancestors, root });
  };

  const buildDefaultSlot = (slot: DefaultSlot | null): Descendant | null => {
    if (!slot) return null;
    if (slot.kind === 'text') return { text: '' };

    return createDeclarativeAndFill(
      slot.schema,
      slot.type,
      slot.properties,
      new Set(),
      slot.site
    );
  };

  const createDefaultChild: EditorStateSchemaApi<V>['createDefaultChild'] = ({
    at,
    root,
  }) =>
    withSchemaDocumentScope(root, (effectiveRoot) =>
      buildDefaultSlot(resolveDefaultSlot(at, effectiveRoot))
    );

  const tryCreateDefaultChild: InternalEditorSchemaApi<V>['tryCreateDefaultChild'] =
    ({ at, root }) =>
      withSchemaDocumentScope(root, (effectiveRoot) =>
        refuseMissingProperty(() =>
          buildDefaultSlot(resolveDefaultSlot(at, effectiveRoot))
        )
      );

  const placeDerivedElement: InternalEditorSchemaApi['placeElementAt'] = (
    source,
    { at, root = 'main' }
  ) => {
    const schema = getDeclarativeSchema();
    const index = at.at(-1);
    const ancestors = getSlotAncestors(at, root);

    if (!schema || index === undefined || !ancestors) return source;
    const [parent] = ancestors;
    const content = parent
      ? getCompiledElement(parent)?.content
      : getRootContent(root);

    if (
      !content ||
      contentAllowsAt(schema, content, source, index, { ancestors, root })
    ) {
      return source;
    }
    const landing = buildDefaultSlot(
      defaultSlotIn(content, index, { ancestors, root })
    );

    if (
      !ElementApi.isElement(landing) ||
      !elementUsesInlineContent(landing) ||
      !elementUsesInlineContent(source)
    ) {
      return null;
    }

    const preserved = NodeApi.extractProps(
      elementForTypeChangeAt(source, landing.type, at, root)
    );
    const fixed = content.prefix?.[index]?.properties ?? {};
    const kept = Object.fromEntries(
      Object.entries(preserved).filter(([key]) => !Object.hasOwn(fixed, key))
    );

    return { ...landing, ...kept, children: source.children };
  };

  type CanonicalizationObserver = {
    events: RepresentationRepairEvent[];
    passes: RootCanonicalizationPass[];
    root: RootKey;
  };
  let canonicalizationObserver: CanonicalizationObserver | undefined;
  const observeRootCanonicalization = <T>(root: RootKey, run: () => T) => {
    if (canonicalizationObserver) {
      throw new Error('Schema fit canonicalization observers cannot nest.');
    }

    const observer: CanonicalizationObserver = {
      events: [],
      passes: [],
      root,
    };

    canonicalizationObserver = observer;
    try {
      const value = run();

      return Object.freeze({
        events: Object.freeze([...observer.events]),
        passes: Object.freeze([...observer.passes]),
        value,
      });
    } finally {
      canonicalizationObserver = undefined;
    }
  };
  const fitReportSink: InternalEditorSchemaApi['fitReportSink'] = (root) => {
    const observer = canonicalizationObserver;

    return observer?.root === root
      ? (event) => {
          observer.events.push(event);
        }
      : undefined;
  };

  const collectPropertyRepairs = (
    input: readonly Descendant[],
    output: readonly Descendant[],
    root: RootKey,
    inputPaths: FitInputPaths
  ): readonly EditorSchemaRepair[] => {
    if (jsonEqual(input, output)) return Object.freeze([]);
    const declarative = getDeclarativeSchema();

    if (!declarative) {
      throw new Error(
        `Unclassified property mutation in editor root "${root}" without a compiled schema.`
      );
    }

    const repairs: EditorSchemaRepair[] = [];
    let sawReservedId = false;
    const visit = (
      before: readonly Descendant[],
      after: readonly Descendant[],
      ancestors: readonly Element[],
      parentPath: readonly number[]
    ) => {
      if (before.length !== after.length) {
        throw new Error(
          `Property canonicalization changed child topology in editor root "${root}".`
        );
      }

      for (const [index, source] of before.entries()) {
        const targetNode = after[index];
        const path = [...parentPath, index];

        if (
          !targetNode ||
          NodeApi.isText(source) !== NodeApi.isText(targetNode)
        ) {
          throw new Error(
            `Property canonicalization changed node structure in editor root "${root}" at [${path}].`
          );
        }

        const placement = NodeApi.isText(source) ? 'text' : 'element';
        const type = NodeApi.isText(source)
          ? (getElementType(ancestors[0] ?? {}) ?? '')
          : getElementType(source);

        if (
          !type ||
          (!NodeApi.isText(source) &&
            type !== getElementType(targetNode as Element))
        ) {
          throw new Error(
            `Property canonicalization changed element identity in editor root "${root}" at [${path}].`
          );
        }

        const context = toCompiledTargetContext(type, {
          ancestors: NodeApi.isText(source) ? ancestors.slice(1) : ancestors,
          root,
        });
        const reserved = new Set(
          NodeApi.isText(source)
            ? ['text']
            : [
                'children',
                'type',
                ...((declarative.elements.byType.get(type)?.contentRoots.size ??
                  0) > 0
                  ? ['childRoots']
                  : []),
              ]
        );
        const sourceRecord = source as unknown as Readonly<
          Record<string, unknown>
        >;
        const targetRecord = targetNode as unknown as Readonly<
          Record<string, unknown>
        >;
        const keys = new Set([
          ...Object.keys(sourceRecord),
          ...Object.keys(targetRecord),
        ]);

        for (const key of keys) {
          if (reserved.has(key)) continue;
          const had = Object.hasOwn(sourceRecord, key);
          const has = Object.hasOwn(targetRecord, key);

          if (had && has && jsonEqual(sourceRecord[key], targetRecord[key])) {
            continue;
          }
          if (
            declarative.reservedElementId &&
            placement === 'element' &&
            key === 'id' &&
            !had &&
            has
          ) {
            sawReservedId = true;
            continue;
          }

          const property = resolveCompiledSchemaProperty(
            declarative,
            placement,
            key,
            context
          );

          if (!property) {
            throw new Error(
              `Unclassified schema property mutation for "${key}" in editor root "${root}" at [${path}].`
            );
          }

          const inputLocations = inputPaths(path).map((sourcePath) =>
            schemaModelLocation(root, sourcePath, key)
          );
          const outputLocation = schemaModelLocation(root, path, key);

          if (!had && has) {
            const code = property.descriptor.generate
              ? 'generate-property'
              : Object.hasOwn(property.descriptor, 'default')
                ? 'default-property'
                : null;

            if (!code) {
              throw new Error(
                `Unclassified inserted schema property "${key}" in editor root "${root}" at [${path}].`
              );
            }
            repairs.push(
              schemaRepair({
                code,
                impact: 'lossless',
                outputs: [outputLocation],
                owner: 'property',
              })
            );
            continue;
          }
          if (had && !has) {
            if (
              placement !== 'text' ||
              property.exclusiveGroupIds.length === 0
            ) {
              throw new Error(
                `Unclassified removed schema property "${key}" in editor root "${root}" at [${path}].`
              );
            }
            repairs.push(
              schemaRepair({
                code: 'resolve-exclusive-property',
                impact: 'lossy',
                inputs: inputLocations,
                owner: 'property',
              })
            );
            continue;
          }
          if (property.descriptor.kind !== 'set') {
            throw new Error(
              `Unclassified changed schema property "${key}" in editor root "${root}" at [${path}].`
            );
          }
          repairs.push(
            schemaRepair({
              code: 'canonicalize-set-property',
              impact: 'lossless',
              inputs: inputLocations,
              outputs: [outputLocation],
              owner: 'property',
            })
          );
        }

        if (!NodeApi.isText(source) && !NodeApi.isText(targetNode)) {
          visit(
            source.children,
            targetNode.children,
            [source, ...ancestors],
            path
          );
        }
      }
    };

    visit(input, output, [], []);
    if (repairs.length === 0 && !sawReservedId) {
      throw new Error(
        `Unclassified property mutation in editor root "${root}".`
      );
    }

    return Object.freeze(repairs);
  };

  const representationEditor = Object.freeze({
    getSchema: () => api,
  }) as unknown as Editor<V>;
  const generateReservedElementId = () => {
    const compiled = getDeclarativeSchema();

    if (!compiled?.reservedElementId) return undefined;
    const generated = generatePropertyValue(
      compiled.reservedElementId,
      'element'
    );

    return typeof generated === 'string' ? generated : undefined;
  };
  const sliceFitter = createCompiledSliceFitterDelegate<V>(() => ({
    canContain,
    contentAllows,
    contentAllowsAt,
    createDeclarativeAndFill,
    editorRootLabel,
    elementUsesInlineContent,
    generateReservedElementId,
    getCompiledElement,
    getDescendant,
    getDocumentRoot,
    getDocumentRootProgram,
    getEditor: () => representationEditor,
    getElementAncestors,
    getElementBehavior,
    getElementContentRoots,
    getElementSlicePolicy,
    getElementType,
    indexConstructedRoot,
    isSetValuedProperty,
    nodePropertiesEqual,
    revision: getRegistry().schemaRevision,
    schema: getDeclarativeSchema(),
    schemaApi: api,
    structurallyEqual: jsonEqual,
    validateDeclarativeChildren,
    validateSliceVocabulary,
  }));
  const documentFitter = createCompiledDocumentFitterDelegate<V>(() => ({
    collectPropertyRepairs,
    fit: sliceFitter.fit,
    fitDirectContent: sliceFitter.fitDirectContent,
    generateReservedElementId,
    getDescendant,
    getDocumentRoot,
    getEditor: () => representationEditor,
    getElementContentRoots,
    getRootContent,
    getVocabulary,
    indexConstructedRoot,
    isSetValuedProperty,
    loadElementIds: (incoming, mode = 'fill') => {
      const compiled = getDeclarativeSchema();
      const registry = getRegistry();
      const admission = registry?.contributions
        ? onlyDocumentAdmission(
            getRegistryContributions(registry, documentAdmissionPoint)
          )
        : (DETACHED_ADMISSIONS.get(registry) ?? null);

      return compiled?.reservedElementId && draws === null
        ? loadElementIds(compiled, incoming, admission, {
            mode,
            nextId: generateReservedElementId,
          })
        : null;
    },
    observeRootCanonicalization,
    revision: getRegistry().schemaRevision,
    schema: getDeclarativeSchema(),
    schemaApi: api,
    validateDocument: assertDocument,
    withDocumentOwnershipTracker,
    withoutGeneration,
  }));
  const fit: InternalEditorSchemaApi<V>['fit'] = sliceFitter.fit;
  const fitClosedBlock: InternalEditorSchemaApi<V>['fitClosedBlock'] = (
    block,
    { at, root = 'main' }
  ) => {
    const ancestors = getSlotAncestors(at, root);

    return ancestors
      ? sliceFitter.fitClosedBlock(block, { ancestors, path: at, root })
      : null;
  };
  const fitPlacements: InternalEditorSchemaApi<V>['fitPlacements'] =
    sliceFitter.fitPlacements;
  const fitContent: InternalEditorSchemaApi<V>['fitContent'] =
    sliceFitter.fitContent;
  const fitDocument: InternalEditorSchemaApi<V>['fitDocument'] =
    documentFitter.fitDocument;
  const fitDocumentRaw: InternalEditorSchemaApi<V>['fitDocumentRaw'] =
    documentFitter.fitDocumentRaw;
  const fitDocumentRawWithReport: InternalEditorSchemaApi<V>['fitDocumentRawWithReport'] =
    documentFitter.fitDocumentRawWithReport;
  const fitDocumentWithReport: InternalEditorSchemaApi<V>['fitDocumentWithReport'] =
    documentFitter.fitDocumentWithReport;
  const fitDocumentAndMapPositions: InternalEditorSchemaApi<V>['fitDocumentAndMapPositions'] =
    documentFitter.fitDocumentAndMapPositions;
  const fitDocumentWithSelection: InternalEditorSchemaApi<V>['fitDocumentWithSelection'] =
    documentFitter.fitDocumentWithSelection;
  const findWrapping: InternalEditorSchemaApi<V>['findWrapping'] =
    sliceFitter.findWrapping;

  type ValidationPhase = 'boundary' | 'canonical' | 'draft';

  const EMPTY_RESERVED = new Set<string>();
  const TEXT_RESERVED_KEYS = new Set<string>(['text']);
  const ELEMENT_RESERVED_KEYS = new Set<string>(['children', 'type']);
  const ELEMENT_RESERVED_KEYS_WITH_CHILD_ROOTS = new Set<string>([
    'childRoots',
    'children',
    'type',
  ]);
  const EMPTY_ANCESTORS: readonly Element[] = Object.freeze([]);

  const isOptionalPreserveRemoteProperty = (
    schema: CompiledEditorSchema,
    key: string,
    property: CompiledSchemaProperty
  ): boolean => {
    if (!schema.closedLocalWrites) return false;
    if (key === 'id' || key === 'childRoots') return false;
    if (key === 'authored' || key.startsWith('authored-')) return false;
    if (property.merge === 'set') return false;
    const { descriptor, lifecycle } = property;

    if (
      lifecycle.unique === true ||
      descriptor.required ||
      descriptor.generate !== undefined ||
      (Object.hasOwn(descriptor, 'default') && !descriptor.omitDefault) ||
      lifecycle.split === 'drop' ||
      lifecycle.copy === 'drop'
    ) {
      return false;
    }
    if (property.placement === 'text' && property.role === 'metadata') {
      return false;
    }
    if (property.placement === 'element') {
      for (const el of schema.elements.byType.values()) {
        if (el.structure?.kind !== 'grid') continue;
        if (
          (el.structure.role === 'grid' &&
            el.structure.columnSizes?.key === key) ||
          (el.structure.role === 'cell' &&
            (el.structure.columnSpan?.key === key ||
              el.structure.rowSpan?.key === key))
        ) {
          return false;
        }
      }
    }

    return true;
  };

  const canonicalizeDeclarativePropertyRecord = (
    source: Readonly<Record<string, unknown>>,
    schema: CompiledEditorSchema,
    placement: 'element' | 'text',
    context: CompiledSchemaTargetContext | null,
    reserved: ReadonlySet<string>,
    dropMisplaced: boolean,
    openAncestorBoundary = false,
    validationLocation?:
      | EditorSchemaValidationLocation
      | (() => EditorSchemaValidationLocation),
    carried?: (key: string, forbidsContentMarks?: boolean) => boolean,
    phase: ValidationPhase = 'canonical'
  ) => {
    const resolveValidationLocation =
      typeof validationLocation === 'function'
        ? validationLocation
        : validationLocation
          ? () => validationLocation
          : undefined;
    const isValidating = resolveValidationLocation !== undefined;
    const reservedId =
      placement === 'element' ? schema.reservedElementId : null;
    const buckets = context ? getSchemaPropertyBuckets(schema) : null;
    const canonicalizeProperty = (
      key: string,
      property: CompiledSchemaProperty,
      value: unknown
    ) => {
      try {
        return (
          isValidating ? validatePropertyValue : canonicalizePropertyValue
        )(`Editor ${placement} property "${key}"`, property.descriptor, value);
      } catch (error) {
        if (!resolveValidationLocation) throw error;

        throw createEditorSchemaValidationError(
          'invalid-property-value',
          error instanceof Error
            ? error.message
            : `Editor ${placement} property "${key}" is invalid.`,
          resolveValidationLocation(),
          {
            cause: error,
            property: { candidates: [property], key, placement },
          }
        );
      }
    };

    if (isValidating) {
      for (const key in source) {
        if (!Object.hasOwn(source, key) || reserved.has(key)) continue;
        const value = source[key];

        if (key === 'id' && reservedId) {
          if (!isValidElementId(value)) {
            assertValidElementId(value, resolveValidationLocation());
          }
          continue;
        }
        const candidates = getCompiledPropertyCandidates(
          schema,
          placement,
          key
        );
        const property = context
          ? resolveCompiledSchemaProperty(schema, placement, key, context)
          : candidates.length === 1 && !candidates[0].target
            ? candidates[0]
            : null;

        if (!property) {
          if (candidates.length > 0) {
            const forbidsContentMarks =
              placement === 'text' &&
              context !== null &&
              schema.elements.byType.get(context.type)?.behavior
                .contentMarks === false;
            const boundaryProperty =
              openAncestorBoundary && context
                ? candidates.find(
                    (candidate) =>
                      !(forbidsContentMarks && candidate.role === 'content') &&
                      matchesTargetWithOpenAncestorBoundary(
                        schema,
                        candidate.target,
                        context
                      ) === 'unknown'
                  )
                : undefined;

            if (boundaryProperty) {
              canonicalizeProperty(key, boundaryProperty, value);
              continue;
            }
            if (dropMisplaced || carried?.(key, forbidsContentMarks)) continue;
            const isAuthoredKey =
              key === 'authored' || key.startsWith('authored-');
            const isUnknownContext =
              context !== null &&
              (!schema.elements.byType.has(context.type) ||
                (context.ancestors ?? []).some(
                  (ancestor) => !schema.elements.byType.has(ancestor)
                ));

            const updateTags = detached
              ? null
              : getCurrentUpdateTags(getEditor());
            const isSyncAdmit = updateTags?.includes('sync-admit') ?? false;
            const isCollabReplay =
              (updateTags?.includes('collaboration') ?? false) && !isSyncAdmit;

            if (
              schema.unknown !== 'reject' &&
              !isAuthoredKey &&
              !forbidsContentMarks &&
              (isUnknownContext ||
                (schema.closedLocalWrites &&
                  !isSyncAdmit &&
                  (!carried || isCollabReplay)))
            ) {
              if (placement === 'element') {
                snapshotEditorJsonValue(
                  value,
                  `Editor ${placement} property "${key}"`
                );
              }
              continue;
            }
            const message =
              placement === 'text'
                ? `Editor text property "${key}" cannot target editor element "${
                    context?.type || 'root'
                  }".`
                : `Schema ${placement} property "${key}" cannot target element "${
                    context?.type ?? ''
                  }".`;

            throw createEditorSchemaValidationError(
              'property-target-mismatch',
              message,
              resolveValidationLocation(),
              { property: { candidates, key, placement } }
            );
          }
          const forbidsUnknownContentMarks =
            schema.closedLocalWrites &&
            placement === 'text' &&
            context !== null &&
            schema.elements.byType.get(context.type)?.behavior.contentMarks ===
              false;

          if (forbidsUnknownContentMarks) {
            if (dropMisplaced || carried?.(key, true)) continue;
            throw createEditorSchemaValidationError(
              'property-target-mismatch',
              `Editor text property "${key}" cannot target editor element "${
                context?.type || 'root'
              }".`,
              resolveValidationLocation()
            );
          }
          if (schema.unknown === 'reject') {
            throw createEditorSchemaValidationError(
              'unknown-property',
              `Unknown ${placement} property "${key}" in closed editor schema.`,
              resolveValidationLocation()
            );
          }
          if (placement === 'element') {
            snapshotEditorJsonValue(
              value,
              `Editor ${placement} property "${key}"`
            );
          }
          continue;
        }

        try {
          canonicalizeProperty(key, property, value);
        } catch (error) {
          if (error instanceof EditorSchemaValidationError && carried?.(key)) {
            continue;
          }
          if (
            error instanceof EditorSchemaValidationError &&
            isOptionalPreserveRemoteProperty(schema, key, property)
          ) {
            snapshotEditorJsonValue(
              value,
              `Editor ${placement} property "${key}"`
            );
            continue;
          }
          throw error;
        }
      }

      if (context && buckets && phase !== 'draft') {
        const defaulted =
          placement === 'element'
            ? buckets.elementDefaultedByType.get(context.type)
            : buckets.textDefaultedByParentType.get(context.type);

        if (defaulted) {
          for (const property of defaulted) {
            const key = property.key as string;

            if (
              Object.hasOwn(source, key) ||
              !matchesCompiledSchemaTarget(schema, property.target, context)
            ) {
              continue;
            }
            throw createEditorSchemaValidationError(
              'missing-property',
              `Editor ${placement} requires canonical property "${key}".`,
              resolveValidationLocation(),
              {
                property: {
                  candidates: [property],
                  key,
                  placement,
                },
              }
            );
          }
        }
      }

      if (reservedId && !Object.hasOwn(source, 'id') && phase === 'canonical') {
        throw createEditorSchemaValidationError(
          'missing-property',
          'Editor element requires canonical property "id".',
          resolveValidationLocation(),
          {
            property: {
              candidates: [reservedId],
              key: 'id',
              placement: 'element',
            },
          }
        );
      }

      if (context && buckets) {
        const required =
          placement === 'element'
            ? buckets.elementRequiredByType.get(context.type)
            : buckets.textRequiredByParentType.get(context.type);

        if (required) {
          for (const property of required) {
            const key = property.key as string;

            if (
              Object.hasOwn(source, key) ||
              !matchesCompiledSchemaTarget(schema, property.target, context)
            ) {
              continue;
            }
            throw createEditorSchemaValidationError(
              'missing-property',
              `Editor ${placement} requires property "${key}".`,
              resolveValidationLocation(),
              {
                property: {
                  candidates: [property],
                  key,
                  placement,
                },
              }
            );
          }
        }
      }

      if (
        placement === 'text' &&
        context &&
        canonicalizeCompiledExclusiveTextProperties(schema, source, context) !==
          source
      ) {
        throw createEditorSchemaValidationError(
          'exclusive-property-conflict',
          'Editor text properties contain mutually exclusive schema properties.',
          resolveValidationLocation()
        );
      }

      return source;
    }

    let output: Record<string, unknown> | null = null;
    const ensureOutput = (processedThroughKey?: string) => {
      if (output) return output;
      output = {};
      for (const key of reserved) {
        if (Object.hasOwn(source, key)) output[key] = source[key];
      }
      if (processedThroughKey !== undefined) {
        for (const key in source) {
          if (!Object.hasOwn(source, key)) continue;
          if (key === processedThroughKey) break;
          if (reserved.has(key)) continue;
          output[key] = source[key];
        }
      } else {
        for (const key in source) {
          if (!Object.hasOwn(source, key) || reserved.has(key)) continue;
          output[key] = source[key];
        }
      }

      return output;
    };

    for (const key in source) {
      if (!Object.hasOwn(source, key) || reserved.has(key)) continue;
      const value = source[key];

      if (key === 'id' && reservedId) {
        if (!isValidElementId(value)) {
          assertValidElementId(value, {
            nodeType: context?.type,
            path: [],
            root: context?.root ?? null,
          });
        }
        if (output) (output as Record<string, unknown>).id = value;
        continue;
      }
      const candidates = getCompiledPropertyCandidates(schema, placement, key);
      const property = context
        ? resolveCompiledSchemaProperty(schema, placement, key, context)
        : candidates.length === 1 && !candidates[0].target
          ? candidates[0]
          : null;

      if (!property) {
        if (candidates.length > 0) {
          const forbidsContentMarks =
            placement === 'text' &&
            context !== null &&
            schema.elements.byType.get(context.type)?.behavior.contentMarks ===
              false;
          const boundaryProperty =
            openAncestorBoundary && context
              ? candidates.find(
                  (candidate) =>
                    !(forbidsContentMarks && candidate.role === 'content') &&
                    matchesTargetWithOpenAncestorBoundary(
                      schema,
                      candidate.target,
                      context
                    ) === 'unknown'
                )
              : undefined;

          if (boundaryProperty) {
            const nextVal = canonicalizeProperty(key, boundaryProperty, value);

            if (output || !Object.is(nextVal, value)) {
              ensureOutput(key)[key] = nextVal;
            }
            continue;
          }
          if (dropMisplaced || carried?.(key, forbidsContentMarks)) {
            ensureOutput(key);
            continue;
          }
          const isAuthoredKey =
            key === 'authored' || key.startsWith('authored-');
          const isUnknownContext =
            context !== null &&
            (!schema.elements.byType.has(context.type) ||
              (context.ancestors ?? []).some(
                (ancestor) => !schema.elements.byType.has(ancestor)
              ));

          const updateTags = detached
            ? null
            : getCurrentUpdateTags(getEditor());
          const isSyncAdmit = updateTags?.includes('sync-admit') ?? false;
          const isCollabReplay =
            (updateTags?.includes('collaboration') ?? false) && !isSyncAdmit;

          if (
            schema.unknown !== 'reject' &&
            !isAuthoredKey &&
            !forbidsContentMarks &&
            (isUnknownContext ||
              (schema.closedLocalWrites &&
                !isSyncAdmit &&
                (!carried || isCollabReplay)))
          ) {
            const snapped = snapshotEditorJsonValue(
              value,
              `Editor ${placement} property "${key}"`
            );

            if (output || !Object.is(snapped, value)) {
              ensureOutput(key)[key] = snapped;
            }
            continue;
          }
          const message = `Schema ${placement} property "${key}" cannot target ${
            placement === 'text'
              ? `text under "${context?.type ?? ''}"`
              : `element "${context?.type ?? ''}"`
          }.`;

          throw new EditorSchemaValidationError(message);
        }
        const forbidsUnknownContentMarks =
          schema.closedLocalWrites &&
          placement === 'text' &&
          context !== null &&
          schema.elements.byType.get(context.type)?.behavior.contentMarks ===
            false;

        if (forbidsUnknownContentMarks) {
          if (dropMisplaced || carried?.(key, true)) {
            ensureOutput(key);
            continue;
          }
          throw new EditorSchemaValidationError(
            `Schema text property "${key}" cannot target text under "${context?.type ?? ''}".`
          );
        }
        if (schema.unknown === 'reject') {
          throw new EditorSchemaValidationError(
            `Unknown ${placement} property "${key}" in closed editor schema.`
          );
        }
        const snapped = snapshotEditorJsonValue(
          value,
          `Editor ${placement} property "${key}"`
        );

        if (output || !Object.is(snapped, value)) {
          ensureOutput(key)[key] = snapped;
        }
        continue;
      }

      try {
        const nextVal = canonicalizeProperty(key, property, value);

        if (output) {
          (output as Record<string, unknown>)[key] = nextVal;
        } else if (!Object.is(nextVal, value) && !jsonEqual(value, nextVal)) {
          ensureOutput(key)[key] = nextVal;
        }
      } catch (error) {
        // A place whose declaration rejects the value cannot hold it either.
        if (error instanceof EditorSchemaValidationError && carried?.(key)) {
          ensureOutput(key);
          continue;
        }
        if (
          error instanceof EditorSchemaValidationError &&
          isOptionalPreserveRemoteProperty(schema, key, property)
        ) {
          const snapped = snapshotEditorJsonValue(
            value,
            `Editor ${placement} property "${key}"`
          );

          if (output || !Object.is(snapped, value)) {
            ensureOutput(key)[key] = snapped;
          }
          continue;
        }
        throw error;
      }
    }

    if (context && buckets) {
      const defaulted =
        placement === 'element'
          ? buckets.elementDefaultedByType.get(context.type)
          : buckets.textDefaultedByParentType.get(context.type);

      if (defaulted) {
        for (const property of defaulted) {
          const key = property.key as string;
          const target = output ?? source;

          if (
            Object.hasOwn(target, key) ||
            !matchesCompiledSchemaTarget(schema, property.target, context)
          ) {
            continue;
          }
          ensureOutput()[key] = property.descriptor.generate
            ? canonicalizeProperty(
                key,
                property,
                generatePropertyValue(property, placement)
              )
            : property.descriptor.default;
        }
      }
    }

    if (reservedId && !Object.hasOwn(output ?? source, 'id')) {
      ensureOutput().id = generatePropertyValue(reservedId, 'element');
    }

    if (context && buckets) {
      const required =
        placement === 'element'
          ? buckets.elementRequiredByType.get(context.type)
          : buckets.textRequiredByParentType.get(context.type);

      if (required) {
        for (const property of required) {
          const key = property.key as string;

          if (
            Object.hasOwn(output ?? source, key) ||
            !matchesCompiledSchemaTarget(schema, property.target, context)
          ) {
            continue;
          }
          throw new MissingPropertyError({
            code: 'missing-property',
            message: `Editor ${placement} requires property "${key}".`,
            path: [],
            root: null,
          });
        }
      }
    }

    const baseOutput = output ?? source;
    const canonicalOutput =
      placement === 'text' && context
        ? canonicalizeCompiledExclusiveTextProperties(
            schema,
            baseOutput,
            context
          )
        : baseOutput;

    if (canonicalOutput === source) return source;

    const sourceKeys = Object.keys(source);
    const outputKeys = Object.keys(canonicalOutput);

    return sourceKeys.length === outputKeys.length &&
      sourceKeys.every(
        (key) =>
          Object.hasOwn(canonicalOutput, key) &&
          jsonEqual(source[key], canonicalOutput[key])
      )
      ? source
      : canonicalOutput;
  };

  const canonicalizeDeclarativeChildren = (
    children: readonly Descendant[],
    schema: CompiledEditorSchema,
    root: RootKey,
    ancestors: readonly Element[],
    dropMisplaced: boolean,
    baseline?: Readonly<{
      children: NodeList<Descendant>;
      from: number;
      shift: number;
    }>,
    carried?: CarriedPropertyHook,
    prefix: readonly number[] = [],
    skipChildrenNodes?: ReadonlySet<object>
  ): readonly Descendant[] => {
    let canonical: Descendant[] | null = null;

    for (let index = 0; index < children.length; index += 1) {
      const node = children[index];
      const at = index + (baseline?.from ?? 0);
      const previous = baseline?.children.at(at);

      if (
        node === previous ||
        (baseline !== undefined &&
          baseline.shift !== 0 &&
          node === baseline.children.at(at + baseline.shift))
      ) {
        if (canonical) canonical[index] = node;
        continue;
      }
      countCoreWork('canonicalNodes');
      const path = carried ? [...prefix, index] : prefix;
      const carriedKey =
        carried &&
        ((key: string, forbidsContentMarks?: boolean) =>
          carried(path, node, key, forbidsContentMarks));

      let nextNode: Descendant;

      if (NodeApi.isText(node)) {
        const source = node as unknown as Readonly<Record<string, unknown>>;

        nextNode = canonicalizeDeclarativePropertyRecord(
          source,
          schema,
          'text',
          toCompiledNodeContext(node, ancestors, root),
          TEXT_RESERVED_KEYS,
          dropMisplaced,
          false,
          undefined,
          carriedKey
        ) as Text;
      } else {
        const type = getElementType(node);
        const previousChildren =
          previous &&
          !NodeApi.isText(previous) &&
          getElementType(previous) === type
            ? previous.children
            : undefined;
        const elementDef = type ? schema.elements.byType.get(type) : undefined;

        if (!type || !elementDef) {
          if (schema.unknown === 'reject') {
            throw new EditorSchemaValidationError(
              formatUnknownElementTypeMessage(type, schema.elements.byType)
            );
          }

          const reservedId = schema.reservedElementId;
          let updatedNode = node;

          if (reservedId) {
            if (Object.hasOwn(node, 'id')) {
              if (!isValidElementId((node as Record<string, unknown>).id)) {
                assertValidElementId((node as Record<string, unknown>).id, {
                  nodeType: type ?? undefined,
                  path,
                  root: root === 'main' ? null : root,
                });
              }
            } else {
              updatedNode = {
                ...node,
                id: generatePropertyValue(reservedId, 'element') as string,
              };
            }
          }

          const nested =
            updatedNode === node && !carried && skipChildrenNodes?.has(node)
              ? node.children
              : canonicalizeDeclarativeChildren(
                  node.children,
                  schema,
                  root,
                  ancestors.length === 0
                    ? [updatedNode]
                    : [updatedNode, ...ancestors],
                  dropMisplaced,
                  previousChildren && {
                    children: previousChildren,
                    from: 0,
                    shift: previousChildren.length - node.children.length,
                  },
                  carried,
                  path,
                  skipChildrenNodes
                );

          nextNode =
            updatedNode === node && nested === node.children
              ? node
              : { ...updatedNode, children: nested };
        } else {
          const properties = canonicalizeDeclarativePropertyRecord(
            node,
            schema,
            'element',
            toCompiledNodeContext(node, ancestors, root),
            elementDef.contentRoots.size > 0
              ? ELEMENT_RESERVED_KEYS_WITH_CHILD_ROOTS
              : ELEMENT_RESERVED_KEYS,
            dropMisplaced,
            false,
            undefined,
            carriedKey
          );
          const candidate = properties as unknown as Element;
          const nested =
            candidate === node && !carried && skipChildrenNodes?.has(node)
              ? node.children
              : canonicalizeDeclarativeChildren(
                  node.children,
                  schema,
                  root,
                  ancestors.length === 0
                    ? [candidate]
                    : [candidate, ...ancestors],
                  dropMisplaced,
                  previousChildren && {
                    children: previousChildren,
                    from: 0,
                    shift: previousChildren.length - node.children.length,
                  },
                  carried,
                  path,
                  skipChildrenNodes
                );

          nextNode =
            candidate === node && nested === node.children
              ? node
              : { ...candidate, children: nested, type };
        }
      }

      if (nextNode !== node) {
        if (!canonical) canonical = children.slice();
        canonical[index] = nextNode;
      } else if (canonical) {
        canonical[index] = node;
      }
    }

    return canonical ?? children;
  };

  const canonicalizeChildren: InternalEditorSchemaApi['canonicalizeChildren'] =
    (
      children,
      root,
      ancestors,
      dropMisplaced,
      baseline,
      carried,
      skipChildrenNodes
    ) => {
      const schema = getDeclarativeSchema();
      // Only the validated immutable before-root can prove unchanged properties.
      let previous: NodeList<Descendant> | undefined =
        baseline &&
        baseline.path.length === ancestors.length &&
        isRootValidatedBy(baseline.document, getValidationAuthority())
          ? rootNodes(baseline.document)
          : undefined;

      if (baseline) {
        for (let depth = 0; previous && depth < baseline.path.length; depth++) {
          const parent = previous.at(baseline.path[depth]);
          if (
            !parent ||
            NodeApi.isText(parent) ||
            getElementType(parent) !==
              getElementType(ancestors[baseline.path.length - depth - 1] ?? {})
          ) {
            previous = undefined;
            break;
          }
          previous = parent.children;
        }
      }

      const canonical = schema
        ? canonicalizeDeclarativeChildren(
            children,
            schema,
            root,
            ancestors,
            dropMisplaced,
            previous && baseline
              ? {
                  children: previous,
                  from: baseline.from,
                  shift: previous.length - baseline.afterLength,
                }
              : undefined,
            carried,
            undefined,
            skipChildrenNodes
          )
        : children;

      if (
        canonicalizationObserver?.root === root &&
        ancestors.length === 0 &&
        baseline === undefined
      ) {
        canonicalizationObserver.passes.push(
          Object.freeze({ input: children, output: canonical })
        );
      }

      return canonical;
    };

  const copyDeclarativeChildren = (
    children: readonly Descendant[],
    schema: CompiledEditorSchema,
    root: RootKey,
    ancestors: readonly Element[],
    carried?: ReadonlySet<string>
  ): readonly Descendant[] => {
    const copyProperties = (
      node: Descendant,
      placement: 'element' | 'text',
      context: CompiledSchemaTargetContext,
      reserved: ReadonlySet<string>
    ) => {
      const source = node as unknown as Readonly<Record<string, unknown>>;
      const output = Object.fromEntries(
        Object.entries(source).filter(([key]) => {
          if (reserved.has(key)) return true;
          if (
            placement === 'element' &&
            key === 'id' &&
            schema.reservedElementId !== null
          ) {
            return carried?.has('id') === true;
          }
          const property = resolveCompiledSchemaProperty(
            schema,
            placement,
            key,
            context
          );

          return (
            property?.lifecycle.copy !== 'drop' ||
            (property.lifecycle.unique === true && carried?.has(key) === true)
          );
        })
      );

      return Object.keys(output).length === Object.keys(source).length
        ? node
        : (output as unknown as Descendant);
    };

    const copied = children.map((node) => {
      if (NodeApi.isText(node)) {
        return copyProperties(
          node,
          'text',
          toCompiledNodeContext(node, ancestors, root),
          new Set(['text'])
        );
      }

      const candidate = copyProperties(
        node,
        'element',
        toCompiledNodeContext(node, ancestors, root),
        new Set(['childRoots', 'children', 'type'])
      ) as Element;
      const nested = copyDeclarativeChildren(
        node.children,
        schema,
        root,
        [candidate, ...ancestors],
        carried
      );

      return candidate === node && nested === node.children
        ? node
        : { ...candidate, children: nested };
    });

    return copied.every((node, index) => node === children[index])
      ? children
      : copied;
  };

  const copyChildrenWithoutReservedId = (
    children: readonly Descendant[]
  ): readonly Descendant[] => {
    let changed = false;
    const copied = children.map((node) => {
      if (NodeApi.isText(node)) return node;

      const nested = copyChildrenWithoutReservedId(node.children);
      const hasId = Object.hasOwn(node, 'id');

      if (!hasId && nested === node.children) return node;
      changed = true;
      const frozen = Object.isFrozen(node);

      if (!hasId) {
        const next = { ...node, children: nested };

        return frozen ? rememberDocumentNode(Object.freeze(next)) : next;
      }

      const { id: _id, ...kept } = node as Element & { id?: unknown };
      const next = { ...kept, children: nested } as Element;

      return frozen ? rememberDocumentNode(Object.freeze(next)) : next;
    });

    if (!changed) return children;

    return Object.isFrozen(children) ? Object.freeze(copied) : copied;
  };

  const copyChildren: InternalEditorSchemaApi['copyChildren'] = (
    children,
    root,
    ancestors = []
  ) => {
    const schema = getDeclarativeSchema();

    if (!schema) return children;
    let copyMode = SCHEMA_COPY_MODE.get(schema);
    if (copyMode === undefined) {
      let hasDeclaredDrop = false;

      for (const lifecycle of schema.properties.lifecycle.values()) {
        if (lifecycle.copy === 'drop') {
          hasDeclaredDrop = true;
          break;
        }
      }
      copyMode = hasDeclaredDrop
        ? 'full'
        : schema.reservedElementId !== null
          ? 'reserved-id-only'
          : 'none';
      SCHEMA_COPY_MODE.set(schema, copyMode);
    }

    if (copyMode === 'none') return children;
    if (copyMode === 'reserved-id-only') {
      return copyChildrenWithoutReservedId(children);
    }

    return copyDeclarativeChildren(children, schema, root, ancestors);
  };

  const carryChildren: InternalEditorSchemaApi['carryChildren'] = (
    children,
    root,
    ancestors = []
  ) => {
    const schema = getDeclarativeSchema();
    const carried = schema && referencedKeysOf(schema);

    return schema && carried?.size
      ? copyDeclarativeChildren(children, schema, root, ancestors, carried)
      : copyChildren(children, root, ancestors);
  };

  const copyIfCarrying: InternalEditorSchemaApi['copyIfCarrying'] = (
    children,
    root,
    ancestors = []
  ) => {
    const schema = getDeclarativeSchema();

    return schema && referencedKeysOf(schema).size > 0
      ? copyChildren(children, root, ancestors)
      : children;
  };

  const copyNodeAtWith =
    (
      copy: InternalEditorSchemaApi['copyChildren']
    ): InternalEditorSchemaApi['copyNodeAt'] =>
    (node, path, root = 'main') => {
      const children = getDocumentRootNodes(getDocument(), root);

      return copy(
        node ? [node] : [],
        root,
        getElementAncestors(children, path)
      )[0];
    };
  const copyNodeAt = copyNodeAtWith(copyChildren);
  const carryNodeAt = copyNodeAtWith(carryChildren);

  const getTextProperty = (
    schema: CompiledEditorSchema,
    key: string,
    options: RuntimeTextTargetOptions = {}
  ) => {
    const parentType = options.parent
      ? (getElementType(options.parent) ?? '')
      : '';

    return getTextPropertyInParent(
      schema,
      key,
      parentType ? toCompiledTargetContext(parentType, options) : null
    );
  };

  const getTextTargetOptions = (
    value: EditorDocumentValue,
    path: Path,
    root: RootKey = 'main'
  ): RuntimeTextTargetOptions => {
    const children = getDocumentRootNodes(value, root);
    const ancestors = getElementAncestors(children, path);

    return {
      ancestors: ancestors.slice(1),
      parent: ancestors[0] ?? null,
      root,
    };
  };

  const getTextTargetOptionsAt = (
    path: Path,
    root: RootKey = 'main'
  ): RuntimeTextTargetOptions =>
    getTextTargetOptions(getDocument(), path, root);

  const getElementTargetOptionsAt = (
    path: Path,
    root: RootKey = 'main',
    children = getDocumentRootNodes(getDocument(), root)
  ): RuntimeTargetOptions => ({
    ancestors: getElementAncestors(children, path),
    root,
  });

  const keepsElementPropertyOnSplit = (
    schema: CompiledEditorSchema,
    key: string,
    context: CompiledSchemaTargetContext
  ) => {
    if (key === 'type') return true;
    if (key === 'id' && schema.reservedElementId !== null) return false;
    const property = resolveCompiledSchemaProperty(
      schema,
      'element',
      key,
      context
    );

    return property
      ? property.lifecycle.split === 'preserve'
      : schema.unknown !== 'reject' &&
          getCompiledPropertyCandidates(schema, 'element', key).length === 0;
  };

  const elementPropertiesForSplitIn = (
    element: Element,
    options: RuntimeTargetOptions
  ) => {
    const schema = getDeclarativeSchema();

    if (!schema) return NodeApi.extractProps(element);
    const context = toCompiledTargetContext(
      getElementType(element) ?? '',
      options
    );

    const kept = Object.fromEntries(
      Object.entries(NodeApi.extractProps(element)).filter(([key]) =>
        keepsElementPropertyOnSplit(schema, key, context)
      )
    );

    if (schema.reservedElementId !== null && !Object.hasOwn(kept, 'id')) {
      kept.id = generatePropertyValue(schema.reservedElementId, 'element');
    }

    return Object.freeze(kept);
  };

  const elementPropertiesForSplitAt = (
    element: Element,
    path: Path,
    root: RootKey = 'main',
    children?: NodeList<Descendant>
  ) =>
    elementPropertiesForSplitIn(
      element,
      getElementTargetOptionsAt(path, root, children)
    );

  const elementPropertiesForSplitUnder = (
    element: Element,
    ancestors: readonly Element[],
    root: RootKey = 'main'
  ) => elementPropertiesForSplitIn(element, { ancestors, root });

  const elementSplitKeepsIn: InternalEditorSchemaApi['elementSplitKeepsIn'] = (
    source,
    continuation,
    {
      continuationAncestors: ancestors,
      continuationIndex,
      root,
      sourceAncestors,
    }
  ) => {
    const schema = getDeclarativeSchema();

    if (!schema) return () => true;
    const [parent] = ancestors;
    const content = parent
      ? getCompiledElement(parent)?.content
      : getRootContent(root);
    const continuationSlotFixed =
      content?.prefix?.[continuationIndex]?.properties ?? {};
    const from = toCompiledTargetContext(getElementType(source) ?? '', {
      ancestors: sourceAncestors,
      root,
    });
    const landed = toCompiledTargetContext(getElementType(continuation) ?? '', {
      ancestors,
      root,
    });
    const retyped = continuation.type !== source.type;
    const to =
      retyped || !jsonEqual(from.ancestors, landed.ancestors) ? landed : null;

    return (key, value) => {
      if (
        Object.hasOwn(continuationSlotFixed, key) ||
        !keepsElementPropertyOnSplit(schema, key, from)
      ) {
        return false;
      }
      if (!to) return true;
      if (key === 'type') return !retyped;
      if (!retyped) return keepsElementPropertyOnSplit(schema, key, to);
      const keep = typeChangeKeep(schema, key, from, to);

      return keep !== null && (value === undefined || keep(value) !== null);
    };
  };

  const elementSplitKeepsAt: InternalEditorSchemaApi['elementSplitKeepsAt'] = (
    source,
    continuation,
    { children, path, root }
  ) => {
    const ancestors = getElementAncestors(children, path);

    return elementSplitKeepsIn(source, continuation, {
      continuationAncestors: ancestors,
      continuationIndex: getDefined(path.at(-1)) + 1,
      root,
      sourceAncestors: ancestors,
    });
  };

  const elementDeclaredPropertiesIn: InternalEditorSchemaApi['elementDeclaredPropertiesIn'] =
    (element, { ancestors, root }) => {
      const schema = getDeclarativeSchema();
      const declared = new Map<string, unknown>();

      if (!schema) return declared;
      const context = toCompiledTargetContext(getElementType(element) ?? '', {
        ancestors,
        root,
      });

      for (const id of schema.properties.elementAllowedByType.get(
        context.type
      ) ?? []) {
        const property = schema.properties.byId.get(id);

        if (
          !property ||
          typeof property.key !== 'string' ||
          !matchesCompiledSchemaTarget(schema, property.target, context)
        ) {
          continue;
        }
        if (declared.get(property.key) === undefined) {
          declared.set(
            property.key,
            property.descriptor.omitDefault
              ? undefined
              : getPropertyDefault(property)
          );
        }
      }
      if (schema.reservedElementId && !declared.has('id')) {
        declared.set('id', undefined);
      }

      return declared;
    };

  const elementPropertyLanding: InternalEditorSchemaApi['elementPropertyLanding'] =
    (element, key, ancestors, root) => {
      const schema = getDeclarativeSchema();

      return schema
        ? (resolveCompiledSchemaProperty(
            schema,
            'element',
            key,
            toCompiledTargetContext(getElementType(element) ?? '', {
              ancestors,
              root,
            })
          )?.lifecycle.landing ?? 'preserve')
        : 'preserve';
    };

  const getTextPropertyAt = (
    key: string,
    path: Path,
    root: RootKey = 'main'
  ) => {
    const schema = getDeclarativeSchema();

    return schema
      ? getTextProperty(schema, key, getTextTargetOptionsAt(path, root))
      : null;
  };

  const canonicalizeTextPropertiesIn = (
    properties: Readonly<Record<string, unknown>>,
    [parentType, ...ancestors]: readonly string[],
    root: RootKey = 'main',
    preferredKey?: string
  ) => {
    const schema = getDeclarativeSchema();

    return schema && parentType
      ? canonicalizeCompiledExclusiveTextProperties(
          schema,
          properties,
          { ...toCompiledTargetContext(parentType, { root }), ancestors },
          preferredKey
        )
      : properties;
  };

  const canonicalizeTextPropertiesAt = (
    properties: Readonly<Record<string, unknown>>,
    path: Path,
    root: RootKey = 'main',
    preferredKey?: string,
    value: EditorDocumentValue = getDocument()
  ) => {
    const { ancestors = [], parent } = getTextTargetOptions(value, path, root);

    return canonicalizeTextPropertiesIn(
      properties,
      parent
        ? [
            getElementType(parent) ?? '',
            ...ancestors.flatMap((element) => getElementType(element) ?? []),
          ]
        : [],
      root,
      preferredKey
    );
  };

  const isSetValuedProperty = (
    _node: JsonNode,
    key: string,
    context: DocumentPropertyContext
  ) => {
    const schema = getDeclarativeSchema();

    return Boolean(
      schema &&
      resolveCompiledSchemaProperty(schema, context.placement, key, {
        ancestors: context.ancestors,
        root: context.root,
        type: context.type,
      })?.merge === 'set'
    );
  };

  const getVocabulary = (): EditorSchemaVocabulary => {
    const schema = getDeclarativeSchema();

    if (!schema) {
      return Object.freeze({
        elementTypes: Object.freeze([]),
        groupNames: Object.freeze([]),
        propertyIds: Object.freeze([]),
        rootNames: Object.freeze([]),
      });
    }

    return schema.vocabulary;
  };

  const textPropertyAppliesToContext = (
    parent: Element,
    key: string,
    options: RuntimeTargetOptions = {}
  ) => {
    const schema = getDeclarativeSchema();

    if (!schema) return true;
    const candidates = getCompiledPropertyCandidates(schema, 'text', key);

    if (candidates.length === 0) {
      return (
        schema.unknown !== 'reject' &&
        schema.elements.byType.get(getElementType(parent) ?? '')?.behavior
          .contentMarks !== false
      );
    }

    return Boolean(
      resolveCompiledSchemaProperty(
        schema,
        'text',
        key,
        toCompiledTargetContext(getElementType(parent) ?? '', options)
      )
    );
  };

  const isTextPropertyAllowedAt = (
    key: string,
    path: Path,
    root: RootKey = 'main',
    value: EditorDocumentValue = getDocument()
  ) => {
    const options = getTextTargetOptions(value, path, root);

    return Boolean(
      options.parent &&
      textPropertyAppliesToContext(options.parent, key, options)
    );
  };

  const mergeCompiledTextProperty = (
    key: string,
    previous: unknown,
    value: unknown,
    options: RuntimeTextTargetOptions = {}
  ) => {
    const schema = getDeclarativeSchema();

    if (!schema) {
      return snapshotEditorJsonValue(value, `Editor text property "${key}"`);
    }
    const candidates = getCompiledPropertyCandidates(schema, 'text', key);
    const property = getTextProperty(schema, key, options);

    if (!property) {
      if (candidates.length > 0 || schema.unknown === 'reject') {
        throw new EditorSchemaValidationError(
          candidates.length > 0
            ? `Editor text property "${key}" cannot target editor element "${
                options.parent?.type ?? 'root'
              }".`
            : `Unknown text property "${key}" in closed editor schema.`
        );
      }

      return snapshotEditorJsonValue(value, `Editor text property "${key}"`);
    }

    const canonical = validatePropertyValue(
      `Editor text property "${key}"`,
      property.descriptor,
      value
    );

    if (property.merge !== 'set') return canonical;
    const previousItems =
      previous === undefined
        ? []
        : validatePropertyValue(
            `Editor text property "${key}"`,
            property.descriptor,
            previous
          );
    return normalizeSetValues([
      ...(previousItems as readonly EditorJsonValue[]),
      ...(canonical as readonly EditorJsonValue[]),
    ]) as EditorJsonValue;
  };

  const mergeTextPropertyAt = (
    key: string,
    previous: unknown,
    value: unknown,
    path: Path,
    root: RootKey = 'main'
  ) =>
    mergeCompiledTextProperty(
      key,
      previous,
      value,
      getTextTargetOptionsAt(path, root)
    );

  const getTextProperties = (text: Text) => {
    const { text: _text, ...properties } = text;

    return properties;
  };

  const textPropertiesForSplit = (
    text: Text,
    options: RuntimeTextTargetOptions = {}
  ) => {
    const schema = getDeclarativeSchema();

    if (!schema) return Object.freeze(getTextProperties(text));

    return Object.freeze(
      Object.fromEntries(
        Object.entries(getTextProperties(text)).filter(([key]) => {
          const property = getTextProperty(schema, key, options);

          return property
            ? property.lifecycle.split === 'preserve'
            : schema.unknown !== 'reject';
        })
      )
    );
  };

  const textPropertiesForSplitAt = (
    text: Text,
    path: Path,
    root: RootKey = 'main'
  ) => textPropertiesForSplit(text, getTextTargetOptionsAt(path, root));

  const typeChangeKeep = (
    schema: CompiledEditorSchema,
    key: string,
    from: CompiledSchemaTargetContext,
    to: CompiledSchemaTargetContext
  ): ((value: unknown) => Readonly<{ value: unknown }> | null) | null => {
    if (key === 'id' && schema.reservedElementId !== null) {
      return (value) => (isValidElementId(value) ? { value } : null);
    }
    if (key === 'childRoots') {
      const toSlots = schema.elements.byType.get(to.type)?.contentRoots;

      return toSlots && toSlots.size > 0 ? (value) => ({ value }) : null;
    }
    const source = resolveCompiledSchemaProperty(schema, 'element', key, from);

    if (!source) {
      return schema.unknown !== 'reject' &&
        getCompiledPropertyCandidates(schema, 'element', key).length === 0
        ? (value) => ({ value })
        : null;
    }
    if (source.lifecycle.typeChange !== 'preserve-if-allowed') return null;
    const destination = resolveCompiledSchemaProperty(
      schema,
      'element',
      key,
      to
    );

    return destination
      ? (value) => {
          try {
            return {
              value: validatePropertyValue(
                `Editor element property "${key}"`,
                destination.descriptor,
                value
              ),
            };
          } catch (error) {
            if (error instanceof ElementGenerationMaskedError) throw error;

            return null;
          }
        }
      : null;
  };

  const keptElementProperties = (
    schema: CompiledEditorSchema,
    element: Element,
    from: CompiledSchemaTargetContext,
    to: CompiledSchemaTargetContext
  ): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(NodeApi.extractProps(element)).flatMap(([key, value]) => {
        if (key === 'type') return [];
        const kept = typeChangeKeep(schema, key, from, to)?.(value);

        return kept ? [[key, kept.value]] : [];
      })
    );

  const elementForTypeChangeAt: InternalEditorSchemaApi<V>['elementForTypeChangeAt'] =
    (element, type, path, root) => {
      if (element.type === type) return element;
      const schema = getDeclarativeSchema();

      if (!schema) return Object.freeze({ ...element, type });
      const options = getElementTargetOptionsAt(path, root);
      const fromType = getElementType(element) ?? '';
      const toType = getElementType({ type }) ?? '';
      const from = toCompiledTargetContext(fromType, options);
      const to = toCompiledTargetContext(toType, options);
      const textRules = new Map<
        string,
        readonly [CompiledSchemaProperty | null, CompiledSchemaProperty | null]
      >();
      const keepsText = (key: string, value: unknown) => {
        let rule = textRules.get(key);

        if (!rule) {
          rule = [
            getTextPropertyInParent(schema, key, fromType ? from : null),
            getTextPropertyInParent(schema, key, toType ? to : null),
          ];
          textRules.set(key, rule);
        }
        const [source, destination] = rule;

        if (!source) {
          return (
            schema.unknown !== 'reject' &&
            schema.elements.byType.get(toType)?.behavior.contentMarks !== false
          );
        }
        return (
          source.lifecycle.typeChange === 'preserve-if-allowed' &&
          destination !== null &&
          acceptsPropertyValue(destination.descriptor, value)
        );
      };
      let children: Descendant[] | null = null;

      for (let index = 0; index < element.children.length; index++) {
        const child = element.children[index];

        if (!NodeApi.isText(child)) continue;
        let kept: Record<string, unknown> | null = null;

        for (const [key, value] of Object.entries(getTextProperties(child))) {
          if (keepsText(key, value)) continue;
          kept ??= { ...child };
          delete kept[key];
        }
        if (!kept) continue;
        children ??= [...element.children];
        children[index] = kept as Descendant;
      }

      return Object.freeze({
        ...keptElementProperties(schema, element, from, to),
        type,
        children: children ?? element.children,
      });
    };

  const landTextPropertiesAt: InternalEditorSchemaApi<V>['landTextPropertiesAt'] =
    (properties, at) => {
      const schema = getDeclarativeSchema();

      if (!schema) return properties;
      const children = getDocumentRootNodes(at.value, at.root);
      const ancestors = getElementAncestors(children, at.path);
      const context = toCompiledNodeContext({ text: '' }, ancestors, at.root);
      const stored = getDescendant(children, at.path);
      const kept = new Map<string, unknown>();
      const undeclared: Array<[string, unknown]> = [];

      for (const [key, value] of Object.entries(properties)) {
        if (getCompiledPropertyCandidates(schema, 'text', key).length === 0) {
          undeclared.push([key, value]);
          continue;
        }
        const property = resolveCompiledSchemaProperty(
          schema,
          'text',
          key,
          context
        );

        if (!property || acceptsPropertyValue(property.descriptor, value)) {
          kept.set(key, value);
        }
      }
      const [landed] = canonicalizeChildren(
        [{ ...Object.fromEntries(kept), text: '' }],
        at.root,
        ancestors,
        true
      );
      const storedProperties =
        stored && NodeApi.isText(stored) ? getTextProperties(stored) : {};
      const marks = Object.fromEntries([
        ...Object.entries(getTextProperties(landed as Text)).filter(
          ([key, value]) =>
            kept.has(key) ||
            (!resolveCompiledSchemaProperty(schema, 'text', key, context)
              ?.descriptor.generate &&
              (!Object.hasOwn(storedProperties, key) ||
                jsonEqual(storedProperties[key], value)))
        ),
        ...undeclared,
      ]);

      return TextApi.equals({ ...properties, text: '' }, { ...marks, text: '' })
        ? properties
        : marks;
    };

  const landNodeProperties: InternalEditorSchemaApi<V>['landNodePropertiesAt'] =
    ({ properties, retype }, path, root = 'main') => {
      const schema = getDeclarativeSchema();

      if (!schema) return { ...properties, ...retype };
      const children = getDocumentRootNodes(getDocument(), root);
      const node = getDescendant(children, path);

      if (!node) return {};
      const ancestors = getElementAncestors(children, path);
      const lands = (
        placement: 'element' | 'text',
        key: string,
        value: unknown,
        context: CompiledSchemaTargetContext
      ) => {
        if (
          placement === 'element' &&
          key === 'id' &&
          schema.reservedElementId !== null
        ) {
          return isValidElementId(value);
        }
        const property = resolveCompiledSchemaProperty(
          schema,
          placement,
          key,
          context
        );

        return property
          ? acceptsPropertyValue(property.descriptor, value)
          : schema.unknown !== 'reject' &&
              getCompiledPropertyCandidates(schema, placement, key).length ===
                0;
      };
      const survivors = (
        wanted: Readonly<Record<string, unknown>>,
        canonical: Readonly<Record<string, unknown>>
      ) =>
        Object.fromEntries(
          Object.entries(wanted).filter(
            ([key, value]) =>
              Object.hasOwn(canonical, key) && jsonEqual(canonical[key], value)
          )
        );

      if (NodeApi.isText(node)) {
        if (ancestors.length === 0) return {};
        const context = toCompiledNodeContext({ text: '' }, ancestors, root);
        const activeId = (key: string, value: unknown) => {
          const property = resolveCompiledSchemaProperty(
            schema,
            'text',
            key,
            context
          );

          return property &&
            unwrittenAs(property.descriptor, value) !== 'left-out'
            ? property.id
            : null;
        };
        const own = getTextProperties(node);
        const rank = ({ id, key }: { id: string | null; key: string }) => {
          if (id === null) return 0;

          return Object.hasOwn(own, key) ? 1 : 2;
        };
        const incoming = Object.entries(properties)
          .filter(([key, value]) => lands('text', key, value, context))
          .map(([key, value]) => ({ id: activeId(key, value), key, value }))
          .toSorted(
            (left, right) =>
              rank(left) - rank(right) ||
              (left.id ?? '').localeCompare(right.id ?? '') ||
              left.key.localeCompare(right.key)
          );
        const occupied = new Map(
          Object.entries(own).flatMap(([key, value]) => {
            const id = activeId(key, value);

            return id ? [[key, id] as const] : [];
          })
        );
        const accepted: Record<string, unknown> = {};

        for (const { id, key, value } of incoming) {
          if (
            id &&
            [...occupied].some(
              ([other, taken]) =>
                other !== key &&
                schema.properties.conflictsByPropertyId.get(taken)?.has(id)
            )
          ) {
            continue;
          }
          accepted[key] = value;
          if (id) occupied.set(key, id);
          else occupied.delete(key);
        }

        const held = Object.entries(own).filter(
          ([key]) => !Object.hasOwn(accepted, key)
        );

        try {
          return survivors(
            accepted,
            canonicalizeDeclarativePropertyRecord(
              { ...Object.fromEntries(held), ...accepted },
              schema,
              'text',
              context,
              EMPTY_RESERVED,
              true
            )
          );
        } catch (error) {
          if (error instanceof EditorSchemaValidationError) return {};
          throw error;
        }
      }

      if (!ElementApi.isElement(node)) return {};
      const index = getDefined(path.at(-1));
      const options = { ancestors, root };
      const [parent] = ancestors;
      const content = parent
        ? getCompiledElement(parent)?.content
        : getRootContent(root);
      const slotFixed = content?.prefix?.[index]?.properties ?? {};
      const landAs = (
        type: string,
        element: Element,
        identity: Readonly<Record<string, unknown>>
      ) => {
        const context = toCompiledTargetContext(
          getElementType({ type }) ?? '',
          options
        );
        const accepted = Object.fromEntries(
          Object.entries(properties).filter(
            ([key, value]) =>
              lands('element', key, value, context) &&
              (!Object.hasOwn(slotFixed, key) ||
                jsonEqual(slotFixed[key], value))
          )
        );

        try {
          const canonical = canonicalizeDeclarativePropertyRecord(
            {
              ...NodeApi.extractProps(element),
              ...accepted,
              ...identity,
              type,
            },
            schema,
            'element',
            context,
            new Set([
              'type',
              ...((schema.elements.byType.get(type)?.contentRoots.size ?? 0) > 0
                ? ['childRoots']
                : []),
            ]),
            true
          );
          const landed = survivors(accepted, canonical);

          if (
            Object.keys(survivors(identity, canonical)).length !==
            Object.keys(identity).length
          ) {
            return null;
          }
          if (type !== node.type || Object.keys(identity).length > 0) {
            const final = { ...canonical, children: element.children, type };

            validateDeclarativeChildren(
              canonicalizeDeclarativeChildren(
                [final],
                schema,
                root,
                ancestors,
                false
              ),
              schema,
              root,
              ancestors,
              path.slice(0, -1)
            );
            if (
              content &&
              !contentAllowsAt(schema, content, final, index, options)
            ) {
              return null;
            }
          }

          return landed;
        } catch (error) {
          if (error instanceof EditorSchemaValidationError) return null;
          throw error;
        }
      };

      if (retype) {
        const { type, ...identity } = retype;
        const landed = landAs(
          type,
          elementForTypeChangeAt(node, type, path, root),
          identity
        );

        if (landed) return { ...landed, ...retype };
      }

      return landAs(node.type, node, {}) ?? {};
    };

  const elementPropertiesForResetAt: InternalEditorSchemaApi<V>['elementPropertiesForResetAt'] =
    (element, at, root = 'main') => {
      const slot = resolveDefaultSlot(at, root);

      if (slot?.kind !== 'element') return null;
      const { schema, type } = slot;
      const options = getElementTargetOptionsAt(at, root);
      const context = toCompiledTargetContext(type, options);
      const changed = elementForTypeChangeAt(element, type, at, root);
      const sameType = changed === element;
      const seed: Record<string, unknown> = sameType
        ? keptElementProperties(schema, element, context, context)
        : NodeApi.extractProps(changed);

      if (sameType) {
        for (const [key, value] of Object.entries(
          NodeApi.extractProps(element)
        )) {
          const property = resolveCompiledSchemaProperty(
            schema,
            'element',
            key,
            context
          );

          if (
            property &&
            !Object.hasOwn(property.descriptor, 'default') &&
            !property.descriptor.generate
          ) {
            seed[key] = value;
          }
        }
      }

      return refuseMissingProperty(() => {
        const properties = canonicalizeDeclarativePropertyRecord(
          { ...seed, ...slot.properties, type },
          schema,
          'element',
          context,
          new Set(['type']),
          false
        ) as Partial<Element>;

        if (sameType) return properties;

        // Only the refusal matters: the subtree as the update's final
        // canonicalization will see it once `setNodes` changes the type.
        canonicalizeDeclarativeChildren(
          [{ ...properties, children: changed.children, type }],
          schema,
          root,
          options.ancestors ?? [],
          false
        );

        return properties;
      });
    };

  const validateTextProperties = (
    properties: Readonly<Record<string, unknown>>,
    parent: Element | null,
    options: RuntimeTargetOptions = {},
    location: EditorSchemaValidationLocation = toSchemaValidationLocation(
      options.root ?? 'main',
      [],
      'text',
      parent ? [parent, ...(options.ancestors ?? [])] : options.ancestors
    ),
    phase: ValidationPhase = 'canonical'
  ) => {
    const schema = getDeclarativeSchema();

    if (!schema) return;

    canonicalizeDeclarativePropertyRecord(
      properties,
      schema,
      'text',
      parent
        ? toCompiledTargetContext(getElementType(parent) ?? '', options)
        : null,
      EMPTY_RESERVED,
      false,
      false,
      location,
      undefined,
      phase
    );
  };

  const validateTextPropertiesAtValue = (
    properties: Readonly<Record<string, unknown>>,
    path: Path,
    value: EditorDocumentValue,
    root: RootKey = 'main'
  ) => {
    const options = getTextTargetOptions(value, path, root);

    validateTextProperties(
      properties,
      options.parent ?? null,
      options,
      toSchemaValidationLocation(
        root,
        path,
        'text',
        options.parent
          ? [options.parent, ...(options.ancestors ?? [])]
          : options.ancestors
      )
    );
  };

  const validateDeclarativeNodeProperties = (
    node: Descendant,
    schema: CompiledEditorSchema,
    root: RootKey,
    ancestors: readonly Element[],
    path: readonly number[],
    openAncestorBoundary = false,
    phase: ValidationPhase = 'canonical'
  ) => {
    const getLocation = () =>
      toSchemaValidationLocation(
        root,
        [...path],
        getValidationNodeType(node),
        ancestors
      );

    if (NodeApi.isText(node)) {
      const parent = ancestors[0] ?? null;
      const parentContext = parent
        ? toCompiledTargetContext(getElementType(parent) ?? '', {
            ancestors:
              ancestors.length > 1 ? ancestors.slice(1) : EMPTY_ANCESTORS,
            root,
          })
        : null;

      canonicalizeDeclarativePropertyRecord(
        node,
        schema,
        'text',
        parentContext,
        TEXT_RESERVED_KEYS,
        false,
        false,
        getLocation,
        undefined,
        phase
      );

      return null;
    }

    const type = getElementType(node);
    const element = type ? schema.elements.byType.get(type) : null;

    if (!element) {
      if (schema.unknown === 'reject') {
        throw createEditorSchemaValidationError(
          'unknown-element',
          formatUnknownElementTypeMessage(type, schema.elements.byType, [
            ...path,
          ]),
          getLocation()
        );
      }
      if (schema.reservedElementId) {
        if (!Object.hasOwn(node, 'id')) {
          if (phase === 'canonical') {
            throw createEditorSchemaValidationError(
              'missing-property',
              'Editor element requires canonical property "id".',
              getLocation(),
              {
                property: {
                  candidates: [schema.reservedElementId],
                  key: 'id',
                  placement: 'element',
                },
              }
            );
          }
        } else if (!isValidElementId((node as Record<string, unknown>).id)) {
          assertValidElementId(
            (node as Record<string, unknown>).id,
            getLocation()
          );
        }
      }

      return null;
    }

    canonicalizeDeclarativePropertyRecord(
      node,
      schema,
      'element',
      toCompiledTargetContext(getDefined(type), { ancestors, root }),
      element.contentRoots.size > 0
        ? ELEMENT_RESERVED_KEYS_WITH_CHILD_ROOTS
        : ELEMENT_RESERVED_KEYS,
      false,
      openAncestorBoundary,
      getLocation,
      undefined,
      phase
    );

    return element;
  };

  const hasDeclaredSchema = () => {
    const { records } = getRegistry().schemaContributions;

    return records ? records.size > 0 : true;
  };

  const isInlineChild = (schema: CompiledEditorSchema, child: Descendant) =>
    NodeApi.isText(child) ||
    schema.elements.byType.get(getElementType(child) ?? '')?.behavior.inline ===
      true;

  const assertUndeclaredRootBlocksOnly = (
    children: NodeList<Descendant>,
    schema: CompiledEditorSchema,
    owner: string,
    root: RootKey
  ) => {
    if (!hasDeclaredSchema()) return;

    for (let index = 0; index < children.length; index += 1) {
      const child = children.at(index);

      if (!child || !isInlineChild(schema, child)) continue;
      throw createEditorSchemaValidationError(
        'invalid-content',
        `${owner} cannot contain ${NodeApi.isText(child) ? 'text' : `inline element "${getElementType(child) ?? 'unknown'}"`}.`,
        toSchemaValidationLocation(root, [index], getValidationNodeType(child))
      );
    }
  };

  const assertUndeclaredContentUnmixed = (
    children: NodeList<Descendant>,
    schema: CompiledEditorSchema,
    owner: string,
    root: RootKey,
    path: readonly number[],
    ancestors?: () => readonly Element[] | undefined
  ) => {
    if (!hasDeclaredSchema()) return;

    let inlineIndex = -1;
    let blockIndex = -1;

    for (let index = 0; index < children.length; index += 1) {
      const child = children.at(index);

      if (!child) continue;
      if (isInlineChild(schema, child)) {
        if (inlineIndex < 0) inlineIndex = index;
      } else {
        const childType = NodeApi.isElement(child)
          ? getElementType(child)
          : null;
        const isDeclaredElement =
          childType !== null && schema.elements.byType.has(childType);

        if (
          (isDeclaredElement || !schema.closedLocalWrites) &&
          blockIndex < 0
        ) {
          blockIndex = index;
        }
      }
      if (inlineIndex >= 0 && blockIndex >= 0) {
        const offendingIndex = Math.max(inlineIndex, blockIndex);
        const offending = children.at(offendingIndex);

        throw createEditorSchemaValidationError(
          'invalid-content',
          `${owner} cannot mix text or inline elements with blocks.`,
          toSchemaValidationLocation(
            root,
            [...path, offendingIndex],
            offending ? getValidationNodeType(offending) : undefined,
            ancestors?.()
          )
        );
      }
    }
  };

  const validateDeclarativeChildren = (
    children: readonly Descendant[],
    schema: CompiledEditorSchema,
    root: RootKey,
    ancestors: readonly Element[],
    parentPath: readonly number[],
    openAncestorBoundary = false,
    validated?: (node: Descendant) => boolean,
    phase: ValidationPhase = 'canonical'
  ): void => {
    const path = [...parentPath];
    const visit = (
      list: readonly Descendant[],
      currentAncestors: readonly Element[],
      checkValidated?: (node: Descendant) => boolean
    ): void => {
      for (let index = 0; index < list.length; index += 1) {
        const node = list[index];

        if (checkValidated?.(node)) continue;
        path.push(index);

        const element = validateDeclarativeNodeProperties(
          node,
          schema,
          root,
          currentAncestors,
          path,
          openAncestorBoundary,
          phase
        );

        if (NodeApi.isText(node)) {
          path.pop();
          continue;
        }

        const type = getElementType(node);
        const content = element?.content;
        const nextAncestors =
          currentAncestors.length === 0 ? [node] : [node, ...currentAncestors];

        if (content) {
          if (node.children.length < content.min) {
            const snappedPath = [...path];

            throw createEditorSchemaValidationError(
              'invalid-content',
              `Editor element "${type}" at [${snappedPath}] requires at least ${content.min} children.`,
              toSchemaValidationLocation(
                root,
                snappedPath,
                type ?? undefined,
                currentAncestors
              )
            );
          }
          if (content.max !== null && node.children.length > content.max) {
            const snappedPath = [...path];

            throw createEditorSchemaValidationError(
              'invalid-content',
              `Editor element "${type}" at [${snappedPath}] allows at most ${content.max} children.`,
              toSchemaValidationLocation(
                root,
                snappedPath,
                type ?? undefined,
                currentAncestors
              )
            );
          }
          const childTargetOptions = { ancestors: nextAncestors, root };

          for (
            let childIndex = 0;
            childIndex < node.children.length;
            childIndex += 1
          ) {
            const child = node.children[childIndex];
            const allowed = contentAllowsAt(
              schema,
              content,
              child,
              childIndex,
              childTargetOptions
            );

            if (!allowed) {
              const childType = NodeApi.isText(child)
                ? null
                : getElementType(child);
              const snappedPath = [...path];

              throw createEditorSchemaValidationError(
                'invalid-content',
                `Editor element "${type}" at [${snappedPath}] cannot contain "${
                  NodeApi.isText(child) ? 'text' : (childType ?? 'element')
                }".`,
                toSchemaValidationLocation(
                  root,
                  [...snappedPath, childIndex],
                  getValidationNodeType(child),
                  nextAncestors
                )
              );
            }
          }
        } else {
          assertUndeclaredContentUnmixed(
            node.children,
            schema,
            `Editor element "${type ?? 'unknown'}" at [${path}]`,
            root,
            path,
            () => nextAncestors
          );
        }

        visit(node.children, nextAncestors);
        path.pop();
      }
    };

    visit(children, ancestors, validated);
  };

  const validateFragmentContents = (
    children: readonly Descendant[],
    root: RootKey = 'main'
  ) => {
    const declarative = getDeclarativeSchema();

    if (declarative) {
      validateDeclarativeChildren(
        children,
        declarative,
        root,
        [],
        [],
        true,
        undefined,
        'boundary'
      );
    }
  };
  const assertSchemaJsonValue = (
    value: unknown,
    label: string,
    location: EditorSchemaValidationLocation
  ) => {
    try {
      assertEditorJsonValue(value, label);
    } catch (error) {
      throw createEditorSchemaValidationError(
        'invalid-json',
        error instanceof Error
          ? error.message
          : `${label} must encode to JSON-compatible data.`,
        location,
        { cause: error }
      );
    }
  };
  const assertFragment: EditorStateSchemaApi<V>['assertFragment'] = (
    input: unknown
  ): asserts input is ReadonlyArray<DescendantIn<V>> => {
    const location = toSchemaValidationLocation('main', []);

    assertSchemaJsonValue(input, 'Editor document fragment', location);
    if (!Array.isArray(input)) {
      throw createEditorSchemaValidationError(
        'invalid-json',
        'Editor document fragment must be an array.',
        location
      );
    }
    const children = input as readonly Descendant[];

    validateFragmentContents(children);
  };

  const validateSliceVocabulary = (children: readonly Descendant[]) => {
    const declarative = getDeclarativeSchema();

    if (declarative) {
      const visitDeclarative = (
        node: Descendant,
        insideUnknown = false
      ): void => {
        if (NodeApi.isText(node)) {
          for (const [key, value] of Object.entries(getTextProperties(node))) {
            const candidates = getCompiledPropertyCandidates(
              declarative,
              'text',
              key
            );

            if (candidates.length === 0) {
              if (declarative.unknown === 'reject') {
                throw new EditorSchemaValidationError(
                  `Unknown text property "${key}" in closed editor schema.`
                );
              }
              continue;
            }
            const isAuthoredKey =
              key === 'authored' || key.startsWith('authored-');

            if (
              !candidates.some((property) => {
                try {
                  validatePropertyValue(
                    `Editor text property "${key}"`,
                    property.descriptor,
                    value
                  );
                  return true;
                } catch (error) {
                  if (error instanceof ElementGenerationMaskedError) {
                    throw error;
                  }

                  return false;
                }
              })
            ) {
              if (
                (insideUnknown &&
                  declarative.unknown !== 'reject' &&
                  !isAuthoredKey) ||
                candidates.some((property) =>
                  isOptionalPreserveRemoteProperty(declarative, key, property)
                )
              ) {
                snapshotEditorJsonValue(value, `Editor text property "${key}"`);
                continue;
              }
              throw new EditorSchemaValidationError(
                `Editor text property "${key}" is invalid.`
              );
            }
          }
          return;
        }

        const type = getElementType(node);
        const element = type
          ? declarative.elements.byType.get(type)
          : undefined;

        if (!element && declarative.unknown === 'reject') {
          throw new EditorSchemaValidationError(
            formatUnknownElementTypeMessage(type, declarative.elements.byType)
          );
        }
        const unknownNode = !element && declarative.unknown !== 'reject';

        for (const [key, value] of Object.entries(node)) {
          if (
            key === 'children' ||
            key === 'type' ||
            (key === 'childRoots' &&
              ((element?.contentRoots.size ?? 0) > 0 || unknownNode))
          ) {
            continue;
          }
          if (key === 'id' && declarative.reservedElementId) {
            assertValidElementId(
              value,
              toSchemaValidationLocation('main', [], type ?? undefined)
            );
            continue;
          }
          const candidates = getCompiledPropertyCandidates(
            declarative,
            'element',
            key
          );

          if (candidates.length === 0) {
            if (declarative.unknown === 'reject') {
              throw new EditorSchemaValidationError(
                `Unknown editor element property "${key}" on "${
                  type ?? 'missing'
                }" in closed editor schema.`
              );
            }
            continue;
          }
          const isAuthoredKey =
            key === 'authored' || key.startsWith('authored-');

          if (
            !candidates.some((property) => {
              try {
                validatePropertyValue(
                  `Editor element property "${key}"`,
                  property.descriptor,
                  value
                );
                return true;
              } catch (error) {
                if (error instanceof ElementGenerationMaskedError) throw error;

                return false;
              }
            })
          ) {
            if (
              (unknownNode && !isAuthoredKey) ||
              candidates.some((property) =>
                isOptionalPreserveRemoteProperty(declarative, key, property)
              )
            ) {
              snapshotEditorJsonValue(
                value,
                `Editor element property "${key}"`
              );
              continue;
            }
            throw new EditorSchemaValidationError(
              `Editor element property "${key}" is invalid.`
            );
          }
        }
        node.children.forEach((child) =>
          visitDeclarative(child, insideUnknown || unknownNode)
        );
      };

      children.forEach((child) => visitDeclarative(child, false));
    }
  };

  const assertContentSliceForSchema: InternalEditorSchemaApi<V>['assertContentSliceForSchema'] =
    (input): asserts input is ContentSlice<V> => {
      const slice = ContentSliceValue.fromJSON<V>(input);
      const declarative = getDeclarativeSchema();

      validateSliceVocabulary(slice.content);
      for (const children of Object.values(slice.roots ?? {})) {
        validateSliceVocabulary(children);
      }
      if (!declarative) return;

      const detachedRoots = slice.roots ?? {};
      const reached = new Set<string>();
      const pending: Array<
        Readonly<{ children: readonly Descendant[]; root: RootKey }>
      > = [{ children: slice.content, root: 'main' }];

      while (pending.length > 0) {
        const current = getDefined(pending.shift());

        if (reached.has(current.root)) continue;
        reached.add(current.root);

        const visit = (node: Descendant, path: readonly number[]): void => {
          if (NodeApi.isText(node)) return;
          const type = getElementType(node);
          const element = type
            ? declarative.elements.byType.get(type)
            : undefined;

          if (element && element.contentRoots.size > 0) {
            const { childRoots } = node as { childRoots?: unknown };

            if (
              typeof childRoots !== 'object' ||
              childRoots === null ||
              Array.isArray(childRoots)
            ) {
              throw new EditorSchemaValidationError(
                `Detached content slice element "${type}" at ${current.root}:[${path}] is missing its content-root references.`
              );
            }

            const references = childRoots as Readonly<Record<string, unknown>>;
            const unknownSlot = Object.keys(references).find(
              (slot) => !element.contentRoots.has(slot)
            );

            if (unknownSlot) {
              throw new EditorSchemaValidationError(
                `Detached content slice element "${type}" at ${current.root}:[${path}] has undeclared content-root reference "${unknownSlot}".`
              );
            }

            for (const slot of element.contentRoots.keys()) {
              const childRoot = Object.hasOwn(references, slot)
                ? references[slot]
                : undefined;

              if (
                typeof childRoot !== 'string' ||
                childRoot.length === 0 ||
                childRoot === 'main'
              ) {
                throw new EditorSchemaValidationError(
                  `Detached content slice element "${type}" at ${current.root}:[${path}] has an invalid content-root reference for "${slot}".`
                );
              }
              const children = readNamedRootChildren(detachedRoots, childRoot);

              if (!children) {
                if (!isDocumentRootKey(childRoot)) {
                  throw new EditorSchemaValidationError(
                    `Detached content slice element "${type}" at ${current.root}:[${path}] has an invalid content-root reference for "${slot}".`
                  );
                }
                throw new EditorSchemaValidationError(
                  `Detached content slice is missing referenced root "${childRoot}".`
                );
              }
              pending.push({ children, root: childRoot });
            }
          } else if (
            !element &&
            declarative.unknown !== 'reject' &&
            'childRoots' in node &&
            node.childRoots !== undefined &&
            node.childRoots !== null
          ) {
            const { childRoots } = node as { childRoots?: unknown };

            if (
              typeof childRoots !== 'object' ||
              childRoots === null ||
              Array.isArray(childRoots)
            ) {
              throw new EditorSchemaValidationError(
                `Detached content slice element "${type}" at ${current.root}:[${path}] has invalid content-root references.`
              );
            }
            for (const [slot, childRoot] of Object.entries(
              childRoots as Readonly<Record<string, unknown>>
            )) {
              if (
                typeof childRoot !== 'string' ||
                childRoot.length === 0 ||
                childRoot === 'main'
              ) {
                throw new EditorSchemaValidationError(
                  `Detached content slice element "${type}" at ${current.root}:[${path}] has an invalid content-root reference for "${slot}".`
                );
              }
              const children = readNamedRootChildren(detachedRoots, childRoot);

              if (!children) {
                if (!isDocumentRootKey(childRoot)) {
                  throw new EditorSchemaValidationError(
                    `Detached content slice element "${type}" at ${current.root}:[${path}] has an invalid content-root reference for "${slot}".`
                  );
                }
                throw new EditorSchemaValidationError(
                  `Detached content slice is missing referenced root "${childRoot}".`
                );
              }
              pending.push({ children, root: childRoot });
            }
          }

          node.children.forEach((child, index) =>
            visit(child, [...path, index])
          );
        };

        current.children.forEach((node, index) => visit(node, [index]));
      }

      const orphan = Object.keys(detachedRoots).find(
        (root) => !reached.has(root)
      );

      if (orphan) {
        throw new EditorSchemaValidationError(
          `Detached content slice root "${orphan}" is not reachable from its content.`
        );
      }
    };

  const validateDeclarativeRootContent = (
    root: RootKey,
    children: readonly Descendant[],
    content: CompiledSchemaContentProgram,
    schema: CompiledEditorSchema
  ) => {
    if (children.length < content.min) {
      throw createEditorSchemaValidationError(
        'invalid-content',
        `Editor ${editorRootLabel(root)} requires at least ${
          content.min
        } children.`,
        toSchemaValidationLocation(root, [])
      );
    }
    if (content.max !== null && children.length > content.max) {
      throw createEditorSchemaValidationError(
        'invalid-content',
        `Editor ${editorRootLabel(root)} allows at most ${
          content.max
        } children.`,
        toSchemaValidationLocation(root, [])
      );
    }
    for (const [index, child] of children.entries()) {
      const allowed = contentAllowsAt(schema, content, child, index, { root });

      if (!allowed) {
        throw createEditorSchemaValidationError(
          'invalid-content',
          `Editor ${editorRootLabel(root)} cannot contain "${
            NodeApi.isText(child)
              ? 'text'
              : (getElementType(child) ?? 'element')
          }".`,
          toSchemaValidationLocation(
            root,
            [index],
            getValidationNodeType(child)
          )
        );
      }
    }
  };

  const elementOwnedRootLocation = (
    value: EditorDocumentValue,
    input: ElementOwnedRootBinding | ElementOwnedRootIssue
  ) => {
    const path = findElementOwnedRootOwnerPath(
      readDocumentRootChildren(value, input.ownerRoot) ?? [],
      input
    );

    if (!path) {
      return failInvariant(
        `Element-owned root index counts a "${input.ownerType}.${
          input.slot ?? 'contentRoots'
        }" declaration the document lacks.`
      );
    }

    return toSchemaValidationLocation(input.ownerRoot, path, input.ownerType);
  };

  const throwElementOwnedRootIssue = (
    value: EditorDocumentValue,
    issue: ElementOwnedRootIssue
  ): never => {
    const location = elementOwnedRootLocation(value, issue);

    if (issue.kind === 'missing-content-roots') {
      throw createEditorSchemaValidationError(
        'invalid-root',
        `Editor element "${issue.ownerType}" is missing its declared content roots.`,
        location
      );
    }
    if (issue.kind === 'missing-slot') {
      throw createEditorSchemaValidationError(
        'invalid-root',
        `Editor element "${issue.ownerType}" is missing content root "${issue.slot}".`,
        location
      );
    }
    if (issue.childRoot !== undefined) {
      throw createEditorSchemaValidationError(
        'invalid-root',
        `Invalid document root key ${issue.childRoot}.`,
        location
      );
    }
    throw createEditorSchemaValidationError(
      'invalid-root',
      `Editor element "${issue.ownerType}" content root "${issue.slot}" must reference a secondary root key.`,
      location
    );
  };

  type ContentRootProjection = Readonly<{
    content: CompiledSchemaContentProgram;
    owner: ElementOwnedRootBinding;
  }>;

  const getProjectedRoot = (
    value: EditorDocumentValue,
    schema: CompiledEditorSchema,
    childRoot: string,
    summary = getDocumentOwnershipSummary(schema, value)
  ) => {
    let exclusive = false;
    let ownerCount = 0;
    let projection: ContentRootProjection | undefined;

    for (const grammar of summary.byChildRoot.get(childRoot) ?? []) {
      exclusive ||= grammar.ownership === 'exclusive';
      ownerCount += grammar.count;
      if (
        projection &&
        !contentProgramsEqual(projection.content, grammar.content)
      ) {
        const previous = elementOwnedRootLocation(value, projection.owner);
        const conflicting = elementOwnedRootLocation(value, grammar.owner);

        throw createEditorSchemaValidationError(
          'invalid-root',
          `Editor root "${childRoot}" has conflicting projected content grammars from ${editorRootLabel(
            projection.owner.ownerRoot
          )}:[${previous.path}] "${projection.owner.ownerType}.${
            projection.owner.slot
          }" and ${editorRootLabel(grammar.owner.ownerRoot)}:[${
            conflicting.path
          }] "${grammar.owner.ownerType}.${grammar.owner.slot}".`,
          conflicting
        );
      }
      projection ??= Object.freeze({
        content: grammar.content,
        owner: grammar.owner,
      });
    }

    if (exclusive && ownerCount !== 1 && projection) {
      throw createEditorSchemaValidationError(
        'invalid-root',
        `Exclusive editor content root "${childRoot}" must have exactly one owner; received ${ownerCount}.`,
        elementOwnedRootLocation(value, projection.owner)
      );
    }

    return projection;
  };

  const assertRequiredNamedRoots = (
    schema: CompiledEditorSchema,
    hasRoot: (name: string) => boolean
  ) => {
    for (const [name, root] of schema.roots) {
      if (isWildcardSchemaRootName(name)) continue;
      if (!hasRoot(name) && root.content.min > 0) {
        throw createEditorSchemaValidationError(
          'invalid-root',
          `Editor root "${name}" is missing from the document.`,
          toSchemaValidationLocation(name, [])
        );
      }
    }
  };

  const assertUndeclaredRoot = (
    schema: CompiledEditorSchema,
    root: RootKey,
    children: NodeList<Descendant>
  ) => {
    if (schema.unknown === 'reject') {
      throw createEditorSchemaValidationError(
        'invalid-root',
        `Undeclared editor root "${root}" in closed editor schema.`,
        toSchemaValidationLocation(root, [])
      );
    }
    if (schema.closedLocalWrites) {
      assertUndeclaredContentUnmixed(
        children,
        schema,
        `Editor ${editorRootLabel(root)}`,
        root,
        []
      );

      return;
    }
    assertUndeclaredRootBlocksOnly(
      children,
      schema,
      `Editor ${editorRootLabel(root)}`,
      root
    );
  };

  const validateContentRootOwnership = (
    value: EditorDocumentValue,
    schema: CompiledEditorSchema,
    root: RootKey,
    readRoot: (name: RootKey) => NodeList<Descendant> | undefined,
    phase: ValidationPhase,
    summary?: DocumentOwnershipSummary
  ): ContentRootProjection | null => {
    const projection =
      root === 'main'
        ? undefined
        : getProjectedRoot(value, schema, root, summary);
    const children = readRoot(root);

    if (projection) {
      if (!children) {
        throw createEditorSchemaValidationError(
          'invalid-root',
          `Editor content root "${root}" is missing from the document.`,
          elementOwnedRootLocation(value, projection.owner)
        );
      }
      if (resolveCompiledSchemaRoot(schema, root) !== undefined) {
        throw createEditorSchemaValidationError(
          'invalid-root',
          `Editor root "${root}" cannot be both named and element-owned.`,
          elementOwnedRootLocation(value, projection.owner)
        );
      }

      return projection;
    }

    if (
      phase !== 'draft' &&
      children &&
      root !== 'main' &&
      resolveCompiledSchemaRoot(schema, root) === undefined
    ) {
      assertUndeclaredRoot(schema, root, children);
    }

    return null;
  };

  const validateDeclarativeRoot = (
    children: readonly Descendant[],
    schema: CompiledEditorSchema,
    root: RootKey,
    content: CompiledSchemaContentProgram | undefined,
    phase: ValidationPhase,
    validated?: WeakMap<object, RootKey>
  ) => {
    if (
      content === undefined &&
      phase !== 'draft' &&
      schema.unknown === 'reject'
    ) {
      throw createEditorSchemaValidationError(
        'invalid-root',
        `Undeclared editor root "${root}" in closed editor schema.`,
        toSchemaValidationLocation(root, [])
      );
    }

    validateDeclarativeChildren(
      children,
      schema,
      root,
      [],
      [],
      false,
      validated ? (node) => validated.get(node) === root : undefined,
      phase
    );
    if (content) {
      validateDeclarativeRootContent(root, children, content, schema);
    } else if (phase !== 'draft') {
      if (schema.closedLocalWrites) {
        assertUndeclaredContentUnmixed(
          children,
          schema,
          `Editor ${editorRootLabel(root)}`,
          root,
          []
        );
      } else {
        assertUndeclaredRootBlocksOnly(
          children,
          schema,
          `Editor ${editorRootLabel(root)}`,
          root
        );
      }
    }
  };

  const validateDeclarativeDocument = (
    value: EditorDocumentValue,
    schema: CompiledEditorSchema
  ) => {
    const roots: Record<string, readonly Descendant[]> = {
      main: value.children,
      ...value.roots,
    };
    const readRoot = (name: RootKey) =>
      Object.hasOwn(roots, name) ? roots[name] : undefined;
    // Element-owned roots validate across owners, and custom validators can
    // depend on external state, so their nodes are not reused.
    const reuseRootNodes =
      !hasContentRoots() && !schemaHasCustomValidator(schema);
    const ownershipSummary = hasContentRoots()
      ? getDocumentOwnershipSummary(schema, value)
      : null;
    const projectedRoots = new Map<string, ContentRootProjection>();

    if (ownershipSummary) {
      for (const { index } of ownershipSummary.indexes) {
        const issue = getElementOwnedRootIssues(index)[0];

        if (issue) throwElementOwnedRootIssue(value, issue);
      }
      for (const childRoot of ownershipSummary.byChildRoot.keys()) {
        const projection = validateContentRootOwnership(
          value,
          schema,
          childRoot,
          readRoot,
          'boundary',
          ownershipSummary
        );

        if (projection) projectedRoots.set(childRoot, projection);
      }
    }

    assertRequiredNamedRoots(schema, (name) => Object.hasOwn(roots, name));

    for (const [root, children] of Object.entries(roots)) {
      validateDeclarativeRoot(
        children,
        schema,
        root,
        getDeclarativeRootProgram(schema, root) ??
          projectedRoots.get(root)?.content,
        'boundary',
        reuseRootNodes ? VALIDATED_ROOT_NODES.get(schema) : undefined
      );
    }
  };

  const documentRoots = (value: EditorDocumentValue) => {
    const roots: Record<string, DocumentIndex> = {
      main: rootIndexOf(value, 'children'),
    };

    for (const root of visitRootNames(value.roots)) {
      roots[root] = valueRootIndex(value, root);
    }

    return roots;
  };
  const frozenRoots = new Map<string, DocumentIndex>();
  const rememberValidatedDocumentRoots = (value: EditorDocumentValue) => {
    const authority = getValidationAuthority();
    const holdsFrozenIndexedNodes = (root: string, document: DocumentIndex) => {
      const checked = frozenRoots.get(root);
      const frozen = checked
        ? checked.changedChildren(document).every((range) => {
            for (let at = range[2]; at < range[3]; at += 1) {
              if (!isDeepFrozenNode(document.child(at) as Descendant)) {
                return false;
              }
            }

            return true;
          })
        : isStructurallyImmutable(document.value) &&
          (document.value as readonly Descendant[]).every((node) =>
            isDeepFrozenNode(node)
          );

      if (frozen) frozenRoots.set(root, document);

      return frozen;
    };
    const roots = documentRoots(value);

    for (const [root, document] of Object.entries(roots)) {
      if (
        isRootValidatedBy(document, authority) ||
        holdsFrozenIndexedNodes(root, document)
      ) {
        markRootValidatedBy(document, authority);
      }
    }
    for (const root of frozenRoots.keys()) {
      if (!Object.hasOwn(roots, root)) frozenRoots.delete(root);
    }
  };

  const assertDocument: EditorStateSchemaApi<V>['assertDocument'] = (
    input: unknown,
    options?: EditorSchemaAssertDocumentOptions
  ): asserts input is EditorDocumentValue<V> => {
    const unknownRecords = options?.unknownRecords;

    if (
      unknownRecords !== undefined &&
      unknownRecords !== 'preserve' &&
      unknownRecords !== 'reject'
    ) {
      throw new TypeError(
        `assertDocument({ unknownRecords }) must be "preserve" or "reject".`
      );
    }

    const validationAuthority = getValidationAuthority();
    const declarativeForCache = getDeclarativeSchema();
    const canReuseValidatedOwnedDocument =
      !schemaHasCustomValidator(declarativeForCache) &&
      !(unknownRecords === 'reject' && declarativeForCache?.closedLocalWrites);

    if (
      canReuseValidatedOwnedDocument &&
      isOwnedJsonValue(input) &&
      validationSetFor(validationAuthority, false)?.has(input) === true
    ) {
      return;
    }

    profileCoreDuration('schema-validation-full-document-boundary', () => {
      const location = toSchemaValidationLocation('main', []);
      const rejectShape = (issue: EditorDocumentShapeIssue): never => {
        const root =
          issue.kind === 'root' || issue.kind === 'root-key'
            ? issue.root
            : 'main';

        throw createEditorSchemaValidationError(
          issue.kind === 'field' || issue.kind === 'meta-key'
            ? 'invalid-document'
            : issue.kind === 'root' ||
                issue.kind === 'root-key' ||
                issue.kind === 'roots' ||
                issue.kind === 'primary-root'
              ? 'invalid-root'
              : 'invalid-json',
          getEditorDocumentShapeIssueMessage(issue),
          toSchemaValidationLocation(root, [])
        );
      };
      const value = readEditorDocument(input, rejectShape, (record) =>
        assertSchemaJsonValue(record, 'Editor document value', location)
      ) as EditorDocumentValue<V>;

      assertSharedStateRecordSet(getValueRecords(value), (message) => {
        throw createEditorSchemaValidationError(
          'invalid-document',
          message,
          location
        );
      });
      assertRecordMetaSet(getValueRecords(value), (message) => {
        throw createEditorSchemaValidationError(
          'invalid-document',
          message,
          location
        );
      });

      const declarative = getDeclarativeSchema();
      let toleratedUndeclaredRecords = false;

      if (declarative) {
        const valueRecords = getValueRecords(value);

        toleratedUndeclaredRecords = assertDeclaredRecordSets(
          Object.keys(valueRecords),
          declarative,
          unknownRecords
        );
        for (const [setName, spec] of declarative.recordSets) {
          if (spec.scope === 'session') continue;
          if (
            spec.fields === undefined &&
            spec.mixins === undefined &&
            spec.orderField === undefined
          ) {
            continue;
          }
          const ver = getRecordSetVersion(valueRecords, setName);

          if (!ver) continue;
          for (const id of recordSetIds(ver)) {
            const rec = readRecord(ver, id);

            if (!rec) continue;
            try {
              validateRecordAgainstSet(spec, setName, id, rec, {
                preserveRemotePlain: declarative.closedLocalWrites,
              });
            } catch (error) {
              throw createEditorSchemaValidationError(
                'invalid-document',
                error instanceof Error ? error.message : String(error),
                location
              );
            }
          }
        }
        validateDeclarativeDocument(value, declarative);
        if (!hasContentRoots() && !schemaHasCustomValidator(declarative)) {
          let validated = VALIDATED_ROOT_NODES.get(declarative);

          if (!validated) {
            validated = new WeakMap();
            VALIDATED_ROOT_NODES.set(declarative, validated);
          }
          const markRootNodes = (
            root: string,
            nodes: NodeList<Descendant> | readonly Descendant[]
          ) => {
            if (Array.isArray(nodes)) {
              for (const node of nodes) {
                // Owned JSON values are structurally immutable.
                if (isOwnedJsonValue(node)) validated.set(node, root);
              }
            } else {
              nodes.forEach((node) => {
                if (isOwnedJsonValue(node)) validated.set(node, root);
              });
            }
          };

          const mainLazy = lazyRootOf(value, 'children');

          markRootNodes(
            'main',
            mainLazy ? (mainLazy.nodes as NodeList<Descendant>) : value.children
          );
          for (const root of visitRootNames(value.roots)) {
            const lazy = lazyRootOf(value.roots, root);
            const nodes = lazy
              ? (lazy.nodes as NodeList<Descendant>)
              : readNamedRootChildren(value.roots, root);

            if (nodes) markRootNodes(root, nodes);
          }
        }
      }

      if (!toleratedUndeclaredRecords) {
        rememberValidatedDocumentRoots(value);
        if (canReuseValidatedOwnedDocument && isOwnedJsonValue(value)) {
          validationSetFor(validationAuthority, true)?.add(value);
        }
      }
    });
  };

  const ensureDocumentBaseline = (value: EditorDocumentValue) => {
    const authority = getValidationAuthority();

    if (
      Object.values(documentRoots(value)).every((root) =>
        isRootValidatedBy(root, authority)
      )
    ) {
      return;
    }

    assertDocument(value);
  };

  const checkDocumentChange = (
    {
      after,
      allowUnknownRecords,
      before,
      change,
      indexedAfter,
      indexedBefore,
    }: DocumentChangeValidationInput,
    beforeRoots: Readonly<Record<string, DocumentIndex>>
  ) => {
    const checked: DocumentIndex[] = [];

    if (after.roots && Object.hasOwn(after.roots, 'main')) {
      throw new EditorSchemaValidationError(
        'Editor document roots cannot redefine the primary root; use children.'
      );
    }

    const schema = getDeclarativeSchema();
    profileCoreDuration('schema-validation-incremental-hit', () => undefined);
    if (schema) {
      assertRecordChangeValid(after, change, schema, { allowUnknownRecords });
    }

    const afterRoots = documentRoots(after);
    const changedRoots = new Set([
      ...[...getInternalDocumentChangeEntries(change)].map(([root]) => root),
      ...change.createRoots,
      ...change.deleteRoots,
    ]);
    const touchedRoots = new Set(changedRoots);
    const revalidatedRoots = new Set<string>();
    const ownershipIndexes: OwnershipIndexEntry[] = [];
    let afterOwnershipSummary: DocumentOwnershipSummary | null = null;

    if (schema && hasContentRoots()) {
      const dirtyChildRoots = new Set<string>();
      let introduced: ElementOwnedRootIssue | undefined;
      const collectOwnershipChanges = (
        root: string,
        index: ElementOwnedRootIndex | null
      ) => {
        const previousBeforeRoot = Object.hasOwn(beforeRoots, root)
          ? beforeRoots[root]
          : undefined;
        const previous = previousBeforeRoot
          ? ensureElementOwnedRootIndex(
              schema,
              root,
              indexedBefore.get(root) ?? previousBeforeRoot
            )
          : null;

        for (const childRoot of getChangedElementOwnedRootKeys(
          previous,
          index
        )) {
          dirtyChildRoots.add(childRoot);
        }
        introduced ??= getIntroducedElementOwnedRootIssues(previous, index)[0];
      };

      for (const root of visitRootNames(afterRoots)) {
        const afterDocument =
          indexedAfter.get(root) ??
          (Object.hasOwn(afterRoots, root) ? afterRoots[root] : undefined);

        if (!afterDocument) continue;
        const beforeDocument =
          indexedBefore.get(root) ??
          (Object.hasOwn(beforeRoots, root) ? beforeRoots[root] : undefined) ??
          emptyIndexedDocument();
        const index = touchedRoots.has(root)
          ? rebaseElementOwnedRootIndex(
              schema,
              root,
              getInternalDocumentRootChange(change, root),
              beforeDocument,
              afterDocument
            )
          : ensureElementOwnedRootIndex(schema, root, afterDocument);

        ownershipIndexes.push({ index, root });
        if (touchedRoots.has(root)) collectOwnershipChanges(root, index);
      }
      for (const root of change.deleteRoots) {
        collectOwnershipChanges(root, null);
      }

      if (introduced) throwElementOwnedRootIssue(after, introduced);
      afterOwnershipSummary = summarizeOwnershipIndexes(ownershipIndexes);
      const ownershipRoots = new Set([
        ...dirtyChildRoots,
        ...change.createRoots,
        ...change.deleteRoots,
      ]);
      const readIndexedRoot =
        (roots: Readonly<Record<string, DocumentIndex>>) => (name: RootKey) =>
          Object.hasOwn(roots, name) ? rootNodes(roots[name]) : undefined;
      const readAfterRoot = readIndexedRoot(afterRoots);
      const readBeforeRoot = readIndexedRoot(beforeRoots);
      const baselineHasRootError = (root: string) => {
        try {
          validateContentRootOwnership(
            before,
            schema,
            root,
            readBeforeRoot,
            'canonical'
          );

          return false;
        } catch (error) {
          if (error instanceof EditorSchemaValidationError) return true;
          throw error;
        }
      };

      for (const root of ownershipRoots) {
        if (root === 'main') continue;
        try {
          const projection = validateContentRootOwnership(
            after,
            schema,
            root,
            readAfterRoot,
            'canonical',
            afterOwnershipSummary
          );

          if (projection) {
            touchedRoots.add(root);
            const beforeProgram = getDocumentRootProgram(schema, root, before);

            if (
              !beforeProgram ||
              !contentProgramsEqual(beforeProgram, projection.content)
            ) {
              revalidatedRoots.add(root);
            }
          }
        } catch (error) {
          if (
            !(error instanceof EditorSchemaValidationError) ||
            !baselineHasRootError(root)
          ) {
            throw error;
          }
        }
      }
    }
    const pathId = (path: readonly number[]) => JSON.stringify(path);
    const assertOwnJsonProperties = (
      node: Descendant,
      root: string,
      path: readonly number[]
    ) => {
      if (!isStructurallyImmutable(node)) {
        throw new EditorSchemaValidationError(
          `Changed editor node at ${root}:[${path}] must be immutable.`
        );
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === 'children' || key === 'text') continue;
        assertEditorJsonValue(
          value,
          `Editor node property "${key}" at ${root}:[${path}]`
        );
      }
    };
    const validateContentIndexes = (
      children: NodeList<Descendant>,
      content: CompiledSchemaContentProgram,
      indexes: ReadonlySet<number>,
      owner: string,
      options: RuntimeTargetOptions
    ) => {
      if (children.length < content.min) {
        throw new EditorSchemaValidationError(
          `${owner} requires at least ${content.min} children.`
        );
      }
      if (content.max !== null && children.length > content.max) {
        throw new EditorSchemaValidationError(
          `${owner} allows at most ${content.max} children.`
        );
      }
      for (const index of indexes) {
        const child = children.at(index);

        if (
          !child ||
          !schema ||
          contentAllowsAt(schema, content, child, index, options)
        ) {
          continue;
        }
        throw new EditorSchemaValidationError(
          `${owner} cannot contain "${
            NodeApi.isText(child)
              ? 'text'
              : (getElementType(child) ?? 'element')
          }".`
        );
      }
    };

    if (schema) {
      assertRequiredNamedRoots(schema, (name) =>
        Object.hasOwn(afterRoots, name)
      );
    }

    for (const root of touchedRoots) {
      if (change.deleteRoots.has(root)) continue;
      const document = Object.hasOwn(afterRoots, root)
        ? afterRoots[root]
        : undefined;

      if (!document) {
        throw new EditorSchemaValidationError(
          `Changed editor root "${root}" is missing from the document.`
        );
      }
      const afterDocument =
        indexedAfter.get(root) ??
        (changedRoots.has(root) ? undefined : document);

      if (!afterDocument || afterDocument !== document) {
        throw new EditorSchemaValidationError(
          `Changed editor root "${root}" lost its immutable construction index.`
        );
      }

      const children = rootNodes(afterDocument);
      const beforeDocument =
        indexedBefore.get(root) ??
        (Object.hasOwn(beforeRoots, root) ? beforeRoots[root] : undefined) ??
        emptyIndexedDocument();
      const rootChange = getInternalDocumentRootChange(change, root);
      const ownPaths = new Map<string, readonly number[]>();
      const recursivePaths = new Map<string, readonly number[]>();
      const parentIndexes = new Map<
        string,
        { indexes: Set<number>; path: readonly number[] }
      >();
      const addParentIndex = (path: readonly number[], index?: number) => {
        const key = pathId(path);
        const entry = parentIndexes.get(key) ?? {
          indexes: new Set<number>(),
          path: [...path],
        };

        if (index !== undefined && index >= 0) entry.indexes.add(index);
        parentIndexes.set(key, entry);
        if (path.length > 0) ownPaths.set(key, entry.path);
      };
      const addOwnPath = (path: readonly number[]) => {
        ownPaths.set(pathId(path), [...path]);
        const index = path.at(-1);

        if (index !== undefined) addParentIndex(path.slice(0, -1), index);
      };

      profileCoreDuration('schema-validation-window-discovery', () =>
        rootChange?.iterChangedRanges(
          (fromBefore, toBefore, fromAfter, toAfter) => {
            if (toBefore === fromBefore + 1 && toAfter === fromAfter + 1) {
              const beforeEntry = beforeDocument.nodeStartingAt(fromBefore);
              const afterEntry = afterDocument.nodeStartingAt(fromAfter);

              if (
                beforeEntry?.kind === 'text' &&
                afterEntry?.kind === 'text' &&
                beforeEntry.from === fromBefore &&
                afterEntry.from === fromAfter
              ) {
                ownPaths.set(pathId(afterEntry.path), afterEntry.path);
                return;
              }
            }

            for (const entry of afterDocument.nodeRangesTouching(
              fromAfter,
              toAfter
            )) {
              addOwnPath(entry.path);
              if (entry.from >= fromAfter && entry.to <= toAfter) {
                recursivePaths.set(pathId(entry.path), entry.path);
              }
            }

            for (const position of [fromAfter, toAfter]) {
              const boundary = afterDocument.childBoundaryAt(position);

              if (boundary) addParentIndex(boundary.parentPath);
            }

            // A range that writes one edge of an element, as a wrap, an
            // unwrap or a moved edge does, hands the children between the
            // edges to another parent without writing them, so each is
            // checked against the parent that now holds it.
            const edges = (
              entry: Readonly<{ from: number; to: number }>,
              from: number,
              to: number
            ) => ({
              close: from < entry.to && entry.to <= to,
              open: from <= entry.from && entry.from < to,
            });

            for (const entry of afterDocument.nodeRangesTouching(
              fromAfter,
              toAfter
            )) {
              const { close, open } = edges(entry, fromAfter, toAfter);

              if (entry.kind !== 'element' || open === close) continue;

              const node = afterDocument.node(entry.path) as Element;

              node.children.forEach((_child, index) => {
                addParentIndex(entry.path, index);
              });
            }
            for (const entry of beforeDocument.nodeRangesTouching(
              fromBefore,
              toBefore
            )) {
              const { close, open } = edges(entry, fromBefore, toBefore);

              if (entry.kind !== 'element' || open === close) continue;

              const boundary = afterDocument.childBoundaryAt(
                open ? fromAfter : toAfter
              );

              if (!boundary) continue;

              const { length } = (beforeDocument.node(entry.path) as Element)
                .children;
              const first = open ? boundary.index : boundary.index - length;

              for (let index = first; index < first + length; index++) {
                addParentIndex(boundary.parentPath, index);
              }
            }

            const beforeEntry = beforeDocument.nodeStartingAt(fromBefore);
            const afterEntry = afterDocument.nodeStartingAt(fromAfter);

            if (
              beforeEntry &&
              afterEntry &&
              toBefore === fromBefore + 1 &&
              toAfter === fromAfter + 1
            ) {
              const previous = beforeDocument.node(beforeEntry.path);
              const next = afterDocument.node(afterEntry.path);

              if (
                ElementApi.isElement(previous) &&
                ElementApi.isElement(next) &&
                getElementType(previous) !== getElementType(next)
              ) {
                recursivePaths.set(pathId(afterEntry.path), afterEntry.path);
              }
            }
          }
        )
      );

      const moved = rootChange?.movedNode(beforeDocument);

      if (moved) {
        recursivePaths.set(pathId(moved.targetPath), moved.targetPath);
        addOwnPath(moved.targetPath);
      }

      type RecursivePathIndex = {
        children: Map<number, RecursivePathIndex>;
        terminal: boolean;
      };
      const recursiveIndex: RecursivePathIndex = {
        children: new Map(),
        terminal: false,
      };
      const isRecursivelyValidated = (path: readonly number[]) => {
        let entry = recursiveIndex;

        if (entry.terminal) return true;
        for (const part of path) {
          const child = entry.children.get(part);

          if (!child) return false;
          entry = child;
          if (entry.terminal) return true;
        }

        return false;
      };
      const indexRecursivePath = (path: readonly number[]) => {
        let entry = recursiveIndex;

        for (const part of path) {
          let child = entry.children.get(part);

          if (!child) {
            child = { children: new Map(), terminal: false };
            entry.children.set(part, child);
          }
          entry = child;
        }
        entry.terminal = true;
      };
      const recursive: Array<readonly number[]> = [];

      for (const path of [...recursivePaths.values()].sort(
        (left, right) => left.length - right.length
      )) {
        if (isRecursivelyValidated(path)) continue;
        indexRecursivePath(path);
        recursive.push(path);
      }
      const validateSubtree = (
        node: Descendant,
        path: readonly number[],
        ancestors: readonly Element[],
        jsonVerified = false
      ): void => {
        if (!isStructurallyImmutable(node)) {
          throw new EditorSchemaValidationError(
            `Changed editor node at ${root}:[${path}] must be immutable.`
          );
        }
        if (!jsonVerified) {
          assertEditorJsonValue(
            node,
            `Changed editor node at ${root}:[${path}]`
          );
        }
        if (!schema) return;
        const element = validateDeclarativeNodeProperties(
          node,
          schema,
          root,
          ancestors,
          path
        );

        if (NodeApi.isText(node)) return;
        if (!isStructurallyImmutable(node.children)) {
          throw new EditorSchemaValidationError(
            `Changed editor children at ${root}:[${path}] must be immutable.`
          );
        }
        const nextAncestors = [node, ...ancestors];

        if (element?.content) {
          const allIndexes = new Set<number>();

          for (let i = 0; i < node.children.length; i += 1) {
            allIndexes.add(i);
          }
          validateContentIndexes(
            node.children,
            element.content,
            allIndexes,
            `Editor element "${node.type}" at [${path}]`,
            { ancestors: nextAncestors, root }
          );
        } else {
          assertUndeclaredContentUnmixed(
            node.children,
            schema,
            `Editor element "${getElementType(node) ?? 'unknown'}" at [${path}]`,
            root,
            path,
            () => nextAncestors
          );
        }
        for (let index = 0; index < node.children.length; index += 1) {
          validateSubtree(
            node.children[index],
            [...path, index],
            nextAncestors,
            true
          );
        }
      };

      for (const path of recursive) {
        const node = getDescendant(children, path);

        if (!node) {
          throw new EditorSchemaValidationError(
            `Cannot validate changed editor node at ${root}:[${path}].`
          );
        }
        validateSubtree(node, path, getElementAncestors(children, path));
      }

      for (const path of ownPaths.values()) {
        if (isRecursivelyValidated(path)) continue;
        const node = getDescendant(children, path);

        if (!node) continue;
        assertOwnJsonProperties(node, root, path);
        if (schema) {
          validateDeclarativeNodeProperties(
            node,
            schema,
            root,
            getElementAncestors(children, path),
            path
          );
        }
      }

      if (revalidatedRoots.has(root)) {
        addParentIndex([]);
        for (let index = 0; index < children.length; index += 1) {
          addParentIndex([], index);
        }
      }

      for (const { indexes, path } of parentIndexes.values()) {
        const parent = path.length === 0 ? null : getDescendant(children, path);
        const content =
          path.length === 0
            ? schema
              ? (getDeclarativeRootProgram(schema, root) ??
                (afterOwnershipSummary
                  ? getProgramFromBindings(
                      afterOwnershipSummary.byChildRoot.get(root)
                    )
                  : getDocumentRootProgram(schema, root, after)))
              : null
            : schema && ElementApi.isElement(parent)
              ? schema.elements.byType.get(getElementType(parent) ?? '')
                  ?.content
              : null;

        if (path.length === 0 && schema && !content) {
          assertUndeclaredRoot(schema, root, children);
          continue;
        }
        if (!content) {
          if (schema && ElementApi.isElement(parent)) {
            assertUndeclaredContentUnmixed(
              parent.children,
              schema,
              `Editor element "${getElementType(parent) ?? 'unknown'}" at [${path}]`,
              root,
              path,
              () => [parent, ...getElementAncestors(children, path)]
            );
          }
          continue;
        }
        const parentChildren =
          path.length === 0
            ? children
            : ElementApi.isElement(parent)
              ? parent.children
              : [];

        validateContentIndexes(
          parentChildren,
          content,
          indexes,
          path.length === 0
            ? `Editor ${editorRootLabel(root)}`
            : `Editor element "${(parent as Element).type}" at [${path}]`,
          {
            ancestors:
              parent && ElementApi.isElement(parent)
                ? [parent, ...getElementAncestors(children, path)]
                : [],
            root,
          }
        );
      }

      checked.push(afterDocument);
    }

    return { afterRoots, checked, touchedRoots };
  };
  const validateDocumentChange: InternalEditorSchemaApi['validateDocumentChange'] =
    (input) => {
      const authority = getValidationAuthority();
      const beforeRoots = documentRoots(input.before);
      const unvalidatedRoot = visitRootNames(beforeRoots).find(
        (root) =>
          !Object.hasOwn(beforeRoots, root) ||
          !isRootValidatedBy(beforeRoots[root], authority)
      );

      if (unvalidatedRoot) {
        throw new Error(
          `Incremental schema validation requires an explicitly validated immutable baseline for ${editorRootLabel(
            unvalidatedRoot
          )}. Call assertDocument() at the external document boundary before constructing changes.`
        );
      }

      const { afterRoots, checked, touchedRoots } = checkDocumentChange(
        input,
        beforeRoots
      );

      for (const document of checked) markRootValidatedBy(document, authority);
      for (const root of visitRootNames(afterRoots)) {
        if (
          (!Object.hasOwn(afterRoots, root) ||
            !isRootValidatedBy(afterRoots[root], authority)) &&
          !touchedRoots.has(root)
        ) {
          throw new EditorSchemaValidationError(
            `Unchanged editor root "${root}" lost validation authority.`
          );
        }
      }
    };

  const verifyCompatiblePersistedLoad: InternalEditorSchemaApi<V>['verifyCompatiblePersistedLoad'] =
    (source, run) => {
      const current = getRegistry().schemaContributions.compiled.getIdentity();
      let outcome: ReturnType<typeof run>;

      try {
        outcome = run();
      } catch (error) {
        throw createSchemaMismatchError(source, current, { cause: error });
      }
      if (hasIncompatiblePersistedRepair(outcome.repairs)) {
        throw createSchemaMismatchError(source, current);
      }

      assertCompatiblePostFitAdmission(
        outcome.fitted,
        outcome.repaired,
        getDeclarativeSchema(),
        { current, source },
        undefined,
        outcome.inputRecords
      );
      try {
        assertDocument(outcome.completed);
      } catch (error) {
        throw createSchemaMismatchError(source, current, { cause: error });
      }

      return outcome.result;
    };

  const api: InternalEditorSchemaApi<V> = Object.freeze({
    adoptDocumentBaseline: rememberValidatedDocumentRoots,
    ensureDocumentBaseline,
    cachedRootCounts: () => {
      const compiled = getDeclarativeSchema();

      return Object.freeze({
        frozen: frozenRoots.size,
        ownership: compiled ? countElementOwnedRootBuilds(compiled) : 0,
      });
    },
    allowsElementType,
    canContain,
    canContainAt,
    canContainAtRoot,
    canPlace,
    canPlaceAt,
    canPlaceAtPath,
    canWrap,
    canWrapChildren,
    holdsElementChildren,
    canonicalizeTextPropertiesAt,
    canonicalizeTextPropertiesIn,
    canonicalizeChildren,
    carryChildren,
    carryNodeAt,
    copyChildren,
    copyIfCarrying,
    copyNodeAt,
    assertContentRoot: (value, root) => {
      const declarative = getDeclarativeSchema();
      const children = readNamedRootChildren(value.roots, root);

      if (!declarative || !children) return;
      const projection = validateContentRootOwnership(
        value,
        declarative,
        root,
        (name) => readDocumentRootChildren(value, name),
        'draft'
      );
      const content =
        getDeclarativeRootProgram(declarative, root) ?? projection?.content;

      validateDeclarativeRoot(children, declarative, root, content, 'draft');
    },
    validateChildrenAt: (children, root, ancestors) => {
      const declarative = getDeclarativeSchema();

      if (declarative) {
        validateDeclarativeChildren(children, declarative, root, ancestors, []);
      }
    },
    elementPropertiesForResetAt,
    placeElementAt: placeDerivedElement,
    elementPropertiesForSplitAt,
    elementPropertiesForSplitUnder,
    elementSplitKeepsAt,
    elementSplitKeepsIn,
    elementDeclaredPropertiesIn,
    elementForTypeChangeAt,
    landTextPropertiesAt,
    landNodePropertiesAt: landNodeProperties,
    elementPropertyLanding,
    assertContentSliceForSchema,
    assertDocument,
    assertFragment,
    create,
    copy: (node, options) =>
      withSchemaDocumentScope(
        options.root,
        (effectiveRoot) =>
          copyNodeAt(node, options.at, effectiveRoot) as typeof node
      ),
    createAt,
    createDefaultChild,
    emptyTextDrops,
    fitReportSink,
    delta: () => getRegistry().schemaContributions.delta,
    element: getPublicElement,
    fit,
    fitClosedBlock,
    fitPlacements,
    fitContent,
    fitDocument,
    fitDocumentRaw,
    fitDocumentRawWithReport,
    verifyCompatiblePersistedLoad,
    fitDocumentAndMapPositions,
    fitDocumentWithReport,
    fitDocumentWithSelection,
    findWrapping,
    getElementBehavior,
    getElementContent,
    getElementContentRoots,
    getOrphanedElementOwnedRoots,
    isSetRoot,
    holdsSetRoot,
    declaresSetRoots,
    findRootOwner,
    readContentRootOwnerRoots,
    readRootGrammars,
    getElementOwnedRoots,
    getProperty,
    getElementSlicePolicy,
    getRootContent,
    holdsRootContent,
    indexConstructedRoot,
    getTextPropertyAt,
    getVocabulary,
    hasContentRoots,
    identity: () => getRegistry().schemaContributions.compiled.getIdentity(),
    isAtom: (element: Node) =>
      ElementApi.isElement(element) && getElementBehavior(element).atom,
    isBlock: (element: Node) =>
      ElementApi.isElement(element) && !getElementBehavior(element).inline,
    isElementTypeInGroup,
    acceptsPropertyValue,
    isOpaqueUnknownElement,
    isSetValuedProperty,
    isTextPropertyAllowedAt,
    isInline: (element: Node) =>
      ElementApi.isElement(element) && getElementBehavior(element).inline,
    isIsolating: (element: Node) =>
      ElementApi.isElement(element) && getElementBehavior(element).isolating,
    isObject: (element: Node) =>
      ElementApi.isElement(element) && getElementBehavior(element).object,
    isReadOnly: (element: Node) =>
      ElementApi.isElement(element) && getElementBehavior(element).readOnly,
    isSelectable: (element: Node) =>
      ElementApi.isElement(element) && getElementBehavior(element).selectable,
    isVoid: (element: Node) =>
      ElementApi.isElement(element) && getElementBehavior(element).void,
    isMarkableVoid: (element: Node) =>
      ElementApi.isElement(element) && getElementBehavior(element).markableVoid,
    property: getPublicProperty,
    mergeTextPropertyAt,
    textPropertiesForSplitAt,
    tryCreateDefaultChild,
    validateDocumentChange,
    checkDocumentChange: (input) =>
      checkDocumentChange(input, documentRoots(input.before)),
    assertRecordChangeValid: (after, change, options) => {
      const schema = getDeclarativeSchema();

      if (schema) assertRecordChangeValid(after, change, schema, options);
    },
    assertRecordSetsDeclared: (sets) => {
      const schema = getDeclarativeSchema();

      if (schema) assertDeclaredRecordSets(sets, schema);
    },
    validateTextPropertiesAtValue,
  });

  registerCompiledEditorSchemaApi(api, getDeclarativeSchema);
  INTERNAL_BY_API.set(api, api);
  REPRESENTATION_EDITOR_BY_API.set(api, representationEditor);
  if (liveEditor) {
    EDITOR_SCHEMA_API_CACHE.set(liveEditor, api);
  }

  return api;
};

const DETACHED_ADMISSIONS = new WeakMap<object, DocumentAdmission>();

/** Create immutable schema authority that cannot read or retain a live editor. @internal */
export const createDetachedEditorSchema = <V extends Value = Value>(
  schema: CompiledEditorSchema,
  document?: EditorDocumentValue<V>,
  admission?: DocumentAdmission | null
): InternalEditorSchemaApi<V> => {
  const registry = {
    schemaContributions: { compiled: schema },
    schemaRevision: schema.revision,
  } as PluginRegistry<any>;

  if (admission) {
    DETACHED_ADMISSIONS.set(registry, admission);
  }

  return createEditorSchema<V>(
    () => {
      throw new Error('Detached editor schema cannot read a live editor.');
    },
    () => registry,
    () => {
      if (document) return document;

      throw new Error(
        'Detached editor schema requires an explicit document for document-relative operations.'
      );
    },
    true
  );
};

export const holdsOneText = (
  schema: Pick<InternalEditorSchemaApi, 'getElementContent'>,
  type: string
): boolean => {
  const content = schema.getElementContent(type);

  return content?.max === 1 && content.allowsText;
};
