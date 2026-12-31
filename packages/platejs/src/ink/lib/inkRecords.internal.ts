import {
  byId,
  contributionFacet,
  type Doc,
  type DocumentJSON,
  type Editor,
  type EditorState,
  type ElementNode,
  hasPlugin,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type NodeKey,
  type Reader,
  type Receipt,
  recordDelete,
  stateOf,
  type Step,
  type Transaction,
} from '../../core';
import type { InkDigitizedMeta, InkViewState } from '../types';

export function createInitialInkViewState(): InkViewState {
  return {
    digitizedMode: 'hide',
    fingerDraws: false,
    hidden: false,
    hiddenAuthors: [],
    picked: [],
    printInk: true,
    replaying: false,
    ruler: { angle: 0, visible: false, x: 260, y: 180 },
    tool: null,
  };
}

export type InkPath = readonly number[];
export type InkSchemaLike = EditorState['schema'];
export type RecordSetVersion = Readonly<Record<string, unknown>> | undefined;
export type SavedRecord = Readonly<Record<string, unknown>>;

const isSafeObjectKey = (key: string): boolean =>
  key !== '__proto__' && key !== 'constructor' && key !== 'prototype';

const isPlainRecord = (
  value: unknown
): value is Readonly<Record<string, unknown>> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

export const isSafeStructuredValue = (
  value: unknown,
  maxDepth = 64,
  maxNodes = 100_000,
  allowUndefined = false
): boolean => {
  let visited = 0;
  const walk = (item: unknown, depth: number): boolean => {
    if (depth > maxDepth) return false;
    visited += 1;
    if (visited > maxNodes) return false;
    if (item === null) return true;
    if (item === undefined) return allowUndefined;
    const kind = typeof item;
    if (kind === 'string' || kind === 'boolean') return true;
    if (kind === 'number') return Number.isFinite(item);
    if (kind !== 'object') return false;
    if (Array.isArray(item)) {
      return item.every((child) => walk(child, depth + 1));
    }
    if (!isPlainRecord(item)) return false;
    for (const [key, child] of Object.entries(item)) {
      if (!isSafeObjectKey(key)) return false;
      if (child === undefined && !allowUndefined) return false;
      if (!walk(child, depth + 1)) return false;
    }
    return true;
  };
  return walk(value, 0);
};

export const collectNodeText = (node: NodeJSON): string => {
  if (isTextNode(node)) return node.text;
  let out = '';
  for (const child of node.children) out += collectNodeText(child);
  return out;
};

export const pathCompare = (a: InkPath, b: InkPath): number => {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return a.length - b.length;
};

export const pathEquals = (a: InkPath, b: InkPath): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

export const pathIsAncestor = (ancestor: InkPath, path: InkPath): boolean =>
  ancestor.length < path.length && ancestor.every((v, i) => v === path[i]);

export const pathIsDescendant = (path: InkPath, ancestor: InkPath): boolean =>
  pathIsAncestor(ancestor, path);

export const pathNext = (path: InkPath): InkPath => {
  if (path.length === 0) return [];
  const last = path.at(-1);
  return last === undefined ? [] : [...path.slice(0, -1), last + 1];
};

const docJsonCache = new WeakMap<Doc, DocumentJSON>();

export const docValueOf = (reader: Reader): DocumentJSON => {
  const { doc } = stateOf(reader);
  let json = docJsonCache.get(doc);
  if (!json) {
    json = doc.toJSON();
    docJsonCache.set(doc, json);
  }
  return json;
};

type CachedRecords = {
  doc: Doc;
  records: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
};

const shownRecordCache = new WeakMap<object, CachedRecords>();

export const readShownRecords = (
  editor: Editor
): Readonly<Record<string, Readonly<Record<string, unknown>>>> => {
  const owner = getInternalEditorRuntimeOwner(editor);
  const { doc } = editor.state;
  const hit = shownRecordCache.get(owner);
  if (hit && hit.doc === doc) return hit.records;
  const records = docValueOf(editor).records ?? {};
  shownRecordCache.set(owner, { doc, records });
  return records;
};

