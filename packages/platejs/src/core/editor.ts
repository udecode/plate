import { isSnapshotReader } from './chunk-list';
import { isSafeObjectKey, pathStartsWith } from './clone';
import {
  applyDocumentPropertyDefaults,
  attachMetadataAlias,
  AUTHORED_CAPABILITY_ID,
  DESTROYED_READ_VIEW,
  EDITOR_INTERNALS,
  type EditorInternalControls,
  type EditorSurfaceRuntime,
  getBranchSourceMeta,
  getDocRootNodes,
  hasActiveReadProjection,
  inputSteps,
  isInternalReadOnlyBypassActive,
  isMeaningfulDocStep,
  localAnnotationChecks,
  mapInitialTrees,
  normalizeInitialMetadata,
  pendingInputCommits,
  projectSessionReadView,
  type ProjectedTxWrapper,
  runReadProjectionCaps,
  runWithInternalReadOnlyBypass,
  SURFACE_RUNTIMES,
  type TxProjectorContext,
  validateStepsSchemaProps,
  viewToDocumentValue,
} from './commit-pipeline';
import { runCorrections } from './corrections';
import type {
  CreateEditorOptions,
  Editor,
  EditorAdmissionCheck,
  EditorKeyHelper,
} from './editor-types';
import type { ElementIdDraft, elementIdServices } from './element-ids';
import type { Plugin } from './facet';
import {
  capabilityFacet,
  commitListener,
  componentFacet,
  correctionFacet,
  domElementSpecFacet,
  domLeafSpecFacet,
  injectFacet,
  inputRuleFacet,
  invariantFacet,
  lifecycleFacet,
  renderStaticFacet,
  schemaFacet,
} from './facets';
import {
  bindHistoryCoordinator,
  HISTORY_COORDINATORS,
  type HistoryCoordinatorBinding,
  type HistoryCoordinatorState,
} from './history-coordinator-binding';
import {
  assertEnvelopeSchema,
  isStoredSchemaIdentity,
  validateSharedStateRecords,
} from './persistence';
import { compilePlugins } from './plugin';
import type { CompiledPlugins } from './plugin-core';
import { getPluginStore, resetPluginStores } from './plugin-stores';
import {
  failErr as fail,
  failType,
  getOrInit,
  isFunction as isFn,
  isNumber,
  isObj,
  isPromiseLike,
  isString,
  makeSub,
} from './plugin-utils';
import {
  AuthoredPolicyPort,
  type CapabilitySlot,
  countWork,
  DOMHostPort,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  HOOK_BEFORE_COMMIT,
  HOOK_INTERCEPT_TX,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
  HOOK_PROJECT_READ,
  type PortToken,
  type SessionHost,
  SyncPolicyPort,
} from './ports';
import {
  buildCommitSummary,
  collectDirtyStateKeys,
  createEditorUpdate,
  EMPTY_STRING_LIST,
  isRefusalError,
  resolveCommitTags,
} from './publish';
import { attachSurfaceReaderProps, readStateOf } from './reader';
import {
  repairEmptyElements,
  repairInlineBoundaries,
  repairRootPrefix,
} from './repair';
import {
  assertValidRootKey,
  type CompiledSchema,
  compileSchema as compileCoreSchema,
  EditorSchemaValidationError,
  mapElements,
  normalizeElementChildren,
  schemaError,
  type SchemaIdentity,
  type SchemaIdentityConfig,
} from './schema';
import { resolveSelectionRoot } from './selection-root';
import {
  createDocumentSession,
  type InternalSession,
  isDocumentSession,
  sessionSteps,
  type StagedNodeTracker,
} from './session';
import { normalizeMappedRoot } from './step-mapping';
import {
  isPlainRecord,
  isValidSelectionValue,
  normalizeRoot,
} from './step-validate';
import { applyStep, getNodeAtDoc, mapPoint, mapSelection } from './steps';
import {
  consumeTrustedEditorInitForCommit,
  isTrustedInternalOriginActive,
  isTrustedRemoteActive,
  runWithTrustedEditorInit,
} from './trusted-remote';
import { createTransactionHandle, type Transaction } from './tx';
import { gcOrphanedChildRoots } from './tx-operations';
import type { TxDraft } from './tx-types';
import type {
  Commit,
  CommitDraft,
  CommitEffect,
  CommitMeta,
  Descendant,
  DocumentValue,
  HistoryReplayExtensions,
  Path,
  Point,
  ReadView,
  ReplayMeta,
  Selection,
  Step,
} from './types';
import { isElementNode, isTextNode } from './types';
import {
  collectSchemaContributions,
  fillMissingContentRoots,
  normalizeInitialRecords,
  validateCommitSchemaSteps,
} from './validate';
import { onViewCaretCommit } from './view-carets';

export { bindHistoryCoordinator, type HistoryCoordinatorBinding };
export { decodePluginTransferFormats } from './transfer-formats';
export type * from './editor-types';

const { freeze } = Object;
const EMPTY_EFFECTS: readonly CommitEffect[] =
  /*#__PURE__*/
  freeze([]);

const noop = () => {};
const bestEffort = (fn: () => void) => {
  try {
    fn();
  } catch {
    // isolate rollback / cleanup errors
  }
};
const assertSyncTx = <T>(value: T): T => {
  if (isPromiseLike(value)) failType('Transaction authors must be synchronous');
  return value;
};
const arrChanged = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length !== b.length || a.some((v, i) => b[i] !== v);
const isRefusedResult = (res: unknown): boolean =>
  res === false || (isObj(res) && (res.allow === false || res.ok === false));
const normTags = (tags: unknown): readonly string[] =>
  isString(tags) ? [tags] : Array.isArray(tags) ? tags : EMPTY_STRING_LIST;

const runCollectingFirstError = <T>(
  items: Iterable<T>,
  invoke: (item: T) => void
): void => {
  let first: unknown;
  let failed = false;
  for (const item of items) {
    try {
      invoke(item);
    } catch (error) {
      if (!failed) {
        failed = true;
        first = error;
      }
    }
  }
  if (failed) throw first;
};

interface CompiledRuntime {
  readonly capabilities: ReadonlyArray<CapabilitySlot<any, any>>;
  readonly hookMask: number;
  readonly interceptors: ReadonlyArray<CapabilitySlot<any, any>>;
  readonly plugins: CompiledPlugins;
  readonly recordSetNames: ReadonlySet<string>;
  readonly recordSetPrefixes: readonly string[];
  readonly schema: CompiledSchema;
  readonly schemaConfig?: SchemaIdentityConfig;
  readonly stages: {
    readonly admit: ReadonlyArray<CapabilitySlot<any, any>>;
    readonly observe: ReadonlyArray<CapabilitySlot<any, any>>;
    readonly prepare: ReadonlyArray<CapabilitySlot<any, any>>;
    readonly project: ReadonlyArray<CapabilitySlot<any, any>>;
  };
}

function buildRuntime(
  plugins: CompiledPlugins,
  explicitSchema?: SchemaIdentityConfig
): CompiledRuntime {
  const schemaItems = plugins.getFacet(schemaFacet);
  const { aliases, defs, recordSetNames, recordSetPrefixes, schemaConfig } =
    collectSchemaContributions(
      schemaItems,
      explicitSchema,
      plugins.pluginKeys,
      plugins.pluginOptions,
      plugins.pluginDefs
    );
  const schema = compileCoreSchema(defs, schemaConfig, aliases);
  if (aliases.size) {
    for (const f of [componentFacet, domElementSpecFacet] as const) {
      const m = plugins.getFacet(f) as Map<string, unknown>;
      for (const [k, t] of aliases) {
        if (!m.has(t) && m.has(k)) m.set(t, m.get(k));
      }
    }
  }
  const capabilities = plugins.getFacet(capabilityFacet);
  let hookMask = 0;
  for (const cap of capabilities) hookMask |= cap.hookMask;
  const by = (mask: number) =>
    capabilities.filter((s) => (s.hookMask & mask) !== 0);
  return freeze({
    capabilities,
    hookMask,
    interceptors: by(HOOK_INTERCEPT_TX),
    plugins,
    recordSetNames,
    recordSetPrefixes,
    schema,
    ...(schemaConfig !== undefined && { schemaConfig }),
    stages: freeze({
      admit: by(HOOK_BEFORE_COMMIT),
      observe: by(HOOK_ON_COMMIT),
      prepare: by(HOOK_PREPARE_COMMIT),
      project: by(HOOK_PROJECT_READ),
    }),
  });
}

function defaultInitialChildren(rt: CompiledRuntime) {
  const rule = isPlainRecord(rt.schemaConfig?.root) ? rt.schemaConfig.root : {};
  const seed = isPlainRecord(rule.default) ? rule.default : {};
  let { allowed } = rule;
  while (
    isPlainRecord(allowed) &&
    allowed.kind === 'not' &&
    isPlainRecord(allowed.rule) &&
    allowed.rule.kind === 'not'
  ) {
    allowed = allowed.rule.rule;
  }
  const target =
    seed.type ??
    (isPlainRecord(allowed)
      ? (allowed.type ??
        (Array.isArray(allowed.types) ? allowed.types[0] : undefined))
      : undefined);
  const type = isString(target) ? target : 'paragraph';
  const prefix = rt.schema.rootConstraint?.prefix ?? [];
  const seedProps = isPlainRecord(seed.properties) ? seed.properties : {};
  return Array.from({ length: rt.schema.rootMin ?? 1 }, (_, i) =>
    rt.schema.create(
      prefix[i]?.type ?? type,
      prefix[i]?.properties ?? seedProps
    )
  );
}

