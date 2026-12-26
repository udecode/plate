import {
  cloneValue,
  type Descendant,
  getNodeAtDoc,
  isSafeObjectKey,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
  type Selection,
  type Transaction,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import { interceptTxVerb } from '../../core/tx-internal';
import {
  getAuthoredEntries,
  makeCollapsedTextSel,
  sanitizeStoredMarks,
  toAuthoredProp,
} from '../node-helpers';
import { readSuggestionsFromValue, type SuggestionRecord } from '../projection';
import { planProposedDeleteOps, resolveProposedInsertTarget } from '../remap';
import { walkDocPreOrder } from '../verdict-helpers';
import {
  type AuthoredSession,
  currentAuthorId,
  emitRefusal,
  getHostEditor,
  nextMonotonicCreatedAt,
} from './session';

export type MutableTx = {
  -readonly [K in keyof Transaction]: Transaction[K];
};

export interface AuthoredTxContext {
  interceptionMode: 'full' | 'none' | 'text-only';
  readonly isPaste: boolean;
  lastInlineDeleteRedirect: {
    readonly afterStruck: Point;
    readonly preOffset: number;
    readonly prePath: Path;
    readonly root: string | undefined;
  } | null;
  readonly origDeleteRecord: Transaction['deleteRecord'];
  readonly origDeleteText: Transaction['deleteText'];
  readonly origInsertNodes: Transaction['insertNodes'];
  readonly origInsertText: Transaction['insertText'];
  readonly origJoinNodes: Transaction['joinNodes'];
  readonly origPushStep: Transaction['pushStep'];
  readonly origRemoveNodes: Transaction['removeNodes'];
  readonly origSetLeafMarks: Transaction['setLeafMarks'];
  readonly origSetNodeProps: Transaction['setNodeProps'];
  readonly origSetRecord: Transaction['setRecord'];
  readonly origSetSelection: Transaction['setSelection'];
  readonly origSetStoredMarks: Transaction['setStoredMarks'];
  readonly origSplitLeaf: Transaction['splitLeaf'];
  readonly origSplitNode: Transaction['splitNode'];
  readonly origTags: Transaction['tags'];
  readonly rawTx: Transaction;
  redirectedSelection: Selection | null;
  readonly savedEntries: Map<keyof MutableTx, unknown>;
  readonly session: AuthoredSession;
  suppressedSplitForPaste: {
    readonly leafIdx: number;
    readonly parentPath: Path;
  } | null;
  readonly tx: MutableTx;
  txCrossContainerJoinPath: Path | null;
  readonly txEagerSplitParents: Set<string>;
  readonly txInitialSel: Selection | null;
  txProposeActive: boolean;
  txProposeData: Readonly<Record<string, unknown>> | undefined;
  txProposeGroupId: string | undefined;
  txRefused: boolean;
  txSelectAllConsumed: boolean;
  txSelectAllInsertPt: Point | null;
  txSharedChangeId: string | null;
  txStoredMarks: Record<string, unknown> | null | undefined;
  txTableWidthUpdated: boolean;
  readonly verbDisposers: Array<() => void>;
  withdrawingColumn: string | null;
}

export function createTxContext(
  session: AuthoredSession,
  rawTx: Transaction
): AuthoredTxContext {
  const tx = rawTx as MutableTx;
  const initialIsPaste =
    session.pasteState.active > 0 || session.pasteState.pendingHtml > 0;
  if (session.pasteState.pendingHtml > 0 && session.pasteState.active === 0) {
    const first = session.pasteState.pendingHtmlReleases.values().next().value;
    if (first) {
      first();
    } else {
      session.pasteState.pendingHtml = Math.max(
        0,
        session.pasteState.pendingHtml - 1
      );
    }
  }
  session.txCellSpanExpanded = false;
  session.txGridInsertedInTx = false;

  return {
    interceptionMode: 'none',
    get isPaste() {
      return (
        initialIsPaste ||
        session.pasteState.active > 0 ||
        session.pasteState.pendingHtml > 0
      );
    },
    lastInlineDeleteRedirect: null,
    origDeleteRecord: tx.deleteRecord,
    origDeleteText: tx.deleteText,
    origInsertNodes: tx.insertNodes,
    origInsertText: tx.insertText,
    origJoinNodes: tx.joinNodes,
    origPushStep: tx.pushStep,
    origRemoveNodes: tx.removeNodes,
    origSetLeafMarks: tx.setLeafMarks,
    origSetNodeProps: tx.setNodeProps,
    origSetRecord: tx.setRecord,
    origSetSelection: tx.setSelection,
    origSetStoredMarks: tx.setStoredMarks,
    origSplitLeaf: tx.splitLeaf,
    origSplitNode: tx.splitNode,
    origTags: tx.tags,
    rawTx,
    redirectedSelection: null,
    savedEntries: new Map<keyof MutableTx, unknown>(),
    session,
    suppressedSplitForPaste: null,
    tx,
    txCrossContainerJoinPath: null,
    txEagerSplitParents: new Set<string>(),
    txInitialSel: tx.selection(),
    txProposeActive: false,
    txProposeData: undefined,
    txProposeGroupId: undefined,
    txRefused: false,
    txSelectAllConsumed: false,
    txSelectAllInsertPt: null,
    txSharedChangeId: null,
    txStoredMarks: undefined,
    txTableWidthUpdated: false,
    verbDisposers: [],
    withdrawingColumn: null,
  };
}

export function overrideMethod<K extends keyof MutableTx>(
  ctx: AuthoredTxContext,
  key: K,
  fn: MutableTx[K]
): void {
  if (!ctx.savedEntries.has(key)) {
    ctx.savedEntries.set(key, ctx.tx[key]);
  }
  ctx.tx[key] = fn;
}

export function overrideVerb<TFn extends (...args: any[]) => any>(
  ctx: AuthoredTxContext,
  verb: TFn,
  wrapper: (next: TFn, ...args: Parameters<TFn>) => ReturnType<TFn>
): void {
  ctx.verbDisposers.push(interceptTxVerb(ctx.rawTx, verb, wrapper));
}

export function restoreSavedEntries(ctx: AuthoredTxContext): void {
  for (const [key, orig] of ctx.savedEntries) {
    (ctx.tx as unknown as Record<string, unknown>)[key] = orig;
  }
  for (let i = ctx.verbDisposers.length - 1; i >= 0; i -= 1) {
    ctx.verbDisposers[i]();
  }
  ctx.verbDisposers.length = 0;
}

const collectUsedInlineAuthoredIds = (ctx: AuthoredTxContext): Set<string> => {
  const used = new Set<string>();
  const docVal = ctx.tx.getValue();
  const existingSugs = docVal.records?.suggestions;
  if (existingSugs && typeof existingSugs === 'object') {
    for (const k of Object.keys(existingSugs)) used.add(k);
  }
  const existingVerdicts = docVal.records?.['authored-verdicts'];
  if (existingVerdicts && typeof existingVerdicts === 'object') {
    for (const [k, raw] of Object.entries(existingVerdicts)) {
      const baseKey = k.replace(/:(?:accepted|rejected|contested)$/, '');
      if (baseKey.length > 0) used.add(baseKey);
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const rec = raw as Record<string, unknown>;
        for (const field of ['change', 'changeId', 'groupId']) {
          const v = rec[field];
          if (typeof v === 'string' && v.length > 0) used.add(v);
        }
      }
    }
  }
  walkDocPreOrder(docVal, (n) => {
    for (const m of getAuthoredEntries(n)) {
      for (const field of ['change', 'groupId', 'id']) {
        const v = m[field];
        if (typeof v === 'string' && v.length > 0) used.add(v);
      }
    }
  });
  return used;
};