export const advanceShownRecords = (
  editor: Editor,
  receipt: Receipt,
  allSteps: readonly Step[]
): boolean => {
  const owner = getInternalEditorRuntimeOwner(editor);
  const isCheckpoint =
    receipt.changes.length === 0 && receipt.change.steps.length === 0;
  const hasRecordStep = allSteps.some((step) => step.kind === 'record');

  if (isCheckpoint || hasRecordStep) {
    shownRecordCache.delete(owner);
    return hasRecordStep;
  }

  const cachedRec = shownRecordCache.get(owner);
  if (cachedRec) {
    if (cachedRec.doc === receipt.before.doc) {
      cachedRec.doc = receipt.after.doc;
    } else if (cachedRec.doc !== receipt.after.doc) {
      shownRecordCache.delete(owner);
    }
  }
  return false;
};

export const findBlockById = (
  reader: Reader,
  id: string,
  root?: string
):
  | Readonly<{
      element: ElementNode;
      key: NodeKey;
      node: ElementNode;
      path: InkPath;
      root?: string;
    }>
  | undefined => {
  const { doc } = stateOf(reader);
  const tryRoot = (targetRoot?: string) => {
    const key = byId(reader, id, targetRoot);
    if (!key) return undefined;
    const hit = doc.node(key);
    if (!hit || !isElementNode(hit.value)) return undefined;
    const resolved = doc.path(hit.at);
    return {
      element: hit.value,
      key,
      node: hit.value,
      path: resolved?.path ?? [],
      ...(targetRoot !== undefined ? { root: targetRoot } : {}),
    };
  };
  if (root !== undefined) return tryRoot(root);
  const inMain = tryRoot(undefined);
  if (inMain) return inMain;
  for (const r of doc.roots()) {
    const inRoot = tryRoot(r);
    if (inRoot) return inRoot;
  }
  return undefined;
};

export const schemaIsInline = (
  schema: InkSchemaLike,
  node: NodeJSON
): boolean => isElementNode(node) && Boolean(schema.nodes[node.type]?.inline);

export const schemaIsVoid = (schema: InkSchemaLike, node: NodeJSON): boolean =>
  isElementNode(node) && Boolean(schema.nodes[node.type]?.void);

export const schemaIsObject = (
  _schema: InkSchemaLike,
  _node: NodeJSON
): boolean => false;

export const getInternalEditorRuntimeOwner = (editor: Editor): Editor => editor;

export const readEditorAuthor = (editor: Editor): string =>
  editor.userId || 'local';

export const getValueRecords = (
  value: unknown
): Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined => {
  const recs =
    value && typeof value === 'object'
      ? (value as { readonly records?: unknown }).records
      : undefined;
  return recs && typeof recs === 'object'
    ? (recs as Readonly<Record<string, Readonly<Record<string, unknown>>>>)
    : undefined;
};

export const readRecord = (
  records: Readonly<Record<string, unknown>> | undefined,
  set: string
): RecordSetVersion => {
  const col = records && Object.hasOwn(records, set) ? records[set] : undefined;
  return col && typeof col === 'object'
    ? (col as Readonly<Record<string, unknown>>)
    : undefined;
};

export const recordSetChanges = (
  previous: RecordSetVersion | null,
  next: RecordSetVersion | null
): readonly string[] => {
  const prev = previous ?? undefined;
  const cur = next ?? undefined;
  if (prev === cur) return [];
  const changed: string[] = [];
  if (cur) {
    for (const id of Object.keys(cur)) {
      if (!prev || prev[id] !== cur[id]) changed.push(id);
    }
  }
  if (prev) {
    for (const id of Object.keys(prev)) {
      if (!cur || !Object.hasOwn(cur, id)) changed.push(id);
    }
  }
  return changed;
};

export const readShownPreview = (
  _editor: Editor
): 'accepted' | 'proposed' | undefined => undefined;

export const isProposeOnlyView = (_editor: Editor): boolean => false;

