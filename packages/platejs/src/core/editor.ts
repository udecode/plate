import type { AnchorHandle, RangeAnchorHandle } from './anchors';
import {
  hasSameLeafMarks,
  cloneValue,
  isSafeObjectKey,
  pathStartsWith,
  sameValue,
} from './clone';
import {
  applyDocumentPropertyDefaults,
  applyProjectedTxWrapper,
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
  runPluginCorrections,
  runReadProjectionCaps,
  runWithInternalReadOnlyBypass,
  type TxProjectorContext,
  validateStepsSchemaProps,
  viewToDocumentValue,
} from './commit-pipeline';
import {
  createEditorApi,
  createEditorUpdate,
  createRootScope,
  decodePluginTransferFormats,
} from './editor-api';
import {
  BUILTIN_EDITOR_COMMANDS,
  createPluginRuntime,
  EDITOR_PLUGIN_RUNTIMES,
  resolveCommandName,
} from './editor-plugins';
import { createEditorRead } from './editor-read';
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
import {
  assertEnvelopeSchema,
  validateSharedStateRecords,
} from './persistence';
import {
  isString,
  isFunction,
  asObject,
  asString,
  isObj,
} from './plugin-utils';
import {
  type AnyPlugin,
  type AnyPluginHandle,
  type CompiledKit,
  createDeactivationHandle,
  createKit,
  definePlugin,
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
  type CompiledSchema,
  EditorSchemaValidationError,
  type NodeSchema,
  type SchemaIdentity,
} from './schema';
import {
  createDocumentSession,
  type DocumentSession,
  type InternalSession,
  type StagedNodeTracker,
  isDocumentSession,
} from './session';
import { applyStep, getNodeAtDoc, mapPoint, mapSelection } from './steps';
import { createTransactionHandle, type Transaction } from './transaction';
import { isTrustedRemoteActive } from './trusted-remote';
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
const HISTORY_POLICY_TAG_SET = new Set(Object.values(HISTORY_POLICY_TAGS));

/** Normalizes command input shapes before invoking editor command middleware. */
export function runNormalizedCommandMiddleware<T>(
  runner: (
    cmdName: string,
    initialInput: unknown,
    baseFn: (resolvedInput: unknown) => T,
    invokingEditor?: Editor
  ) => T,
  cmdName: string,
  initialInput: unknown,
  baseFn: (resolvedInput: unknown) => T,
  invokingEditor?: Editor
): T {
  if (cmdName === 'insertText' && isString(initialInput)) {
    return runner(
      cmdName,
      { text: initialInput },
      (resolved) =>
        baseFn(
          asString(resolved) ??
            asString(asObject(resolved)?.text) ??
            initialInput
        ),
      invokingEditor
    );
  }
  if (
    cmdName === 'delete' &&
    (initialInput === undefined ||
      (isObj(initialInput) &&
        !Array.isArray(initialInput) &&
        (!('direction' in initialInput) || !('unit' in initialInput))))
  ) {
    const rec = initialInput ?? {};
    const normalized = {
      direction: rec.reverse === false ? 'forward' : 'backward',
      unit: 'character',
      ...rec,
    };
    return runner(
      cmdName,
      normalized,
      (resolved) => baseFn(resolved === normalized ? initialInput : resolved),
      invokingEditor
    );
  }
  return runner(cmdName, initialInput, baseFn, invokingEditor);
}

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