export const makeSugId = (
  ctx: AuthoredTxContext,
  actorOverride?: string
): string => {
  const actor = actorOverride ?? currentAuthorId(ctx.session);
  const used = collectUsedInlineAuthoredIds(ctx);
  if (ctx.session.options.createChangeId) {
    for (let attempt = 0; attempt < 16; attempt += 1) {
      const id = ctx.session.options.createChangeId();
      if (id && isSafeObjectKey(id) && !used.has(id)) return id;
    }
  }
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const candidate = `sug_${actor}_${ctx.session.state.nextSugId}`;
    ctx.session.state.nextSugId += 1;
    if (!used.has(candidate)) {
      return candidate;
    }
  }
  const safeActor = actor.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16);
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const nonce =
      globalThis.crypto?.randomUUID?.().replace(/-/g, '').slice(0, 12) ??
      `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const candidate = `sug_${safeActor}_${nonce}`;
    if (!used.has(candidate)) return candidate;
  }
  return `sug_${safeActor}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
};

const getTxSuggestions = (
  ctx: AuthoredTxContext,
  path: Path,
  root?: string
): SuggestionRecord[] => {
  const docRoot = normalizeRoot(root);
  return readSuggestionsFromValue(ctx.tx.getValue()).filter(
    (s) => normalizeRoot(s.root) === docRoot && pathEquals(s.path, path)
  );
};