const normalizeOutcomeValue = (
  raw: unknown
): 'accepted' | 'pending' | 'rejected' | undefined => {
  if (raw === 'accepted' || raw === 'accept') return 'accepted';
  if (raw === 'rejected' || raw === 'reject') return 'rejected';
  if (raw === 'pending') return 'pending';
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    return (
      normalizeOutcomeValue(rec.outcome) ??
      normalizeOutcomeValue(rec.verdict) ??
      normalizeOutcomeValue(rec.status) ??
      normalizeOutcomeValue(rec.action) ??
      normalizeOutcomeValue(rec.decision)
    );
  }
  return undefined;
};

const readAuthoredChangeBridge = (
  editor: Editor
):
  | Readonly<{
      outcome: (
        changeId: string
      ) => 'accepted' | 'pending' | 'rejected' | undefined;
    }>
  | undefined => {
  try {
    const contributions = editor.plugins.getFacet(contributionFacet);
    for (const entry of contributions) {
      if (entry.id !== 'authored.changes') continue;
      const provided =
        typeof entry.value === 'function'
          ? (
              entry.value as (ed: Editor) => Readonly<{
                outcome?: (changeId: string) => unknown;
              }>
            )(editor)
          : (entry.value as Readonly<{
              outcome?: (changeId: string) => unknown;
            }>);
      if (typeof provided?.outcome === 'function') {
        return {
          outcome: (changeId: string) =>
            normalizeOutcomeValue(provided.outcome?.(changeId)),
        };
      }
    }
    const hasAuthored = hasPlugin(editor, 'authored');
    const rawRecords = readShownRecords(editor);
    if (
      !hasAuthored &&
      !(
        Object.hasOwn(rawRecords, 'authored-verdicts') ||
        Object.hasOwn(rawRecords, 'authored-outcomes')
      )
    ) {
      return undefined;
    }
    return {
      outcome: (changeId: string) => {
        if (!isSafeObjectKey(changeId)) return undefined;
        const recs = readShownRecords(editor);
        for (const colKey of ['authored-verdicts', 'authored-outcomes']) {
          const bucket = readRecord(recs, colKey);
          if (bucket && Object.hasOwn(bucket, changeId)) {
            const parsed = normalizeOutcomeValue(bucket[changeId]);
            if (parsed !== undefined) return parsed;
          }
        }
        return undefined;
      },
    };
  } catch {
    return undefined;
  }
};

export const readEditorSyncAccess = (
  editor: Editor
): 'edit' | 'read' | 'suggest' | undefined =>
  editor.readOnly ? 'read' : undefined;

export const COPIES = 'ink-copies';
export const DIGITIZED = 'ink-digitized';
export const MARKS = 'ink-marks';
export const ROUNDS = 'ink-rounds';

export const recordSetIds = (version: RecordSetVersion) =>
  version ? Object.keys(version) : [];

export const copiesOf = ({ copies }: SavedRecord) => {
  const ids = typeof copies === 'string' ? copies.split(' ') : [];

  return ids.length > 0 && ids.every((id) => id !== '') ? ids : null;
};

export const cached = <K extends object, V>(
  map: WeakMap<K, V>,
  key: K,
  make: () => V
) => {
  let value = map.get(key);

  if (!value) map.set(key, (value = make()));

  return value;
};

export const isTextBlock = (schema: InkSchemaLike, node: NodeJSON): boolean =>
  isElementNode(node) &&
  !schemaIsInline(schema, node) &&
  !schemaIsVoid(schema, node) &&
  !schemaIsObject(schema, node) &&
  node.children.every(
    (child) => isTextNode(child) || schemaIsInline(schema, child)
  );

export const isVoidOrObjectBlock = (
  schema: InkSchemaLike,
  node: NodeJSON
): boolean =>
  isElementNode(node) &&
  !schemaIsInline(schema, node) &&
  (schemaIsVoid(schema, node) || schemaIsObject(schema, node));

export const isLeafInkBlock = (
  schema: InkSchemaLike,
  node: NodeJSON
): boolean => isVoidOrObjectBlock(schema, node) || isTextBlock(schema, node);

export const isLiveVoidBlock = (
  schema: InkSchemaLike,
  node: NodeJSON | null | undefined,
  savedVoids: string | undefined,
  liveVoids: () => string | undefined
): boolean =>
  Boolean(node) &&
  isVoidOrObjectBlock(schema, node as NodeJSON) &&
  (savedVoids === undefined || liveVoids() === savedVoids);

