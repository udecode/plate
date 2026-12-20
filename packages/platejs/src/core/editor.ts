import type { AnchorHandle, RangeAnchorHandle } from './anchors';
import {
  hasSameLeafMarks,
  getOwn,
  cloneValue,
  isSafeObjectKey,
  pathStartsWith,
  sameValue,
} from './clone';
import {
  applyDocumentPropertyDefaults,
  attachMetadataAlias,
  AUTHORED_CAPABILITY_ID,
  collectChangedNodeKeys,
  DESTROYED_READ_VIEW,
  EDITOR_INTERNALS,
  type EditorSurfaceRuntime,
  getBranchSourceMeta,
  isInternalReadOnlyBypassActive,
  isMeaningfulDocStep,
  localAnnotationChecks,
  findElement,
  findRootOwner,
  mapInitialTrees,
  normalizeInitialMetadata,
  projectSessionReadView,
  runReadProjectionCaps,
  runWithInternalReadOnlyBypass,
  type TxProjectorContext,
  validateStepsSchemaProps,
  viewToDocumentValue,
} from './commit-pipeline';
import { decodePluginTransferFormats } from './editor-api';
import {
  BUILTIN_EDITOR_COMMANDS,
  createPluginRuntime,
  EDITOR_PLUGIN_RUNTIMES,
  resolveCommandName,
} from './editor-plugins';
import type {
  CreateEditorOptions,
  EditorAdmissionCheck,
  EditorApi,
  EditorKeyHelper,
  EditorRead,
  EditorUpdateHelper,
  PluginInstanceAccess,
  RootScope,
} from './editor-types';
import type { elementIdServices, ElementIdDraft } from './element-ids';
import { afterInputCommit, inputSteps } from './input-rules';
import { createKernelRead } from './kernel-read';
import {
  assertEnvelopeSchema,
  validateSharedStateRecords,
} from './persistence';
import {
  refreshPluginProperties,
  withPluginProperties,
} from './plugin-properties';
import {
  isString,
  isFunction,
  asObject,
  asString,
  getOrInit,
  flattenPlugins,
  isObj,
} from './plugin-utils';
import {
  type AnyPlugin,
  type AnyPluginHandle,
  type CompiledKit,
  createKit,
  getPluginExtendFns,
  getPluginLineage,
  isConfiguredPlugin,
  type PluginHandle,
  type PluginHandleAccess,
} from './plugins';
import {
  AuthoredPolicyPort,
  countWork,
  DOMHostPort,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  HOOK_PROJECT_READ,
  type PortToken,
  type SessionHost,
  SyncPolicyPort,
} from './ports';
import {
  repairEmptyElements,
  repairInlineBoundaries,
  repairRootPrefix,
} from './repair';
import {
  type CompiledSchema,
  EditorSchemaValidationError,
  type NodeSchema,
  type SchemaIdentity,
} from './schema';
import { mapElements } from './schema-content';
import {
  createDocumentSession,
  type DocumentSession,
  type InternalSession,
  type StagedNodeTracker,
  isDocumentSession,
  sessionSteps,
} from './session';
import { normalizeMappedRoot } from './step-mapping';
import { applyStep, getNodeAtDoc, mapPoint, mapSelection } from './steps';
import { isTrustedRemoteActive } from './trusted-remote';
import { createTransactionHandle, type Transaction } from './tx';
import { gcOrphanedChildRoots } from './tx-operations';
import type { TxDraft } from './tx-types';
import type {
  Commit,
  CommitChangedSet,
  CommitDraft,
  CommitEffect,
  CommitMeta,
  Descendant,
  DocumentValue,
  ElementNode,
  HistoryReplayExtensions,
  NodeKey,
  Path,
  Point,
  ReadView,
  ReplayMeta,
  Selection,
  Step,
} from './types';
import { isElementNode, isTextNode } from './types';
import { onViewCaretCommit } from './view-carets';

declare module './commit-pipeline' {
  interface EditorInternalControls {
    readonly admitStandaloneChange?: (meta: CommitMeta) => boolean;
    readonly getStoredMarks?: () => Readonly<Record<string, unknown>> | null;
  }
}

export { decodePluginTransferFormats };
export type * from './editor-types';

const EMPTY_EFFECTS: readonly CommitEffect[] = Object.freeze([]);
const EMPTY_STRING_LIST: readonly string[] = Object.freeze([]);
const EMPTY_ROOT_SET: ReadonlySet<string> = Object.freeze(new Set<string>());

const HISTORY_POLICY_TAGS: Readonly<Record<string, string>> = {
  isolate: 'history-isolate',
  merge: 'history-merge',
  'new-batch': 'history-push',
  skip: 'history-skip',
};
const BYPASS_INTERCEPT_ORIGINS = new Set([
  'authored:remap',
  'authored:accept',
  'authored:reject',
  'sync:remote',
  'history:undo',
  'history:redo',
  'read:invalidate',
]);
const HISTORY_POLICY_TAG_SET = new Set(Object.values(HISTORY_POLICY_TAGS));

export { runNormalizedCommandMiddleware } from './command-middleware';

const normalizeCommitRoot = (root?: string): string | null =>
  !root || root === 'main' ? null : root;

const stepMatchesRoot = (step: Step, targetRoot: string | null): boolean => {
  if (step.kind === 'moveNode') {
    return (
      normalizeCommitRoot(step.fromRoot) === targetRoot ||
      normalizeCommitRoot(step.toRoot) === targetRoot
    );
  }
  if (step.kind !== undefined && ('path' in step || step.kind === 'rootOp')) {
    return normalizeCommitRoot(step.root) === targetRoot;
  }
  return false;
};

type CommitChangesWithRoots = Commit['changes'] & {
  readonly createRoots: ReadonlySet<string>;
  readonly deleteRoots: ReadonlySet<string>;
  readonly iterChangedRanges: (
    visit: (
      root: string | null,
      fromA: number,
      toA: number,
      fromB: number,
      toB: number
    ) => void
  ) => void;
};

const collectDirtyStateKeysFromSteps = (
  steps: readonly Step[],
  meta?: CommitMeta
): readonly string[] => {
  const keys = new Set<string>();
  for (const step of steps) {
    if (
      step.kind === 'recordOp' &&
      (step.collection === 'shared-state' || step.collection === 'v4.registers')
    ) {
      keys.add(step.id);
    }
  }
  const extra = (meta as { readonly __dirtyStateKeys?: unknown } | undefined)
    ?.__dirtyStateKeys;
  if (Array.isArray(extra)) {
    for (const k of extra) {
      if (isString(k) && k.length > 0) keys.add(k);
    }
  }
  return keys.size === 0 ? EMPTY_STRING_LIST : Object.freeze([...keys]);
};

interface CommitChangeFlags {
  readonly changedNodeKeys?: readonly NodeKey[];
  readonly hasFieldUpdates?: boolean;
  readonly replaced?: boolean;
  readonly storedMarksChanged?: boolean;
}

const buildRichCommitChanged = (
  steps: readonly Step[],
  dirtyStateKeys: readonly string[],
  {
    docChanged = false,
    selectionChanged = false,
    kitChanged,
    sessionSwapped,
  }: Partial<Commit>,
  {
    changedNodeKeys = [],
    hasFieldUpdates,
    replaced,
    storedMarksChanged,
  }: CommitChangeFlags = {}
): CommitChangedSet => {
  const nodeKeys = Object.freeze([...changedNodeKeys]);
  const kinds = new Set<string>();
  if (docChanged) kinds.add('document');
  if (selectionChanged) kinds.add('selection');
  if (storedMarksChanged) kinds.add('marks');
  if (dirtyStateKeys.length > 0 || hasFieldUpdates) kinds.add('state');
  if (kitChanged) kinds.add('configuration');
  if (sessionSwapped || replaced) kinds.add('replace');

  for (const step of steps) {
    switch (step.kind ?? step.op) {
      case 'spliceText':
      case 'insert_text':
      case 'delete_text': {
        kinds.add('text');
        break;
      }
      case 'rootOp':
      case 'create_root':
      case 'delete_root': {
        kinds.add('structure');
        kinds.add('root-order');
        break;
      }
      case 'setLeafMarks':
      case 'format_text': {
        kinds.add('marks');
        kinds.add('properties');
        break;
      }
      case 'setProps':
      case 'setMeta':
      case 'set_props': {
        kinds.add('properties');
        break;
      }
      case 'recordOp':
      case 'patch_record': {
        kinds.add('records');
        break;
      }
      case 'setSelection': {
        break;
      }
      default: {
        kinds.add('structure');
      }
    }
  }
  if (
    docChanged ||
    selectionChanged ||
    storedMarksChanged ||
    dirtyStateKeys.length > 0 ||
    hasFieldUpdates ||
    replaced
  ) {
    kinds.add('snapshot');
  }

  const has = (kind: string, root?: string): boolean => {
    if (!kinds.has(kind)) return false;
    if (root === undefined) return true;
    const targetRoot = normalizeCommitRoot(root);
    return steps.some((step) => stepMatchesRoot(step, targetRoot));
  };

  return {
    document: docChanged,
    has,
    hasAny: (...ks: string[]) => ks.some((k) => kinds.has(k)),
    nodeKeys: () => nodeKeys,
    selection: selectionChanged,
    anchors: () => [],
  };
};
const noop = () => {};
function fail(msg: string): never {
  throw new Error(msg);
}
const arrChanged = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length !== b.length || a.some((v, i) => b[i] !== v);
const makeSub =
  <T>(set: Set<T>) =>
  (fn: T) => {
    set.add(fn);
    return () => {
      set.delete(fn);
    };
  };

const pluginInput = (entry: CompiledKit['pluginsOrdered'][number]): AnyPlugin =>
  entry.source ??
  (Object.keys(entry.options).length
    ? entry.handle.configure(entry.options)
    : entry.handle);

const isRefusedResult = (res: unknown): boolean =>
  res === false || (isObj(res) && (res.allow === false || res.ok === false));

const runCollectingFirstError = <T>(
  items: Iterable<T>,
  invoke: (item: T) => void
): void => {
  let firstError: unknown;
  let hasError = false;
  for (const item of items) {
    try {
      invoke(item);
    } catch (error) {
      if (!hasError) {
        hasError = true;
        firstError = error;
      }
    }
  }
  if (hasError) throw firstError;
};

const NAMED_SCHEMA_ELEMENT_ALIASES: Readonly<
  Record<string, readonly string[]>