function normalizeInlineBoundariesInList(
  nodes: readonly Descendant[],
  schema: CompiledSchema
): readonly Descendant[] {
  let out: Descendant[] | null = null;
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isElementNode(node)) continue;
    const next = normalizeInlineBoundariesInElement(node, schema);
    if (next !== node) {
      out ??= nodes.slice();
      out[i] = next;
    }
  }
  return out ?? nodes;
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
        (nodes) => normalizeInlineBoundariesInList(nodes, schema),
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
  let hasDeclaredContentRoots = false;
  for (const def of schema.nodes.values()) {
    if (def.contentRoots) {
      hasDeclaredContentRoots = true;
      break;
    }
  }
  if (!hasDeclaredContentRoots) return input;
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
  for (const rKey of Object.keys(existingRoots)) {
    if (Object.hasOwn(existingRoots, rKey)) {
      scanNodes(existingRoots[rKey]);
    }
  }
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
  const isAllowed = (setName: string): boolean =>
    setName === 'shared-state' ||
    setName === 'record-meta' ||
    declared.exact.has(setName) ||
    declared.prefixes.some((prefix) => setName.startsWith(prefix));

  let omittedAny = false;
  const kept: Record<
    string,
    Readonly<Record<string, Readonly<Record<string, unknown>>>>
  > = {};
  for (const setName of keys) {
    if (!Object.hasOwn(records, setName)) continue;
    if (isAllowed(setName)) {
      kept[setName] = records[setName];
    } else if (unknownRecords === 'omit') {
      omittedAny = true;
    } else {
      throw new Error(`Undeclared record set "${setName}" in editor schema.`);
    }
  }
  if (!omittedAny) return input;
  if (Object.keys(kept).length === 0) {
    const { records: _dropped, ...rest } = doc;
    return rest;
  }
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

const HISTORY_COORDINATOR_BINDERS = new WeakMap<
  Editor,
  (binding: HistoryCoordinatorBinding | null) => () => void