export const stringListOf = (value: unknown): readonly string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const ids = new Set<string>();
  for (const id of value) if (typeof id === 'string' && id) ids.add(id);
  return ids.size ? Object.freeze([...ids]) : undefined;
};

const isChangeLinkedMeta = (meta: InkDigitizedMeta | undefined): boolean =>
  Boolean(meta?.changeIds?.length && !meta.threadIds?.length);

const extractDigitizedMeta = (
  record: SavedRecord | InkDigitizedMeta,
  mutable = false
): Record<string, unknown> & InkDigitizedMeta => {
  const changeIds = stringListOf(record.changeIds);
  const threadIds = stringListOf(record.threadIds);

  return {
    ...(typeof record.at === 'number' && Number.isFinite(record.at)
      ? { at: record.at }
      : {}),
    ...(typeof record.by === 'string' && record.by.length > 0
      ? { by: record.by }
      : {}),
    ...(changeIds ? { changeIds: mutable ? [...changeIds] : changeIds } : {}),
    ...(typeof record.roundId === 'string' && record.roundId.length > 0
      ? { roundId: record.roundId }
      : {}),
    ...(threadIds ? { threadIds: mutable ? [...threadIds] : threadIds } : {}),
  };
};

export const normalizeDigitizedMeta = (
  meta: InkDigitizedMeta
): Readonly<Record<string, unknown>> => extractDigitizedMeta(meta, true);

const decodeDigitizedMeta = (
  record: SavedRecord | undefined
): InkDigitizedMeta | undefined =>
  record ? Object.freeze(extractDigitizedMeta(record)) : undefined;

const changeLinkedDigitizedCache = new WeakMap<
  NonNullable<RecordSetVersion>,
  boolean
>();

export const hasChangeLinkedDigitized = (
  digitized: RecordSetVersion
): boolean => {
  if (!digitized) return false;
  const hit = changeLinkedDigitizedCache.get(digitized);

  if (hit !== undefined) return hit;

  const linked = recordSetIds(digitized).some((id) =>
    isChangeLinkedMeta(decodeDigitizedMeta(readRecord(digitized, id)))
  );

  changeLinkedDigitizedCache.set(digitized, linked);

  return linked;
};

export const readEffectiveDigitized = (
  editor: Editor,
  digitized: RecordSetVersion | undefined,
  id: string
): InkDigitizedMeta | undefined => {
  const meta = decodeDigitizedMeta(readRecord(digitized, id));

  if (meta?.changeIds && isChangeLinkedMeta(meta)) {
    const bridge = readAuthoredChangeBridge(editor);

    if (
      bridge &&
      meta.changeIds.every((cid) => bridge.outcome(cid) === 'rejected')
    ) {
      return undefined;
    }
  }

  return meta;
};

export const canRemoveMarkAuthor = (
  editor: Editor,
  author: unknown
): boolean => {
  const access = readEditorSyncAccess(editor);
  if (access === 'read') return false;
  return (
    (!isProposeOnlyView(editor) && access !== 'suggest') ||
    (typeof author === 'string' && author === readEditorAuthor(editor))
  );
};

export const referencedCopyIds = (marks: RecordSetVersion | undefined) => {
  const referenced = new Set<string>();

  if (!marks) return referenced;
  for (const markId of recordSetIds(marks)) {
    const rec = readRecord(marks, markId);

    if (!rec) continue;
    for (const copyId of copiesOf(rec) ?? []) referenced.add(copyId);
  }

  return referenced;
};

export const pruneUnreferencedCopies = (
  tx: Transaction,
  candidates?: Iterable<string>
) => {
  const store = getValueRecords(docValueOf(tx));
  const finalCopies = readRecord(store, COPIES);

  if (!finalCopies) return;

  const referenced = referencedCopyIds(readRecord(store, MARKS));

  for (const copyId of candidates ?? recordSetIds(finalCopies)) {
    if (
      !referenced.has(copyId) &&
      readRecord(finalCopies, copyId) !== undefined
    ) {
      recordDelete(tx, COPIES, copyId);
    }
  }
};
