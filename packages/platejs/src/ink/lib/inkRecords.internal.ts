import {
  AuthoredPolicyPort,
  SyncPolicyPort,
  hasPlugin,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  recordDelete,
  type Descendant,
  type Editor,
  type Transaction,
} from '../../core';
import {
  getRawDocumentValue,
  unwrapParentEditor,
} from '../../core/commit-pipeline';
import {
  getEditorViewAuthored,
  isEditorViewProposeOnly,
} from '../../core/scope';
import { getActiveViewCaretActor } from '../../core/view-carets';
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

export type InkSchemaLike = Readonly<{
  identity?: () => object;
  isInline: (node: any) => boolean;
  isObject?: (node: any) => boolean;
  isVoid: (node: any) => boolean;
  property?: (query: any) => any;
}>;

export type RecordSetVersion = Readonly<Record<string, unknown>> | undefined;

export const schemaIsInline = (
  schema: InkSchemaLike,
  node: Descendant
): boolean => isElementNode(node) && Boolean(schema.isInline(node));

export const schemaIsVoid = (
  schema: InkSchemaLike,
  node: Descendant
): boolean => isElementNode(node) && Boolean(schema.isVoid(node));

export const schemaIsObject = (
  schema: InkSchemaLike,
  node: Descendant
): boolean => isElementNode(node) && Boolean(schema.isObject?.(node));

export const getInternalEditorRuntimeOwner = (editor: Editor): Editor => {
  let cur: unknown = unwrapParentEditor(editor);
  for (let depth = 0; depth < 8; depth += 1) {
    const next =
      cur && typeof cur === 'object' && 'editor' in cur
        ? (cur as { readonly editor?: unknown }).editor
        : undefined;
    if (!next || next === cur) break;
    cur = next;
  }
  return cur as Editor;
};

const inkActor = (editor: Editor) =>
  editor === getInternalEditorRuntimeOwner(editor)
    ? getActiveViewCaretActor(editor)
    : editor;

export const readEditorAuthor = (editor: Editor): string =>
  inkActor(editor).userId || 'local';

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
  editor: Editor
): 'accepted' | 'proposed' | undefined => {
  try {
    return (
      getEditorViewAuthored(editor)?.preview ??
      editor.getPort(AuthoredPolicyPort)?.getView().preview
    );
  } catch {
    return undefined;
  }
};

export const isProposeOnlyView = (editor: Editor): boolean => {
  try {
    return isEditorViewProposeOnly(inkActor(editor));
  } catch {
    return false;
  }
};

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
    const owner = getInternalEditorRuntimeOwner(editor);
    const hasAuthored = hasPlugin(owner, 'authored');
    const rawRecords = getRawDocumentValue(owner).records;
    if (
      !hasAuthored &&
      !(
        rawRecords &&
        (Object.hasOwn(rawRecords, 'authored-verdicts') ||
          Object.hasOwn(rawRecords, 'authored-outcomes'))
      )
    ) {
      return undefined;
    }
    return {
      outcome: (changeId: string) => {
        const port = owner.getPort(AuthoredPolicyPort) as
          | {
              readonly reviewBridge?: {
                readonly outcome?: (id: string) => unknown;
              };
            }
          | undefined;
        const direct = hasAuthored
          ? normalizeOutcomeValue(port?.reviewBridge?.outcome?.(changeId))
          : undefined;
        if (direct !== undefined || !isSafeObjectKey(changeId)) return direct;
        const recs = getRawDocumentValue(owner).records;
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
): 'edit' | 'read' | 'suggest' | undefined => {
  try {
    const syncPort =
      getInternalEditorRuntimeOwner(editor).getPort(SyncPolicyPort);
    if (!syncPort) return undefined;
    const access = syncPort.getActorAccess?.();
    if (access === 'edit' || access === 'read' || access === 'suggest') {
      return access;
    }
    return syncPort.isReadOnly() ? 'read' : 'edit';
  } catch {
    return undefined;
  }
};

export const COPIES = 'ink-copies';
export const DIGITIZED = 'ink-digitized';
export const MARKS = 'ink-marks';
export const ROUNDS = 'ink-rounds';

export type SavedRecord = Readonly<Record<string, unknown>>;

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

export const isTextBlock = (schema: InkSchemaLike, node: Descendant): boolean =>
  isElementNode(node) &&
  !schema.isInline(node) &&
  !schema.isVoid(node) &&
  !schema.isObject?.(node) &&
  node.children.every((child) => isTextNode(child) || schema.isInline(child));

export const isVoidOrObjectBlock = (
  schema: InkSchemaLike,
  node: Descendant
): boolean =>
  isElementNode(node) &&
  !schema.isInline(node) &&
  (schema.isVoid(node) || Boolean(schema.isObject?.(node)));

export const isLeafInkBlock = (
  schema: InkSchemaLike,
  node: Descendant
): boolean => isVoidOrObjectBlock(schema, node) || isTextBlock(schema, node);

export const isLiveVoidBlock = (
  schema: InkSchemaLike,
  node: Descendant | null | undefined,
  savedVoids: string | undefined,
  liveVoids: () => string | undefined
): boolean =>
  Boolean(node) &&
  isVoidOrObjectBlock(schema, node as Descendant) &&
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
  const store = getValueRecords(tx.getValue());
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