const makeSugRecord = (
  ctx: AuthoredTxContext,
  actor: string,
  kind: 'delete' | 'insert',
  offset: number,
  path: Path,
  text: string,
  docRoot?: string,
  createdAt = nextMonotonicCreatedAt(ctx.session)
): SuggestionRecord => ({
  authorId: actor,
  createdAt,
  ...(ctx.txProposeData ? { data: cloneValue(ctx.txProposeData) } : {}),
  ...(ctx.txProposeGroupId ? { groupId: ctx.txProposeGroupId } : {}),
  id: makeSugId(ctx, actor),
  kind,
  offset,
  path: path.slice(),
  ...(docRoot !== undefined ? { root: docRoot } : {}),
  text,
});
const writeNewSug = (
  ctx: AuthoredTxContext,
  actor: string,
  kind: 'delete' | 'insert',
  offset: number,
  path: Path,
  text: string,
  docRoot?: string,
  createdAt?: number
) => {
  const rec = makeSugRecord(
    ctx,
    actor,
    kind,
    offset,
    path,
    text,
    docRoot,
    createdAt
  );
  ctx.session.allowInternalSuggestRecord = true;
  ctx.origSetRecord('suggestions', rec.id, rec);
  ctx.origSetRecord('authored-changes', rec.id, {
    author: actor,
    authorId: actor,
    change: rec.id,
    createdAt: rec.createdAt,
    ...(ctx.txProposeGroupId ? { groupId: ctx.txProposeGroupId } : {}),
    kind,
  });
};