> = {
  a: ['link'],
  boardArrow: ['board_arrow'],
  boardFrame: ['board_frame'],
  boardGeo: ['board_geo'],
  boardImage: ['board_image'],
  boardNote: ['board_note'],
  boardStroke: ['board_stroke'],
  boardText: ['board_text'],
  code_block: ['codeBlock'],
  code_line: ['codeLine', 'codeBlock'],
  codeLine: ['code_line', 'codeBlock'],
  columnGroup: ['column_group'],
  column_group: ['columnGroup'],
  documentTab: ['document_tab'],
  document_tab: ['documentTab'],
  footnoteDefinition: ['footnote_definition'],
  footnoteReference: ['footnote'],
  h1: ['heading'],
  h2: ['heading'],
  h3: ['heading'],
  h4: ['heading'],
  h5: ['heading'],
  h6: ['heading'],
  hr: ['horizontalRule'],
  image: ['img'],
  img: ['image'],
  inlineEquation: ['inline_equation'],
  inline_equation: ['inlineEquation'],
  mediaEmbed: ['media_embed'],
  media_embed: ['mediaEmbed'],
  p: ['paragraph'],
  tableCell: ['td', 'th'],
  tableHeaderCell: ['th', 'td'],
  tableRow: ['tr'],
  td: ['tableCell'],
  th: ['tableHeaderCell', 'tableCell', 'td'],
  tr: ['tableRow'],
};

function persistedEnvelope(initial: unknown) {
  if (
    !isObj(initial) ||
    Array.isArray(initial) ||
    isDocumentSession(initial) ||
    Array.isArray(initial.children) ||
    !isObj(initial.document)
  ) {
    return undefined;
  }
  return initial;
}

function normalizeInlineBoundariesInElement(
  node: ElementNode,
  schema: CompiledSchema
): ElementNode {
  if (schema.isVoid(node.type) || node.children.length === 0) return node;
  const { children } = node;
  let normalized: Descendant[] | undefined;
  let lastInline = false;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (!child) {
      normalized ??= children.slice(0, i);
      continue;
    }
    const prev = normalized ? normalized.at(-1) : children[i - 1];
    const element = isElementNode(child);
    lastInline = element && schema.isInline(child.type);
    if (element) {
      if (lastInline && !isTextNode(prev)) {
        (normalized ??= children.slice(0, i)).push({ text: '' });
      }
      const next = normalizeInlineBoundariesInElement(child, schema);
      if (next !== child) normalized ??= children.slice(0, i);
      normalized?.push(next);
    } else if (
      isTextNode(child) &&
      isTextNode(prev) &&
      hasSameLeafMarks(prev, child)
    ) {
      normalized ??= children.slice(0, i);
      normalized[normalized.length - 1] = {
        ...prev,
        text: prev.text + child.text,
      };
    } else {
      normalized?.push(child);
    }
  }
  if (lastInline) (normalized ??= children.slice()).push({ text: '' });
  return normalized ? { ...node, children: normalized } : node;
}

function normalizeDocumentInlineBoundaries(
  input: DocumentValue | InternalSession | readonly Descendant[],
  schema: CompiledSchema
): DocumentValue | InternalSession | readonly Descendant[] {
  if (isDocumentSession(input)) return input;
  for (const def of schema.nodes.values()) {
    if (def.inline === true) {
      return mapInitialTrees(
        input,
        (nodes) =>
          mapElements(nodes, (node) =>
            normalizeInlineBoundariesInElement(node, schema)
          ),
        true
      );
    }
  }
  return input;
}

function ensureDeclaredChildRoots(
  input: DocumentValue | InternalSession | readonly Descendant[],
  schema: CompiledSchema
): DocumentValue | InternalSession | readonly Descendant[] {
  if (isDocumentSession(input)) return input;
  if (![...schema.nodes.values()].some((def) => def.contentRoots)) return input;
  const baseDoc: DocumentValue = Array.isArray(input)
    ? { children: input as readonly Descendant[] }
    : input && typeof input === 'object' && 'children' in input
      ? input
      : { children: [{ children: [{ text: '' }], type: 'paragraph' }] };
  const missingRoots: Record<string, readonly Descendant[]> = {};
  const existingRoots = baseDoc.roots ?? {};
  const scanNodes = (nodes: readonly Descendant[]) =>
    findElement(nodes, (node) => {
      if (!isObj(node.childRoots)) return null;
      const declared = schema.getElementContentRoots(node.type);
      for (const [slot, key] of Object.entries(node.childRoots)) {
        if (
          isString(key) &&
          isSafeObjectKey(key) &&
          Object.hasOwn(declared, slot) &&
          !Object.hasOwn(existingRoots, key) &&
          !Object.hasOwn(missingRoots, key)
        ) {
          missingRoots[key] = [{ children: [{ text: '' }], type: 'paragraph' }];
        }
      }
      return null;
    });
  scanNodes(baseDoc.children);
  for (const nodes of Object.values(existingRoots)) scanNodes(nodes);
  if (Object.keys(missingRoots).length === 0) return input;
  return {
    ...baseDoc,
    roots: {
      ...existingRoots,
      ...missingRoots,
    },
  };
}

function collectDeclaredRecordSets(
  kit: CompiledKit,
  explicitSchemaConfig?: unknown
): {
  readonly exact: Set<string>;
  readonly prefixes: string[];
} {
  const exact = new Set<string>();
  const prefixes: string[] = [];

  const addRecordKeys = (raw: unknown): void => {
    if (!isObj(raw) || Array.isArray(raw)) return;
    for (const key of Object.keys(raw)) {
      exact.add(key);
    }
  };

  addRecordKeys(
    (kit.schemaConfig as { readonly records?: unknown } | undefined)?.records
  );
  addRecordKeys(
    (explicitSchemaConfig as { readonly records?: unknown } | undefined)
      ?.records
  );

  if (kit.pluginsByKey.has('authored')) {
    exact.add('suggestions');
    prefixes.push('authored-');
  }
  if (kit.pluginsByKey.has('ink')) {
    for (const key of 'ink-copies ink-digitized ink-marks ink-rounds ink-stroke-text'.split(
      ' '
    )) {
      exact.add(key);
    }
    prefixes.push('ink:');
  }
  if (kit.pluginsByKey.has('comments')) {
    for (const key of 'comments commentAnchors comment-anchors comment-messages comment-threads'.split(
      ' '
    )) {
      exact.add(key);
    }
  }
  if (kit.pluginsByKey.has('board')) {
    prefixes.push('board:');
  }
  if (kit.pluginsByKey.has('database')) {
    prefixes.push('db:');
  }
  if (
    kit.pluginsByKey.has('pagination') ||
    kit.pluginsByKey.has('pageSettings')
  ) {
    exact.add('shared-state');
  }

  return { exact, prefixes };
}

function validateInitialRecords(
  input: DocumentValue | InternalSession | readonly Descendant[],
  kit: CompiledKit,
  explicitSchemaConfig?: unknown,
  unknownRecords?: 'omit' | 'reject'
): DocumentValue | InternalSession | readonly Descendant[] {
  if (isDocumentSession(input) || Array.isArray(input)) return input;
  const doc = input as DocumentValue;
  const { records } = doc;
  validateSharedStateRecords(records);
  if (!isObj(records)) return input;
  const keys = Object.keys(records);
  if (keys.length === 0) return input;

  const declared = collectDeclaredRecordSets(kit, explicitSchemaConfig);
  if (
    !unknownRecords &&
    declared.exact.size === 0 &&
    declared.prefixes.length === 0
  ) {
    return input;
  }
  const invalid = keys.filter(
    (name) =>
      name !== 'shared-state' &&
      name !== 'record-meta' &&
      !declared.exact.has(name) &&
      !declared.prefixes.some((prefix) => name.startsWith(prefix))
  );
  if (!invalid.length) return input;
  if (unknownRecords !== 'omit') {
    throw new Error(`Undeclared record set "${invalid[0]}" in editor schema.`);
  }
  if (invalid.length === keys.length) {
    const { records: _dropped, ...rest } = doc;
    return rest;
  }
  const kept = { ...records };
  for (const name of invalid) delete kept[name];
  return { ...doc, records: kept };
}

/** Binding registered by `HistoryCoordinator.attach()` so `useEditorHistory()` tracks coordinator actions. */
export interface HistoryCoordinatorBinding {
  readonly canRedo: () => boolean;
  readonly canUndo: () => boolean;
  readonly pending?: () => 'redo' | 'undo' | null;
  readonly redo: () => unknown;
  readonly subscribe: (listener: () => void) => () => void;
  readonly undo: () => unknown;
}

interface CoordinatorState {
  binding?: HistoryCoordinatorBinding | null;
  detach?: () => void;
  readonly invalidate: () => void;
}
const HISTORY_COORDINATORS = new WeakMap<Editor, CoordinatorState>();
const RECONFIGURE_PLUGINS = new WeakMap<
  Editor,
  (slotOrPlugin: unknown, next?: unknown) => void
>();

/** Reconfigures a plugin compartment or plugin binding on an editor instance. */
export function reconfigureEditorPlugins(
  editor: Editor,
  slotOrPlugin: unknown,
  next?: unknown
): void {
  const fn =
    RECONFIGURE_PLUGINS.get(editor) ??
    (() => {
      const parent = EDITOR_INTERNALS.get(editor)?.parentEditor;
      return parent ? RECONFIGURE_PLUGINS.get(parent) : undefined;
    })();
  fn?.(slotOrPlugin, next);
}

/** Returns the active HistoryCoordinator binding for an editor (or its parent view editor), if any. */
export function getEditorHistoryCoordinator(
  editor: Editor
): HistoryCoordinatorBinding | null {
  const direct = HISTORY_COORDINATORS.get(editor)?.binding;
  if (direct) return direct;
  const parent = EDITOR_INTERNALS.get(editor)?.parentEditor;
  return parent ? (HISTORY_COORDINATORS.get(parent)?.binding ?? null) : null;
}