>();
const HISTORY_COORDINATORS = new WeakMap<Editor, HistoryCoordinatorBinding>();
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
  const direct = HISTORY_COORDINATORS.get(editor);
  if (direct) return direct;
  const parent = EDITOR_INTERNALS.get(editor)?.parentEditor;
  return parent ? (HISTORY_COORDINATORS.get(parent) ?? null) : null;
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
          resolvedSchemaConfig ? { schema: resolvedSchemaConfig } : undefined
        )
      : kit;

  assertEnvelopeSchema(initial, activeKit.schema.identity());
  const envelope = persistedEnvelope(initial);
  const persistedSelection =
    envelope?.selection && typeof envelope.selection === 'object'
      ? (envelope.selection as Selection)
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
    let index = idIndexes.get(target);
    if (!index) {
      index = idService.createElementIdIndex(target.valueRef);
      idIndexes.set(target, index);
    }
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

  const resolvedUserId =
    options?.userId && options.userId.length > 0 ? options.userId : 'local';
  if (resolvedUserId.includes('\u0000')) {
    throw new Error(
      'createEditor({ userId }) cannot contain a NUL character, because authored changes store it as the author ID.'
    );
  }

  let destroying = false;
  let destroyed = false;
  let lastCommitRef: Commit | null = null;
  let attachedCoordinator: HistoryCoordinatorBinding | null = null;
  let detachCoordinatorSub: (() => void) | null = null;
  let inCommitLock = false;
  let deliveringCommit = false;
  let dryRunDepth = 0;
  let readOnlyGuardDepth = 0;
  let activeDryRunner: ReturnType<typeof createTransactionHandle> | null = null;
  let activeDryUserTx: Transaction | null = null;
  let activeTxRunner: ReturnType<typeof createTransactionHandle> | null = null;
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
    mask: number,
    fn: (inst: any) => boolean | void
  ): boolean => {
    if ((activeKit.hookMask & mask) === 0) return true;
    for (const cap of activeKit.capabilities) {
      if ((cap.hookMask & mask) === 0) continue;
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
      for (const l of [...viewStateListeners]) l();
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
      activeKit.capabilities,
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
      forEachCapHook(targetSession, HOOK_ON_COMMIT, (inst) => {
        if (inst.onCommit) callbacks.push(inst.onCommit);
      });
      callbacks.push(...pluginRuntime.getCommitHandlers());
    }
    const nodeHandlers = pluginRuntime.getChangeHandlers('nodeChange');
    const textHandlers = pluginRuntime.getChangeHandlers('textChange');
    if (
      (nodeHandlers.length || changeListeners.nodeChange.size) &&
      (commit.changed.has('structure') || commit.changed.has('properties'))
    ) {
      countWork('subscriber.visit', changeListeners.nodeChange.size);
      callbacks.push(...nodeHandlers, ...changeListeners.nodeChange);
    }
    if (
      (textHandlers.length || changeListeners.textChange.size) &&
      commit.changed.has('text')
    ) {
      countWork('subscriber.visit', changeListeners.textChange.size);
      callbacks.push(...textHandlers, ...changeListeners.textChange);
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
    return forEachCapHook(targetSession, HOOK_BEFORE_COMMIT, (inst) => {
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
    const hasEmittedEffects =
      Array.isArray(meta.effects) && meta.effects.length > 0;
    const isValueReplace =
      valueReplaced ||
      Boolean(extraTags?.has('replace')) ||
      Boolean(extraTags?.has('value:replace'));
    if (
      !docChanged &&
      !selectionChanged &&
      !storedMarksChanged &&
      !hasFieldUpdates &&
      !hasEmittedEffects &&
      !isValueReplace
    ) {
      return abort();
    }

    const frozenSteps = Object.freeze(steps.slice());
    const draft: CommitDraft = {
      ...(pureReplacement ? { replaced: true } : {}),
      after: afterValue,
      before: beforeValue,
      meta,
      selectionAfter: afterSel,
      selectionBefore: beforeSel,
      steps: frozenSteps,
    };

    const veto = (): null => {
      countWork('commit.veto');
      return abort();
    };

    const schemaIdentity = activeKit.schema.identity();
    if (
      docChanged &&
      schemaIdentity.kind === 'named' &&
      meta.origin !== 'sync:remote' &&
      meta.origin !== 'migrations:load' &&
      meta.origin !== 'history:undo' &&
      meta.origin !== 'history:redo'
    ) {
      const isDeclaredElementType = (elType: string): boolean => {
        if (elType === 'paragraph' || elType === 'p') return true;
        if (activeKit.schema.element(elType) !== undefined) return true;
        const aliases = NAMED_SCHEMA_ELEMENT_ALIASES[elType];
        if (aliases) {
          for (const alias of aliases) {
            if (activeKit.schema.element(alias) !== undefined) return true;
          }
        }
        return false;
      };
      const undeclaredType = (node: ElementNode) =>
        isDeclaredElementType(node.type) ? null : node.type;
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

    forEachCapHook(targetSession, HOOK_PREPARE_COMMIT, (inst) => {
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

    const isHistoryReplay =
      meta.origin === 'history:undo' || meta.origin === 'history:redo';
    const rawHistory = (meta as { readonly history?: unknown }).history;
    const historyPolicyTag =
      isString(rawHistory) && Object.hasOwn(HISTORY_POLICY_TAGS, rawHistory)
        ? HISTORY_POLICY_TAGS[rawHistory]
        : undefined;
    let finalTags: readonly string[];
    if (
      !isHistoryReplay &&
      !historyPolicyTag &&
      (!extraTags || extraTags.size === 0) &&
      meta.tags === undefined
    ) {
      finalTags = EMPTY_STRING_LIST;
    } else {
      const baseTags = isString(meta.tags)
        ? [meta.tags]
        : Array.isArray(meta.tags)
          ? meta.tags
          : EMPTY_STRING_LIST;
      if (!isHistoryReplay && !extraTags?.size && !historyPolicyTag) {
        finalTags = [...baseTags];
      } else {
        const tags = new Set(
          isHistoryReplay
            ? ['semantic-command', 'history-skip', 'historic']
            : []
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
      }
    }
    const dirtyStateKeys = collectDirtyStateKeysFromSteps(frozenSteps, meta);
    const commitEffects: readonly CommitEffect[] = Array.isArray(meta.effects)
      ? (meta.effects as readonly CommitEffect[])
      : EMPTY_EFFECTS;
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
          if (
            relIdx < 0 ||
            relIdx >= step.removed.length ||
            !isTextNode(step.removed[relIdx])
          ) {
            return null;
          }
          if (step.index > 0) {
            const prevPath: Path = [...step.path, step.index - 1];
            const prevNode = getNodeAtDoc(doc, prevPath, root);
            if (prevNode && isTextNode(prevNode)) {
              return { offset: prevNode.text.length, path: prevPath };
            }
          }
          const nextPath: Path = [...step.path, step.index];
          const nextNode = getNodeAtDoc(doc, nextPath, root);
          if (nextNode && isTextNode(nextNode)) {
            return { offset: 0, path: nextPath };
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
          activeKit.capabilities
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
      isNonEditableElement: (type: string) => {
        const behavior = activeKit.schema.getElementBehavior?.(type);
        if (
          behavior &&
          (!behavior.selectable || behavior.readOnly || behavior.void)
        ) {
          return true;
        }
        for (const entry of activeKit.pluginsOrdered) {
          const rawSchema = entry.handle.spec.schema as
            | {
                readonly elements?: Record<
                  string,
                  { readonly readOnly?: boolean; readonly selectable?: boolean }
                >;
              }
            | undefined;
          const elSpec =
            rawSchema?.elements && Object.hasOwn(rawSchema.elements, type)
              ? rawSchema.elements[type]
              : undefined;
          if (elSpec?.selectable === false || elSpec?.readOnly === true) {
            return true;
          }
        }
        return false;
      },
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
        const rawHandle =
          handle &&
          typeof handle === 'object' &&
          'handle' in handle &&
          handle.handle
            ? (handle.handle as AnyPluginHandle)
            : (handle as AnyPluginHandle);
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
        if (
          !isFunction(merged.insert) &&
          isString(nodeType) &&
          activeKit.schema.element(nodeType) &&
          !activeKit.schema.isInline(nodeType)
        ) {
          merged.insert = (
            props?: Record<string, unknown>,
            opts?: {
              readonly at?: Path | Point | Selection;
              readonly root?: string;
              readonly select?: boolean;
              readonly [key: string]: unknown;
            }
          ) => {
            const txH = runner.txHandle;
            const nodeProps = asObject(props) ?? {};
            const resolveDefaultChildren = (): readonly Descendant[] => {
              const { schema } = activeKit;
              if (
                !schema.isVoid(nodeType) &&
                !schema.allowsElementType(nodeType, 'text')
              ) {
                if (schema.allowsElementType(nodeType, 'paragraph')) {
                  return [{ children: [{ text: '' }], type: 'paragraph' }];
                }
                const candidate = schema.createDefaultChild?.(nodeType);
                if (
                  candidate &&
                  isElementNode(candidate) &&
                  schema.allowsElementType(nodeType, candidate.type)
                ) {
                  return [candidate];
                }
                for (const childType of schema.nodes.keys()) {
                  if (
                    !schema.isInline(childType) &&
                    schema.allowsElementType(nodeType, childType)
                  ) {
                    return [{ children: [{ text: '' }], type: childType }];
                  }
                }
              }
              return [{ text: '' }];
            };
            const newNode: ElementNode = {
              ...nodeProps,
              children: Array.isArray(nodeProps.children)
                ? (nodeProps.children as readonly Descendant[])
                : resolveDefaultChildren(),
              type: nodeType,
            };
            return txH.blocks.insert(newNode, opts);
          };
        }
        if (!isFunction(merged.upsert) && isFunction(merged.insert)) {
          const insertFn = merged.insert as (
            props?: Record<string, unknown>,
            opts?: {
              readonly at?: Path | Point | Selection;
              readonly root?: string;
              readonly select?: boolean;
              readonly [key: string]: unknown;
            }
          ) => unknown;
          merged.upsert = (
            props?: Record<string, unknown>,
            opts?: {
              readonly at?: Path | Point | Selection;
              readonly root?: string;
              readonly select?: boolean;
              readonly [key: string]: unknown;
            }
          ) => {
            const txH = runner.txHandle;
            const curSel = txH.selection();
            const root =
              opts?.root ??
              (curSel && 'root' in curSel && isString(curSel.root)
                ? curSel.root
                : undefined);
            if (
              !opts?.at &&
              isString(nodeType) &&
              nodeType.length > 0 &&
              curSel?.kind === 'text' &&
              curSel.anchor.path.length > 0 &&
              isObj(props)
            ) {
              const blockPath =
                curSel.anchor.path.length > 1
                  ? curSel.anchor.path.slice(0, -1)
                  : [curSel.anchor.path[0]];
              const curBlock = txH.nodes.get(blockPath, root)?.[0];
              if (
                curBlock &&
                isElementNode(curBlock) &&
                curBlock.type === nodeType &&
                Object.keys(props).length > 0
              ) {
                const { children: _c, type: _t, ...patch } = props;
                if (Object.keys(patch).length > 0) {
                  txH.setNodeProps(blockPath, patch, root);
                  return blockPath;
                }
              }
            }
            return insertFn(props, opts);
          };
        }
        return merged;
      },
      schema: activeKit.schema,
      stateFields,
    });
    const userTx = txProjector
      ? applyProjectedTxWrapper(
          runner.txHandle,
          runner.getCurValue,
          runner.getCurSel,
          runner.getCurStoredMarks,
          txProjector.projectView,
          txKeySession,
          txProjector.txEditor
        )
      : runner.txHandle;
    return { beforeSel, beforeValue, runner, userTx };
  };

  const buildEffectiveMeta = (
    runner: ReturnType<typeof createTransactionHandle>,
    targetSession: InternalSession,
    baseMeta: CommitMeta
  ): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...baseMeta };
    const runnerEffects = runner.getEffects();
    const baseEffects = Array.isArray(baseMeta.effects) ? baseMeta.effects : [];
    const mergedEffects =
      runnerEffects.length > 0
        ? [...baseEffects, ...runnerEffects]
        : baseEffects;
    if (mergedEffects.length > 0) out.effects = mergedEffects;
    if (runner.hasFieldChanges()) out.__hasFieldChanges = true;
    if (runner.getCurStoredMarks() !== targetSession.storedMarks) {
      out.__hasStoredMarksChange = true;
    }
    return out;
  };

  const runTransactionBody = (
    targetSession: InternalSession,
    runner: ReturnType<typeof createTransactionHandle>,
    userTx: Transaction,
    fn: (tx: Transaction) => void,
    bypassInterceptOrigins: boolean,
    dryRun = false
  ) =>
    withActiveUpdateTx(userTx, () => {
      const interceptors: Array<(t: Transaction, next: () => void) => void> =
        [];
      if (!bypassInterceptOrigins) {
        forEachCapHook(targetSession, HOOK_INTERCEPT_TX, (inst) => {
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
      const pureReplacement = !dryRun && runner.isPureReplacement();
      runPluginCorrections(
        runner,
        editor,
        pluginRuntime.getCorrections(),
        !dryRun && runner.isRepairRequested()
      );
      if (!bypassInterceptOrigins) {
        runner.repairEmptyElements();
        runner.repairInlineBoundaries();
        runner.repairRootPrefix();
      }
      runner.gcOrphanedChildRoots();
      return pureReplacement;
    });

  function runTxNow(
    fn: (t: Transaction) => void,
    meta: CommitMeta
  ): Commit | null {
    if (readOnlyGuardDepth > 0 || !isSessionOwned(session)) return null;
    if (inCommitLock && activeTxRunner !== null) {
      const targetTx = activeUpdateTx ?? activeTxRunner.txHandle;
      withActiveUpdateTx(targetTx, () => fn(targetTx));
      return null;
    }
    lastAdmissionRefusal = undefined;
    let runnerRef: ReturnType<typeof createTransactionHandle> | undefined;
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
          inputSteps.set(targetSession, runner.getSteps);
        }
        const bypassInterceptOrigins =
          meta.origin === 'authored:remap' ||
          meta.origin === 'authored:accept' ||
          meta.origin === 'authored:reject' ||
          meta.origin === 'sync:remote' ||
          meta.origin === 'history:undo' ||
          meta.origin === 'history:redo' ||
          meta.origin === 'read:invalidate';
        const pureReplacement = runTransactionBody(
          targetSession,
          runner,
          userTx,
          fn,
          bypassInterceptOrigins
        );
        activeTxRunner = null;

        const change = runner.getReconfiguration();
        if (change) {
          if (
            runner.getSteps().length ||
            runner.hasFieldChanges() ||
            runner.getEffects().length
          ) {
            throw new Error(
              'A plugin configuration change requires its own transaction.'
            );
          }
          runner.seal();
          return reconfigurePlugins(...change, markCommitted) ?? null;
        }

        const runnerFlags = runner.getHistoryFlags();
        const rawHistoryPolicy = (meta as { readonly history?: unknown })
          .history;
        const runnerTags = runner.getTags();
        const beforePublishHandlers = pluginRuntime.getBeforePublishHandlers();
        const extraTags =
          runnerTags.length > 0 || beforePublishHandlers.length > 0
            ? new Set(runnerTags)
            : undefined;
        let mergedSave =
          runnerFlags.save ??
          (rawHistoryPolicy === 'skip' || extraTags?.has('history-skip')
            ? false
            : meta.save);
        let mergedMerge =
          runnerFlags.merge ??
          (rawHistoryPolicy === 'new-batch' || rawHistoryPolicy === 'isolate'
            ? false
            : rawHistoryPolicy === 'merge' || extraTags?.has('history-merge')
              ? true
              : meta.merge);
        for (const scope of historyMetaStack) {
          if (scope.save === false) mergedSave = false;
          if (scope.merge === false) mergedMerge = false;
        }
        const curValue = runner.getCurValue();
        const curSel = runner.getCurSel();
        const curStoredMarks = runner.getCurStoredMarks();
        const recordedSteps = runner.getSteps();
        const needsMetaCopy =
          (mergedSave !== undefined && mergedSave !== meta.save) ||
          (mergedMerge !== undefined &&
            mergedMerge !== (meta as Record<string, unknown>).merge) ||
          runner.getEffects().length > 0 ||
          runner.hasFieldChanges() ||
          curStoredMarks !== targetSession.storedMarks;
        const effectiveMeta = needsMetaCopy
          ? buildEffectiveMeta(runner, targetSession, meta)
          : (meta as Record<string, unknown>);
        if (needsMetaCopy) {
          if (mergedSave !== undefined) effectiveMeta.save = mergedSave;
          if (mergedMerge !== undefined) effectiveMeta.merge = mergedMerge;
        }
        runner.seal();
        let beforePublishTx: Transaction | undefined;
        if (beforePublishHandlers.length > 0 && extraTags) {
          const bpTags = {
            add: (tag: string) => {
              extraTags.add(tag);
            },
            has: (tag: string) => extraTags.has(tag),
          };
          beforePublishTx = new Proxy(userTx, {
            get: (t, p) => (p === 'tags' ? bpTags : Reflect.get(t, p, t)),
          });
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
            runner.applyStagedFields();
            ids?.commit();
            markCommitted();
          },
          beforePublishTx,
          extraTags,
          runner.isValueReplace(),
          pureReplacement
        );
      },
      () => {
        activeTxRunner = null;
        inputSteps.delete(session);
        runnerRef?.seal();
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
      const targetTx = activeDryUserTx ?? activeDryRunner.txHandle;
      withActiveUpdateTx(targetTx, () => fn(targetTx));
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
      activeKit.capabilities.some(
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
    runWithCommandMiddleware: <T>(
      cmdName: string,
      input: unknown,
      baseFn: (resolvedInput: unknown) => T,
      invokingEditor?: Editor
    ): T =>
      runNormalizedCommandMiddleware(
        pluginRuntime.runWithCommandMiddleware,
        cmdName,
        input,
        baseFn,
        invokingEditor
      ),
    runWithReadMiddleware: pluginRuntime.runWithReadMiddleware,
    setFocused: (focused: boolean) => {
      setEditorViewState(editor, { focused });
    },
    tx,
  };

  const read = createEditorRead(surface);
  let cachedUpdate: EditorUpdateHelper | null = null;
  const getEditorUpdate = (): EditorUpdateHelper =>
    (cachedUpdate ??= createEditorUpdate(surface, read));
  let cachedApi: EditorApi | null = null;
  const getEditorApi = (): EditorApi =>
    (cachedApi ??= createEditorApi(surface, read));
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
            dryRunner.seal();
          }
          const steps = Object.freeze(dryRunner.getSteps().slice());
          const dryMeta = buildEffectiveMeta(dryRunner, session, {
            origin: 'dry-run',
            save: false,
          });
          const hasFieldOrMarks = Boolean(
            dryMeta.__hasFieldChanges || dryMeta.__hasStoredMarksChange
          );
          if (steps.length === 0 && !hasFieldOrMarks) return result === true;
          const afterValue = dryRunner.getCurValue();
          const docChanged =
            steps.some(isMeaningfulDocStep) && afterValue !== session.valueRef;
          return admitDraft(
            session,
            {
              after: afterValue,
              before: session.valueRef,
              meta: dryMeta,
              selectionAfter: dryRunner.getCurSel(),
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
          if (
            name &&
            typeof name === 'object' &&
            typeof (name as { readonly spec?: { readonly build?: unknown } })
              .spec?.build === 'function'
          ) {
            if (isDestroyed() || isWriteBlocked()) return false;
            const { build } = (
              name as {
                readonly spec: {
                  readonly build: (ctx: {
                    readonly editor: Editor;
                    readonly input: unknown;
                    readonly state: unknown;
                  }) => unknown;
                };
              }
            ).spec;
            const cancelledErr = new Error('command-cancelled');
            let cancelled = false;
            const admitted = editor.can((dryTx) => {
              const txState = new Proxy(
                read as unknown as Record<PropertyKey, unknown>,
                {
                  get(target, prop, receiver) {
                    if (prop === 'transaction') {
                      return (fn: (tx: Transaction) => void) => {
                        fn(dryTx);
                        return { __txSpec: true };
                      };
                    }
                    return Reflect.get(target, prop, receiver);
                  },
                }
              );
              const built = build({ editor, input, state: txState });
              if (built === false || built === null || built === undefined) {
                cancelled = true;
                throw cancelledErr;
              }
            });
            return !cancelled && admitted;
          }
          const cmdName = resolveCommandName(name);
          if (
            !cmdName ||
            isDestroyed() ||
            (isWriteBlocked() && cmdName !== 'select')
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
            const history = attachedCoordinator ?? getHistoryPort();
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
        activeKit.schemaConfig ? { schema: activeKit.schemaConfig } : undefined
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
      detachCoordinatorSub?.();
      detachCoordinatorSub = null;
      attachedCoordinator = null;
      HISTORY_COORDINATORS.delete(editor);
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
      const flat = plugins
        .flat()
        .flat()
        .filter(
          (plugin) =>
            plugin &&
            typeof plugin === 'object' &&
            (isString(plugin.key) ||
              (plugin.__configured && isString(plugin.handle?.key)))
        );
      if (flat.length > 0) editor.attach(flat);
      const installed = flat.map((plugin) => {
        const key = plugin.handle?.key ?? plugin.key;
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
    read,
    root: (name = 'main') =>
      createRootScope({ api: getEditorApi(), read, tx }, name),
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

  HISTORY_COORDINATOR_BINDERS.set(editor, (binding) => {
    detachCoordinatorSub?.();
    detachCoordinatorSub = null;
    attachedCoordinator = binding;
    if (binding) {
      HISTORY_COORDINATORS.set(editor, binding);
      detachCoordinatorSub = binding.subscribe(() => {
        if (!isDestroyed() && !inCommitLock) {
          sessionHost.invalidateRead?.();
        }
      });
    } else {
      HISTORY_COORDINATORS.delete(editor);
    }
    if (!isDestroyed() && !inCommitLock) {
      sessionHost.invalidateRead?.();
    }
    return () => {
      if (attachedCoordinator === binding) {
        detachCoordinatorSub?.();
        detachCoordinatorSub = null;
        attachedCoordinator = null;
        HISTORY_COORDINATORS.delete(editor);
        if (!isDestroyed() && !inCommitLock) {
          sessionHost.invalidateRead?.();
        }
      }
    };
  });

  EDITOR_PLUGIN_RUNTIMES.set(editor, pluginRuntime);
  EDITOR_INTERNALS.set(editor, {
    admitStandaloneChange,
    admissionChecks,
    getLastRefusal: () => lastAdmissionRefusal,
    getRawSession: getSession,
    activeEffectCount: () => activeTxRunner?.getEffects().length,
    getActiveTransaction: () =>
      activeUpdateTx ?? activeTxRunner?.txHandle ?? null,
    queuedCommits: () => pendingDeliveries.map((d) => d.commit),
    getStoredMarks: () =>
      activeTxRunner !== null
        ? activeTxRunner.getCurStoredMarks()
        : session.storedMarks,
    getViewFlags: () => ({ ...viewFlags }),
    isDestroyed: () => destroying || isDestroyed(),
    isDryRun,
    isReadOnly: isEditorReadOnlyNow,
    isReadOnlyGuarded: () => readOnlyGuardDepth > 0,
    notifyViewState: () => {
      for (const l of [...viewStateListeners]) l();
    },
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
        runner.seal();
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
    runWithAdmissionCheck: <T>(check: EditorAdmissionCheck, fn: () => T): T => {
      scopedAdmissionChecks.push(check);
      try {
        return fn();
      } finally {
        const idx = scopedAdmissionChecks.lastIndexOf(check);
        if (idx !== -1) scopedAdmissionChecks.splice(idx, 1);
      }
    },
    runWithTxProjector: <T>(projector: TxProjectorContext, fn: () => T): T => {
      txProjectorStack.push(projector);
      try {
        return fn();
      } finally {
        txProjectorStack.pop();
      }
    },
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
        const nextRoot =
          isString(patch.root) && patch.root.length > 0 && patch.root !== 'main'
            ? patch.root
            : undefined;
        if (viewFlags.root !== nextRoot) {
          viewFlags.root = nextRoot;
          changed = true;
        }
      }
      if (changed) {
        if (!isDestroyed() && !session.detached && !inCommitLock) {
          sessionHost.invalidateRead?.();
        } else {
          for (const l of [...viewStateListeners]) l();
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
      const removedCapIds: symbol[] = [];
      if (removedKeys) {
        const nextCapIds = new Set(nextKit.capabilities.map((c) => c.id));
        for (const id of prevCapIds) {
          if (!nextCapIds.has(id)) removedCapIds.push(id);
        }
      }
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
          pluginRuntime.resolvePlugin(
            '__compartment_deactivate__',
            createDeactivationHandle(getPluginLineage(oldEntry.handle))
          );
        }
        for (const capId of removedCapIds) {
          session.removeCapability(capId);
        }

        activeKit = nextKit;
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
            Boolean(prevNode.void) !== Boolean(nextNode.void) ||
            Boolean(prevNode.inline) !== Boolean(nextNode.inline) ||
            Boolean(prevNode.readOnly) !== Boolean(nextNode.readOnly) ||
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

    const normalizeNext = (input: unknown): AnyPlugin[] => {
      const out: AnyPlugin[] = [];
      const visit = (item: unknown): void => {
        if (!isObj(item)) return;
        if (Array.isArray(item)) {
          for (const child of item) visit(child);
          return;
        }
        if (
          isString(item.key) ||
          (isConfiguredPlugin(item as AnyPlugin) &&
            typeof (item as { readonly handle: { readonly key?: unknown } })
              .handle.key === 'string')
        ) {
          out.push(item as AnyPlugin);
        }
      };
      visit(input);
      return out;
    };

    const validNext = normalizeNext(next);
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
      ? [definePlugin({ key: anchorKey, options: { input: validNext } })]
      : validNext;

    const nextInputs: AnyPlugin[] = [];
    let inserted = false;
    for (const entry of prevKit.pluginsOrdered) {
      if (entry.key === anchorKey && !inserted) {
        nextInputs.push(...replacementInputs);
        inserted = true;
      }
      if (removedKeys.has(entry.key)) continue;
      nextInputs.push(pluginInput(entry));
    }
    if (!inserted) {
      nextInputs.push(...replacementInputs);
    }

    const nextKit = createKit(
      nextInputs,
      explicitSchemaConfig ? { schema: explicitSchemaConfig } : undefined
    );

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
  const bind = HISTORY_COORDINATOR_BINDERS.get(editor);
  return bind ? bind(binding) : noop;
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