function checkInitialFields(input: unknown) {
  if (!isPlainRecord(input)) return;
  if ('children' in input) {
    const descs = Object.getOwnPropertyDescriptors(input);
    for (const [key, d] of Object.entries(descs)) {
      if (
        (key === 'children' && d.enumerable && isSnapshotReader(d.get)) ||
        (key === 'metadata' &&
          !d.enumerable &&
          d.value !== undefined &&
          d.value === descs.meta?.value)
      ) {
        continue;
      }
      if (!d.enumerable || !('value' in d)) {
        failType('Plate initialValue must encode to JSON-compatible data.');
      }
      if (key === 'selection' || key === 'document') {
        failType(
          `Plate initialValue field "${key}" is not supported.${key === 'selection' ? ' Pass the initialSelection option instead.' : ''}`
        );
      }
    }
  } else if (
    'document' in input &&
    'schema' in input &&
    !isStoredSchemaIdentity(input.schema)
  ) {
    failType('Persisted document schema is not a schema identity.');
  }
}

const isSafeJson = (v: unknown, d = 0): boolean =>
  d <= 64 &&
  (v == null ||
    typeof v === 'boolean' ||
    isString(v) ||
    (isNumber(v)
      ? Number.isFinite(v)
      : isObj(v) &&
        (Array.isArray(v)
          ? v.every((x, i) => Object.hasOwn(v, i) && isSafeJson(x, d + 1))
          : isPlainRecord(v) &&
            Object.keys(v).every(
              (k) => isSafeObjectKey(k) && isSafeJson(v[k], d + 1)
            ))));

const edgeLeafPoint = (
  doc: DocumentValue,
  basePath: Path,
  edge: 'start' | 'end',
  root?: string
): Point | null => {
  const normRoot = normalizeRoot(root);
  const path = basePath.slice();
  const pick = (list: readonly Descendant[]) => {
    if (!list.length) return undefined;
    const idx = edge === 'start' ? 0 : list.length - 1;
    path.push(idx);
    return list[idx];
  };
  let cur: Descendant | undefined = path.length
    ? (getNodeAtDoc(doc, path, normRoot) ?? undefined)
    : pick(getDocRootNodes(doc, normRoot));
  while (cur && isElementNode(cur)) cur = pick(cur.children);
  return isTextNode(cur)
    ? {
        offset: edge === 'start' ? 0 : cur.text.length,
        path,
        ...(normRoot ? { root: normRoot } : {}),
      }
    : null;
};

function fitSelection(editor: Editor, input: unknown) {
  if (!isSafeJson(input)) {
    failType('editor selection must encode to JSON-compatible data.');
  }
  if (!isValidSelectionValue(input)) {
    const kind = isPlainRecord(input) ? input.kind : undefined;
    failType(
      `Invalid ${kind === 'node' || kind === 'text' ? `${kind} ` : ''}editor selection.`
    );
  }
  if (!input || !('anchor' in input)) return input;
  if (input.anchor.root !== input.focus.root) {
    failType('Cannot target multiple editor roots in one range.');
  }
  const root = resolveSelectionRoot(input);
  const { doc } = readStateOf(editor);
  if (root && root !== 'main' && !Object.hasOwn(doc.roots ?? {}, root)) {
    failType(
      root in Object.prototype
        ? 'Invalid text editor selection.'
        : 'Initial selection cannot be mapped through schema fitting.'
    );
  }
  const fit = (pt: Point) => {
    const node = getNodeAtDoc(doc, pt.path, normalizeRoot(root));
    return isTextNode(node)
      ? { ...pt, offset: Math.min(pt.offset, node.text.length) }
      : edgeLeafPoint(doc, pt.path, 'start', root);
  };
  const anchor = fit(input.anchor);
  const focus = fit(input.focus);
  return anchor && focus ? { ...input, anchor, focus } : null;
}

const assertClosedSchemaElementsMatch = (
  doc: DocumentValue | readonly Descendant[],
  rt: CompiledRuntime,
  targetSchema: SchemaIdentityConfig | undefined
): void => {
  const closed = targetSchema?.unknown === 'reject';
  if (
    !closed &&
    (targetSchema?.unknown || !rt.plugins.pluginKeys.has('override'))
  ) {
    return;
  }
  const check = (
    nodes: readonly Descendant[],
    parent: readonly number[] = [],
    root: string | null = null
  ) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!isElementNode(node)) continue;
      const path = [...parent, i];
      if (
        (closed || node.type !== 'paragraph') &&
        !rt.schema.element(node.type)
      ) {
        const hint =
          node.type === 'p'
            ? ' Use "paragraph" instead of "p" (renamed in v54; migrate legacy values with migrateV54).'
            : node.type === 'paragraph'
              ? ' Ensure ParagraphPlugin (or a "paragraph" element) is registered in the editor schema.'
              : '';
        const message = `Unknown editor element type "${node.type}" at [${path.join(',')}].${hint}`;
        throw new EditorSchemaValidationError(
          `Persisted document does not match current schema: ${message}`,
          [
            {
              code: 'unknown-element',
              message,
              nodeType: node.type,
              path,
              root,
            },
          ]
        );
      }
      if (node.children.length) check(node.children, path, root);
    }
  };
  if (Array.isArray(doc)) check(doc);
  else {
    check((doc as DocumentValue).children);
    for (const [r, nodes] of Object.entries(
      (doc as DocumentValue).roots ?? {}
    )) {
      if (Array.isArray(nodes)) check(nodes, [], r);
    }
  }
};

function normalizeInitialInput(
  input: DocumentValue | InternalSession | readonly Descendant[],
  rt: CompiledRuntime,
  unknownRecords?: 'omit' | 'reject'
): DocumentValue | InternalSession | readonly Descendant[] {
  if (isDocumentSession(input)) return input;
  let doc = normalizeInitialMetadata(input) as
    | DocumentValue
    | readonly Descendant[];
  if (!Array.isArray(doc) && isObj(doc)) {
    if (isObj(doc.roots)) {
      for (const k of Object.keys(doc.roots)) assertValidRootKey(k);
    }
    if ('children' in doc) {
      doc = normalizeInitialRecords(
        doc as DocumentValue,
        rt.recordSetNames,
        rt.recordSetPrefixes,
        unknownRecords
      );
    }
  }
  const { schema } = rt;
  let hasContentRoots = false;
  let hasInline = false;
  for (const d of schema.nodes.values()) {
    hasContentRoots ||= Boolean(d.contentRoots);
    hasInline ||= d.inline === true;
  }
  if (hasContentRoots) doc = fillMissingContentRoots(doc, schema);
  doc = applyDocumentPropertyDefaults(doc, schema) as
    | DocumentValue
    | readonly Descendant[];
  if (hasInline) {
    doc = mapInitialTrees(
      doc,
      (nodes) =>
        mapElements(nodes, (node) => {
          if (schema.isVoid(node.type) || !node.children.length) return node;
          const children = normalizeElementChildren(
            node.children,
            schema,
            true
          );
          return children === node.children ? node : { ...node, children };
        }),
      true
    );
  }
  return doc;
}

const UNKNOWN_OPT_KEYS =
  'editor enabled extensions shouldNormalizeEditor skipInitialization'.split(
    ' '
  );

const isEnvelope = (
  raw: unknown
): raw is { document: unknown; selection?: unknown } =>
  isObj(raw) && !Array.isArray(raw) && 'document' in raw;

const normalizeInitialDocValue = (raw: unknown) =>
  (isEnvelope(raw) && raw.document ? raw.document : raw) as
    | DocumentValue
    | readonly Descendant[]
    | undefined;

const getInternals = (editor: Editor) => EDITOR_INTERNALS.get(editor);

/** Returns the active HistoryCoordinator binding for an editor (or its parent view editor), if any. */
export function getEditorHistoryCoordinator(
  editor: Editor
): HistoryCoordinatorBinding | null {
  const parent = getInternals(editor)?.parentEditor;
  return (
    (
      HISTORY_COORDINATORS.get(editor) ??
      (parent ? HISTORY_COORDINATORS.get(parent) : undefined)
    )?.binding ?? null
  );
}