export const recordTextInsert = (
  ctx: AuthoredTxContext,
  path: Path,
  offset: number,
  text: string,
  root?: string
) => {
  if (text.length === 0) return;
  const docRoot = normalizeRoot(root);
  const baseLeaf = getNodeAtDoc(ctx.session.host.getValue(), path, docRoot);
  if (!baseLeaf || !isTextNode(baseLeaf)) return;
  const baseText = baseLeaf.text;
  const actor = currentAuthorId(ctx.session);
  let baseOffset = Math.max(0, Math.min(offset, baseText.length));
  let forcedCreatedAt: number | undefined;
  if (ctx.session.state.viewMode === 'proposed' && !ctx.txProposeActive) {
    const resolved = resolveProposedInsertTarget(
      baseText,
      offset,
      getTxSuggestions(ctx, path, docRoot),
      actor
    );
    if (resolved.kind === 'inside-insert') {
      ctx.session.allowInternalSuggestRecord = true;
      ctx.origSetRecord('suggestions', resolved.target.id, {
        ...resolved.target,
        text:
          resolved.target.text.slice(0, resolved.innerOffset) +
          text +
          resolved.target.text.slice(resolved.innerOffset),
      });
      return;
    }
    if (resolved.kind === 'split-insert') {
      ctx.session.allowInternalSuggestRecord = true;
      ctx.origSetRecord('suggestions', resolved.target.id, {
        ...resolved.target,
        text: resolved.target.text.slice(0, resolved.innerOffset),
      });
      writeNewSug(
        ctx,
        actor,
        'insert',
        resolved.target.offset,
        path,
        text,
        docRoot
      );
      writeNewSug(
        ctx,
        resolved.target.authorId,
        'insert',
        resolved.target.offset,
        path,
        resolved.target.text.slice(resolved.innerOffset),
        docRoot
      );
      return;
    }
    if (resolved.kind === 'before-insert') {
      forcedCreatedAt = resolved.target.createdAt - 1;
    }
    ({ baseOffset } = resolved);
  }
  writeNewSug(
    ctx,
    actor,
    'insert',
    baseOffset,
    path,
    text,
    docRoot,
    forcedCreatedAt
  );
};

export const recordTextDelete = (
  ctx: AuthoredTxContext,
  path: Path,
  offset: number,
  length: number,
  root?: string
) => {
  if (length <= 0) return;
  const docRoot = normalizeRoot(root);
  const leaf = getNodeAtDoc(ctx.session.host.getValue(), path, docRoot);
  if (!leaf || !isTextNode(leaf)) return;
  const actor = currentAuthorId(ctx.session);

  if (ctx.session.state.viewMode === 'proposed' && !ctx.txProposeActive) {
    const plan = planProposedDeleteOps(
      leaf.text,
      offset,
      length,
      getTxSuggestions(ctx, path, docRoot)
    );
    for (const op of plan) {
      if (op.kind === 'shrink-insert') {
        ctx.session.allowInternalSuggestRecord = true;
        if (op.nextText.length === 0) {
          ctx.origDeleteRecord('suggestions', op.target.id);
          ctx.origDeleteRecord('authored-changes', op.target.id);
        } else {
          ctx.origSetRecord('suggestions', op.target.id, {
            ...op.target,
            text: op.nextText,
          });
        }
      } else {
        const removed = leaf.text.slice(op.baseStart, op.baseEnd);
        if (removed.length > 0) {
          writeNewSug(
            ctx,
            actor,
            'delete',
            op.baseStart,
            path,
            removed,
            docRoot
          );
        }
      }
    }
    return;
  }

  const removed = leaf.text.slice(offset, offset + length);
  if (removed.length > 0) {
    writeNewSug(ctx, actor, 'delete', offset, path, removed, docRoot);
  }
};

export const getTxSharedChangeId = (ctx: AuthoredTxContext): string => {
  if (!ctx.txSharedChangeId) {
    ctx.txSharedChangeId = ctx.txProposeGroupId ?? makeSugId(ctx);
  }
  return ctx.txSharedChangeId;
};
export const getTxIgnoreGridIds = (ctx: AuthoredTxContext): Set<string> => {
  const set = new Set<string>();
  if (ctx.txSharedChangeId) set.add(ctx.txSharedChangeId);
  if (ctx.txProposeGroupId) set.add(ctx.txProposeGroupId);
  return set;
};
export const mintBoundaryKey = (ctx: AuthoredTxContext): string => {
  const k = `k${ctx.session.state.nextSugId}`;
  ctx.session.state.nextSugId += 1;
  return k;
};

export const setAuthoredEntries = (
  ctx: AuthoredTxContext,
  path: Path,
  entries: ReadonlyArray<Record<string, unknown>>,
  docRoot: string | undefined
): void => {
  ctx.origSetNodeProps(path, { authored: toAuthoredProp(entries) }, docRoot);
};

