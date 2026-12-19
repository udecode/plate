import {
  captureTextQuoteAnchorInNodes,
  type Commit,
  type Descendant,
  type DocumentValue,
  type Editor as CoreEditor,
  ElementApi,
  type ElementNode,
  isElementNode,
  isSafeObjectKey,
  NodeApi,
  type NodeKey,
  type Path,
  PathApi,
  type Point,
  type Range as EditorRange,
  RangeApi,
  relocateTextQuoteAnchorInNodes,
  type Step,
  TextApi,
  type TextNode,
  type TextQuoteAnchor,
  type Transaction,
} from '../../core';
import { getRawDocumentValue } from '../../core/commit-pipeline';
import {
  getEditorViewAuthored,
  isEditorViewProposeOnly,
} from '../../core/editor-view';

export { ElementApi, NodeApi, PathApi, RangeApi, TextApi };

export type {
  CoreEditor as Editor,
  NodeKey,
  Path,
  Point,
  EditorRange,
  Step,
  TextQuoteAnchor,
  Transaction,
};

const INK_NANOID_ALPHABET =
  'useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict';

export const inkNanoid = (size = 21): string => {
  const bytes = new Uint8Array(size);
  const cryptoObj = (
    globalThis as {
      crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array };
    }
  ).crypto;
  if (cryptoObj?.getRandomValues) {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < size; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let id = '';
  for (let i = 0; i < size; i++) {
    id += INK_NANOID_ALPHABET[bytes[i] & 63];
  }
  return id;
};

type Node = Descendant;
type Element = ElementNode;
export type NodeEntry<T extends Node = Node> = readonly [T, Path];
type EditorCommit = Commit;
type EditorDocumentValue = DocumentValue;
type RuntimeAnyEditor = CoreEditor;
export type {
  Commit as EditorCommit,
  CoreEditor as RuntimeAnyEditor,
  Descendant as Node,
  DocumentValue as EditorDocumentValue,
  ElementNode as Element,
  TextNode as Text,
};
export type EditorCoreStateView = Readonly<{
  nodes: CoreEditor['read']['nodes'];
  schema: InkSchemaLike;
  value: () => DocumentValue;
}>;
export type EditorUpdatePolicy = Readonly<{
  history?: 'isolate' | 'merge' | 'push' | 'skip';
}>;

export type TextQuoteSelector = Readonly<{
  exact: string;
  prefix?: string;
  suffix?: string;
}>;

export type RelativeAnchorOffset = Readonly<{
  dx: number;
  dy: number;
  textAnchor: TextQuoteAnchor | TextQuoteSelector;
}>;

export type InkSchemaLike = Readonly<{
  identity?: () => object;
  isInline: (node: any) => boolean;
  isObject?: (node: any) => boolean;
  isVoid: (node: any) => boolean;
  property?: (query: any) => any;
}>;

export type RecordSetVersion = Readonly<Record<string, unknown>> | undefined;

export const schemaIsInline = (schema: InkSchemaLike, node: Node): boolean =>
  isElementNode(node) && Boolean(schema.isInline(node));

export const schemaIsVoid = (schema: InkSchemaLike, node: Node): boolean =>
  isElementNode(node) && Boolean(schema.isVoid(node));

export const schemaIsObject = (schema: InkSchemaLike, node: Node): boolean =>
  isElementNode(node) && Boolean(schema.isObject?.(node));

export const getActiveEditorUpdateId = (
  _editor: RuntimeAnyEditor
): string | undefined => undefined;

export const readEditorAuthor = (editor: RuntimeAnyEditor): string =>
  (typeof editor.userId === 'string' && editor.userId.length > 0
    ? editor.userId
    : undefined) ?? 'local';