/** Creates a headless Plate editor configured with unified AX `plugins`. */
export function createEditor(
  options: CreateEditorOptions = {},
  defaults?: Pick<
    CreateEditorOptions,
    'defaultHistoryPlugin' | 'elementIdServices'
  >
): Editor {
  for (const key of UNKNOWN_OPT_KEYS) {
    if (key in options) failType(`Unknown editor option "${key}".`);
  }
  if ('value' in options && 'initialValue' in options) {
    failType(
      'Unknown editor option "value". Use "initialValue" to set the document.'
    );
  }
  if (options.schema) {
    if (
      (options.schema.id === undefined) !==
      (options.schema.version === undefined)
    ) {
      failType('Editor schema lineage requires both id and version.');
    }
    const { root } = options.schema;
    if (
      root !== undefined &&
      (!isPlainRecord(root) ||
        (!(
          Array.isArray(root.prefix) &&
          root.prefix.length &&
          root.min === undefined
        ) &&
          (!Number.isSafeInteger(root.min) || Number(root.min) < 1)))
    ) {
      failType(
        'Editor application schema root min must be a positive integer.'
      );
    }
  }

  const basePlugins: Plugin[] = [...(options.plugins ?? [])];
  const defHist =
    options.defaultHistoryPlugin ?? defaults?.defaultHistoryPlugin;
  if (options.history !== false && defHist) {
    const seen = new Set<unknown>();
    const hasHist = (item: unknown): boolean =>
      Array.isArray(item)
        ? item.some(hasHist)
        : isObj(item) &&
          !seen.has(item) &&
          (seen.add(item),
          item.key === 'history' ||
            hasHist(item.definition) ||
            (isObj(item.spec) && hasHist(item.spec.requires)));
    if (!hasHist(basePlugins)) {
      const cfg = (defHist as unknown as { configure?: (o: unknown) => Plugin })
        .configure;
      basePlugins.push(
        isObj(options.history) && isFn(cfg) ? cfg(options.history) : defHist
      );
    }
  }

  let runtime = buildRuntime(compilePlugins(basePlugins), options.schema);

  const initArg = options.session ?? options.value ?? options.initialValue;
  const rawInit = isFn(initArg) ? undefined : initArg;
  if (!isDocumentSession(rawInit)) {
    checkInitialFields(rawInit);
    assertEnvelopeSchema(rawInit, runtime.schema.identity());
  }

  const envelope =
    !isDocumentSession(rawInit) && isEnvelope(rawInit)
      ? (rawInit as { document: DocumentValue; selection?: unknown })
      : undefined;
  const persistedSelection = isObj(envelope?.selection)
    ? (envelope.selection as unknown as Selection)
    : null;

  let rawInitialDoc: DocumentValue | InternalSession | readonly Descendant[] =
    isDocumentSession(rawInit)
      ? rawInit
      : (normalizeInitialDocValue(rawInit) ?? defaultInitialChildren(runtime));

  if (!isDocumentSession(rawInitialDoc)) {
    if (isObj(rawInitialDoc) && !Array.isArray(rawInitialDoc)) {
      validateSharedStateRecords(rawInitialDoc.records);
    }
    if (Array.isArray(rawInitialDoc)) {
      if (!rawInitialDoc.length) {
        if (runtime.schema.rootMin !== 0) {
          failType(
            'initialValue must contain at least one primary-root element'
          );
        }
        rawInitialDoc = { children: [] };
      } else if (rawInitialDoc.every(isTextNode)) {
        rawInitialDoc = [{ children: rawInitialDoc, type: 'paragraph' }];
      }
    }
    assertClosedSchemaElementsMatch(rawInitialDoc, runtime, options.schema);
  }

  const fitted = normalizeInitialInput(
    rawInitialDoc,
    runtime,
    options.unknownRecords
  );
  const idService =
    runtime.schema.unknown === 'reject' && !runtime.schema.property?.('id')
      ? undefined
      : (options.elementIdServices ?? defaults?.elementIdServices);
  const normalizedInitial =
    idService && !isDocumentSession(fitted)
      ? Array.isArray(fitted)
        ? idService.fillElementIds({ children: fitted }).children
        : idService.fillElementIds(fitted as DocumentValue)
      : fitted;
  if (!isDocumentSession(normalizedInitial)) {
    runtime.schema.assertDocument(normalizedInitial, { unknown: 'preserve' });
  }

  let session: InternalSession = isDocumentSession(normalizedInitial)
    ? normalizedInitial
    : (createDocumentSession(normalizedInitial) as InternalSession);

  const idIndexes = new WeakMap<
    InternalSession,
    ReturnType<typeof elementIdServices.createElementIdIndex>
  >();
  if (idService) {
    idIndexes.set(session, idService.createElementIdIndex(session.valueRef));
  }
  const beginIds = (target: InternalSession, origin?: string) =>
    idService &&
    getOrInit(idIndexes, target, () =>
      idService.createElementIdIndex(target.valueRef)
    )(origin?.startsWith('authored:') || origin === 'sync:remote');
  if (persistedSelection && session.selection === null) {
    session.selection = persistedSelection;
  }
  if (session.destroyed) fail(`Destroyed session "${session.id}"`);

  const resolvedUserId = options.userId || 'local';
  if (resolvedUserId.includes('\u0000')) {
    fail('createEditor({ userId }) cannot contain a NUL character.');
  }

  const listeners = new Set<(commit: Commit) => void>();
  const changeListeners = {
    nodeChange: new Set<(commit: Commit) => void>(),
    textChange: new Set<(commit: Commit) => void>(),
  };
  const viewStateListeners = new Set<() => void>();
  const notifyViewState = () => {
    for (const l of [...viewStateListeners]) l();
  };
  const lifecycleCleanups = new Map<object, () => void>();

  let destroying = false;
  let destroyed = false;
  let lastCommitRef: Commit | null = null;
  let inCommitLock = false;
  let deliveringCommit = false;
  let dryRunDepth = 0;
  let readOnlyGuardDepth = 0;
  let activeDryRunner: TxDraft | null = null;
  let activeDryUserTx: Transaction | null = null;
  let activeTxRunner: TxDraft | null = null;
  let activeUpdateTx: Transaction | null = null;
  let lastAdmissionRefusal: unknown = undefined;

  const viewFlags: {
    focused: boolean;
    readOnly: boolean | undefined;
    root: string | undefined;
    viewing: boolean | undefined;
  } = {
    focused: false,
    readOnly: undefined,
    root: undefined,
    viewing: undefined,
  };
  const historyMetaStack: Array<{
    readonly merge?: boolean;
    readonly save?: boolean;
  }> = [];
  const admissionChecks = new Set<EditorAdmissionCheck>();
  const withScope =
    <T>(stack: T[]) =>
    <R>(item: T, fn: () => R): R => {
      stack.push(item);
      try {
        return fn();
      } finally {
        stack.pop();
      }
    };
  const scopedAdmissionChecks: EditorAdmissionCheck[] = [];
  const txProjectorStack: TxProjectorContext[] = [];
  const pendingDeliveries: Array<{
    readonly commit: Commit;
    readonly skipCapabilities?: boolean;
    readonly targetSession: InternalSession;
  }> = [];

  let readCache: {
    doc: DocumentValue;
    epoch: number;
    plugins: CompiledPlugins;
    session: InternalSession;
    version: number;
    view: ReadView;
  } | null = null;

  const clearReadCache = () => {
    readCache = null;
  };
  const getSession = () => session;
  const getEditor = () => editor;
  const getPort = <T>(token: PortToken<T>) => session.getPort(token);
  const getActiveTx = () => activeUpdateTx ?? activeTxRunner?.txHandle ?? null;
  const getLastRefusal = () => lastAdmissionRefusal;
  const isDryRun = () => dryRunDepth > 0;
  const isDestroyed = () => destroyed || session.destroyed;
  const isEditorReadOnlyNow = (ignoreHost?: unknown): boolean => {
    const host = getPort(DOMHostPort);
    return Boolean(
      (host && host !== ignoreHost && host.isReadOnly()) ||
      viewFlags.readOnly ||
      viewFlags.viewing
    );
  };
  const isWriteBlocked = () =>
    isDestroyed() || isEditorReadOnlyNow() || readOnlyGuardDepth > 0;
  const canAnnotate = () =>
    viewFlags.readOnly === true &&
    !viewFlags.viewing &&
    !isDestroyed() &&
    !readOnlyGuardDepth &&
    !getBranchSourceMeta(editor) &&
    !getPort(SyncPolicyPort) &&
    localAnnotationChecks.has(editor);
  const isMutationBlockedByReadOnly = (
    targetSession: InternalSession,
    includeGuard = false
  ): boolean =>
    (isEditorReadOnlyNow() || (includeGuard && readOnlyGuardDepth > 0)) &&
    !isInternalReadOnlyBypassActive(targetSession) &&
    !isTrustedRemoteActive(targetSession);

  const makeCommit = (
    originOrMeta: string | CommitMeta,
    overrides: Partial<Commit>,
    flags?: {
      readonly afterValue?: DocumentValue;
      readonly hasFieldUpdates?: boolean;
      readonly replaced?: boolean;
      readonly session?: InternalSession;
      readonly storedMarksChanged?: boolean;
    }
  ): Commit => {
    const {
      docChanged = false,
      selectionChanged = false,
      steps = [],
    } = overrides;
    const resolvedMeta = isString(originOrMeta)
      ? { origin: originOrMeta, save: false }
      : originOrMeta;
    const dirtyStateKeys =
      overrides.dirtyStateKeys ?? collectDirtyStateKeys(steps, resolvedMeta);
    const { changed, changes } = buildCommitSummary(
      steps,
      dirtyStateKeys,
      overrides,
      flags
    );
    return {
      after: session.valueRef,
      before: session.valueRef,
      changed,
      changes,
      dirtyStateKeys,
      docChanged,
      effects: EMPTY_EFFECTS,
      meta: resolvedMeta,
      selectionAfter: session.selection,
      selectionBefore: session.selection,
      selectionChanged,
      steps,
      tags: EMPTY_STRING_LIST,
      version: session.version,
      ...overrides,
    };
  };

  const forEachCapHook = (
    targetSession: InternalSession,
    slots: ReadonlyArray<CapabilitySlot<any, any>>,
    fn: (inst: import('./ports').CapabilityInstance<unknown>) => boolean | void
  ): boolean => {
    for (const cap of slots) {
      const inst = targetSession.capabilityInstances.get(cap.id);
      if (inst && fn(inst) === false) return false;
    }
    return true;
  };

  const withActiveUpdateTx = <T>(nextTx: Transaction, fn: () => T): T => {
    const prev = activeUpdateTx;
    activeUpdateTx = nextTx;
    try {
      return fn();
    } finally {
      activeUpdateTx = prev;
    }
  };

  const sessionHost: SessionHost & {
    readonly getSchemaIdentity: () => SchemaIdentity;
  } = {
    applySteps: (steps, meta) =>
      meta?.origin === 'local-sync:hydrate'
        ? runWithInternalReadOnlyBypass(session, () => applySteps(steps, meta))
        : applySteps(steps, meta),
    canMutate: () => !isWriteBlocked() && !dryRunDepth,
    emitEffectCommit: (payload) => {
      if (isDestroyed() || session.detached) return;
      const effectCommit = makeCommit(
        payload.meta ?? { origin: 'history:effect', save: false },
        { effects: payload.effects ?? EMPTY_EFFECTS, tags: payload.tags ?? [] }
      );
      lastCommitRef = effectCommit;
      deliverCommit(session, effectCommit, true);
    },
    getEditor,
    getPort,
    getSchemaIdentity: () => runtime.schema.identity(),
    getSelection: () => session.selection,
    getValue: () => session.valueRef,
    invalidateRead: () => {
      clearReadCache();
      if (isDestroyed() || session.detached || inCommitLock) return;
      const commit = makeCommit(
        'read:invalidate',
        {},
        { hasFieldUpdates: true }
      );
      notifyViewState();
      countWork('subscriber.visit', listeners.size);
      runCollectingFirstError([...listeners], (l) => l(commit));
    },
    isDryRun,
    isInTransaction: () => inCommitLock || activeTxRunner !== null,
    projectOtherReadCaps: (view, skipCapId) =>
      runReadProjectionCaps(
        session,
        view,
        runtime.capabilities,
        new Set([skipCapId])
      ),
    registerPort: (token, impl) => session.registerPort(token, impl),
    reportError: (error) => {
      if (!options.lifecycleErrorSink) return false;
      options.lifecycleErrorSink(error);
      return true;
    },
    steps: sessionSteps,
    userId: resolvedUserId,
  };

  if (session.detached) session.resume(runtime.capabilities, sessionHost);
  else session.mountCapabilities(runtime.capabilities, sessionHost);

  const projectReadView = (
    rawValue: DocumentValue,
    skipCapIds?: ReadonlySet<symbol>
  ) =>
    projectSessionReadView(
      session,
      rawValue,
      runtime.stages.project,
      runtime.hookMask,
      skipCapIds
    );

  const getProjectedRead = (): ReadView => {
    if (isDestroyed()) return DESTROYED_READ_VIEW;
    if (
      readCache &&
      readCache.session === session &&
      readCache.version === session.version &&
      readCache.epoch === session.readEpoch &&
      readCache.plugins === runtime.plugins
    ) {
      return readCache.view;
    }
    const view = projectReadView(session.valueRef);
    readCache = {
      doc:
        (runtime.hookMask & HOOK_PROJECT_READ) === 0
          ? attachMetadataAlias(session.valueRef)
          : viewToDocumentValue(view),
      epoch: session.readEpoch,
      plugins: runtime.plugins,
      session,
      version: session.version,
      view,
    };
    return view;
  };

  const abortCapabilities = (targetSession: InternalSession): void => {
    for (const inst of targetSession.capabilityInstances.values()) {
      bestEffort(() => inst.onAbort?.());
    }
  };

  const deliverCommit = (
    targetSession: InternalSession,
    commit: Commit,
    skipCapabilities = false
  ): void => {
    pendingDeliveries.push({ commit, skipCapabilities, targetSession });
    if (deliveringCommit) return;
    deliveringCommit = true;
    try {
      let firstError: unknown;
      let failed = false;
      while (pendingDeliveries.length) {
        if (destroyed) break;
        const d = pendingDeliveries.shift();
        if (!d) break;
        try {
          const callbacks: Array<(c: Commit) => void> = [];
          const lifecycles = runtime.plugins.getFacet(lifecycleFacet);
          const pushLc = (
            key: 'onCommit' | 'onNodeChange' | 'onTextChange'
          ) => {
            for (const lc of lifecycles) {
              const fn = lc[key];
              if (fn) callbacks.push((c) => fn({ commit: c, editor }));
            }
          };
          const pushChange = (
            cond: boolean,
            key: 'onNodeChange' | 'onTextChange',
            subs: ReadonlySet<(c: Commit) => void>
          ) => {
            if (!cond) return;
            pushLc(key);
            if (subs.size) {
              countWork('subscriber.visit', subs.size);
              callbacks.push(...subs);
            }
          };
          if (!d.skipCapabilities) {
            forEachCapHook(d.targetSession, runtime.stages.observe, (inst) => {
              if (inst.onCommit) callbacks.push(inst.onCommit);
            });
            pushLc('onCommit');
            for (const fn of runtime.plugins.getFacet(commitListener)) {
              callbacks.push((c) => fn({ commit: c, editor }));
            }
          }
          pushChange(
            d.commit.changed.hasAny('structure', 'properties'),
            'onNodeChange',
            changeListeners.nodeChange
          );
          pushChange(
            d.commit.changed.has('text'),
            'onTextChange',
            changeListeners.textChange
          );
          countWork('subscriber.visit', listeners.size);
          callbacks.push(...listeners);
          runCollectingFirstError(callbacks, (cb) => {
            try {
              cb(d.commit);
            } catch (error) {
              if (!options.lifecycleErrorSink) throw error;
              options.lifecycleErrorSink(error);
            }
          });
          if (!d.skipCapabilities && !destroyed) {
            runCollectingFirstError(lifecycles, (lc) => {
              lc.afterPublish?.({ commit: d.commit, editor });
            });
          }
        } catch (error) {
          if (!failed) {
            failed = true;
            firstError = error;
          }
        }
      }
      if (failed) throw firstError;
    } finally {
      deliveringCommit = false;
      pendingDeliveries.length = 0;
    }
  };

  const isSessionOwned = (t: InternalSession) =>
    !destroyed &&
    !t.destroyed &&
    !t.detached &&
    t.getActiveHost() === sessionHost;
  const isActiveOwned = (t: InternalSession) =>
    isSessionOwned(t) && session === t;
  const rejectAdmit = (res: unknown) => {
    lastAdmissionRefusal = res;
    return false;
  };
  const checkStepsSchemaProps = (
    draft: CommitDraft,
    throwOnFail: boolean,
    onVeto?: () => void
  ): boolean => {
    let invalidProperty: string | undefined;
    if (
      validateStepsSchemaProps(
        draft.steps,
        draft.after,
        runtime.schema,
        throwOnFail
          ? (p) => {
              invalidProperty = p;
            }
          : undefined
      )
    ) {
      return true;
    }
    onVeto?.();
    if (throwOnFail) {
      schemaError(
        invalidProperty
          ? `Editor element property "${invalidProperty}" fails custom property validation.`
          : 'Invalid node properties.'
      );
    }
    return false;
  };

  const admitDraft = (
    targetSession: InternalSession,
    draft: CommitDraft,
    docChanged: boolean,
    hasMutableChange: boolean,
    includeGuard: boolean
  ): boolean => {
    if (
      hasMutableChange &&
      isMutationBlockedByReadOnly(targetSession, includeGuard) &&
      !(
        docChanged &&
        canAnnotate() &&
        localAnnotationChecks.get(editor)?.(draft)
      )
    ) {
      return rejectAdmit({ allow: false, reason: 'read-only' });
    }
    if (docChanged && includeGuard && !checkStepsSchemaProps(draft, false)) {
      return rejectAdmit({ allow: false, reason: 'schema-validation' });
    }
    lastAdmissionRefusal = undefined;
    for (const check of [...admissionChecks, ...scopedAdmissionChecks]) {
      const res = check(draft);
      if (isRefusedResult(res)) return rejectAdmit(res);
    }
    const invariants = runtime.plugins.getFacet(invariantFacet);
    if (invariants.length) {
      const ctx = { ...draft, document: draft.after, draft, editor };
      for (const inv of invariants) {
        try {
          const res = inv.check(ctx);
          if (isRefusedResult(res)) return rejectAdmit(res);
        } catch (error) {
          if (isRefusalError(error)) return rejectAdmit(error.refusal);
          throw error;
        }
      }
    }
    return forEachCapHook(targetSession, runtime.stages.admit, (inst) => {
      if (!inst.beforeCommit) return true;
      const res = inst.beforeCommit(draft);
      return res.allow ? true : rejectAdmit(res.refusal ?? res);
    });
  };

  const admitStandaloneChange = (meta: CommitMeta) =>
    admitDraft(
      session,
      {
        after: session.valueRef,
        before: session.valueRef,
        meta,
        selectionAfter: session.selection,
        selectionBefore: session.selection,
        steps: [],
      },
      false,
      true,
      true
    );

  const commitSteps = (
    targetSession: InternalSession,
    beforeValue: DocumentValue,
    afterValue: DocumentValue,
    beforeSel: Selection | null,
    afterSel: Selection | null,
    afterStoredMarks: Readonly<Record<string, unknown>> | null,
    steps: readonly Step[],
    meta: CommitMeta,
    onPublish?: () => void,
    beforePublishTx?: Transaction,
    extraTags?: Set<string>,
    valueReplaced = false,
    pureReplacement = false
  ): Commit | null => {
    const abort = (): null => {
      abortCapabilities(targetSession);
      return null;
    };
    if (!isActiveOwned(targetSession)) return abort();
    const docChanged =
      steps.some(isMeaningfulDocStep) && afterValue !== beforeValue;
    const selectionChanged =
      afterSel !== beforeSel || steps.some((s) => s.kind === 'setSelection');
    const storedMarksChanged = afterStoredMarks !== targetSession.storedMarks;
    const hasFieldUpdates = Boolean(
      (meta as Record<string, unknown>).__hasFieldChanges
    );
    const commitEffects = Array.isArray(meta.effects)
      ? meta.effects
      : EMPTY_EFFECTS;
    const isValueReplace =
      valueReplaced ||
      Boolean(extraTags?.has('replace') || extraTags?.has('value:replace'));
    if (
      !docChanged &&
      !selectionChanged &&
      !storedMarksChanged &&
      !hasFieldUpdates &&
      !commitEffects.length &&
      !isValueReplace
    ) {
      return abort();
    }

    const frozenSteps = freeze(steps.slice());
    const baseTags = normTags(meta.tags);
    const draft: CommitDraft = {
      ...(pureReplacement && { replaced: true }),
      after: afterValue,
      before: beforeValue,
      meta: extraTags?.size
        ? { ...meta, tags: [...new Set([...baseTags, ...extraTags])] }
        : meta,
      selectionAfter: afterSel,
      selectionBefore: beforeSel,
      steps: frozenSteps,
    };
    const veto = (): null => {
      countWork('commit.veto');
      return abort();
    };

    const isTrustedRemote =
      meta.origin === 'sync:remote' && isTrustedRemoteActive(targetSession);
    const isHistoryReplay =
      (meta.origin === 'history:undo' || meta.origin === 'history:redo') &&
      isTrustedInternalOriginActive(targetSession, meta.origin);
    if (docChanged) {
      const err = validateCommitSchemaSteps(
        runtime.schema,
        runtime.schemaConfig,
        afterValue,
        frozenSteps,
        meta.origin,
        isHistoryReplay,
        isTrustedRemote
      );
      if (err) {
        veto();
        throw err;
      }
    }

    const validateDraft = (meta as Record<string, unknown>).__validateDraft;
    if (isFn(validateDraft)) validateDraft(draft);

    if (
      docChanged &&
      !checkStepsSchemaProps(
        draft,
        !(
          isTrustedRemote ||
          (meta.origin === 'sync:selective-undo' &&
            isTrustedRemoteActive(targetSession))
        ),
        veto
      )
    ) {
      return null;
    }

    if (
      !admitDraft(
        targetSession,
        draft,
        docChanged,
        docChanged || storedMarksChanged || hasFieldUpdates,
        false
      )
    ) {
      return veto();
    }
    if (!isActiveOwned(targetSession)) return abort();

    forEachCapHook(targetSession, runtime.stages.prepare, (inst) => {
      inst.prepareCommit?.(draft);
    });
    for (const lc of runtime.plugins.getFacet(lifecycleFacet)) {
      if (!lc.beforePublish) continue;
      const res = lc.beforePublish({
        commit: draft,
        draft,
        editor,
        tx: beforePublishTx ?? null,
      });
      if (isRefusedResult(res)) {
        lastAdmissionRefusal = res;
        return veto();
      }
    }
    if (!isActiveOwned(targetSession)) return abort();
    if (docChanged) targetSession.anchors.mapSteps(frozenSteps);

    targetSession.valueRef = afterValue;
    targetSession.selection = afterSel;
    targetSession.storedMarks = afterStoredMarks;
    targetSession.version += 1;
    if (docChanged) targetSession.docVersion += 1;
    if (selectionChanged) targetSession.selectionVersion += 1;
    clearReadCache();
    countWork('commit.publish');

    const rawTags =
      isHistoryReplay || extraTags?.size
        ? [
            ...new Set([
              ...(isHistoryReplay
                ? ['semantic-command', 'history-skip', 'historic']
                : []),
              ...baseTags,
              ...(extraTags ?? []),
            ]),
          ]
        : meta.tags === undefined
          ? EMPTY_STRING_LIST
          : [...baseTags];
    const finalTags = resolveCommitTags(meta, rawTags, isHistoryReplay);
    // Commit staged node-key transfers before makeCommit collects changed keys.
    onPublish?.();
    const commit = makeCommit(
      meta,
      {
        ...draft,
        docChanged,
        effects: commitEffects,
        meta: finalTags.length ? { ...meta, tags: finalTags } : meta,
        selectionChanged,
        tags: finalTags,
        version: targetSession.version,
      },
      {
        afterValue,
        hasFieldUpdates,
        replaced: isValueReplace,
        session: targetSession,
        storedMarksChanged,
      }
    );
    if (meta.origin === 'editor:init') {
      consumeTrustedEditorInitForCommit(targetSession, commit);
    }
    lastCommitRef = commit;
    onViewCaretCommit(editor, commit);
    deliverCommit(targetSession, commit);
    if (commit.tags.includes('paste')) {
      for (const step of commit.steps) {
        const cb = pendingInputCommits.get(step);
        if (cb) {
          pendingInputCommits.delete(step);
          cb(commit);
        }
      }
    }
    return commit;
  };

  const runLockedCommit = (
    errMsg: string,
    body: (
      targetSession: InternalSession,
      stagedTracker: ReturnType<InternalSession['createStagedTracker']>,
      markCommitted: () => void
    ) => Commit | null,
    onFinally?: () => void
  ): Commit | null => {
    if (inCommitLock) fail(errMsg);
    const targetSession = session;
    const stagedTracker = targetSession.createStagedTracker();
    inCommitLock = true;
    let didCommit = false;
    try {
      return body(targetSession, stagedTracker, () => {
        stagedTracker.commit();
        didCommit = true;
        inCommitLock = false;
      });
    } catch (error) {
      if (!didCommit) abortCapabilities(targetSession);
      throw error;
    } finally {
      onFinally?.();
      inCommitLock = false;
    }
  };

  const guardWriteEntry = (
    label: string,
    onNested: (target: Transaction) => void,
    isApplySteps = false,
    isBlocked?: () => boolean
  ): boolean => {
    if (!isSessionOwned(session) || (isApplySteps && readOnlyGuardDepth > 0)) {
      return false;
    }
    if (dryRunDepth > 0) {
      if (!activeDryRunner) fail(`${label}() in editor.can()`);
      onNested(
        isApplySteps
          ? activeDryRunner.txHandle
          : (activeDryUserTx ?? activeDryRunner.txHandle)
      );
      return false;
    }
    if (readOnlyGuardDepth > 0) return false;
    if (isBlocked?.()) {
      countWork('commit.veto');
      return false;
    }
    if (inCommitLock && activeTxRunner) {
      onNested(
        isApplySteps
          ? activeTxRunner.txHandle
          : (activeUpdateTx ?? activeTxRunner.txHandle)
      );
      return false;
    }
    return true;
  };

  function applySteps(
    steps: readonly Step[],
    meta?: ReplayMeta
  ): Commit | null {
    if (
      !steps.length ||
      !guardWriteEntry(
        'applySteps',
        (target) => {
          for (const s of steps) target.pushStep(s);
        },
        true,
        () =>
          steps.some(isMeaningfulDocStep) &&
          isMutationBlockedByReadOnly(session)
      )
    ) {
      return null;
    }
    return runLockedCommit(
      'Nested editor.applySteps()',
      (targetSession, stagedTracker, markCommitted) => {
        const beforeValue = targetSession.valueRef;
        const beforeSel = targetSession.selection;
        let curValue = beforeValue;
        let curSel = beforeSel;
        const isRemote = meta?.origin === 'sync:remote';
        const selAssoc: -1 | 1 = isRemote ? -1 : 1;
        const ids = beginIds(targetSession, meta?.origin);
        const prepared: Step[] = [];
        const relocate = (
          pt: Point,
          step: Extract<Step, { readonly kind: 'spliceChildren' }>,
          root?: string
        ): Point | null => {
          const mapped = mapPoint(pt, step, root);
          if (
            mapped ||
            pt.path.length !== step.path.length + 1 ||
            !pathStartsWith(pt.path, step.path) ||
            !isTextNode(step.removed[pt.path[step.path.length] - step.index])
          ) {
            return mapped;
          }
          for (const idx of [step.index - 1, step.index]) {
            if (idx < 0) continue;
            const path = [...step.path, idx];
            const node = getNodeAtDoc(curValue, path, root);
            if (isTextNode(node)) {
              return {
                offset: idx === step.index ? 0 : node.text.length,
                path,
              };
            }
          }
          return null;
        };
        for (const rawStep of steps) {
          const step = ids?.prepare(curValue, rawStep) ?? rawStep;
          prepared.push(step);
          if (step.kind === 'setSelection') {
            curSel = step.next;
            continue;
          }
          const prevSel = curSel;
          curValue = applyStep(curValue, step, stagedTracker);
          let nextSel = mapSelection(prevSel, step, selAssoc);
          if (
            !nextSel &&
            prevSel?.kind === 'text' &&
            step.kind === 'spliceChildren' &&
            step.removed.length &&
            step.path.length &&
            step.root === prevSel.root
          ) {
            const anchor = relocate(prevSel.anchor, step, prevSel.root);
            const focus = anchor && relocate(prevSel.focus, step, prevSel.root);
            if (anchor && focus) nextSel = { ...prevSel, anchor, focus };
          }
          curSel = nextSel;
        }
        const prevRoot =
          !curSel && isRemote && beforeSel && 'root' in beforeSel
            ? beforeSel.root
            : undefined;
        if (prevRoot) {
          const owns = (n: Descendant) =>
            isElementNode(n) &&
            Object.values(n.childRoots ?? {}).includes(prevRoot);
          const oi = beforeValue.children.findIndex(owns);
          const owner = beforeValue.children[oi];
          if (isElementNode(owner) && runtime.schema.isVoid(owner.type)) {
            const idx = curValue.children.findIndex(owns);
            if (idx !== -1) {
              curSel = { kind: 'node', mode: 'block', paths: [[idx]] };
            } else {
              const pt = edgeLeafPoint(curValue, [oi], 'start');
              if (pt) curSel = { anchor: pt, focus: pt, kind: 'text' };
            }
          }
        }
        if (ids && isRemote && idService) {
          for (const repair of idService.decisionRepairs(
            curValue,
            steps,
            runtime.schema,
            ids
          )) {
            curValue = applyStep(curValue, repair, stagedTracker);
            curSel = mapSelection(curSel, repair);
            prepared.push(repair);
          }
        }
        return commitSteps(
          targetSession,
          beforeValue,
          curValue,
          beforeSel,
          curSel,
          targetSession.storedMarks,
          prepared,
          meta ?? {},
          () => {
            ids?.commit();
            markCommitted();
          }
        );
      }
    );
  }

  const resolveActiveTxProjector = (): TxProjectorContext | undefined => {
    if (txProjectorStack.length) return txProjectorStack.at(-1);
    if ((runtime.hookMask & HOOK_PROJECT_READ) === 0) return undefined;
    const authoredPort = getPort(AuthoredPolicyPort) as
      | { readonly projectTransaction?: ProjectedTxWrapper }
      | undefined;
    const wrap = authoredPort?.projectTransaction;
    if (!wrap) return undefined;
    return {
      projectView: (val, sel, marks) =>
        runReadProjectionCaps(
          session,
          {
            children: val.children,
            meta: val.meta ?? {},
            records: val.records ?? {},
            roots: val.roots ?? {},
            selection: sel,
            storedMarks: marks,
          },
          runtime.stages.project
        ),
      wrap,
    };
  };

  let liveEditorRef: Editor | undefined;
  const createPreparedTx = (
    targetSession: InternalSession,
    onReplaceNode: StagedNodeTracker | typeof noop,
    stateFields: Map<object, unknown>,
    ids?: ElementIdDraft,
    readSource?: Editor
  ) => {
    const srcState = readSource ? readStateOf(readSource) : undefined;
    const beforeValue = srcState ? srcState.doc : targetSession.valueRef;
    const beforeSel = srcState ? srcState.selection : targetSession.selection;
    const txProjector =
      readSource ||
      (isInternalReadOnlyBypassActive(targetSession) &&
        !txProjectorStack.length &&
        runtime.stages.project.every(
          (cap) => cap.id === AUTHORED_CAPABILITY_ID
        ))
        ? undefined
        : resolveActiveTxProjector();
    const txKeySession = isFn(onReplaceNode) ? targetSession : onReplaceNode;
    const runner = createTransactionHandle({
      beforeSel,
      beforeStoredMarks: srcState
        ? srcState.storedMarks
        : targetSession.storedMarks,
      beforeValue,
      editor: readSource ?? liveEditorRef,
      getNodeKey: txKeySession.getNodeKey,
      hasNodeKey: txKeySession.hasNodeKey,
      ids,
      isSuggesting: () =>
        targetSession.getPort(AuthoredPolicyPort)?.getMode() === 'suggesting',
      maxLength: options.maxLength,
      onReplaceNode,
      plugins: runtime.plugins,
      schema: runtime.schema,
      session: targetSession,
      stateFields,
    });
    const userTx = txProjector
      ? txProjector.wrap(
          runner.txHandle,
          () => runner.curValue,
          () => runner.curSel,
          () => runner.curStoredMarks,
          txProjector.projectView,
          txKeySession,
          txProjector.txEditor
        )
      : runner.txHandle;
    return {
      beforeSel,
      beforeValue,
      hasViewProjector: Boolean(txProjector?.txEditor),
      runner,
      userTx,
    };
  };

  const finalizeRunnerMeta = (
    runner: TxDraft,
    targetSession: InternalSession,
    baseMeta: CommitMeta,
    extraTags?: Set<string>,
    applyHistoryStack = false
  ): Record<string, unknown> => {
    let save: boolean | undefined;
    let merge: boolean | undefined;
    if (applyHistoryStack) {
      const h = (baseMeta as { readonly history?: unknown }).history;
      save =
        runner.saveFlag ??
        (h === 'skip' || extraTags?.has('history-skip')
          ? false
          : baseMeta.save);
      merge =
        runner.mergeFlag ??
        (h === 'new-batch' || h === 'isolate'
          ? false
          : h === 'merge' || extraTags?.has('history-merge')
            ? true
            : baseMeta.merge);
      for (const s of historyMetaStack) {
        if (s.save === false) save = false;
        if (s.merge === false) merge = false;
        else if (s.merge === true && merge === undefined) merge = true;
      }
    }
    const patch: Record<string, unknown> = {};
    if (runner.emittedEffects?.length) {
      patch.effects = [
        ...(Array.isArray(baseMeta.effects) ? baseMeta.effects : []),
        ...runner.emittedEffects,
      ];
    }
    if (runner.stagedFields?.size) patch.__hasFieldChanges = true;
    if (runner.curStoredMarks !== targetSession.storedMarks) {
      patch.__hasStoredMarksChange = true;
    }
    if (save !== undefined && save !== baseMeta.save) patch.save = save;
    if (
      merge !== undefined &&
      merge !== (baseMeta as Record<string, unknown>).merge
    ) {
      patch.merge = merge;
    }
    return Object.keys(patch).length ? { ...baseMeta, ...patch } : baseMeta;
  };

  const runTransactionBody = (
    targetSession: InternalSession,
    runner: TxDraft,
    userTx: Transaction,
    fn: (tx: Transaction) => void,
    bypassInterceptOrigins: boolean,
    dryRun = false,
    bypassCorrections = bypassInterceptOrigins
  ) =>
    withActiveUpdateTx(userTx, () => {
      const interceptors: Array<(t: Transaction, next: () => void) => void> =
        [];
      if (!bypassInterceptOrigins) {
        forEachCapHook(targetSession, runtime.interceptors, (inst) => {
          if (inst.interceptTx) interceptors.push(inst.interceptTx);
        });
      }
      runner.hasInterceptors = interceptors.length > 0;
      let idx = 0;
      const dispatch = (): void => {
        if (idx < interceptors.length) {
          const fnNext = interceptors[idx];
          idx += 1;
          fnNext(runner.txHandle, dispatch);
        } else fn(userTx);
      };
      dispatch();
      const pureReplacement =
        !dryRun && runner.recordedSteps.length === runner.replacementEnd;
      if (!bypassCorrections) {
        runCorrections(
          runner,
          editor,
          runtime.plugins.getFacet(correctionFacet),
          !dryRun && runner.repairRequested
        );
        repairEmptyElements(runner);
        repairInlineBoundaries(runner);
        repairRootPrefix(runner);
      }
      gcOrphanedChildRoots(runner);
      return pureReplacement;
    });

  function tx(
    fn: (t: Transaction) => void,
    meta: CommitMeta = {}
  ): Commit | null {
    if (
      !guardWriteEntry('editor.tx', (target) =>
        withActiveUpdateTx(target, () => fn(target))
      )
    ) {
      return null;
    }
    lastAdmissionRefusal = undefined;
    let runnerRef: TxDraft | undefined;
    return runLockedCommit(
      'Nested editor.tx()',
      (targetSession, stagedTracker, markCommitted) => {
        const ids = beginIds(targetSession, meta.origin);
        const { beforeSel, beforeValue, hasViewProjector, runner, userTx } =
          createPreparedTx(
            targetSession,
            stagedTracker,
            targetSession.stateFields,
            ids
          );
        runnerRef = runner;
        activeTxRunner = runner;
        if (runtime.plugins.getFacet(inputRuleFacet).length) {
          inputSteps.set(targetSession, () => runner.recordedSteps);
        }
        const bypassCorrections =
          meta.origin === 'sync:remote' && isTrustedRemoteActive(targetSession);
        let pureReplacement: boolean;
        try {
          pureReplacement = runTransactionBody(
            targetSession,
            runner,
            userTx,
            fn,
            bypassCorrections ||
              meta.origin === 'authored:accept' ||
              meta.origin === 'authored:reject',
            false,
            bypassCorrections
          );
        } catch (error) {
          const rawCode =
            error instanceof Error
              ? (error as Error & { readonly code?: unknown }).code
              : undefined;
          const code = typeof rawCode === 'string' ? rawCode : undefined;
          if (!hasViewProjector && code?.startsWith('lens-')) {
            abortCapabilities(targetSession);
            lastAdmissionRefusal = { allow: false, reason: code };
            return null;
          }
          throw error;
        }
        activeTxRunner = null;
        const hasBeforePublish = runtime.plugins
          .getFacet(lifecycleFacet)
          .some((lc) => Boolean(lc.beforePublish));
        const extraTags =
          runner.txTags?.size || hasBeforePublish
            ? new Set(runner.txTags)
            : undefined;
        const effectiveMeta = finalizeRunnerMeta(
          runner,
          targetSession,
          meta,
          extraTags,
          true
        );
        runner.sealed = true;
        const beforePublishTx =
          hasBeforePublish && extraTags
            ? Object.create(userTx, {
                tags: {
                  value: {
                    add: (tag: string) => extraTags.add(tag),
                    has: (tag: string) => extraTags.has(tag),
                  },
                },
              })
            : undefined;
        return commitSteps(
          targetSession,
          beforeValue,
          runner.curValue,
          beforeSel,
          runner.curSel,
          runner.curStoredMarks,
          runner.recordedSteps,
          effectiveMeta,
          () => {
            if (runner.stagedFields) {
              for (const [f, v] of runner.stagedFields) {
                targetSession.stateFields.set(f, v);
              }
            }
            ids?.commit();
            markCommitted();
          },
          beforePublishTx,
          extraTags,
          runner.valueReplaced,
          pureReplacement
        );
      },
      () => {
        activeTxRunner = null;
        inputSteps.delete(session);
        if (runnerRef) runnerRef.sealed = true;
      }
    );
  }

  const getHistoryPort = ():
    | (HistoryReplayPortApi & HistoryReplayExtensions)
    | undefined => getPort(HistoryReplayPort);

  const surface: EditorSurfaceRuntime = {
    canAnnotate,
    getDocValue: () => {
      getProjectedRead();
      return readCache?.doc ?? session.valueRef;
    },
    getEditor,
    getHistoryPort,
    getLastCommit: () => lastCommitRef,
    getLastRefusal,
    getProjectedRead,
    getSession,
    historyMetaStack,
    isDestroyed,
    isFocused: () => getPort(DOMHostPort)?.isFocused() ?? viewFlags.focused,
    isProjected: () =>
      hasActiveReadProjection(runtime.capabilities, runtime.hookMask, getPort),
    isReadOnly: isEditorReadOnlyNow,
    isViewing: () => Boolean(viewFlags.viewing),
    isWriteBlocked,
    rootName: () => viewFlags.root,
    setFocused: (focused: boolean) => setEditorViewState(editor, { focused }),
    tx,
  };

  const withDryRun = <T>(
    runner: TxDraft,
    userTx: Transaction,
    fn: () => T
  ): T => {
    const prevRunner = activeDryRunner;
    const prevTx = activeDryUserTx;
    dryRunDepth += 1;
    activeDryRunner = runner;
    activeDryUserTx = userTx;
    try {
      return fn();
    } finally {
      runner.sealed = true;
      activeDryRunner = prevRunner;
      activeDryUserTx = prevTx;
      dryRunDepth -= 1;
    }
  };

  const canFn: Editor['can'] = (fn) => {
    if (!isSessionOwned(session)) return false;
    let result: unknown;
    try {
      const { runner, userTx } = createPreparedTx(
        session,
        noop,
        new Map(session.stateFields)
      );
      return withDryRun(runner, userTx, () => {
        runTransactionBody(
          session,
          runner,
          userTx,
          (draftTx) => {
            result = fn(draftTx);
          },
          false,
          true
        );
        const steps = freeze(runner.recordedSteps.slice());
        const dryMeta = finalizeRunnerMeta(runner, session, {
          origin: 'dry-run',
          save: false,
        });
        const hasFieldOrMarks = Boolean(
          dryMeta.__hasFieldChanges || dryMeta.__hasStoredMarksChange
        );
        if (!steps.length && !hasFieldOrMarks) return result === true;
        const docChanged =
          steps.some(isMeaningfulDocStep) &&
          runner.curValue !== session.valueRef;
        return admitDraft(
          session,
          {
            after: runner.curValue,
            before: session.valueRef,
            meta: dryMeta,
            selectionAfter: runner.curSel,
            selectionBefore: session.selection,
            steps,
          },
          docChanged,
          docChanged || hasFieldOrMarks,
          true
        );
      });
    } catch (error) {
      if (isRefusalError(error)) lastAdmissionRefusal = error.refusal;
      return false;
    } finally {
      if (!inCommitLock && !dryRunDepth) abortCapabilities(session);
    }
  };

  const updateFn = createEditorUpdate(
    tx,
    () => isWriteBlocked() || lastAdmissionRefusal !== undefined,
    () => !(isWriteBlocked() && !canAnnotate())
  );

  const syncLifecycles = (nextPlugins: CompiledPlugins) => {
    const activeSet = new Set<object>(nextPlugins.getFacet(lifecycleFacet));
    for (const [lc, cleanup] of [...lifecycleCleanups]) {
      if (!activeSet.has(lc)) {
        lifecycleCleanups.delete(lc);
        bestEffort(cleanup);
      }
    }
    const getStore = <T extends object = Record<string, unknown>>(
      plugin: string | { readonly key: string }
    ) => getPluginStore<T>(editor, plugin);
    for (const lc of nextPlugins.getFacet(lifecycleFacet)) {
      if (!lc.mount || lifecycleCleanups.has(lc)) continue;
      const cleanup = lc.mount({ editor, getStore });
      lifecycleCleanups.set(lc, isFn(cleanup) ? cleanup : noop);
    }
  };

  const applyCompiledPlugins = (
    nextPlugins: CompiledPlugins,
    origin: 'kit:attach' | 'kit:reconfigure'
  ): Commit | null => {
    const prev = runtime;
    const next = buildRuntime(nextPlugins, options.schema);
    const prevCapIds = new Set(session.capabilityInstances.keys());
    const nextCapIds = new Set(next.capabilities.map((c) => c.id));
    const removedCapIds = [...prevCapIds].filter((id) => !nextCapIds.has(id));
    try {
      for (const id of removedCapIds) session.removeCapability(id);
      runtime = next;
      clearReadCache();
      session.mountCapabilities(
        next.capabilities.filter((c) => !prevCapIds.has(c.id)),
        sessionHost,
        false
      );
      syncLifecycles(nextPlugins);
    } catch (error) {
      runtime = prev;
      clearReadCache();
      for (const id of [...session.capabilityInstances.keys()]) {
        if (!prevCapIds.has(id)) session.removeCapability(id);
      }
      const restore = prev.capabilities.filter((c) =>
        removedCapIds.includes(c.id)
      );
      if (restore.length) {
        bestEffort(() => session.mountCapabilities(restore, sessionHost, true));
      }
      bestEffort(() => syncLifecycles(prev.plugins));
      throw error;
    }

    const affected = new Set<string>();
    const prevP = prev.plugins;
    const nextP = next.plugins;
    const diffFacet = <T>(
      f: { readonly combine: (v: readonly any[]) => ReadonlyMap<string, T> },
      pick: (v: T | undefined) => unknown
    ) => {
      const prevM = prevP.getFacet(f);
      for (const [t, v] of nextP.getFacet(f)) {
        if (pick(prevM.get(t)) !== pick(v)) affected.add(t);
      }
    };
    diffFacet(domElementSpecFacet, (v) => v);
    diffFacet(renderStaticFacet, (v) => v?.render);
    for (const k of new Set([...prevP.pluginKeys, ...nextP.pluginKeys])) {
      if (
        prevP.pluginKeys.has(k) !== nextP.pluginKeys.has(k) ||
        prevP.pluginOptions.get(k) !== nextP.pluginOptions.get(k)
      ) {
        affected.add(k);
      }
    }
    const hasNewLeafSpecs =
      arrChanged(
        nextP.getFacet(domLeafSpecFacet),
        prevP.getFacet(domLeafSpecFacet)
      ) || arrChanged(nextP.getFacet(injectFacet), prevP.getFacet(injectFacet));
    const commit = makeCommit(origin, {
      kitChanged: {
        affectedNodeTypes: [...affected],
        ...(hasNewLeafSpecs && { hasNewLeafSpecs: true }),
      },
    });
    if (origin === 'kit:reconfigure') lastCommitRef = commit;
    deliverCommit(session, commit, true);
    return commit;
  };

  const editorKeyId = options.id ?? `ed_${session.id}`;
  const editorKey: EditorKeyHelper = Object.assign(
    (node?: Descendant | Path) => {
      if (!node) return editorKeyId;
      const target = Array.isArray(node)
        ? getNodeAtDoc(readStateOf(editor).doc, node)
        : node;
      return target
        ? String(session.getNodeKey(target))
        : (null as unknown as string);
    },
    { id: editorKeyId }
  );

  const subscribe = makeSub(listeners);
  const noTx = (op: string) => {
    if (inCommitLock) fail(`${op} in tx`);
  };

  const editorBase: Omit<Editor, 'state' | '~state'> = {
    anchor: <T = any>(target: any, aOpts?: { readonly root?: string }) => {
      let released = false;
      const root =
        aOpts?.root ??
        (isObj(target)
          ? resolveSelectionRoot(target as unknown as Selection)
          : undefined);
      const a = !isObj(target)
        ? null
        : 'anchor' in target && 'focus' in target
          ? session.anchors.createRange(
              target.anchor as Point,
              target.focus as Point,
              root
            )
          : 'path' in target
            ? session.anchors.createPoint(target as any, root)
            : null;
      const withRoot = <P extends object>(p: P) => ({ ...p, root });
      return {
        release: () => {
          released = true;
          a?.destroy();
        },
        resolve: () => {
          const raw = released ? null : a ? a.read() : target;
          if (!raw || !root || root === 'main' || !isObj(raw)) return raw as T;
          return isObj(raw.anchor) && isObj(raw.focus)
            ? ({
                ...raw,
                anchor: withRoot(raw.anchor),
                focus: withRoot(raw.focus),
              } as T)
            : 'path' in raw
              ? (withRoot(raw) as T)
              : (raw as T);
        },
      };
    },
    applySteps,
    attach: (lazyPlugins) => {
      const list = Array.isArray(lazyPlugins) ? lazyPlugins : [lazyPlugins];
      if (!isSessionOwned(session) || !list.length) return;
      noTx('editor.attach()');
      const nextRaw = [...runtime.plugins.rawPlugins, ...list];
      applyCompiledPlugins(compilePlugins(nextRaw), 'kit:attach');
    },
    can: canFn,
    createAnchor: (point, root) => session.anchors.createPoint(point, root),
    createRangeAnchor: (anchor, focus, root) =>
      session.anchors.createRange(anchor, focus, root),
    destroy: () => {
      if (destroyed || destroying) return;
      destroying = true;
      coordinator.detach?.();
      coordinator.detach = undefined;
      coordinator.binding = null;
      for (const cleanup of [...lifecycleCleanups.values()].reverse()) {
        bestEffort(cleanup);
      }
      lifecycleCleanups.clear();
      destroyed = true;
      clearReadCache();
      lastCommitRef = null;
      for (const s of [
        listeners,
        changeListeners.nodeChange,
        changeListeners.textChange,
        viewStateListeners,
      ]) {
        s.clear();
      }
      pendingDeliveries.length = 0;
      if (!session.detached && session.getActiveHost() === sessionHost) {
        session.destroy();
      }
    },
    getPort,
    getSession,
    id: editorKeyId,
    install: (...plugins) => {
      if (plugins.length) editor.attach(plugins);
      let disposed = false;
      return () => {
        if (disposed || isDestroyed()) return;
        noTx('install() disposer');
        disposed = true;
        const prev = runtime.plugins.rawPlugins;
        const rem = prev.slice();
        for (const p of plugins) {
          const idx = rem.lastIndexOf(p);
          if (idx !== -1) rem.splice(idx, 1);
        }
        if (rem.length !== prev.length) {
          applyCompiledPlugins(compilePlugins(rem), 'kit:reconfigure');
        }
      };
    },
    key: editorKey,
    lastCommit: () => lastCommitRef,
    subscribe,
    subscribeCommit: (listener, opts) => {
      const unsubscribe = subscribe(listener);
      if (
        opts &&
        lastCommitRef &&
        lastCommitRef.version > opts.catchUpFromVersion
      ) {
        try {
          listener(lastCommitRef);
        } catch (error) {
          unsubscribe();
          throw error;
        }
      }
      return unsubscribe;
    },
    swapSession: (nextArg) => {
      if (destroyed) return session;
      noTx('editor.swapSession()');
      if (!isDocumentSession(nextArg)) fail('Invalid DocumentSession');
      const next = nextArg;
      if (next.destroyed) fail(`Destroyed session "${next.id}"`);
      if (next === session) return session;
      const nextHost = next.getActiveHost();
      if (nextHost !== null && nextHost !== sessionHost && !next.detached) {
        fail(`Session "${next.id}" already attached`);
      }
      const prev = session;
      const prevDomHost = prev.getPort(DOMHostPort);
      const beforeValue = prev.valueRef;
      const beforeSel = prev.selection;
      next.resume(runtime.capabilities, sessionHost);
      if (prevDomHost) {
        prev.unregisterPort(DOMHostPort, prevDomHost);
        next.replacePort(DOMHostPort, prevDomHost);
      }
      session = next;
      clearReadCache();
      resetPluginStores(editor);
      let detachErr: Error | undefined;
      if (
        !prev.detached &&
        !prev.destroyed &&
        prev.getActiveHost() === sessionHost
      ) {
        try {
          prev.detach();
        } catch (error) {
          detachErr = error instanceof Error ? error : new Error(String(error));
        }
      }
      const swapCommit = makeCommit('session:swap', {
        before: beforeValue,
        docChanged: true,
        selectionBefore: beforeSel,
        selectionChanged: true,
        sessionSwapped: true,
      });
      lastCommitRef = swapCommit;
      deliverCommit(session, swapCommit, true);
      if (detachErr !== undefined) throw detachErr;
      return prev;
    },
    tx,
    update: updateFn,
    userId: resolvedUserId,
  };

  Object.defineProperty(editorBase, 'userId', {
    configurable: false,
    writable: false,
  });

  const editor: Editor = attachSurfaceReaderProps(
    editorBase,
    surface,
    () => session,
    () => runtime.schema,
    () => runtime.plugins,
    (next: CompiledPlugins) => {
      if (isDestroyed()) return;
      noTx('setPlugins()');
      if (!admitStandaloneChange({ origin: 'kit:reconfigure', save: false })) {
        abortCapabilities(session);
        return;
      }
      applyCompiledPlugins(next, 'kit:reconfigure');
    },
    true
  );

  const coordinator: HistoryCoordinatorState = {
    invalidate: () => {
      if (!isDestroyed() && !inCommitLock) sessionHost.invalidateRead?.();
    },
  };
  HISTORY_COORDINATORS.set(editor, coordinator);

  const controls: EditorInternalControls = {
    activeEffectCount: () =>
      activeTxRunner ? (activeTxRunner.emittedEffects?.length ?? 0) : undefined,
    admissionChecks,
    admitStandaloneChange,
    getActiveTransaction: getActiveTx,
    getCapabilities: () => runtime.capabilities,
    getHookMask: () => runtime.hookMask,
    getLastRefusal,
    getPlugins: () => runtime.plugins,
    getRawSession: getSession,
    getSchema: () => runtime.schema,
    getSchemaConfig: () => runtime.schemaConfig,
    getStoredMarks: () =>
      activeTxRunner ? activeTxRunner.curStoredMarks : session.storedMarks,
    getViewFlags: () => ({ ...viewFlags }),
    historyMetaStack,
    isDestroyed: () => destroying || isDestroyed(),
    isDryRun,
    isReadOnly: isEditorReadOnlyNow,
    isReadOnlyGuarded: () => readOnlyGuardDepth > 0,
    notifyViewState,
    projectRawReadView: (skipCapIds) =>
      isDestroyed()
        ? DESTROYED_READ_VIEW
        : projectReadView(session.valueRef, skipCapIds),
    queuedCommits: () => pendingDeliveries.map((d) => d.commit),
    runReadOnlyGuarded: <T>(fn: () => T): T => {
      readOnlyGuardDepth += 1;
      try {
        return fn();
      } finally {
        readOnlyGuardDepth -= 1;
      }
    },
    runReadTransaction: <T>(source: Editor, fn: (tx: Transaction) => T): T => {
      const { runner, userTx } = createPreparedTx(
        session,
        session.createStagedTracker(),
        new Map(session.stateFields),
        undefined,
        source
      );
      return withDryRun(runner, userTx, () =>
        withActiveUpdateTx(userTx, () => assertSyncTx(fn(userTx)))
      );
    },
    runWithAdmissionCheck: withScope(scopedAdmissionChecks),
    runWithTxProjector: withScope(txProjectorStack),
    setViewFlags: (patch) => {
      let changed = false;
      for (const [k, raw] of Object.entries(patch)) {
        if (!(k in viewFlags) || (k === 'focused' && raw === undefined)) {
          continue;
        }
        const next =
          k === 'root' ? normalizeMappedRoot(raw as string | undefined) : raw;
        const cur = viewFlags[k as keyof typeof viewFlags];
        changed ||=
          k === 'readOnly' || k === 'viewing'
            ? Boolean(cur) !== Boolean(next)
            : cur !== next;
        (viewFlags as Record<string, unknown>)[k] = next;
      }
      if (!changed) return;
      if (!isDestroyed() && !session.detached && !inCommitLock) {
        sessionHost.invalidateRead?.();
      } else notifyViewState();
    },
    subscribeChange: (event, listener) =>
      makeSub(changeListeners[event])(listener),
    subscribeViewState: makeSub(viewStateListeners),
  };
  EDITOR_INTERNALS.set(editor, controls);
  SURFACE_RUNTIMES.set(editor, surface);

  liveEditorRef = editor;
  try {
    syncLifecycles(runtime.plugins);
  } catch (error) {
    editor.destroy();
    throw error;
  }

  const initTxOpts = { origin: 'editor:init', save: false } as const;
  const initTx = (fn: Parameters<Editor['tx']>[0]) =>
    runWithTrustedEditorInit(session, () => editor.tx(fn, initTxOpts));
  if (isFn(initArg)) {
    const rawFnDoc = normalizeInitialDocValue(
      initArg({ editor, schema: runtime.schema })
    );
    if (rawFnDoc !== undefined) {
      initTx((t) => {
        const nextNodes = Array.isArray(rawFnDoc)
          ? rawFnDoc
          : (rawFnDoc as DocumentValue).children;
        const curLen = t.children().length;
        if (curLen > 0) t.removeNodes([], 0, curLen);
        if (nextNodes.length > 0) t.insertNodes([], 0, nextNodes);
        if (!Array.isArray(rawFnDoc) && isObj(rawFnDoc)) {
          const { meta, records, roots } = rawFnDoc as DocumentValue;
          if (meta) t.setMeta(meta);
          for (const [k, v] of Object.entries(roots ?? {})) {
            if (Array.isArray(v)) t.createRoot(k, v);
          }
          for (const [col, rec] of Object.entries(records ?? {})) {
            if (!isObj(rec)) continue;
            for (const [id, val] of Object.entries(rec)) {
              t.setRecord(col, id, val);
            }
          }
        }
      });
    }
  }
  const initSel =
    options.initialSelection !== undefined
      ? options.initialSelection
      : options.selection !== undefined
        ? options.selection
        : isEnvelope(rawInit)
          ? rawInit.selection
          : undefined;
  if (initSel === 'start' || initSel === 'end') {
    const point = edgeLeafPoint(readStateOf(editor).doc, [], initSel);
    if (point) {
      initTx((t) =>
        t.setSelection({ anchor: point, focus: point, kind: 'text' })
      );
    }
  } else if (initSel !== undefined) {
    const fittedSel = fitSelection(editor, initSel);
    const initCmd = runtime.plugins.builtinCommands?.get('initializeSelection');
    initTx((t) =>
      initCmd ? t.run(initCmd, fittedSel) : t.setSelection(fittedSel)
    );
  }
  if (options.readOnly !== undefined) {
    setEditorReadOnly(editor, options.readOnly);
  }
  return editor;
}

