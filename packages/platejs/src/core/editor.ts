import type { AnchorHandle, RangeAnchorHandle } from './anchors';
import { cloneValue, isSafeObjectKey, sameValue } from './clone';
import {
  applyDocumentPropertyDefaults,
  applyProjectedTxWrapper,
  attachMetadataAlias,
  AUTHORED_CAPABILITY_ID,
  collectChangedNodeKeys,
  DESTROYED_READ_VIEW,
  EDITOR_INTERNALS,
  type EditorSurfaceRuntime,
  isInternalReadOnlyBypassActive,
  isMeaningfulDocStep,
  makeChangedSet,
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
  isDocumentSession,
} from './session';
import {
  applyStep,
  getNodeAtDoc,
  mapPoint,
  mapSelection,
  type StepNodeObserver,
} from './steps';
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
  TextNode,
} from './types';
import { isElementNode, isTextNode } from './types';
import { onViewCaretCommit } from './view-carets';

declare module './commit-pipeline' {
  interface EditorInternalControls {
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
  if (cmdName === 'insertText' && typeof initialInput === 'string') {
    return runner(
      cmdName,
      { text: initialInput },
      (resolved) => {
        const nextText =
          typeof resolved === 'string'
            ? resolved
            : resolved &&
                typeof resolved === 'object' &&
                typeof (resolved as { readonly text?: unknown }).text ===
                  'string'
              ? (resolved as { readonly text: string }).text
              : initialInput;
        return baseFn(nextText);
      },
      invokingEditor
    );
  }
  if (
    cmdName === 'delete' &&
    (initialInput === undefined ||
      (typeof initialInput === 'object' &&
        initialInput !== null &&
        !Array.isArray(initialInput) &&
        (!('direction' in initialInput) || !('unit' in initialInput))))
  ) {
    const rec = (initialInput ?? {}) as Record<string, unknown>;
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
  if (
    step.kind === 'spliceText' ||
    step.kind === 'spliceChildren' ||
    step.kind === 'setProps' ||
    step.kind === 'setLeafMarks' ||
    step.kind === 'splitNode' ||
    step.kind === 'joinNodes' ||
    step.kind === 'rootOp'
  ) {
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
      if (typeof k === 'string' && k.length > 0) keys.add(k);
    }
  }
  return keys.size === 0 ? EMPTY_STRING_LIST : Object.freeze([...keys]);
};

const buildRichCommitChanged = (params: {
  readonly changedNodeKeys?: readonly NodeKey[];
  readonly dirtyStateKeys: readonly string[];
  readonly docChanged: boolean;
  readonly hasFieldUpdates?: boolean;
  readonly kitChanged?: boolean;
  readonly replaced?: boolean;
  readonly selectionChanged: boolean;
  readonly sessionSwapped?: boolean;
  readonly steps: readonly Step[];
  readonly storedMarksChanged?: boolean;
}): CommitChangedSet => {
  const {
    changedNodeKeys = [],
    dirtyStateKeys,
    docChanged,
    hasFieldUpdates = false,
    kitChanged = false,
    replaced = false,
    selectionChanged,
    sessionSwapped = false,
    steps,
    storedMarksChanged = false,
  } = params;
  const base = makeChangedSet(docChanged, selectionChanged, changedNodeKeys);
  const kinds = new Set<string>();
  if (docChanged) kinds.add('document');
  if (selectionChanged) kinds.add('selection');
  if (storedMarksChanged) kinds.add('marks');
  if (dirtyStateKeys.length > 0 || hasFieldUpdates) kinds.add('state');
  if (kitChanged) kinds.add('configuration');
  if (sessionSwapped || replaced) kinds.add('replace');

  for (const step of steps) {
    switch (step.kind) {
      case 'spliceText': {
        kinds.add('text');
        break;
      }
      case 'spliceChildren':
      case 'splitNode':
      case 'joinNodes':
      case 'moveNode': {
        kinds.add('structure');
        break;
      }
      case 'rootOp': {
        kinds.add('structure');
        kinds.add('root-order');
        break;
      }
      case 'setProps': {
        kinds.add('properties');
        break;
      }
      case 'setLeafMarks': {
        kinds.add('properties');
        kinds.add('marks');
        break;
      }
      case 'setMeta': {
        kinds.add('properties');
        break;
      }
      case 'recordOp': {
        kinds.add('records');
        break;
      }
      default: {
        if (step.kind === undefined) {
          if (step.op === 'create_root' || step.op === 'delete_root') {
            kinds.add('structure');
            kinds.add('root-order');
          } else if (step.op === 'insert_text' || step.op === 'delete_text') {
            kinds.add('text');
          } else if (step.op === 'format_text') {
            kinds.add('marks');
            kinds.add('properties');
          } else if (step.op === 'set_props') {
            kinds.add('properties');
          } else if (step.op === 'patch_record') {
            kinds.add('records');
          } else {
            kinds.add('structure');
          }
        }
        break;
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
    ...base,
    anchors: () => [],
    has,
    hasAny: (...ks: string[]) => ks.some((k) => kinds.has(k)),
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

const kitToPluginInputs = (kit: CompiledKit): AnyPlugin[] =>
  kit.pluginsOrdered.map((e) =>
    Object.keys(e.options).length > 0 ? e.handle.configure(e.options) : e.handle
  );

const isRefusedResult = (res: unknown): boolean =>
  res === false ||
  (Boolean(res) &&
    typeof res === 'object' &&
    ((res as { allow?: unknown }).allow === false ||
      (res as { ok?: unknown }).ok === false));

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

function extractPersistedSelection(initial: unknown): Selection | null {
  if (
    !initial ||
    typeof initial !== 'object' ||
    Array.isArray(initial) ||
    isDocumentSession(initial)
  ) {
    return null;
  }
  const rec = initial as Record<string, unknown>;
  if (
    !Array.isArray(rec.children) &&
    rec.document &&
    typeof rec.document === 'object' &&
    rec.selection &&
    typeof rec.selection === 'object'
  ) {
    return rec.selection as Selection;
  }
  return null;
}

function unwrapPersistedInitial(
  initial: DocumentValue | InternalSession | readonly Descendant[]
): DocumentValue | InternalSession | readonly Descendant[] {
  if (
    isDocumentSession(initial) ||
    Array.isArray(initial) ||
    !initial ||
    typeof initial !== 'object'
  ) {
    return initial;
  }
  const rec = initial as unknown as Record<string, unknown>;
  if (
    !Array.isArray(rec.children) &&
    rec.document &&
    typeof rec.document === 'object' &&
    !Array.isArray(rec.document)
  ) {
    return rec.document as DocumentValue;
  }
  return initial;
}

function haveIdenticalTextMarks(a: TextNode, b: TextNode): boolean {
  let aCount = 0;
  for (const k of Object.keys(a)) {
    if (k === 'text' || a[k] === undefined) continue;
    aCount += 1;
    if (!Object.hasOwn(b, k) || !Object.is(a[k], b[k])) return false;
  }
  for (const k of Object.keys(b)) {
    if (k !== 'text' && b[k] !== undefined) aCount -= 1;
  }
  return aCount === 0;
}

function normalizeInlineBoundariesInElement(
  node: ElementNode,
  schema: CompiledSchema
): ElementNode {
  if (schema.isVoid(node.type) || node.children.length === 0) return node;
  let normalizedChildren: Descendant[] | null = null;
  let hasInlineChild = false;
  for (let i = 0; i < node.children.length; i += 1) {
    const child = node.children[i];
    if (!child) {
      normalizedChildren ??= node.children.slice(0, i);
      continue;
    }
    if (isElementNode(child)) {
      if (schema.isInline(child.type)) hasInlineChild = true;
      const nextChild = normalizeInlineBoundariesInElement(child, schema);
      if (nextChild !== child) {
        normalizedChildren ??= node.children.slice(0, i);
      }
      if (normalizedChildren !== null) {
        normalizedChildren.push(nextChild);
      }
    } else if (isTextNode(child)) {
      const prev =
        normalizedChildren !== null
          ? normalizedChildren.at(-1)
          : i > 0
            ? node.children[i - 1]
            : undefined;
      if (prev && isTextNode(prev) && haveIdenticalTextMarks(prev, child)) {
        normalizedChildren ??= node.children.slice(0, i);
        normalizedChildren[normalizedChildren.length - 1] = {
          ...prev,
          text: prev.text + child.text,
        };
      } else if (normalizedChildren !== null) {
        normalizedChildren.push(child);
      }
    } else if (normalizedChildren !== null) {
      normalizedChildren.push(child);
    }
  }
  const currentChildren = normalizedChildren ?? node.children;
  if (!hasInlineChild) {
    return normalizedChildren
      ? { ...node, children: normalizedChildren }
      : node;
  }
  let needsPadding = false;
  for (let i = 0; i < currentChildren.length; i += 1) {
    const child = currentChildren[i];
    if (child && isElementNode(child) && schema.isInline(child.type)) {
      const prev = i > 0 ? currentChildren[i - 1] : undefined;
      if (!prev || !isTextNode(prev) || i === currentChildren.length - 1) {
        needsPadding = true;
        break;
      }
    }
  }
  if (!needsPadding) {
    return normalizedChildren
      ? { ...node, children: normalizedChildren }
      : node;
  }
  const padded: Descendant[] = [];
  for (const child of currentChildren) {
    if (!child) continue;
    if (isElementNode(child) && schema.isInline(child.type)) {
      const prev = padded.length > 0 ? padded.at(-1) : undefined;
      if (!prev || !isTextNode(prev)) {
        padded.push({ text: '' });
      }
    }
    padded.push(child);
  }
  const last = padded.at(-1);
  if (last && isElementNode(last) && schema.isInline(last.type)) {
    padded.push({ text: '' });
  }
  return { ...node, children: padded };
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
  let hasInlineNode = false;
  for (const def of schema.nodes.values()) {
    if (def.inline === true) {
      hasInlineNode = true;
      break;
    }
  }
  if (!hasInlineNode) return input;
  if (Array.isArray(input)) {
    return normalizeInlineBoundariesInList(
      input as readonly Descendant[],
      schema
    );
  }
  if (!input || typeof input !== 'object' || !('children' in input)) {
    return input;
  }
  const doc = input;
  const nextChildren = normalizeInlineBoundariesInList(doc.children, schema);
  let nextRoots: Record<string, readonly Descendant[]> | undefined;
  if (doc.roots && typeof doc.roots === 'object') {
    for (const rKey of Object.keys(doc.roots)) {
      if (!Object.hasOwn(doc.roots, rKey)) continue;
      const prevList = doc.roots[rKey];
      if (!Array.isArray(prevList)) continue;
      const nextList = normalizeInlineBoundariesInList(prevList, schema);
      if (nextList !== prevList) {
        if (!nextRoots) nextRoots = { ...doc.roots };
        nextRoots[rKey] = nextList;
      }
    }
  }
  if (nextChildren === doc.children && !nextRoots) return doc;
  return {
    ...doc,
    children: nextChildren,
    ...(nextRoots ? { roots: nextRoots } : {}),
  };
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
  const scanNodes = (nodes: readonly Descendant[]): void => {
    for (const n of nodes) {
      if (!isElementNode(n)) continue;
      const cr = (n as { readonly childRoots?: Record<string, unknown> })
        .childRoots;
      if (cr && typeof cr === 'object') {
        const declared = schema.getElementContentRoots(n.type);
        if (Object.keys(declared).length > 0) {
          for (const [slot, rootKey] of Object.entries(cr)) {
            if (
              typeof rootKey === 'string' &&
              isSafeObjectKey(rootKey) &&
              Object.hasOwn(declared, slot) &&
              !Object.hasOwn(existingRoots, rootKey) &&
              !Object.hasOwn(missingRoots, rootKey)
            ) {
              missingRoots[rootKey] = [
                { children: [{ text: '' }], type: 'paragraph' },
              ];
            }
          }
        }
      }
      if (n.children.length > 0) scanNodes(n.children);
    }
  };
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
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    for (const key of Object.keys(raw)) {
      exact.add(key);
    }
  };

  if ('recordSets' in kit.schema && kit.schema.recordSets instanceof Map) {
    for (const key of kit.schema.recordSets.keys()) {
      if (typeof key === 'string') exact.add(key);
    }
  }
  addRecordKeys(
    (kit.schemaConfig as { readonly records?: unknown } | undefined)?.records
  );
  addRecordKeys(
    (explicitSchemaConfig as { readonly records?: unknown } | undefined)
      ?.records
  );

  for (const entry of kit.pluginsOrdered) {
    const rawSchema = entry.handle.spec.schema;
    if (typeof rawSchema === 'function') {
      try {
        const evaluated = (
          rawSchema as (ctx: Record<string, unknown>) => unknown
        )({
          options: entry.options,
          state: entry.options.initialState ?? {},
        });
        if (evaluated && typeof evaluated === 'object') {
          addRecordKeys((evaluated as { readonly records?: unknown }).records);
        }
      } catch {
        // Ignore dynamic schema probes that require runtime context.
      }
    } else if (rawSchema && typeof rawSchema === 'object') {
      addRecordKeys((rawSchema as { readonly records?: unknown }).records);
    }
  }

  if (kit.pluginsByKey.has('authored')) {
    exact.add('suggestions');
    prefixes.push('authored-');
  }
  if (kit.pluginsByKey.has('ink')) {
    exact.add('ink-copies');
    exact.add('ink-digitized');
    exact.add('ink-marks');
    exact.add('ink-rounds');
    exact.add('ink-stroke-text');
    prefixes.push('ink:');
  }
  if (kit.pluginsByKey.has('comments')) {
    exact.add('comments');
    exact.add('commentAnchors');
    exact.add('comment-anchors');
    exact.add('comment-messages');
    exact.add('comment-threads');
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
  if (!records || typeof records !== 'object') return input;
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
          [...kitToPluginInputs(kit), ...(options?.overrides ?? [])],
          resolvedSchemaConfig ? { schema: resolvedSchemaConfig } : undefined
        )
      : kit;

  const persistedSelection = extractPersistedSelection(initial);
  const rawNormalizedInitial = normalizeInitialMetadata(
    unwrapPersistedInitial(
      initial as DocumentValue | InternalSession | readonly Descendant[]
    )
  );
  if (
    !isDocumentSession(rawNormalizedInitial) &&
    rawNormalizedInitial &&
    typeof rawNormalizedInitial === 'object' &&
    !Array.isArray(rawNormalizedInitial) &&
    'roots' in rawNormalizedInitial &&
    rawNormalizedInitial.roots &&
    typeof rawNormalizedInitial.roots === 'object'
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
  const normalizedInitial = normalizeDocumentInlineBoundaries(
    applyDocumentPropertyDefaults(
      ensureDeclaredChildRoots(validatedInitial, activeKit.schema),
      activeKit.schema
    ),
    activeKit.schema
  );
  if (!isDocumentSession(normalizedInitial)) {
    activeKit.schema.assertDocument(normalizedInitial, { unknown: 'preserve' });
  }
  let session: InternalSession = isDocumentSession(normalizedInitial)
    ? normalizedInitial
    : (createDocumentSession(normalizedInitial) as InternalSession);

  if (persistedSelection && session.selection === null) {
    session.selection = persistedSelection;
  }

  if (session.destroyed) fail(`Destroyed session "${session.id}"`);

  const listeners = new Set<(commit: Commit) => void>();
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
      if (step.kind === 'rootOp') {
        if (step.op === 'create') {
          if (deleteRoots.has(step.root)) deleteRoots.delete(step.root);
          else createRoots.add(step.root);
        } else if (step.op === 'delete') {
          if (createRoots.has(step.root)) createRoots.delete(step.root);
          else deleteRoots.add(step.root);
        }
      } else if (step.kind === undefined) {
        if (step.op === 'create_root') {
          if (deleteRoots.has(step.root)) deleteRoots.delete(step.root);
          else createRoots.add(step.root);
        } else if (step.op === 'delete_root') {
          if (createRoots.has(step.root)) createRoots.delete(step.root);
          else deleteRoots.add(step.root);
        }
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
            case 'spliceText': {
              visit(
                normalizeCommitRoot(step.root),
                step.offset,
                step.offset + step.removed.length,
                step.offset,
                step.offset + step.insert.length
              );
              break;
            }
            case 'spliceChildren': {
              visit(
                normalizeCommitRoot(step.root),
                step.index,
                step.index + step.removed.length,
                step.index,
                step.index + step.insert.length
              );
              break;
            }
            case 'setProps':
            case 'setLeafMarks': {
              const idx = step.path[0] ?? 0;
              visit(normalizeCommitRoot(step.root), idx, idx + 1, idx, idx + 1);
              break;
            }
            case 'splitNode': {
              const idx = step.path[0] ?? 0;
              visit(normalizeCommitRoot(step.root), idx, idx + 1, idx, idx + 2);
              break;
            }
            case 'joinNodes': {
              const idx = Math.max(0, (step.path[0] ?? 1) - 1);
              visit(normalizeCommitRoot(step.root), idx, idx + 2, idx, idx + 1);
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
    overrides?: Partial<Commit>
  ): Commit => {
    const docChanged = overrides?.docChanged ?? false;
    const selectionChanged = overrides?.selectionChanged ?? false;
    const steps = overrides?.steps ?? [];
    const resolvedMeta =
      typeof originOrMeta === 'string'
        ? { origin: originOrMeta, save: false }
        : originOrMeta;
    const dirtyStateKeys =
      overrides?.dirtyStateKeys ??
      collectDirtyStateKeysFromSteps(steps, resolvedMeta);
    return {
      after: session.valueRef,
      before: session.valueRef,
      changed:
        overrides?.changed ??
        buildRichCommitChanged({
          dirtyStateKeys,
          docChanged,
          kitChanged: Boolean(overrides?.kitChanged),
          selectionChanged,
          sessionSwapped: Boolean(overrides?.sessionSwapped),
          steps,
        }),
      changes: overrides?.changes ?? buildCommitChanges(docChanged, steps),
      dirtyStateKeys,
      docChanged,
      effects: overrides?.effects ?? EMPTY_EFFECTS,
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
      const commit = makeCommit('read:invalidate', {
        changed: buildRichCommitChanged({
          dirtyStateKeys: EMPTY_STRING_LIST,
          docChanged: false,
          hasFieldUpdates: true,
          selectionChanged: false,
          steps: [],
        }),
      });
      for (const l of [...viewStateListeners]) l();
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
    callbacks.push(...listeners);
    runCollectingFirstError(callbacks, (cb) => cb(commit));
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
        (d) => deliverOneCommit(d.targetSession, d.commit, d.skipCapabilities)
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
        lastAdmissionRefusal = res;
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
      isMutationBlockedByReadOnly(targetSession, includeReadOnlyGuard)
    ) {
      lastAdmissionRefusal = { allow: false, reason: 'read-only' };
      return false;
    }
    if (
      docChanged &&
      !validateStepsSchemaProps(draft.steps, draft.after, activeKit.schema)
    ) {
      lastAdmissionRefusal = { allow: false, reason: 'schema-validation' };
      return false;
    }
    return checkAdmission(targetSession, draft);
  };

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
    valueReplaced = false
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
      const findUndeclaredElement = (
        nodes: readonly Descendant[]
      ): string | null => {
        for (const n of nodes) {
          if (!isElementNode(n)) continue;
          if (!isDeclaredElementType(n.type)) return n.type;
          if (n.children.length > 0) {
            const nested = findUndeclaredElement(n.children);
            if (nested !== null) return nested;
          }
        }
        return null;
      };
      for (const step of frozenSteps) {
        if (step.kind === 'spliceChildren' && step.insert.length > 0) {
          const undeclared = findUndeclaredElement(step.insert);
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
      const findRootOwner = (
        rootName: string
      ): { readonly ownerType: string; readonly slot: string } | null => {
        const searchNodes = (
          nodes: readonly Descendant[]
        ): { readonly ownerType: string; readonly slot: string } | null => {
          for (const n of nodes) {
            if (!isElementNode(n)) continue;
            const cr = (n as { readonly childRoots?: Record<string, unknown> })
              .childRoots;
            if (cr && typeof cr === 'object') {
              for (const [slot, val] of Object.entries(cr)) {
                if (val === rootName) {
                  return { ownerType: n.type, slot };
                }
              }
            }
            if (n.children.length > 0) {
              const hit = searchNodes(n.children);
              if (hit) return hit;
            }
          }
          return null;
        };
        const mainHit = searchNodes(afterValue.children);
        if (mainHit) return mainHit;
        if (afterValue.roots) {
          for (const rKey of Object.keys(afterValue.roots)) {
            if (!Object.hasOwn(afterValue.roots, rKey) || rKey === rootName) {
              continue;
            }
            const hit = searchNodes(afterValue.roots[rKey]);
            if (hit) return hit;
          }
        }
        return null;
      };
      for (const step of frozenSteps) {
        if (
          step.kind === 'spliceChildren' &&
          typeof step.root === 'string' &&
          step.insert.length > 0
        ) {
          const owner = findRootOwner(step.root);
          if (owner) {
            const badType = findForbidden(
              owner.ownerType,
              owner.slot,
              step.insert
            );
            if (badType) {
              veto();
              throw new Error(
                `Content root "${owner.slot}" of "${owner.ownerType}" cannot contain "${badType}"`
              );
            }
          }
        }
      }
    }

    const validateDraft = (meta as Record<string, unknown>).__validateDraft;
    if (typeof validateDraft === 'function') {
      (validateDraft as (d: CommitDraft) => void)(draft);
    }

    if (
      docChanged &&
      !validateStepsSchemaProps(draft.steps, draft.after, activeKit.schema)
    ) {
      veto();
      if (
        meta.origin !== 'sync:remote' &&
        meta.origin !== 'sync:selective-undo'
      ) {
        throw new EditorSchemaValidationError('Invalid node properties.');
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
      typeof rawHistory === 'string' &&
      Object.hasOwn(HISTORY_POLICY_TAGS, rawHistory)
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
      const baseTags =
        typeof meta.tags === 'string'
          ? [meta.tags]
          : Array.isArray(meta.tags)
            ? meta.tags
            : EMPTY_STRING_LIST;
      const historyPrefix = isHistoryReplay
        ? ['semantic-command', 'history-skip', 'historic']
        : EMPTY_STRING_LIST;
      const combinedTags = [
        ...historyPrefix,
        ...baseTags,
        ...(extraTags ?? EMPTY_STRING_LIST),
      ];
      finalTags = historyPolicyTag
        ? [
            ...new Set([
              ...combinedTags.filter(
                (tag) => isHistoryReplay || !HISTORY_POLICY_TAG_SET.has(tag)
              ),
              historyPolicyTag,
            ]),
          ]
        : historyPrefix.length > 0 || extraTags?.size
          ? [...new Set(combinedTags)]
          : [...baseTags];
    }
    const dirtyStateKeys = collectDirtyStateKeysFromSteps(frozenSteps, meta);
    const commitEffects: readonly CommitEffect[] = Array.isArray(meta.effects)
      ? (meta.effects as readonly CommitEffect[])
      : EMPTY_EFFECTS;
    onPublish?.();
    const commit = makeCommit(meta, {
      ...draft,
      changed: buildRichCommitChanged({
        changedNodeKeys: docChanged
          ? collectChangedNodeKeys(targetSession, frozenSteps, afterValue)
          : [],
        dirtyStateKeys,
        docChanged,
        hasFieldUpdates,
        replaced: isValueReplace,
        selectionChanged,
        steps: frozenSteps,
        storedMarksChanged,
      }),
      changes: buildCommitChanges(docChanged, frozenSteps),
      dirtyStateKeys,
      docChanged,
      effects: commitEffects,
      meta: finalTags.length > 0 ? { ...meta, tags: finalTags } : meta,
      selectionChanged,
      tags: finalTags,
      version: targetSession.version,
    });
    lastCommitRef = commit;
    onViewCaretCommit(editor, commit);
    deliverCommit(targetSession, commit);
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
            step.root !== root ||
            step.removed.length === 0 ||
            step.path.length === 0 ||
            pt.path.length !== step.path.length + 1
          ) {
            return null;
          }
          for (let i = 0; i < step.path.length; i += 1) {
            if (pt.path[i] !== step.path[i]) return null;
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
        for (const step of steps) {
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
        return commitSteps(
          targetSession,
          beforeValue,
          curValue,
          beforeSel,
          curSel,
          targetSession.storedMarks,
          steps,
          meta ?? {},
          markCommitted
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
    onReplaceNode: StepNodeObserver,
    stateFields: Map<object, unknown>
  ) => {
    const beforeValue = targetSession.valueRef;
    const beforeSel = targetSession.selection;
    const txProjector = resolveActiveTxProjector();
    const runner = createTransactionHandle({
      beforeSel,
      beforeStoredMarks: targetSession.storedMarks,
      beforeValue,
      editor: liveEditorRef,
      getNodeKey:
        typeof onReplaceNode === 'object' &&
        onReplaceNode !== null &&
        'getNodeKey' in onReplaceNode &&
        typeof onReplaceNode.getNodeKey === 'function'
          ? (onReplaceNode.getNodeKey as typeof targetSession.getNodeKey)
          : targetSession.getNodeKey,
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
        const inst = (txProjector?.txEditor ?? editor).plugin(handle);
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
        const specNode = spec?.node as { readonly type?: unknown } | undefined;
        const specSchemaElement = (
          spec?.schema as
            | { readonly element?: { readonly type?: unknown } }
            | undefined
        )?.element;
        const nodeType =
          (typeof specNode?.type === 'string' ? specNode.type : undefined) ??
          (typeof specSchemaElement?.type === 'string'
            ? specSchemaElement.type
            : undefined) ??
          inst.schema?.type ??
          rawHandle?.key;
        const updateMethods =
          typeof spec?.update === 'function'
            ? ((
                spec.update as (
                  ctx: Record<string, unknown>
                ) => Record<string, unknown>
              )({
                editor: txProjector?.txEditor ?? editor,
                options: inst.options,
                schema: { type: nodeType ?? '' },
                store: inst.store,
                tx: runner.txHandle,
              }) ?? {})
            : {};
        const merged: Record<string, unknown> = {
          ...api,
          ...commands,
          ...updateMethods,
          api,
          commands,
          do: d,
          ...(!('update' in updateMethods) ? { update } : {}),
        };
        const isInlineNode =
          (specNode as { readonly inline?: unknown } | undefined)?.inline ===
            true ||
          (typeof nodeType === 'string' && activeKit.schema.isInline(nodeType));
        if (
          typeof merged.insert !== 'function' &&
          typeof nodeType === 'string' &&
          nodeType.length > 0 &&
          !isInlineNode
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
            const nodeProps = props && typeof props === 'object' ? props : {};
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
            const curSel = txH.selection();
            const root =
              opts?.root ??
              (curSel && 'root' in curSel && typeof curSel.root === 'string'
                ? curSel.root
                : undefined);
            if (Array.isArray(opts?.at) && opts.at.length > 0) {
              const parentPath = opts.at.slice(0, -1);
              const idx = opts.at.at(-1) ?? 0;
              txH.insertNodes(parentPath, idx, [newNode], root);
              const insertedPath = [...parentPath, idx];
              if (opts?.select) {
                const pt = txH.points.start(insertedPath, root);
                if (pt) txH.selection.set(pt);
              }
              return insertedPath;
            }
            if (curSel?.kind === 'text' && curSel.anchor.path.length > 0) {
              const blockPath =
                curSel.anchor.path.length > 1
                  ? curSel.anchor.path.slice(0, -1)
                  : [curSel.anchor.path[0]];
              const parentPath = blockPath.slice(0, -1);
              const blockIdx = blockPath.at(-1) ?? 0;
              const curBlock = txH.nodes.get(blockPath, root)?.[0];
              const isEmptyParagraph =
                curBlock &&
                isElementNode(curBlock) &&
                (curBlock.type === 'paragraph' || curBlock.type === 'p') &&
                curBlock.children.length === 1 &&
                isTextNode(curBlock.children[0]) &&
                curBlock.children[0].text.length === 0;
              if (isEmptyParagraph) {
                txH.insertNodes(parentPath, blockIdx, [newNode], root);
                txH.removeNodes(parentPath, blockIdx + 1, 1, root);
                const insertedPath = [...parentPath, blockIdx];
                if (opts?.select) {
                  const pt = txH.points.start(insertedPath, root);
                  if (pt) txH.selection.set(pt);
                }
                return insertedPath;
              }
              const insertIdx = blockIdx + 1;
              txH.insertNodes(parentPath, insertIdx, [newNode], root);
              const insertedPath = [...parentPath, insertIdx];
              if (opts?.select) {
                const pt = txH.points.start(insertedPath, root);
                if (pt) txH.selection.set(pt);
              }
              return insertedPath;
            }
            const insertIdx = txH.children(root).length;
            txH.insertNodes([], insertIdx, [newNode], root);
            const insertedPath = [insertIdx];
            if (opts?.select) {
              const pt = txH.points.start(insertedPath, root);
              if (pt) txH.selection.set(pt);
            }
            return insertedPath;
          };
        }
        if (
          typeof merged.upsert !== 'function' &&
          typeof merged.insert === 'function'
        ) {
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
              (curSel && 'root' in curSel && typeof curSel.root === 'string'
                ? curSel.root
                : undefined);
            if (
              !opts?.at &&
              typeof nodeType === 'string' &&
              nodeType.length > 0 &&
              curSel?.kind === 'text' &&
              curSel.anchor.path.length > 0 &&
              props &&
              typeof props === 'object'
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
    const txKeySession: Pick<InternalSession, 'getNodeKey' | 'hasNodeKey'> =
      typeof onReplaceNode === 'object' &&
      onReplaceNode !== null &&
      'getNodeKey' in onReplaceNode &&
      typeof onReplaceNode.getNodeKey === 'function' &&
      'hasNodeKey' in onReplaceNode &&
      typeof onReplaceNode.hasNodeKey === 'function'
        ? (onReplaceNode as unknown as Pick<
            InternalSession,
            'getNodeKey' | 'hasNodeKey'
          >)
        : targetSession;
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
        const { beforeSel, beforeValue, runner, userTx } = createPreparedTx(
          targetSession,
          stagedTracker,
          targetSession.stateFields
        );
        runnerRef = runner;
        activeTxRunner = runner;
        const bypassInterceptOrigins =
          meta.origin === 'authored:remap' ||
          meta.origin === 'authored:accept' ||
          meta.origin === 'authored:reject' ||
          meta.origin === 'sync:remote' ||
          meta.origin === 'history:undo' ||
          meta.origin === 'history:redo' ||
          meta.origin === 'read:invalidate';
        withActiveUpdateTx(userTx, () => {
          const interceptors: Array<
            (t: Transaction, next: () => void) => void
          > = [];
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
          runPluginCorrections(
            runner,
            editor,
            pluginRuntime.getCorrections(),
            runner.isRepairRequested()
          );
          if (!bypassInterceptOrigins) {
            runner.repairEmptyElements();
            runner.repairInlineBoundaries();
            runner.repairRootPrefix();
          }
          runner.gcOrphanedChildRoots();
        });
        activeTxRunner = null;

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
            markCommitted();
          },
          beforePublishTx,
          extraTags,
          runner.isValueReplace()
        );
      },
      () => {
        activeTxRunner = null;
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
  const getEditorUpdate = (): EditorUpdateHelper => {
    if (!cachedUpdate) {
      const nextUpdate = createEditorUpdate(surface, read);
      const selUpdate = nextUpdate.selection as Record<string, unknown>;
      if (typeof selUpdate.move !== 'function') {
        selUpdate.move = (opts?: Record<string, unknown>) =>
          isWriteBlocked() ? null : tx((t) => t.selection.move(opts));
      }
      if (typeof selUpdate.collapse !== 'function') {
        selUpdate.collapse = (opts?: Record<string, unknown>) =>
          isWriteBlocked() ? null : tx((t) => t.selection.collapse(opts));
      }
      cachedUpdate = nextUpdate;
    }
    return cachedUpdate;
  };
  let cachedApi: EditorApi | null = null;
  const getEditorApi = (): EditorApi =>
    (cachedApi ??= createEditorApi(surface, read));
  let cachedCan: Editor['can'] | null = null;
  const getEditorCan = (): Editor['can'] =>
    (cachedCan ??= Object.assign(
      (fn: (tx: Transaction) => void) => {
        if (!isSessionOwned(session)) return false;
        dryRunDepth += 1;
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
            withActiveUpdateTx(dryUserTx, () => {
              const interceptors: Array<
                (t: Transaction, next: () => void) => void
              > = [];
              forEachCapHook(session, HOOK_INTERCEPT_TX, (inst) => {
                if (inst.interceptTx) interceptors.push(inst.interceptTx);
              });
              let idx = 0;
              const dispatch = (): void => {
                if (idx < interceptors.length) {
                  const cur = interceptors[idx];
                  idx += 1;
                  cur(dryRunner.txHandle, dispatch);
                } else fn(dryUserTx);
              };
              dispatch();
              runPluginCorrections(
                dryRunner,
                editor,
                pluginRuntime.getCorrections()
              );
              dryRunner.repairEmptyElements();
              dryRunner.repairInlineBoundaries();
              dryRunner.repairRootPrefix();
              dryRunner.gcOrphanedChildRoots();
            });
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
          if (steps.length === 0 && !hasFieldOrMarks) return false;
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
        } catch {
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
          if (cmdName === 'undo' || cmdName === 'redo') {
            if (attachedCoordinator) {
              return cmdName === 'undo'
                ? attachedCoordinator.canUndo()
                : attachedCoordinator.canRedo();
            }
            const h = getHistoryPort();
            return (cmdName === 'undo' ? h?.canUndo() : h?.canRedo()) ?? false;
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
              typeof spec.commands !== 'function' &&
              typeof spec.update !== 'function' &&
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
              if (
                typeof bag[cmdName] === 'function' ||
                typeof bag[sub] === 'function'
              ) {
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
      const isObj = Boolean(target && typeof target === 'object');
      const anchorVal =
        isObj && 'anchor' in target && 'focus' in target
          ? session.anchors.createRange(
              target.anchor,
              target.focus,
              target.root
            )
          : isObj && 'path' in target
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
      const reconfiguredCapIds = new Set<symbol>();
      const prevKit = activeKit;
      const prevOverrides = new Map(optionOverrides);
      const prevCapIds = new Set(session.capabilityInstances.keys());
      const replacedReconfiguredIds = new Set<symbol>();
      const nextKit = createKit(
        [...kitToPluginInputs(activeKit), ...lazyPlugins],
        activeKit.schemaConfig ? { schema: activeKit.schemaConfig } : undefined
      );
      try {
        for (const lp of lazyPlugins) {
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
        const prevReconfigured = prevKit.capabilities.filter((c) =>
          replacedReconfiguredIds.has(c.id)
        );
        if (prevReconfigured.length > 0) {
          try {
            session.mountCapabilities(prevReconfigured, sessionHost, true);
          } catch {
            // best-effort restore of reconfigured capabilities
          }
        }
        throw error;
      }

      const affectedSet = new Set<string>();
      for (const [type, fn] of activeKit.domElementSpecs) {
        if (prevKit.domElementSpecs.get(type) !== fn) affectedSet.add(type);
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
      const hasGlobalSpecRefresh =
        arrChanged(activeKit.domLeafSpecs, prevKit.domLeafSpecs) ||
        arrChanged(activeKit.injects, prevKit.injects);

      deliverCommit(
        session,
        makeCommit('kit:attach', {
          kitChanged: {
            affectedNodeTypes: [...affectedSet],
            ...(hasGlobalSpecRefresh ? { hasNewLeafSpecs: true } : {}),
          },
        }),
        true
      );
    },
    get can() {
      return getEditorCan();
    },
    createAnchor: (point, root) => session.anchors.createPoint(point, root),
    createRangeAnchor: (anchor, focus, root) =>
      session.anchors.createRange(anchor, focus, root),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      detachCoordinatorSub?.();
      detachCoordinatorSub = null;
      attachedCoordinator = null;
      HISTORY_COORDINATORS.delete(editor);
      pluginRuntime.cleanupAll();
      clearReadCache();
      lastCommitRef = null;
      listeners.clear();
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
          (p) =>
            p &&
            typeof p === 'object' &&
            (typeof p.key === 'string' ||
              (p.__configured && p.handle && typeof p.handle.key === 'string'))
        );
      if (flat.length > 0) editor.attach(flat);
      return () => {};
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
    subscribeCommit: subscribe,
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
    admissionChecks,
    getLastRefusal: () => lastAdmissionRefusal,
    getRawSession: getSession,
    getStoredMarks: () =>
      activeTxRunner !== null
        ? activeTxRunner.getCurStoredMarks()
        : session.storedMarks,
    getViewFlags: () => ({ ...viewFlags }),
    isDestroyed,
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
      if ('readOnly' in patch) {
        if (Boolean(viewFlags.readOnly) !== Boolean(patch.readOnly)) {
          changed = true;
        }
        viewFlags.readOnly = patch.readOnly;
      }
      if ('viewing' in patch) {
        if (Boolean(viewFlags.viewing) !== Boolean(patch.viewing)) {
          changed = true;
        }
        viewFlags.viewing = patch.viewing;
      }
      if ('root' in patch) {
        const nextRoot =
          typeof patch.root === 'string' &&
          patch.root.length > 0 &&
          patch.root !== 'main'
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
    subscribeViewState: makeSub(viewStateListeners),
  });

  const reconfigurePlugins = (slotOrPlugin: unknown, next?: unknown): void => {
    if (!isSessionOwned(session) || next === undefined) return;
    if (inCommitLock) fail('editor.reconfigure() in tx');

    const normalizeNext = (input: unknown): AnyPlugin[] => {
      const out: AnyPlugin[] = [];
      const visit = (item: unknown): void => {
        if (!item || typeof item !== 'object') return;
        if (Array.isArray(item)) {
          for (const child of item) visit(child);
          return;
        }
        const rec = item as Record<string, unknown>;
        if (
          typeof rec.key === 'string' ||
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
    let compartmentKey: string | null = null;
    let targetPluginKey: string | null = null;

    if (typeof slotOrPlugin === 'string' && slotOrPlugin.length > 0) {
      if (slotOrPlugin.startsWith('compartment:')) {
        compartmentKey = slotOrPlugin;
      } else if (
        activeKit.pluginsByKey.has(`compartment:${slotOrPlugin}`) ||
        !activeKit.pluginsByKey.has(slotOrPlugin)
      ) {
        compartmentKey = `compartment:${slotOrPlugin}`;
      } else {
        targetPluginKey = slotOrPlugin;
      }
    } else if (slotOrPlugin && typeof slotOrPlugin === 'object') {
      const rec = slotOrPlugin as Record<string, unknown>;
      if (typeof rec.key === 'string' && rec.key.length > 0) {
        if (rec.key.startsWith('compartment:')) {
          compartmentKey = rec.key;
        } else if (typeof rec.of === 'function' && !('spec' in rec)) {
          compartmentKey = `compartment:${rec.key}`;
        } else {
          targetPluginKey = rec.key;
        }
      }
    }

    const anchorKey = compartmentKey ?? targetPluginKey;
    if (!anchorKey) {
      if (validNext.length > 0) editor.attach(validNext);
      return;
    }

    const prevKit = activeKit;
    const prevOverrides = new Map(optionOverrides);
    const prevCapIds = new Set(session.capabilityInstances.keys());
    const removedKeys = new Set<string>();

    if (compartmentKey) {
      removedKeys.add(compartmentKey);
      for (const ownedKey of prevKit.compartmentPlugins?.get(compartmentKey) ??
        []) {
        removedKeys.add(ownedKey);
      }
    } else if (targetPluginKey) {
      removedKeys.add(targetPluginKey);
    }

    const replacementInputs: AnyPlugin[] = compartmentKey
      ? [definePlugin({ key: compartmentKey, options: { input: validNext } })]
      : validNext;

    const nextInputs: AnyPlugin[] = [];
    let inserted = false;
    for (const entry of prevKit.pluginsOrdered) {
      if (entry.key === anchorKey && !inserted) {
        nextInputs.push(...replacementInputs);
        inserted = true;
      }
      if (removedKeys.has(entry.key)) continue;
      nextInputs.push(
        Object.keys(entry.options).length > 0
          ? entry.handle.configure(entry.options)
          : entry.handle
      );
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

    const removedEntries = prevKit.pluginsOrdered.filter((entry) => {
      const nextEntry = nextKit.pluginsByKey.get(entry.key);
      return (
        !nextEntry ||
        getPluginLineage(nextEntry.handle) !== getPluginLineage(entry.handle)
      );
    });
    const nextCapIds = new Set(nextKit.capabilities.map((c) => c.id));
    const removedCapIds = [...prevCapIds].filter((id) => !nextCapIds.has(id));
    const reconfiguredCapIds = new Set<symbol>();
    const replacedReconfiguredIds = new Set<symbol>();

    try {
      for (const k of removedKeys) optionOverrides.delete(k);
      for (const lp of validNext) {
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
        (c) => removedCapIds.includes(c.id) || replacedReconfiguredIds.has(c.id)
      );
      if (restoreCaps.length > 0) {
        try {
          session.mountCapabilities(restoreCaps, sessionHost, true);
        } catch {
          // best-effort restore of previous capabilities
        }
      }
      try {
        pluginRuntime.activateKitLifecyclePlugins(prevKit);
      } catch {
        // best-effort restore of previous plugin lifecycles
      }
      throw error;
    }

    const affectedSet = new Set<string>();
    for (const [type, fn] of activeKit.domElementSpecs) {
      if (prevKit.domElementSpecs.get(type) !== fn) affectedSet.add(type);
    }
    for (const [type] of prevKit.domElementSpecs) {
      if (!activeKit.domElementSpecs.has(type)) affectedSet.add(type);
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
    const schemaNodeChanged = (
      prevNode: NodeSchema | undefined,
      nextNode: NodeSchema | undefined
    ): boolean => {
      if (!prevNode || !nextNode) return prevNode !== nextNode;
      return (
        Boolean(prevNode.void) !== Boolean(nextNode.void) ||
        Boolean(prevNode.inline) !== Boolean(nextNode.inline) ||
        Boolean(prevNode.readOnly) !== Boolean(nextNode.readOnly) ||
        (prevNode.selectable !== false) !== (nextNode.selectable !== false) ||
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
    const hasGlobalSpecRefresh =
      arrChanged(activeKit.domLeafSpecs, prevKit.domLeafSpecs) ||
      arrChanged(activeKit.injects, prevKit.injects);

    const reconfigureCommit = makeCommit('kit:reconfigure', {
      kitChanged: {
        affectedNodeTypes: [...affectedSet],
        ...(hasGlobalSpecRefresh ? { hasNewLeafSpecs: true } : {}),
      },
    });
    lastCommitRef = reconfigureCommit;
    deliverCommit(session, reconfigureCommit, true);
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
  readonly subscribeCommit: (listener: (commit: Commit) => void) => () => void;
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