export const getInternalEditorRuntimeOwner = (
  editor: RuntimeAnyEditor
): CoreEditor => {
  let cur: unknown = editor;

  for (let depth = 0; depth < 8; depth += 1) {
    if (
      cur &&
      typeof cur === 'object' &&
      'editor' in cur &&
      (cur as { readonly editor?: unknown }).editor &&
      (cur as { readonly editor?: unknown }).editor !== cur
    ) {
      cur = (cur as { readonly editor: unknown }).editor;
    } else {
      break;
    }
  }

  return cur as CoreEditor;
};

export const getValueRecords = (
  value: unknown
): Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const recs = (value as { readonly records?: unknown }).records;

  return recs && typeof recs === 'object'
    ? (recs as Readonly<Record<string, Readonly<Record<string, unknown>>>>)
    : undefined;
};

export const getRecordSetVersion = (
  records: Readonly<Record<string, unknown>> | undefined,
  set: string
): RecordSetVersion => {
  if (!records || !Object.hasOwn(records, set)) return undefined;
  const col = records[set];

  return col && typeof col === 'object'
    ? (col as Readonly<Record<string, unknown>>)
    : undefined;
};

export const readRecord = (
  setVersion: RecordSetVersion,
  id: string
): Readonly<Record<string, unknown>> | undefined => {
  if (!setVersion || !Object.hasOwn(setVersion, id)) return undefined;
  const value = setVersion[id];

  return value && typeof value === 'object'
    ? (value as Readonly<Record<string, unknown>>)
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

export const getSnapshotVersion = (editor: RuntimeAnyEditor): number => {
  try {
    return editor.read.version();
  } catch {
    return 0;
  }
};

export const getEditorCommitValue = (
  commit: EditorCommit,
  which: 'after' | 'before' = 'after'
): EditorDocumentValue => (which === 'before' ? commit.before : commit.after);

export const readCommitNodeKeys = (commit: EditorCommit): readonly NodeKey[] =>
  commit.changed?.nodeKeys?.() ?? [];

export const readCommitPaths = (
  commit: EditorCommit,
  root?: string
): readonly Path[] => {
  const out: Path[] = [];

  for (const step of commit.steps ?? []) {
    if (
      'root' in step &&
      step.root !== root &&
      !(root === 'main' && step.root === undefined)
    ) {
      continue;
    }
    if (
      step.kind === 'spliceText' ||
      step.kind === 'spliceChildren' ||
      step.kind === 'splitNode' ||
      step.kind === 'joinNodes' ||
      step.kind === 'setProps' ||
      step.kind === 'setLeafMarks'
    ) {
      out.push(step.path);
    } else if (step.kind === 'moveNode') {
      out.push(step.from, step.to);
    }
  }

  return out;
};

const STORED_AUTHORED_READ_DEPTH = new WeakMap<CoreEditor, number>();

function isInStoredAuthoredRead(editor: RuntimeAnyEditor): boolean {
  return (
    (STORED_AUTHORED_READ_DEPTH.get(editor) ?? 0) > 0 ||
    (STORED_AUTHORED_READ_DEPTH.get(getInternalEditorRuntimeOwner(editor)) ??
      0) > 0
  );
}

function findElementByIdInNodes(
  nodes: readonly Descendant[],
  id: string,
  prefix: Path = []
): Readonly<{ node: Element; path: Path }> | undefined {
  for (let i = 0; i < nodes.length; i += 1) {
    const child = nodes[i];
    if (!isElementNode(child)) continue;
    const path = [...prefix, i];
    if (child.id === id) return { node: child, path };
    const nested = findElementByIdInNodes(child.children, id, path);
    if (nested) return nested;
  }
  return undefined;
}

export const readShownDocument = (
  editor: RuntimeAnyEditor
): EditorDocumentValue =>
  isInStoredAuthoredRead(editor)
    ? getRawDocumentValue(getInternalEditorRuntimeOwner(editor))
    : editor.read.value();

export const readShownRecords = (
  editor: RuntimeAnyEditor
): Readonly<Record<string, Readonly<Record<string, unknown>>>> =>
  isInStoredAuthoredRead(editor)
    ? (getRawDocumentValue(getInternalEditorRuntimeOwner(editor)).records ?? {})
    : editor.read.records();

export const readShownElementById = (
  editor: RuntimeAnyEditor,
  id: string
):
  | Readonly<{
      element: Element;
      key: NodeKey;
      node: Element;
      path: Path;
    }>
  | undefined => {
  if (isInStoredAuthoredRead(editor)) {
    const owner = getInternalEditorRuntimeOwner(editor);
    const rawDoc = getRawDocumentValue(owner);
    const hit = findElementByIdInNodes(rawDoc.children, id);
    if (!hit) return undefined;
    const shown = editor.read.nodes.byId(id);
    const key =
      shown?.key ?? owner.read.key(hit.node) ?? owner.read.key(hit.path) ?? id;
    return {
      element: hit.node,
      key,
      node: hit.node,
      path: hit.path,
    };
  }
  const found = editor.read.nodes.byId(id);

  if (!found || !isElementNode(found.node)) return undefined;

  return {
    element: found.node,
    key: found.key,
    node: found.node,
    path: found.path,
  };
};

export const readShownPreview = (
  editor: RuntimeAnyEditor
): 'accepted' | 'proposed' | undefined => {
  try {
    const viewAuthored = getEditorViewAuthored(editor);

    if (
      viewAuthored?.preview === 'accepted' ||
      viewAuthored?.preview === 'proposed'
    ) {
      return viewAuthored.preview;
    }
    const authored = editor.plugin({ key: 'authored' } as any) as {
      readonly installed?: boolean;
      readonly read?: { readonly view?: () => { readonly preview?: unknown } };
    };
    const preview = authored?.installed
      ? authored.read?.view?.()?.preview
      : undefined;

    return preview === 'accepted' || preview === 'proposed'
      ? preview
      : undefined;
  } catch {
    return undefined;
  }
};

export const isProposeOnlyView = (editor: RuntimeAnyEditor): boolean => {
  try {
    return isEditorViewProposeOnly(editor);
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

export const isEditorDraftView = (editor: RuntimeAnyEditor): boolean => {
  try {
    if (isEditorViewProposeOnly(editor)) return true;
    const viewAuthored = getEditorViewAuthored(editor);
    if (
      viewAuthored?.preview === 'accepted' ||
      viewAuthored?.preview === 'proposed'
    ) {
      return true;
    }
    const inst = getInternalEditorRuntimeOwner(editor).plugin({
      key: 'authored',
    } as any) as {
      readonly api?: {
        readonly mode?: () => unknown;
        readonly view?: () => { readonly preview?: unknown };
      };
      readonly installed?: boolean;
      readonly read?: {
        readonly mode?: () => unknown;
        readonly view?: () => { readonly preview?: unknown };
      };
    };
    if (!inst?.installed) return false;
    const mode = inst.read?.mode?.() ?? inst.api?.mode?.();
    if (mode === 'suggesting') return true;
    const preview = (inst.read?.view?.() ?? inst.api?.view?.())?.preview;
    return preview === 'accepted' || preview === 'proposed';
  } catch {
    return false;
  }
};

export const readAuthoredChangeBridge = (
  editor: RuntimeAnyEditor
):
  | Readonly<{
      outcome: (
        changeId: string
      ) => 'accepted' | 'pending' | 'rejected' | undefined;
    }>
  | undefined => {
  try {
    const owner = getInternalEditorRuntimeOwner(editor);
    const inst = owner.plugin({ key: 'authored' } as any) as {
      readonly api?: { readonly outcome?: (id: string) => unknown };
      readonly installed?: boolean;
      readonly read?: { readonly outcome?: (id: string) => unknown };
    };
    const outcomeFn = inst?.installed
      ? (inst.read?.outcome ?? inst.api?.outcome)
      : undefined;
    const rawRecords = getRawDocumentValue(owner).records;
    const hasVerdictRecords = Boolean(
      rawRecords &&
      typeof rawRecords === 'object' &&
      (Object.hasOwn(rawRecords, 'authored-verdicts') ||
        Object.hasOwn(rawRecords, 'authored-outcomes'))
    );
    if (!outcomeFn && !hasVerdictRecords) return undefined;
    return {
      outcome: (changeId: string) => {
        const direct = outcomeFn
          ? normalizeOutcomeValue(outcomeFn(changeId))
          : undefined;
        if (direct !== undefined) return direct;
        if (!isSafeObjectKey(changeId)) return undefined;
        const recs = getRawDocumentValue(owner).records;
        if (!recs || typeof recs !== 'object') return undefined;
        for (const colKey of ['authored-verdicts', 'authored-outcomes']) {
          if (!Object.hasOwn(recs, colKey)) continue;
          const bucket = recs[colKey];
          if (
            bucket &&
            typeof bucket === 'object' &&
            Object.hasOwn(bucket, changeId)
          ) {
            const parsed = normalizeOutcomeValue(
              (bucket as Record<string, unknown>)[changeId]
            );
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
  editor: RuntimeAnyEditor
): 'edit' | 'read' | 'suggest' | undefined => {
  try {
    const owner = getInternalEditorRuntimeOwner(editor);
    const syncInst = owner.plugin({ key: 'sync' } as any) as {
      readonly api?: { readonly status?: () => { readonly access?: unknown } };
      readonly installed?: boolean;
      readonly read?: { readonly status?: () => { readonly access?: unknown } };
    };
    if (!syncInst?.installed) return undefined;
    const status = syncInst.api?.status?.() ?? syncInst.read?.status?.();
    const access = status?.access;
    return access === 'edit' || access === 'read' || access === 'suggest'
      ? access
      : undefined;
  } catch {
    return undefined;
  }
};

export const withStoredAuthoredRead = <T>(
  editor: RuntimeAnyEditor,
  fn: () => T
): T => {
  const prev = STORED_AUTHORED_READ_DEPTH.get(editor) ?? 0;
  STORED_AUTHORED_READ_DEPTH.set(editor, prev + 1);
  try {
    return fn();
  } finally {
    if (prev <= 0) {
      STORED_AUTHORED_READ_DEPTH.delete(editor);
    } else {
      STORED_AUTHORED_READ_DEPTH.set(editor, prev);
    }
  }
};

export const isRelativeAnchorOffset = (
  value: unknown
): value is RelativeAnchorOffset =>
  Boolean(
    value &&
    typeof value === 'object' &&
    'dx' in value &&
    'dy' in value &&
    'textAnchor' in value
  );

export const captureTextQuoteAnchor = (
  editor: RuntimeAnyEditor,
  range: EditorRange
): TextQuoteAnchor | null => {
  const base = captureTextQuoteAnchorInNodes(editor.read.children(), range);

  if (!base) return null;

  return {
    ...base,
    quote: {
      exact: base.exact ?? '',
      prefix: base.prefix,
      suffix: base.suffix,
    },
  };
};

export const relocateTextQuoteAnchor = (
  editor: RuntimeAnyEditor,
  anchor: TextQuoteAnchor | TextQuoteSelector,
  _options?: Record<string, unknown>
):
  | Readonly<{ range: EditorRange; status: 'exact' | 'fuzzy' }>
  | Readonly<{ range?: undefined; status: 'orphaned' }> => {
  const normalized: TextQuoteAnchor =
    'exact' in anchor
      ? ({
          exact: anchor.exact,
          ...(anchor.prefix !== undefined ? { prefix: anchor.prefix } : {}),
          ...(anchor.suffix !== undefined ? { suffix: anchor.suffix } : {}),
        } as TextQuoteAnchor)
      : anchor;
  const res = relocateTextQuoteAnchorInNodes(
    editor.read.children(),
    normalized
  );

  if ((res.status === 'found' || res.status === 'exact') && res.range) {
    return { range: res.range, status: 'exact' };
  }
  if (res.status === 'fuzzy' && res.range) {
    return { range: res.range, status: 'fuzzy' };
  }

  return { status: 'orphaned' };
};