export const appendAuthoredMark = (
  ctx: AuthoredTxContext,
  path: Path,
  node: Descendant,
  mark: Record<string, unknown>,
  docRoot: string | undefined
): void => {
  setAuthoredEntries(ctx, path, [...getAuthoredEntries(node), mark], docRoot);
};

export const consumeSuppressedPasteSplitIndex = (
  ctx: AuthoredTxContext,
  parentPath: Path,
  index: number
): number => {
  if (
    ctx.suppressedSplitForPaste &&
    pathEquals(ctx.suppressedSplitForPaste.parentPath, parentPath)
  ) {
    const targetIdx = ctx.suppressedSplitForPaste.leafIdx + 1;
    ctx.suppressedSplitForPaste = null;
    return targetIdx;
  }
  return index;
};

export const consumeActiveStoredMarks = (
  ctx: AuthoredTxContext
): Record<string, unknown> | null => {
  const active = readActiveStoredMarks(ctx);
  if (active !== null) {
    ctx.txStoredMarks = null;
    ctx.origSetStoredMarks(null);
  }
  return active;
};

export const appendJoinMark = (
  ctx: AuthoredTxContext,
  path: Path,
  node: Descendant,
  docRoot: string | undefined,
  forcedId?: string
): void => {
  appendAuthoredMark(
    ctx,
    path,
    node,
    makeInlineMark(ctx, 'join', undefined, forcedId, {
      key: mintBoundaryKey(ctx),
    }),
    docRoot
  );
};

export const setRedirectedCaret = (
  ctx: AuthoredTxContext,
  point: Point,
  docRoot: string | undefined,
  applyNow = false
): Point => {
  const sel = makeCollapsedTextSel(point, docRoot);
  ctx.redirectedSelection = sel;
  if (applyNow) ctx.origSetSelection(sel);
  return point;
};

export const makeInlineMark = (
  ctx: AuthoredTxContext,
  kind:
    | 'delete'
    | 'end'
    | 'format'
    | 'insert'
    | 'join'
    | 'reserve'
    | 'split'
    | 'unwrap'
    | 'update'
    | 'wrap',
  prev?: Readonly<Record<string, unknown>>,
  forcedId?: string,
  extra?: Readonly<Record<string, unknown>>
): Record<string, unknown> => {
  const author = currentAuthorId(ctx.session);
  const id = forcedId ?? ctx.txProposeGroupId ?? getTxSharedChangeId(ctx);
  const ts = nextMonotonicCreatedAt(ctx.session);
  return {
    at: ts,
    author,
    change: id,
    ...(ctx.txProposeData ? { data: cloneValue(ctx.txProposeData) } : {}),
    kind,
    ...(prev ? { prev: cloneValue(prev) } : {}),
    ...(extra ? cloneValue(extra) : {}),
  };
};

export const emitGridRefusal = (
  ctx: AuthoredTxContext,
  message: string
): null => {
  if (!ctx.txRefused) {
    ctx.txRefused = true;
    ctx.session.txRefusedAbort = true;
    emitRefusal(ctx.session, {
      code: 'unrepresentable',
      message,
      reasons: ['grid'],
    });
    const curSel = ctx.tx.selection();
    if (curSel) ctx.redirectedSelection = curSel;
  }
  return null;
};

export const readActiveStoredMarks = (
  ctx: AuthoredTxContext
): Record<string, unknown> | null => {
  if (ctx.txStoredMarks !== undefined) return ctx.txStoredMarks;
  const editorSession = getHostEditor(ctx.session)?.getSession() as
    | { readonly storedMarks?: Record<string, unknown> | null }
    | undefined;
  return sanitizeStoredMarks(editorSession?.storedMarks ?? null);
};

export const applySanitizedSetStoredMarks = (
  ctx: AuthoredTxContext,
  marks: Readonly<Record<string, unknown>> | null
): void => {
  const cleaned = sanitizeStoredMarks(marks);
  ctx.txStoredMarks = cleaned;
  ctx.origSetStoredMarks(cleaned);
};