/** Executes `fn` while refusing any `tx` or `applySteps` mutations on `editor`. */
export const withEditorReadOnlyGuard = <T>(editor: Editor, fn: () => T): T =>
  getInternals(editor)?.runReadOnlyGuarded(fn) ?? fn();

/** Updates reactive view state flags (`focused`, `readOnly`, `viewing`, `root`) for an editor. */
export function setEditorViewState(
  editor: Editor,
  patch: {
    readonly focused?: boolean;
    readonly readOnly?: boolean;
    readonly root?: string;
    readonly viewing?: boolean;
  }
): void {
  getInternals(editor)?.setViewFlags(patch);
}

/** Sets an editor or editor view's read-only flag and notifies view-state subscribers. */
export const setEditorReadOnly = (editor: Editor, readOnly: boolean): void =>
  setEditorViewState(editor, { readOnly });

/** Sets an editor or editor view's viewing flag and notifies view-state subscribers. */
export const setEditorViewing = (editor: Editor, viewing: boolean): void =>
  setEditorViewState(editor, { viewing });

/** Reads an editor or editor view's explicit read-only state if set. */
export const getEditorReadOnlyState = (editor: Editor): boolean | undefined =>
  getInternals(editor)?.getViewFlags().readOnly;

/** Reads an editor or editor view's explicit viewing state if set. */
export const getEditorViewingState = (editor: Editor): boolean | undefined =>
  getInternals(editor)?.getViewFlags().viewing;

/** Subscribes to reactive view state changes (readOnly, viewing, focused, root). */
export const subscribeEditorViewState = (
  editor: Editor,
  listener: () => void
): (() => void) => getInternals(editor)?.subscribeViewState(listener) ?? noop;

/** Returns the compiled schema for an editor. */
export function getCompiledEditorSchema(
  editor: Editor
): CompiledSchema & { readonly recordSets: ReadonlyMap<string, unknown> } {
  const base = readStateOf(editor).schema;
  return 'recordSets' in base && base.recordSets instanceof Map
    ? (base as CompiledSchema & {
        readonly recordSets: ReadonlyMap<string, unknown>;
      })
    : { ...base, recordSets: new Map<string, unknown>() };
}

/** Returns true while the editor is executing inside an `editor.can(...)` dry-run probe. */
export const isEditorDryRun = (editor: Editor): boolean =>
  getInternals(editor)?.isDryRun() ?? false;

/** Returns the active selection on `editor`, or `null`. */
export const getEditorSelection = (editor: Editor) =>
  readStateOf(editor).selection;