/** Creates an editor bound to a compiled kit and document session or value. */
export function createEditor(
  kit: CompiledKit,
  initial: DocumentSession | DocumentValue | readonly Descendant[],
  options?: CreateEditorOptions
): Editor {
  const explicitSchemaConfig = options?.schema ?? kit.explicitSchemaConfig;
  const resolvedSchemaConfig = options?.schema ?? kit.schemaConfig;
  let activeKit =
    (options?.overrides && options.overrides.length > 0) ||
    (options?.schema !== undefined && options.schema !== kit.schemaConfig)
      ? createKit(
          [
            ...kit.pluginsOrdered.map(pluginInput),
            ...(options?.overrides ?? []),
          ],
          { schema: resolvedSchemaConfig, surfaces: kit.surfaces.defaults }
        )
      : kit;

  assertEnvelopeSchema(initial, activeKit.schema.identity());
  const envelope = persistedEnvelope(initial);
  const persistedSelection = isObj(envelope?.selection)
    ? (envelope.selection as unknown as Selection)
    : null;
  const rawNormalizedInitial = normalizeInitialMetadata(
    envelope && !Array.isArray(envelope.document)
      ? (envelope.document as DocumentValue)
      : (initial as DocumentValue | InternalSession | readonly Descendant[])
  );
  if (
    !isDocumentSession(rawNormalizedInitial) &&
    isObj(rawNormalizedInitial) &&
    !Array.isArray(rawNormalizedInitial) &&
    'roots' in rawNormalizedInitial &&
    isObj(rawNormalizedInitial.roots)
  ) {
    for (const rootKey of Object.keys(rawNormalizedInitial.roots)) {
      if (rootKey.includes('*')) {
        throw new EditorSchemaValidationError(
          `Root key "${rootKey}" must not contain wildcard "*".`
        );
      }
    }
  }
  const validatedInitial = validateInitialRecords(
    rawNormalizedInitial,
    activeKit,
    explicitSchemaConfig,
    options?.unknownRecords
  );
  const fitted = normalizeDocumentInlineBoundaries(
    applyDocumentPropertyDefaults(
      ensureDeclaredChildRoots(validatedInitial, activeKit.schema),
      activeKit.schema
    ),
    activeKit.schema
  );
  const idService =
    activeKit.schema.unknown === 'reject' && !activeKit.schema.property?.('id')
      ? undefined
      : (activeKit.pluginsByKey.get('__elementIdStamp')?.options as
          | typeof elementIdServices
          | undefined);
  const normalizedInitial =
    idService && !isDocumentSession(fitted)
      ? Array.isArray(fitted)
        ? idService.fillElementIds({ children: fitted }).children
        : idService.fillElementIds(fitted as DocumentValue)
      : fitted;
  if (!isDocumentSession(normalizedInitial)) {
    activeKit.schema.assertDocument(normalizedInitial, { unknown: 'preserve' });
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
  const beginIds = (target: InternalSession, origin?: string) => {
    if (!idService) return undefined;
    const index = getOrInit(idIndexes, target, () =>
      idService.createElementIdIndex(target.valueRef)
    );
    return index(origin?.startsWith('authored:') || origin === 'sync:remote');
  };
  if (persistedSelection && session.selection === null) {
    session.selection = persistedSelection;
  }

  if (session.destroyed) fail(`Destroyed session "${session.id}"`);

  const listeners = new Set<(commit: Commit) => void>();
  const changeListeners = {
    nodeChange: new Set<(commit: Commit) => void>(),
    textChange: new Set<(commit: Commit) => void>(),
  };
  const viewStateListeners = new Set<() => void>();
  const notifyViewState = () => {
    for (const listener of [...viewStateListeners]) listener();
  };
  const optionOverrides = new Map<string, Record<string, unknown>>();
  const mergeOptionOverride = (key: string, opts: unknown) => {
    optionOverrides.set(key, {
      ...optionOverrides.get(key),
      ...(opts as Record<string, unknown>),
    });
  };
  for (const ov of options?.overrides ?? []) {
    mergeOptionOverride(ov.handle.key, ov.options);
  }

  const resolvedUserId = options?.userId || 'local';
  if (resolvedUserId.includes('\u0000')) {
    throw new Error(
      'createEditor({ userId }) cannot contain a NUL character, because authored changes store it as the author ID.'
    );
  }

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
    kit: CompiledKit;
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
  const isDryRun = () => dryRunDepth > 0;
  const isEditorDestroyed = () => destroyed;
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

  const buildCommitChanges = (
    docChanged: boolean,
    steps: readonly Step[]
  ): CommitChangesWithRoots => {
    const createRoots = new Set<string>();
    const deleteRoots = new Set<string>();
    for (const step of steps) {
      if (step.kind !== 'rootOp' && step.kind !== undefined) continue;
      if (step.op === (step.kind ? 'create' : 'create_root')) {
        if (!deleteRoots.delete(step.root)) createRoots.add(step.root);
      } else if (
        step.op === (step.kind ? 'delete' : 'delete_root') &&
        !createRoots.delete(step.root)
      ) {
        deleteRoots.add(step.root);
      }
    }
    const frozenCreateRoots: ReadonlySet<string> =
      createRoots.size === 0 ? EMPTY_ROOT_SET : createRoots;
    const frozenDeleteRoots: ReadonlySet<string> =
      deleteRoots.size === 0 ? EMPTY_ROOT_SET : deleteRoots;
    return {
      createRoots: frozenCreateRoots,
      deleteRoots: frozenDeleteRoots,
      empty: !docChanged && createRoots.size === 0 && deleteRoots.size === 0,
      iterChangedRanges: (visit) => {
        for (const step of steps) {
          switch (step.kind) {
            case 'spliceText':
            case 'spliceChildren': {
              const index =
                step.kind === 'spliceText' ? step.offset : step.index;
              visit(
                normalizeCommitRoot(step.root),
                index,
                index + step.removed.length,
                index,
                index + step.insert.length
              );
              break;
            }
            case 'setProps':
            case 'setLeafMarks':
            case 'splitNode':
            case 'joinNodes': {
              const join = step.kind === 'joinNodes';
              const index = join
                ? Math.max(0, (step.path[0] ?? 1) - 1)
                : (step.path[0] ?? 0);
              visit(
                normalizeCommitRoot(step.root),
                index,
                index + (join ? 2 : 1),
                index,
                index + (step.kind === 'splitNode' ? 2 : 1)
              );
              break;
            }
            case 'moveNode': {
              const fromIdx = step.from[0] ?? 0;
              const toIdx = step.to[0] ?? 0;
              visit(
                normalizeCommitRoot(step.fromRoot),
                fromIdx,
                fromIdx + 1,
                fromIdx,
                fromIdx
              );
              visit(
                normalizeCommitRoot(step.toRoot),
                toIdx,
                toIdx,
                toIdx,
                toIdx + 1
              );
              break;
            }
            default: {
              break;
            }
          }
        }
      },
      steps,
      toJSON: () =>
        Object.freeze({
          empty: !docChanged,
          steps: cloneValue(steps),
          version: 4,
        }),
    };
  };

  const makeCommit = (
    originOrMeta: string | CommitMeta,
    overrides: Partial<Commit>,
    flags?: CommitChangeFlags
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
      overrides.dirtyStateKeys ??
      collectDirtyStateKeysFromSteps(steps, resolvedMeta);
    return {
      after: session.valueRef,
      before: session.valueRef,
      changed: buildRichCommitChanged(steps, dirtyStateKeys, overrides, flags),
      changes: buildCommitChanges(docChanged, steps),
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
    slots: CompiledKit['capabilities'],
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
    steps: sessionSteps,
    applySteps: (steps, meta) =>
      meta?.origin === 'local-sync:hydrate'
        ? runWithInternalReadOnlyBypass(session, () => applySteps(steps, meta))
        : applySteps(steps, meta),
    canMutate: () => !isWriteBlocked() && dryRunDepth === 0,
    emitEffectCommit: (payload) => {
      if (isDestroyed() || session.detached) return;
      const effectCommit = makeCommit(
        payload.meta ?? { origin: 'history:effect', save: false },
        {
          effects: payload.effects ?? EMPTY_EFFECTS,
          tags: payload.tags ?? [],
        }
      );
      lastCommitRef = effectCommit;
      deliverCommit(session, effectCommit, true);
    },
    getEditor,
    getPort,
    getSchemaIdentity: () => activeKit.schema.identity(),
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
        activeKit.capabilities,
        new Set([skipCapId])
      ),
    registerPort: (token, impl) => session.registerPort(token, impl),
    reportError: (error) => {
      options?.lifecycleErrorSink?.(error);
    },
    userId: resolvedUserId,
  };

  if (session.detached) session.resume(activeKit.capabilities, sessionHost);
  else session.mountCapabilities(activeKit.capabilities, sessionHost);

  const projectReadView = (
    rawValue: DocumentValue,
    skipCapIds?: ReadonlySet<symbol>
  ): ReadView =>
    projectSessionReadView(
      session,
      rawValue,
      activeKit.stages.project,
      activeKit.hookMask,
      skipCapIds
    );

  const getProjectedRead = (): ReadView => {
    if (isDestroyed()) return DESTROYED_READ_VIEW;
    if (
      readCache !== null &&
      readCache.session === session &&
      readCache.version === session.version &&
      readCache.epoch === session.readEpoch &&
      readCache.kit === activeKit
    ) {
      return readCache.view;
    }
    const view = projectReadView(session.valueRef);
    readCache = {
      doc:
        (activeKit.hookMask & HOOK_PROJECT_READ) === 0
          ? attachMetadataAlias(session.valueRef)
          : viewToDocumentValue(view),
      epoch: session.readEpoch,
      kit: activeKit,
      session,
      version: session.version,
      view,
    };
    return view;
  };

  const abortCapabilities = (targetSession: InternalSession): void => {
    for (const inst of targetSession.capabilityInstances.values()) {
      try {
        inst.onAbort?.();
      } catch {
        // isolate abort failures
      }
    }
  };

  const deliverOneCommit = (
    targetSession: InternalSession,
    commit: Commit,
    skipCapabilities = false
  ): void => {
    const callbacks: Array<(c: Commit) => void> = [];
    if (!skipCapabilities) {
      forEachCapHook(targetSession, activeKit.stages.commit.observe, (inst) => {
        if (inst.onCommit) callbacks.push(inst.onCommit);
      });
      callbacks.push(...pluginRuntime.getCommitHandlers());
    }
    for (const event of ['nodeChange', 'textChange'] as const) {
      const handlers = pluginRuntime.getChangeHandlers(event);
      const subscribers = changeListeners[event];
      if (!handlers.length && !subscribers.size) continue;
      if (
        event === 'nodeChange'
          ? commit.changed.hasAny('structure', 'properties')
          : commit.changed.has('text')
      ) {
        countWork('subscriber.visit', subscribers.size);
        callbacks.push(...handlers, ...subscribers);
      }
    }
    countWork('subscriber.visit', listeners.size);
    callbacks.push(...listeners);
    runCollectingFirstError(callbacks, (cb) => {
      try {
        cb(commit);
      } catch (error) {
        if (!options?.lifecycleErrorSink) throw error;
        options.lifecycleErrorSink(error);
      }
    });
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
      runCollectingFirstError(
        (function* drainDeliveries() {
          while (pendingDeliveries.length > 0 && !isEditorDestroyed()) {
            const next = pendingDeliveries.shift();
            if (next) yield next;
          }
        })(),
        (d) => {
          deliverOneCommit(d.targetSession, d.commit, d.skipCapabilities);
          if (!d.skipCapabilities && !isEditorDestroyed()) {
            runCollectingFirstError(
              pluginRuntime.getAfterPublishHandlers(),
              (handler) => handler(d.commit)
            );
          }
        }
      );
    } finally {
      deliveringCommit = false;
      pendingDeliveries.length = 0;
    }
  };

  const isSessionOwned = (target: InternalSession): boolean =>
    !destroyed &&
    !target.destroyed &&
    !target.detached &&
    target.getActiveHost() === sessionHost;

  const isActiveOwned = (target: InternalSession): boolean =>
    isSessionOwned(target) && session === target;

  let lastAdmissionRefusal: unknown = undefined;

  const checkAdmission = (
    targetSession: InternalSession,
    draft: CommitDraft
  ): boolean => {
    lastAdmissionRefusal = undefined;
    for (const check of [...admissionChecks, ...scopedAdmissionChecks]) {
      const res = check(draft);
      if (isRefusedResult(res)) {
        lastAdmissionRefusal = res;
        return false;
      }
    }
    const invariants = pluginRuntime.getInvariants();
    if (invariants.length > 0) {
      const invCtx = { ...draft, document: draft.after, draft, editor };
      for (const inv of [...invariants]) {
        const res = inv.check(invCtx);
        if (isRefusedResult(res)) {
          lastAdmissionRefusal = res;
          return false;
        }
      }
    }
    return forEachCapHook(targetSession, activeKit.stages.admit, (inst) => {
      if (!inst.beforeCommit) return true;
      const res = inst.beforeCommit(draft);
      if (!res.allow) {
        lastAdmissionRefusal = res.refusal ?? res;
        return false;
      }
      return true;
    });
  };

  const admitDraft = (
    targetSession: InternalSession,
    draft: CommitDraft,
    docChanged: boolean,
    hasMutableChange: boolean,
    includeReadOnlyGuard: boolean
  ): boolean => {
    if (
      hasMutableChange &&
      isMutationBlockedByReadOnly(targetSession, includeReadOnlyGuard) &&
      !(
        docChanged &&
        canAnnotate() &&
        localAnnotationChecks.get(editor)?.(draft)
      )
    ) {
      lastAdmissionRefusal = { allow: false, reason: 'read-only' };
      return false;
    }
    if (
      docChanged &&
      includeReadOnlyGuard &&
      !validateStepsSchemaProps(draft.steps, draft.after, activeKit.schema)
    ) {
      lastAdmissionRefusal = { allow: false, reason: 'schema-validation' };
      return false;
    }
    return checkAdmission(targetSession, draft);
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
      Boolean(extraTags?.has('replace')) ||
      Boolean(extraTags?.has('value:replace'));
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

    const frozenSteps = Object.freeze(steps.slice());
    const baseTags = isString(meta.tags)
      ? [meta.tags]
      : Array.isArray(meta.tags)
        ? meta.tags
        : EMPTY_STRING_LIST;
    const draft: CommitDraft = {
      ...(pureReplacement ? { replaced: true } : {}),
      after: afterValue,
      before: beforeValue,
      // Admission runs after transaction interception unwinds. Include tags
      // added by the transaction before asking plugins to admit the change.
      meta: extraTags?.size
        ? { ...meta, tags: [...baseTags, ...extraTags] }
        : meta,
      selectionAfter: afterSel,
      selectionBefore: beforeSel,
      steps: frozenSteps,
    };

    const veto = (): null => {
      countWork('commit.veto');
      return abort();
    };

    const isHistoryReplay =
      meta.origin === 'history:undo' || meta.origin === 'history:redo';
    const schemaIdentity = activeKit.schema.identity();
    if (
      docChanged &&
      schemaIdentity.kind === 'named' &&
      meta.origin !== 'sync:remote' &&
      meta.origin !== 'migrations:load' &&
      !isHistoryReplay
    ) {
      const undeclaredType = ({ type }: ElementNode) =>
        type === 'paragraph' ||
        type === 'p' ||
        activeKit.schema.element(type) ||
        NAMED_SCHEMA_ELEMENT_ALIASES[type]?.some((alias) =>
          activeKit.schema.element(alias)
        )
          ? null
          : type;
      for (const step of frozenSteps) {
        if (step.kind === 'spliceChildren' && step.insert.length > 0) {
          const undeclared = findElement(step.insert, undeclaredType);
          if (undeclared !== null) {
            veto();
            throw new Error(
              `Undeclared element type "${undeclared}" is not permitted in named schema "${schemaIdentity.id}".`
            );
          }
        }
      }
    }

    if (docChanged && activeKit.schema.findForbiddenContentRootType) {
      const findForbidden = activeKit.schema.findForbiddenContentRootType;
      for (const step of frozenSteps) {
        const roots = activeKit.schemaConfig?.roots;
        if (
          roots &&
          step.kind === 'rootOp' &&
          step.op === 'create' &&
          !Object.hasOwn(roots, step.root) &&
          !findRootOwner(afterValue, step.root)
        ) {
          veto();
          throw new Error(`Unowned content root ${step.root}`);
        }
        if (
          step.kind === 'spliceChildren' &&
          isString(step.root) &&
          step.insert.length > 0
        ) {
          const owner = findRootOwner(afterValue, step.root);
          if (owner) {
            const badType = findForbidden(
              owner.ownerType,
              owner.slot,
              step.insert,
              step.path.length
            );
            if (badType) {
              veto();
              throw new EditorSchemaValidationError(
                `Content root "${owner.slot}" of "${owner.ownerType}" cannot contain "${badType}"`
              );
            }
          }
        }
      }
    }

    const validateDraft = (meta as Record<string, unknown>).__validateDraft;
    if (isFunction(validateDraft)) {
      (validateDraft as (d: CommitDraft) => void)(draft);
    }

    let invalidProperty: string | undefined;
    if (
      docChanged &&
      !validateStepsSchemaProps(
        draft.steps,
        draft.after,
        activeKit.schema,
        (property) => {
          invalidProperty = property;
        }
      )
    ) {
      veto();
      if (
        meta.origin !== 'sync:remote' &&
        meta.origin !== 'sync:selective-undo'
      ) {
        throw new EditorSchemaValidationError(
          invalidProperty
            ? `Editor element property "${invalidProperty}" fails custom property validation.`
            : 'Invalid node properties.'
        );
      }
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

    forEachCapHook(targetSession, activeKit.stages.commit.prepare, (inst) => {
      inst.prepareCommit?.(draft);
    });
    const beforePublishHandlers = pluginRuntime.getBeforePublishHandlers();
    if (beforePublishHandlers.length > 0) {
      for (const handler of [...beforePublishHandlers]) {
        const res = handler({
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

    const rawHistory = (meta as { readonly history?: unknown }).history;
    const historyPolicyTag = isString(rawHistory)
      ? getOwn(HISTORY_POLICY_TAGS, rawHistory)
      : undefined;
    let finalTags: readonly string[];
    if (isHistoryReplay || historyPolicyTag || extraTags?.size) {
      const tags = new Set(
        isHistoryReplay ? ['semantic-command', 'history-skip', 'historic'] : []
      );
      for (const tag of baseTags) tags.add(tag);
      if (extraTags) for (const tag of extraTags) tags.add(tag);
      if (historyPolicyTag) {
        if (!isHistoryReplay) {
          for (const policy of HISTORY_POLICY_TAG_SET) tags.delete(policy);
        }
        tags.add(historyPolicyTag);
      }
      finalTags = [...tags];
    } else {
      finalTags = meta.tags === undefined ? EMPTY_STRING_LIST : [...baseTags];
    }
    const dirtyStateKeys = collectDirtyStateKeysFromSteps(frozenSteps, meta);
    onPublish?.();
    const commit = makeCommit(
      meta,
      {
        ...draft,
        dirtyStateKeys,
        docChanged,
        effects: commitEffects,
        meta: finalTags.length > 0 ? { ...meta, tags: finalTags } : meta,
        selectionChanged,
        tags: finalTags,
        version: targetSession.version,
      },
      {
        changedNodeKeys: docChanged
          ? collectChangedNodeKeys(targetSession, frozenSteps, afterValue)
          : [],
        hasFieldUpdates,
        replaced: isValueReplace,
        storedMarksChanged,
      }
    );
    lastCommitRef = commit;
    onViewCaretCommit(editor, commit);
    deliverCommit(targetSession, commit);
    afterInputCommit(commit);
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

  function applySteps(steps: readonly Step[], meta: ReplayMeta): Commit | null {
    if (
      readOnlyGuardDepth > 0 ||
      !isSessionOwned(session) ||
      steps.length === 0
    ) {
      return null;
    }
    if (dryRunDepth > 0) {
      if (activeDryRunner === null) fail('applySteps() in editor.can()');
      for (const step of steps) activeDryRunner.txHandle.pushStep(step);
      return null;
    }
    if (
      steps.some(isMeaningfulDocStep) &&
      isMutationBlockedByReadOnly(session)
    ) {
      countWork('commit.veto');
      return null;
    }
    if (inCommitLock && activeTxRunner !== null) {
      for (const step of steps) activeTxRunner.txHandle.pushStep(step);
      return null;
    }
    return runLockedCommit(
      'Nested editor.applySteps()',
      (targetSession, stagedTracker, markCommitted) => {
        const beforeValue = targetSession.valueRef;
        const beforeSel = targetSession.selection;
        let curValue = beforeValue;
        let curSel = beforeSel;
        const relocateRemovedTextLeafPoint = (
          pt: Point,
          step: Extract<Step, { readonly kind: 'spliceChildren' }>,
          doc: DocumentValue,
          root?: string
        ): Point | null => {
          const mapped = mapPoint(pt, step, root);
          if (mapped) return mapped;
          if (
            pt.path.length !== step.path.length + 1 ||
            !pathStartsWith(pt.path, step.path)
          ) {
            return null;
          }
          const relIdx = pt.path[step.path.length] - step.index;
          if (!isTextNode(step.removed[relIdx])) return null;
          for (const index of [step.index - 1, step.index]) {
            if (index < 0) continue;
            const path = [...step.path, index];
            const node = getNodeAtDoc(doc, path, root);
            if (isTextNode(node)) {
              return {
                offset: index === step.index ? 0 : node.text.length,
                path,
              };
            }
          }
          return null;
        };
        const selAssoc: -1 | 1 = meta?.origin === 'sync:remote' ? -1 : 1;
        const ids = beginIds(targetSession, meta?.origin);
        const prepared: Step[] = [];
        for (const rawStep of steps) {
          const step = ids?.prepare(curValue, rawStep) ?? rawStep;
          prepared.push(step);
          if (step.kind === 'setSelection') curSel = step.next;
          else {
            const prevSel = curSel;
            curValue = applyStep(curValue, step, stagedTracker);
            let nextSel = mapSelection(prevSel, step, selAssoc);
            if (
              nextSel === null &&
              prevSel?.kind === 'text' &&
              step.kind === 'spliceChildren' &&
              step.removed.length > 0 &&
              step.path.length > 0 &&
              step.root === prevSel.root
            ) {
              const anchor = relocateRemovedTextLeafPoint(
                prevSel.anchor,
                step,
                curValue,
                prevSel.root
              );
              const focus = relocateRemovedTextLeafPoint(
                prevSel.focus,
                step,
                curValue,
                prevSel.root
              );
              if (anchor && focus) {
                nextSel = { ...prevSel, anchor, focus };
              }
            }
            curSel = nextSel;
          }
        }
        if (
          !curSel &&
          meta?.origin === 'sync:remote' &&
          beforeSel &&
          'root' in beforeSel &&
          beforeSel.root
        ) {
          const selectedRoot = beforeSel.root;
          const ownsRoot = (node: Descendant) =>
            isElementNode(node) &&
            Object.values(node.childRoots ?? {}).includes(selectedRoot);
          const owner = beforeValue.children.find(ownsRoot);
          if (isElementNode(owner) && activeKit.schema.isVoid(owner.type)) {
            const index = curValue.children.findIndex(ownsRoot);
            if (index !== -1) {
              curSel = { kind: 'node', mode: 'block', paths: [[index]] };
            } else {
              const next = beforeValue.children.indexOf(owner);
              const path = [next];
              let node = curValue.children[next];
              while (isElementNode(node) && node.children.length) {
                path.push(0);
                node = node.children[0];
              }
              if (isTextNode(node)) {
                const point = { path, offset: 0 };
                curSel = { kind: 'text', anchor: point, focus: point };
              }
            }
          }
        }
        if (ids && idService && meta?.origin === 'sync:remote') {
          for (const repair of idService.decisionRepairs(
            curValue,
            steps,
            activeKit.schema,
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
    if (txProjectorStack.length > 0) return txProjectorStack.at(-1);
    if ((activeKit.hookMask & HOOK_PROJECT_READ) === 0) return undefined;
    const wrap = options?.projectTransaction ?? activeKit.surfaces.project;
    if (!wrap) {
      throw new Error('A read projection requires a transaction projection.');
    }
    return {
      wrap,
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
          activeKit.stages.project
        ),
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
    const beforeValue = readSource
      ? readSource.read.value()
      : targetSession.valueRef;
    const beforeSel = readSource
      ? readSource.read.selection()
      : targetSession.selection;
    const txProjector = readSource ? undefined : resolveActiveTxProjector();
    const txEditor = readSource ?? txProjector?.txEditor ?? editor;
    const txKeySession = isFunction(onReplaceNode)
      ? targetSession
      : onReplaceNode;
    const runner = createTransactionHandle({
      beforeSel,
      beforeStoredMarks: readSource
        ? readSource.read.marks()
        : targetSession.storedMarks,
      beforeValue,
      editor: readSource ?? liveEditorRef,
      maxLength: options?.maxLength,
      ids,
      getNodeKey: txKeySession.getNodeKey,
      kit: activeKit,
      isSuggesting: () =>
        targetSession.getPort(AuthoredPolicyPort)?.getMode() === 'suggesting',
      onReplaceNode,
      projectForRead: txProjector
        ? (doc) =>
            viewToDocumentValue(
              txProjector.projectView(doc, beforeSel, targetSession.storedMarks)
            )
        : undefined,
      resolvePlugin: (handle) => {
        const inst = txEditor.plugin(handle);
        const { api, commands, do: d, update } = inst;
        const rawHandle = (handle?.handle || handle) as AnyPluginHandle;
        const spec = rawHandle?.spec as unknown as
          | Record<string, unknown>
          | undefined;
        const nodeType = inst.schema?.type ?? rawHandle?.key;
        const updateMethods = isFunction(spec?.update)
          ? ((
              spec.update as (
                ctx: Record<string, unknown>
              ) => Record<string, unknown>
            )({
              editor: txEditor,
              options: inst.options,
              schema: { type: nodeType ?? '' },
              store: inst.store,
              tx: activeUpdateTx ?? runner.txHandle,
            }) ?? {})
          : {};
        for (const [command, fn] of Object.entries(updateMethods)) {
          if (!isFunction(fn)) continue;
          const name = `${rawHandle.key}.${command}`;
          updateMethods[command] = (...args: unknown[]) => {
            const result = pluginRuntime.hasCommandMiddleware(name)
              ? pluginRuntime.runWithCommandMiddleware(
                  name,
                  args[0],
                  (input) =>
                    Reflect.apply(
                      fn,
                      updateMethods,
                      input === args[0] ? args : [input, ...args.slice(1)]
                    ),
                  txEditor
                )
              : Reflect.apply(fn, updateMethods, args);
            if (result && isFunction(result.then)) {
              throw new TypeError('Transaction authors must be synchronous');
            }
            return result;
          };
        }
        const merged: Record<string, unknown> = {
          ...api,
          ...commands,
          ...updateMethods,
          api,
          commands,
          do: d,
          ...(!('update' in updateMethods) ? { update } : {}),
        };
        activeKit.surfaces.editor?.addNodeCommands(
          merged,
          nodeType,
          runner.txHandle,
          activeKit.schema
        );
        return merged;
      },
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
    return { beforeSel, beforeValue, runner, userTx };
  };

  const buildEffectiveMeta = (
    runner: TxDraft,
    targetSession: InternalSession,
    baseMeta: CommitMeta
  ): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...baseMeta };
    const runnerEffects = runner.emittedEffects;
    if (runnerEffects?.length) {
      out.effects = [
        ...(Array.isArray(baseMeta.effects) ? baseMeta.effects : []),
        ...runnerEffects,
      ];
    }
    if (runner.stagedFields?.size) out.__hasFieldChanges = true;
    if (runner.curStoredMarks !== targetSession.storedMarks) {
      out.__hasStoredMarksChange = true;
    }
    return out;
  };

  const runTransactionBody = (
    targetSession: InternalSession,
    runner: TxDraft,
    userTx: Transaction,
    fn: (tx: Transaction) => void,
    bypassInterceptOrigins: boolean,
    dryRun = false
  ) =>
    withActiveUpdateTx(userTx, () => {
      const interceptors: Array<(t: Transaction, next: () => void) => void> =
        [];
      if (!bypassInterceptOrigins) {
        forEachCapHook(targetSession, activeKit.interceptors, (inst) => {
          if (inst.interceptTx) interceptors.push(inst.interceptTx);
        });
      }
      let idx = 0;
      const dispatch = (): void => {
        if (idx < interceptors.length) {
          const cur = interceptors[idx];
          idx += 1;
          cur(runner.txHandle, dispatch);
        } else fn(userTx);
      };
      dispatch();
      const pureReplacement =
        !dryRun && runner.recordedSteps.length === runner.replacementEnd;
      activeKit.stages.correct(
        runner,
        editor,
        pluginRuntime.getCorrections(),
        !dryRun && runner.repairRequested
      );
      if (!bypassInterceptOrigins) {
        repairEmptyElements(runner);
        repairInlineBoundaries(runner);
        repairRootPrefix(runner);
      }
      gcOrphanedChildRoots(runner);
      return pureReplacement;
    });

  const invokeTx = (target: Transaction, fn: (tx: Transaction) => void) =>
    withActiveUpdateTx(target, () => fn(target));

  function runTxNow(
    fn: (t: Transaction) => void,
    meta: CommitMeta
  ): Commit | null {
    if (readOnlyGuardDepth > 0) return null;
    if (inCommitLock && activeTxRunner !== null) {
      invokeTx(activeUpdateTx ?? activeTxRunner.txHandle, fn);
      return null;
    }
    lastAdmissionRefusal = undefined;
    let runnerRef: TxDraft | undefined;
    return runLockedCommit(
      'Nested editor.tx()',
      (targetSession, stagedTracker, markCommitted) => {
        const ids = beginIds(targetSession, meta.origin);
        const { beforeSel, beforeValue, runner, userTx } = createPreparedTx(
          targetSession,
          stagedTracker,
          targetSession.stateFields,
          ids
        );
        runnerRef = runner;
        activeTxRunner = runner;
        if (activeKit.inputRules.length) {
          inputSteps.set(targetSession, () => runner.recordedSteps);
        }
        const bypassInterceptOrigins =
          meta.origin !== undefined &&
          BYPASS_INTERCEPT_ORIGINS.has(meta.origin);
        const pureReplacement = runTransactionBody(
          targetSession,
          runner,
          userTx,
          fn,
          bypassInterceptOrigins
        );
        activeTxRunner = null;

        const change = runner.reconfiguration;
        if (change) {
          if (
            runner.recordedSteps.length ||
            runner.stagedFields?.size ||
            runner.emittedEffects?.length
          ) {
            throw new Error(
              'A plugin configuration change requires its own transaction.'
            );
          }
          runner.sealed = true;
          return reconfigurePlugins(...change, markCommitted) ?? null;
        }

        const rawHistoryPolicy = (meta as { readonly history?: unknown })
          .history;
        const runnerTags = runner.txTags;
        const beforePublishHandlers = pluginRuntime.getBeforePublishHandlers();
        const extraTags =
          runnerTags?.size || beforePublishHandlers.length > 0
            ? new Set(runnerTags)
            : undefined;
        let mergedSave =
          runner.saveFlag ??
          (rawHistoryPolicy === 'skip' || extraTags?.has('history-skip')
            ? false
            : meta.save);
        let mergedMerge =
          runner.mergeFlag ??
          (rawHistoryPolicy === 'new-batch' || rawHistoryPolicy === 'isolate'
            ? false
            : rawHistoryPolicy === 'merge' || extraTags?.has('history-merge')
              ? true
              : meta.merge);
        for (const scope of historyMetaStack) {
          if (scope.save === false) mergedSave = false;
          if (scope.merge === false) mergedMerge = false;
        }
        const { curValue } = runner;
        const { curSel } = runner;
        const { curStoredMarks } = runner;
        const { recordedSteps } = runner;
        const needsMetaCopy =
          (mergedSave !== undefined && mergedSave !== meta.save) ||
          (mergedMerge !== undefined &&
            mergedMerge !== (meta as Record<string, unknown>).merge) ||
          runner.emittedEffects?.length ||
          runner.stagedFields?.size ||
          curStoredMarks !== targetSession.storedMarks;
        const effectiveMeta = needsMetaCopy
          ? buildEffectiveMeta(runner, targetSession, meta)
          : (meta as Record<string, unknown>);
        if (needsMetaCopy) {
          if (mergedSave !== undefined) effectiveMeta.save = mergedSave;
          if (mergedMerge !== undefined) effectiveMeta.merge = mergedMerge;
        }
        runner.sealed = true;
        let beforePublishTx: Transaction | undefined;
        if (beforePublishHandlers.length > 0 && extraTags) {
          const bpTags = {
            add: (tag: string) => {
              extraTags.add(tag);
            },
            has: (tag: string) => extraTags.has(tag),
          };
          beforePublishTx = Object.create(userTx, { tags: { value: bpTags } });
        }
        return commitSteps(
          targetSession,
          beforeValue,
          curValue,
          beforeSel,
          curSel,
          curStoredMarks,
          recordedSteps,
          effectiveMeta,
          () => {
            if (runner.stagedFields) {
              for (const [field, value] of runner.stagedFields) {
                targetSession.stateFields.set(field, value);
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

  function tx(
    fn: (t: Transaction) => void,
    meta: CommitMeta = {}
  ): Commit | null {
    if (!isSessionOwned(session)) return null;
    if (dryRunDepth > 0) {
      if (activeDryRunner === null) fail('editor.tx() in editor.can()');
      invokeTx(activeDryUserTx ?? activeDryRunner.txHandle, fn);
      return null;
    }
    return runTxNow(fn, meta);
  }

  const pluginRuntime = createPluginRuntime({
    lifecycleErrorSink: options?.lifecycleErrorSink,
    clonePluginOptions: options?.clonePluginOptions,
    getActiveKit: () => activeKit,
    getActiveUpdateTx: () => activeUpdateTx ?? activeTxRunner?.txHandle ?? null,
    getEditor,
    getSession,
    optionOverrides,
    setActiveUpdateTx: (nextTx) => {
      activeUpdateTx = nextTx;
    },
    skipPluginActivation: options?.skipPluginActivation,
    tx,
  });

  const getHistoryPort = ():
    | (HistoryReplayPortApi & HistoryReplayExtensions)
    | undefined => getPort(HistoryReplayPort);
  const getLastCommit = () => lastCommitRef;

  const surface: EditorSurfaceRuntime = {
    canAnnotate,
    getDocValue: () => {
      getProjectedRead();
      return readCache?.doc ?? session.valueRef;
    },
    getEditor,
    getHistoryPort,
    getLastCommit,
    getLastRefusal: () => lastAdmissionRefusal,
    getProjectedRead,
    getSession,
    hasReadMiddleware: pluginRuntime.hasReadMiddleware,
    historyMetaStack,
    isDestroyed,
    isFocused: () => getPort(DOMHostPort)?.isFocused() ?? viewFlags.focused,
    isProjected: () =>
      (activeKit.hookMask & HOOK_PROJECT_READ) !== 0 &&
      activeKit.stages.project.some(
        (cap) =>
          (cap.hookMask & HOOK_PROJECT_READ) !== 0 &&
          (cap.id !== AUTHORED_CAPABILITY_ID ||
            (
              getPort(AuthoredPolicyPort) as
                | { readonly getViewMode?: () => string }
                | undefined
            )?.getViewMode?.() !== 'raw')
      ),
    isReadOnly: isEditorReadOnlyNow,
    isViewing: () => Boolean(viewFlags.viewing),
    isWriteBlocked,
    resolveInstalledPluginApi: pluginRuntime.resolveInstalledPluginApi,
    rootName: () => viewFlags.root,
    runWithCommandMiddleware: pluginRuntime.runWithCommandMiddleware,
    runWithReadMiddleware: pluginRuntime.runWithReadMiddleware,
    setFocused: (focused: boolean) => {
      setEditorViewState(editor, { focused });
    },
    tx,
  };

  let read = (activeKit.surfaces.editor?.createEditorRead ?? createKernelRead)(
    surface
  );
  let cachedUpdate: EditorUpdateHelper | null = null;
  let cachedApi: EditorApi | null = null;
  const requireSurfaces = () => {
    const surfaces = activeKit.surfaces.editor;
    if (!surfaces) {
      throw new Error(
        'Install StandardSurfacesPlugin to use this editor surface.'
      );
    }
    return surfaces;
  };
  const getEditorUpdate = (): EditorUpdateHelper =>
    (cachedUpdate ??= refreshPluginProperties(
      requireSurfaces().createEditorUpdate(surface, read),
      activeKit
    ));
  const getEditorApi = (): EditorApi =>
    (cachedApi ??= refreshPluginProperties(
      activeKit.surfaces.editor?.createEditorApi(surface, read) ??
        withPluginProperties({} as EditorApi, (key) =>
          surface.resolveInstalledPluginApi([key])
        ),
      activeKit
    ));
  const refreshSurfaces = (previous?: CompiledKit) => {
    if (previous && previous.surfaces.editor !== activeKit.surfaces.editor) {
      read = (activeKit.surfaces.editor?.createEditorRead ?? createKernelRead)(
        surface
      );
      cachedUpdate = null;
      cachedApi = null;
    }
    refreshPluginProperties(read, activeKit);
    refreshPluginProperties(cachedUpdate, activeKit);
    refreshPluginProperties(cachedApi, activeKit);
  };
  let cachedCan: Editor['can'] | null = null;
  const getEditorCan = (): Editor['can'] =>
    (cachedCan ??= Object.assign(
      (fn: (tx: Transaction) => unknown) => {
        if (!isSessionOwned(session)) return false;
        dryRunDepth += 1;
        let result: unknown;
        const prevDryRunner = activeDryRunner;
        const prevDryUserTx = activeDryUserTx;
        try {
          const { runner: dryRunner, userTx: dryUserTx } = createPreparedTx(
            session,
            noop,
            new Map(session.stateFields)
          );
          activeDryRunner = dryRunner;
          activeDryUserTx = dryUserTx;
          try {
            runTransactionBody(
              session,
              dryRunner,
              dryUserTx,
              (draftTx) => {
                result = fn(draftTx);
              },
              false,
              true
            );
          } finally {
            activeDryRunner = null;
            activeDryUserTx = null;
            dryRunner.sealed = true;
          }
          const steps = Object.freeze(dryRunner.recordedSteps.slice());
          const dryMeta = buildEffectiveMeta(dryRunner, session, {
            origin: 'dry-run',
            save: false,
          });
          const hasFieldOrMarks = Boolean(
            dryMeta.__hasFieldChanges || dryMeta.__hasStoredMarksChange
          );
          if (steps.length === 0 && !hasFieldOrMarks) return result === true;
          const afterValue = dryRunner.curValue;
          const docChanged =
            steps.some(isMeaningfulDocStep) && afterValue !== session.valueRef;
          return admitDraft(
            session,
            {
              after: afterValue,
              before: session.valueRef,
              meta: dryMeta,
              selectionAfter: dryRunner.curSel,
              selectionBefore: session.selection,
              steps,
            },
            docChanged,
            docChanged || hasFieldOrMarks,
            true
          );
        } catch (error) {
          if (
            error instanceof Error &&
            error.name === 'EditorRefusalError' &&
            'refusal' in error
          ) {
            lastAdmissionRefusal = error.refusal;
          }
          return false;
        } finally {
          if (!inCommitLock && dryRunDepth === 1) {
            abortCapabilities(session);
          }
          activeDryRunner = prevDryRunner;
          activeDryUserTx = prevDryUserTx;
          dryRunDepth -= 1;
        }
      },
      {
        command: (name: unknown, input?: unknown) => {
          const build = asObject(asObject(name)?.spec)?.build;
          if (typeof build === 'function') {
            if (isWriteBlocked()) return false;
            let cancelled = false;
            const admitted = editor.can((dryTx) => {
              const txState = Object.defineProperties(
                Object.setPrototypeOf(
                  <T>(fn: (state: EditorRead) => T) => read(fn),
                  read
                ),
                {
                  transaction: {
                    value: (fn: (tx: Transaction) => void) => {
                      fn(dryTx);
                      return { __txSpec: true };
                    },
                  },
                }
              );
              const built = build({ editor, input, state: txState });
              if (built === false || built == null) {
                cancelled = true;
                throw new Error('command-cancelled');
              }
            });
            return !cancelled && admitted;
          }
          const cmdName = resolveCommandName(name);
          if (
            !cmdName ||
            (cmdName === 'select' ? isDestroyed() : isWriteBlocked())
          ) {
            return false;
          }
          if (
            cmdName === 'insertBreak' &&
            pluginRuntime.hasCommandMiddleware(cmdName)
          ) {
            return editor.can((dryTx) =>
              pluginRuntime.runWithCommandMiddleware(
                cmdName,
                input,
                () => dryTx.break.insert(),
                editor
              )
            );
          }
          if (cmdName === 'undo' || cmdName === 'redo') {
            const history = coordinator.binding ?? getHistoryPort();
            return (
              history?.[cmdName === 'undo' ? 'canUndo' : 'canRedo']() ?? false
            );
          }
          if (
            BUILTIN_EDITOR_COMMANDS.has(cmdName) ||
            pluginRuntime.hasCommandMiddleware(cmdName)
          ) {
            return true;
          }
          for (const entry of activeKit.pluginsOrdered) {
            const { spec } = entry.handle;
            if (
              !isFunction(spec.commands) &&
              !isFunction(spec.update) &&
              getPluginExtendFns(entry.handle).length === 0
            ) {
              continue;
            }
            const inst = pluginRuntime.getPluginInstance(entry.handle);
            const sub = cmdName.startsWith(`${entry.key}.`)
              ? cmdName.slice(entry.key.length + 1)
              : cmdName;
            for (const bag of [
              inst.do as Record<string, unknown>,
              inst.update as Record<string, unknown>,
            ]) {
              if (isFunction(bag[cmdName]) || isFunction(bag[sub])) {
                return true;
              }
            }
          }
          return false;
        },
      }
    ));
  const editorKeyId = options?.id ?? `ed_${session.id}`;
  const editorKey: EditorKeyHelper = Object.assign(
    (node?: Descendant | Path) => {
      if (!node) return editorKeyId;
      const target = Array.isArray(node) ? read.node(node) : node;
      return target
        ? String(session.getNodeKey(target))
        : (null as unknown as string);
    },
    { id: editorKeyId }
  );

  const subscribe = makeSub(listeners);

  const editor: Editor = {
    _resolvePlugin: pluginRuntime.resolvePlugin,
    _runtimeContentAttributes: pluginRuntime.runtimeContentAttributes,
    _runtimeDecorators: pluginRuntime.runtimeDecorators,
    _runtimeShortcuts: pluginRuntime.runtimeShortcuts,
    anchor: <T = any>(target: any) => {
      let released = false;
      const isObject = Boolean(target && typeof target === 'object');
      const anchorVal =
        isObject && 'anchor' in target && 'focus' in target
          ? session.anchors.createRange(
              target.anchor,
              target.focus,
              target.root
            )
          : isObject && 'path' in target
            ? session.anchors.createPoint(target, target.root)
            : null;
      return {
        release: () => {
          released = true;
          anchorVal?.destroy();
        },
        resolve: () =>
          released
            ? null
            : (((anchorVal ? anchorVal.read() : target) ?? null) as T | null),
      };
    },
    get api() {
      return getEditorApi();
    },
    applySteps,
    attach: (lazyPlugins) => {
      if (!isSessionOwned(session) || lazyPlugins.length === 0) return;
      if (inCommitLock) fail('editor.attach() in tx');
      const applyKit = prepareKitChange();
      const nextKit = createKit(
        [...activeKit.pluginsOrdered.map(pluginInput), ...lazyPlugins],
        {
          schema: activeKit.schemaConfig,
          surfaces: activeKit.surfaces.defaults,
        }
      );
      applyKit(nextKit, lazyPlugins);
    },
    get can() {
      return getEditorCan();
    },
    createAnchor: (point, root) => session.anchors.createPoint(point, root),
    createRangeAnchor: (anchor, focus, root) =>
      session.anchors.createRange(anchor, focus, root),
    destroy: () => {
      if (destroyed || destroying) return;
      destroying = true;
      coordinator.detach?.();
      coordinator.detach = undefined;
      coordinator.binding = null;
      pluginRuntime.cleanupAll();
      destroyed = true;
      clearReadCache();
      lastCommitRef = null;
      listeners.clear();
      changeListeners.nodeChange.clear();
      changeListeners.textChange.clear();
      viewStateListeners.clear();
      pendingDeliveries.length = 0;
      if (!session.detached && session.getActiveHost() === sessionHost) {
        session.destroy();
      }
    },
    getPort,
    getSession,
    id: editorKeyId,
    install: (...plugins: any[]) => {
      const flat = flattenPlugins(plugins, 3);
      if (flat.length > 0) editor.attach(flat);
      const installed = flat.map((plugin) => {
        const key = isConfiguredPlugin(plugin) ? plugin.handle.key : plugin.key;
        return [key, activeKit.pluginsByKey.get(key)] as const;
      });
      return () => {
        const current = installed.filter(
          ([key, entry]) => entry && activeKit.pluginsByKey.get(key) === entry
        );
        for (const [key] of current) reconfigurePlugins(key, []);
      };
    },
    key: editorKey,
    get kit() {
      return activeKit;
    },
    lastCommit: getLastCommit,
    plugin: pluginRuntime.getPluginInstance,
    get read() {
      return read;
    },
    root: (name = 'main') =>
      requireSurfaces().createRootScope(
        { api: getEditorApi(), read, tx },
        name
      ),
    subscribe,
    subscribeCommit: (listener, opts) => {
      const unsubscribe = subscribe((commit) => listener(commit));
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
    swapSession: (next) => {
      if (destroyed) return session;
      if (inCommitLock) fail('editor.swapSession() in tx');
      if (!isDocumentSession(next)) fail('Invalid DocumentSession');
      if (next.destroyed) fail(`Destroyed session "${next.id}"`);
      if (next === session) return session;
      const nextHost = next.getActiveHost();
      if (nextHost !== null && nextHost !== sessionHost && !next.detached) {
        fail(`Session "${next.id}" already attached`);
      }
      const prev = session;
      const prevDomHost = prev.getPort(DOMHostPort);
      const moveDomHost = (from: InternalSession, to: InternalSession) => {
        if (prevDomHost) {
          from.unregisterPort(DOMHostPort, prevDomHost);
          to.replacePort(DOMHostPort, prevDomHost);
        }
      };
      const beforeValue = prev.valueRef;
      const beforeSel = prev.selection;
      next.resume(activeKit.capabilities, sessionHost);
      pluginRuntime.onSessionSwapped(
        () => {
          moveDomHost(prev, next);
          session = next;
          clearReadCache();
        },
        () => {
          moveDomHost(next, prev);
          session = prev;
          clearReadCache();
          try {
            if (!next.detached && !next.destroyed) next.detach();
          } catch {
            // isolate rollback detach error
          }
        }
      );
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
    get update() {
      return getEditorUpdate();
    },
    use: <THandle extends PluginHandle<any, any, any, any, any, any>>(
      handle: THandle
    ) => handle.of(editor) as ReturnType<THandle['of']>,
    userId: resolvedUserId,
  };

  Object.defineProperty(editor, 'userId', {
    configurable: false,
    writable: false,
  });

  const coordinator: CoordinatorState = {
    invalidate: () => {
      if (!isDestroyed() && !inCommitLock) sessionHost.invalidateRead?.();
    },
  };
  HISTORY_COORDINATORS.set(editor, coordinator);

  EDITOR_PLUGIN_RUNTIMES.set(editor, pluginRuntime);
  EDITOR_INTERNALS.set(editor, {
    admitStandaloneChange,
    admissionChecks,
    getLastRefusal: () => lastAdmissionRefusal,
    getRawSession: getSession,
    activeEffectCount: () =>
      activeTxRunner ? (activeTxRunner.emittedEffects?.length ?? 0) : undefined,
    getActiveTransaction: () =>
      activeUpdateTx ?? activeTxRunner?.txHandle ?? null,
    queuedCommits: () => pendingDeliveries.map((d) => d.commit),
    getStoredMarks: () =>
      activeTxRunner !== null
        ? activeTxRunner.curStoredMarks
        : session.storedMarks,
    getViewFlags: () => ({ ...viewFlags }),
    isDestroyed: () => destroying || isDestroyed(),
    isDryRun,
    isReadOnly: isEditorReadOnlyNow,
    isReadOnlyGuarded: () => readOnlyGuardDepth > 0,
    notifyViewState,
    projectRawReadView: (skipCapIds) =>
      isDestroyed()
        ? DESTROYED_READ_VIEW
        : projectReadView(session.valueRef, skipCapIds),
    runReadTransaction: <T>(source: Editor, fn: (tx: Transaction) => T): T => {
      const { runner, userTx } = createPreparedTx(
        session,
        session.createStagedTracker(),
        new Map(session.stateFields),
        undefined,
        source
      );
      const previousRunner = activeDryRunner;
      const previousTx = activeDryUserTx;
      dryRunDepth += 1;
      activeDryRunner = runner;
      activeDryUserTx = userTx;
      try {
        return withActiveUpdateTx(userTx, () => {
          const value = fn(userTx);
          if (
            value &&
            typeof (value as { then?: unknown }).then === 'function'
          ) {
            throw new TypeError('Transaction authors must be synchronous');
          }
          return value;
        });
      } finally {
        runner.sealed = true;
        activeDryRunner = previousRunner;
        activeDryUserTx = previousTx;
        dryRunDepth -= 1;
      }
    },
    runReadOnlyGuarded: <T>(fn: () => T): T => {
      readOnlyGuardDepth += 1;
      try {
        return fn();
      } finally {
        readOnlyGuardDepth -= 1;
      }
    },
    runWithAdmissionCheck: withScope(scopedAdmissionChecks),
    runWithTxProjector: withScope(txProjectorStack),
    setViewFlags: (patch) => {
      let changed = false;
      if (patch.focused !== undefined && viewFlags.focused !== patch.focused) {
        viewFlags.focused = patch.focused;
        changed = true;
      }
      for (const key of ['readOnly', 'viewing'] as const) {
        if (key in patch) {
          if (Boolean(viewFlags[key]) !== Boolean(patch[key])) changed = true;
          viewFlags[key] = patch[key];
        }
      }
      if ('root' in patch) {
        const nextRoot = normalizeMappedRoot(patch.root);
        if (viewFlags.root !== nextRoot) {
          viewFlags.root = nextRoot;
          changed = true;
        }
      }
      if (changed) {
        if (!isDestroyed() && !session.detached && !inCommitLock) {
          sessionHost.invalidateRead?.();
        } else {
          notifyViewState();
        }
      }
    },
    subscribeChange: (event, listener) =>
      makeSub(changeListeners[event])(listener),
    subscribeViewState: makeSub(viewStateListeners),
  });

  const prepareKitChange = () => {
    const prevKit = activeKit;
    const prevOverrides = new Map(optionOverrides);
    const prevCapIds = new Set(session.capabilityInstances.keys());

    return (
      nextKit: CompiledKit,
      plugins: readonly AnyPlugin[],
      removedKeys?: ReadonlySet<string>
    ) => {
      const removedEntries = removedKeys
        ? prevKit.pluginsOrdered.filter((entry) => {
            const nextEntry = nextKit.pluginsByKey.get(entry.key);
            return (
              !nextEntry ||
              getPluginLineage(nextEntry.handle) !==
                getPluginLineage(entry.handle)
            );
          })
        : [];
      const nextCapIds =
        removedKeys && new Set(nextKit.capabilities.map((c) => c.id));
      const removedCapIds = nextCapIds
        ? [...prevCapIds].filter((id) => !nextCapIds.has(id))
        : [];
      const reconfiguredCapIds = new Set<symbol>();
      const replacedReconfiguredIds = new Set<symbol>();

      try {
        if (removedKeys) for (const k of removedKeys) optionOverrides.delete(k);
        for (const lp of plugins) {
          if (!isConfiguredPlugin(lp)) continue;
          const { handle } = lp;
          mergeOptionOverride(handle.key, lp.options);
          const { capabilities: caps } = handle.spec;
          if (!caps) continue;
          const list =
            typeof caps === 'function'
              ? caps({
                  ...(handle.defaultOptions as Record<string, unknown>),
                  ...optionOverrides.get(handle.key),
                })
              : caps;
          for (const c of list) reconfiguredCapIds.add(c.id);
        }

        for (const oldEntry of removedEntries) {
          pluginRuntime.deactivate(oldEntry.handle);
        }
        for (const capId of removedCapIds) {
          session.removeCapability(capId);
        }

        activeKit = nextKit;
        refreshSurfaces(prevKit);
        clearReadCache();
        session.mountCapabilities(
          activeKit.capabilities.filter((c) => !prevCapIds.has(c.id)),
          sessionHost,
          false
        );
        pluginRuntime.activateKitLifecyclePlugins(activeKit);
        for (const cap of activeKit.capabilities) {
          if (reconfiguredCapIds.has(cap.id) && prevCapIds.has(cap.id)) {
            session.mountCapabilities([cap], sessionHost, true);
            replacedReconfiguredIds.add(cap.id);
          }
        }
      } catch (error) {
        activeKit = prevKit;
        refreshSurfaces(nextKit);
        optionOverrides.clear();
        for (const [k, v] of prevOverrides) optionOverrides.set(k, v);
        clearReadCache();
        for (const capId of [...session.capabilityInstances.keys()]) {
          if (!prevCapIds.has(capId)) session.removeCapability(capId);
        }
        const restoreCaps = prevKit.capabilities.filter(
          (c) =>
            removedCapIds.includes(c.id) || replacedReconfiguredIds.has(c.id)
        );
        if (restoreCaps.length > 0) {
          try {
            session.mountCapabilities(restoreCaps, sessionHost, true);
          } catch {
            // best-effort restore of previous capabilities
          }
        }
        if (removedKeys) {
          try {
            pluginRuntime.activateKitLifecyclePlugins(prevKit);
          } catch {
            // best-effort restore of previous plugin lifecycles
          }
        }
        throw error;
      }

      const affectedSet = new Set<string>();
      for (const [type, fn] of activeKit.domElementSpecs) {
        if (prevKit.domElementSpecs.get(type) !== fn) affectedSet.add(type);
      }
      if (removedKeys) {
        for (const [type] of prevKit.domElementSpecs) {
          if (!activeKit.domElementSpecs.has(type)) affectedSet.add(type);
        }
      }
      for (const [type, entry] of activeKit.renderStaticByType) {
        if (prevKit.renderStaticByType.get(type)?.render !== entry.render) {
          affectedSet.add(type);
        }
      }
      for (const entry of activeKit.pluginsOrdered) {
        if (prevKit.pluginsByKey.get(entry.key)?.handle !== entry.handle) {
          affectedSet.add(entry.handle.spec.node?.type ?? entry.key);
        }
      }
      for (const entry of removedEntries) {
        affectedSet.add(entry.handle.spec.node?.type ?? entry.key);
      }
      if (removedKeys) {
        const schemaNodeChanged = (
          prevNode: NodeSchema | undefined,
          nextNode: NodeSchema | undefined
        ): boolean => {
          if (!prevNode || !nextNode) return prevNode !== nextNode;
          return (
            (['void', 'inline', 'readOnly'] as const).some(
              (key) => Boolean(prevNode[key]) !== Boolean(nextNode[key])
            ) ||
            (prevNode.selectable !== false) !==
              (nextNode.selectable !== false) ||
            !sameValue(prevNode.content, nextNode.content) ||
            !sameValue(prevNode.contentRoots, nextNode.contentRoots)
          );
        };
        for (const [type, nextNode] of activeKit.schema.nodes) {
          if (schemaNodeChanged(prevKit.schema.nodes.get(type), nextNode)) {
            affectedSet.add(type);
          }
        }
        for (const [type] of prevKit.schema.nodes) {
          if (!activeKit.schema.nodes.has(type)) {
            affectedSet.add(type);
          }
        }
      }
      const hasGlobalSpecRefresh =
        arrChanged(activeKit.domLeafSpecs, prevKit.domLeafSpecs) ||
        arrChanged(activeKit.injects, prevKit.injects);

      const commit = makeCommit(
        removedKeys ? 'kit:reconfigure' : 'kit:attach',
        {
          kitChanged: {
            affectedNodeTypes: [...affectedSet],
            ...(hasGlobalSpecRefresh ? { hasNewLeafSpecs: true } : {}),
          },
        }
      );
      if (removedKeys) lastCommitRef = commit;
      deliverCommit(session, commit, true);
      return commit;
    };
  };

  const reconfigurePlugins = (
    slotOrPlugin: unknown,
    next?: unknown,
    admit?: () => void
  ): Commit | undefined => {
    if (!isSessionOwned(session) || next === undefined) return undefined;
    if (inCommitLock && !admit) fail('editor.reconfigure() in tx');
    if (!admitStandaloneChange({ origin: 'kit:reconfigure', save: false })) {
      abortCapabilities(session);
      return undefined;
    }
    admit?.();

    const validNext = flattenPlugins(next);
    const slot = asObject(slotOrPlugin);
    const key = asString(slotOrPlugin) ?? asString(slot?.key);
    if (!key) {
      if (validNext.length > 0) editor.attach(validNext);
      return undefined;
    }
    const named = `compartment:${key}`;
    const prefixed = key.startsWith('compartment:');
    const compartment =
      prefixed ||
      (slot
        ? isFunction(slot.of) && !('spec' in slot)
        : activeKit.pluginsByKey.has(named) ||
          !activeKit.pluginsByKey.has(key));
    const anchorKey = compartment && !prefixed ? named : key;

    const applyKit = prepareKitChange();
    const prevKit = activeKit;
    const removedKeys = new Set([anchorKey]);
    if (compartment) {
      for (const ownedKey of prevKit.compartmentPlugins?.get(anchorKey) ?? []) {
        removedKeys.add(ownedKey);
      }
    }

    const replacementInputs: AnyPlugin[] = compartment
      ? [requireSurfaces().createCompartment(anchorKey, validNext)]
      : validNext;

    const nextInputs = prevKit.pluginsOrdered.flatMap((entry) =>
      entry.key === anchorKey
        ? replacementInputs
        : removedKeys.has(entry.key)
          ? []
          : [pluginInput(entry)]
    );
    if (!prevKit.pluginsByKey.has(anchorKey)) {
      nextInputs.push(...replacementInputs);
    }

    const nextKit = createKit(nextInputs, {
      schema: explicitSchemaConfig,
      surfaces: activeKit.surfaces.defaults,
    });

    if (session.getPort(SyncPolicyPort)) {
      const prevId = prevKit.schema.identity();
      const nextId = nextKit.schema.identity();
      if (
        prevId.kind === 'named' &&
        (nextId.kind !== 'named' ||
          prevId.id !== nextId.id ||
          prevId.version !== nextId.version ||
          prevId.fingerprint !== nextId.fingerprint)
      ) {
        throw new Error(
          `Cannot reconfigure synced schema "${prevId.id}@${prevId.version}" while sync is active.`
        );
      }
    }

    return applyKit(nextKit, validNext, removedKeys);
  };

  liveEditorRef = editor;
  refreshSurfaces();
  RECONFIGURE_PLUGINS.set(editor, reconfigurePlugins);

  pluginRuntime.activateKitLifecyclePlugins(activeKit);
  return editor;
}

const getInternals = (editor: Editor) => EDITOR_INTERNALS.get(editor);

/** Executes `fn` while refusing any `tx` or `applySteps` mutations on `editor`. */
export function withEditorReadOnlyGuard<T>(editor: Editor, fn: () => T): T {
  const controls = getInternals(editor);
  return controls ? controls.runReadOnlyGuarded(fn) : fn();
}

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
export function setEditorReadOnly(editor: Editor, readOnly: boolean): void {
  setEditorViewState(editor, { readOnly });
}

/** Sets an editor or editor view's viewing flag and notifies view-state subscribers. */
export function setEditorViewing(editor: Editor, viewing: boolean): void {
  setEditorViewState(editor, { viewing });
}

/** Reads an editor or editor view's explicit read-only state if set. */
export function getEditorReadOnlyState(editor: Editor): boolean | undefined {
  return getInternals(editor)?.getViewFlags().readOnly;
}

/** Reads an editor or editor view's explicit viewing state if set. */
export function getEditorViewingState(editor: Editor): boolean | undefined {
  return getInternals(editor)?.getViewFlags().viewing;
}

/** Subscribes to reactive view state changes (readOnly, viewing, focused, root). */
export function subscribeEditorViewState(
  editor: Editor,
  listener: () => void
): () => void {
  return getInternals(editor)?.subscribeViewState(listener) ?? noop;
}

/** Subscribes to core reactive view flag changes (`focused`, `readOnly`, `viewing`, `root`). */
export function subscribeEditorViewFlags(
  editor: Editor,
  listener: () => void
): () => void {
  return subscribeEditorViewState(editor, listener);
}

/** Returns the compiled schema for an editor's active kit. */
export function getCompiledEditorSchema(
  editor: Editor
): CompiledSchema & { readonly recordSets: ReadonlyMap<string, unknown> } {
  const base = editor.kit.schema;
  return 'recordSets' in base && base.recordSets instanceof Map
    ? (base as CompiledSchema & {
        readonly recordSets: ReadonlyMap<string, unknown>;
      })
    : { ...base, recordSets: new Map<string, unknown>() };
}

/** Returns true while the editor is executing inside an `editor.can(...)` dry-run probe. */
export function isEditorDryRun(editor: Editor): boolean {
  return getInternals(editor)?.isDryRun() ?? false;
}

/** Binds a `HistoryCoordinator` to `editor` so `editor.api.history` and `useEditorHistory()` mirror coordinator state. */
export function bindHistoryCoordinator(
  editor: Editor,
  binding: HistoryCoordinatorBinding | null
): () => void {
  const state = HISTORY_COORDINATORS.get(editor);
  if (!state) return noop;
  state.detach?.();
  state.binding = binding;
  state.detach = binding?.subscribe(state.invalidate);
  state.invalidate();
  return () => {
    if (state.binding !== binding) return;
    state.detach?.();
    state.detach = undefined;
    state.binding = null;
    state.invalidate();
  };
}

/** Unified headless editor instance managing transactions, sessions, plugins, and reads. */
export interface Editor<_T = any, _U = any, _V = any> {
  readonly _resolvePlugin: (
    key: string,
    handle: AnyPluginHandle
  ) => PluginHandleAccess<any, any, any, any>;
  readonly _runtimeContentAttributes?: ReadonlyArray<{
    readonly attributes: Readonly<Record<string, unknown>>;
    readonly pluginKey: string;
  }>;
  readonly _runtimeDecorators?: ReadonlyArray<{
    readonly decorate: unknown;
    readonly pluginKey: string;
  }>;
  readonly _runtimeShortcuts?: CompiledKit['shortcuts'];
  readonly anchor: <T = any>(
    target: any,
    options?: Record<string, unknown>
  ) => {
    readonly release: () => void;
    readonly resolve: (ed?: any) => T | null;
    readonly [key: string]: unknown;
  };
  readonly api: EditorApi;
  readonly applySteps: (
    steps: readonly Step[],
    meta: ReplayMeta
  ) => Commit | null;
  readonly attach: (lazyPlugins: readonly AnyPlugin[]) => void;
  readonly can: ((fn: (tx: Transaction) => void) => boolean) & {
    readonly command: (...args: any[]) => boolean;
  };
  readonly createAnchor: (point: Point, root?: string) => AnchorHandle;
  readonly createRangeAnchor: (
    anchor: Point,
    focus: Point,
    root?: string
  ) => RangeAnchorHandle;
  readonly destroy: () => void;
  readonly getPort: <T>(token: PortToken<T>) => T | undefined;
  readonly getSession: () => DocumentSession;
  readonly id: string;
  readonly install: (...plugins: any[]) => any;
  readonly key: EditorKeyHelper;
  readonly kit: CompiledKit;
  readonly lastCommit: () => Commit | null;
  readonly plugin: <
    THandle extends {
      readonly handle?: { readonly key: string };
      readonly key?: string;
    },
  >(
    handle: THandle
  ) => PluginInstanceAccess<THandle>;
  readonly read: EditorRead;
  readonly root: (name?: string) => RootScope;
  readonly subscribe: (listener: (commit: Commit) => void) => () => void;
  readonly subscribeCommit: (
    listener: (commit: Commit) => void,
    options?: { readonly catchUpFromVersion: number }
  ) => () => void;
  readonly swapSession: (next: DocumentSession) => DocumentSession;
  readonly tx: (
    fn: (tx: Transaction) => void,
    meta?: CommitMeta
  ) => Commit | null;
  readonly update: EditorUpdateHelper;
  readonly use: <THandle extends PluginHandle<any, any, any, any, any, any>>(
    handle: THandle
  ) => ReturnType<THandle['of']>;
  readonly userId?: string;
}

/** Registers a commit admission check invoked on both real commits and `editor.can(...)` dry-runs. */
export function registerEditorAdmissionCheck(
  editor: Editor,
  check: EditorAdmissionCheck
): () => void {
  const controls = getInternals(editor);
  if (!controls) return noop;
  if (controls.registerAdmissionCheck) {
    return controls.registerAdmissionCheck(check);
  }
  return makeSub(controls.admissionChecks)(check);
}
