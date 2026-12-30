import type { ElementNode, TextNode } from '../core';
import {
  cloneRecordSet,
  cloneValue,
  type Descendant,
  type DocumentValue,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  sameValue,
} from './detached.internal';
import {
  fnv1a64,
  isPlainRecord,
  readNamedRootChildren,
} from './envelope.internal';
import type { MigrationSchema } from './schema-plugins.internal';
import {
  computeDocumentChange,
  type StructuralDocumentChange,
} from './selection.internal';

export type AuthoredMark = Readonly<{
  at?: number;
  author: string;
  authorId?: string;
  change?: string;
  createdAt?: number;
  groupId?: string;
  id?: string;
  key?: string;
  kind: 'delete' | 'format' | 'insert' | 'join' | 'split' | 'unwrap' | 'update';
  move?: string;
}>;

type AuthoredDocumentProjection = Readonly<{
  diagnostics: ReadonlyArray<
    Readonly<{
      code?: string;
      message: string;
      severity?: 'error' | 'info' | 'warning';
    }>
  >;
  document: DocumentValue & {
    readonly children: readonly ElementNode[];
    readonly roots?: Readonly<Record<string, readonly ElementNode[]>>;
  };
  ok: boolean;
}>;

type DocumentMigrationAuthored = Readonly<{
  pending: (document: DocumentValue) => number;
  projectDecided: (
    document: DocumentValue,
    projection: 'accepted'
  ) => AuthoredDocumentProjection;
  repair: (document: DocumentValue) => DocumentValue;
  repairWithChange: (
    document: DocumentValue,
    options?: Readonly<{ elementIds?: 'fill' | 'mint' }>
  ) => Readonly<{ change: StructuralDocumentChange; document: DocumentValue }>;
}>;

const capabilities = new WeakMap<object, DocumentMigrationAuthored>();
const BLOCK_LIKE = new Set(
  'blockquote callout code_block h1 h2 h3 h4 h5 h6 heading li list_item p paragraph td th'.split(
    ' '
  )
);
const isReviewKey = (k: string) =>
  k === 'authored' || k === 'suggestion' || k.startsWith('suggestion_');

const isSettled = (
  e: Readonly<Record<string, unknown>>,
  verdicts?: Readonly<Record<string, unknown>>
) => {
  if (!verdicts) return false;
  const cid =
    (typeof e.change === 'string' && e.change) ||
    (typeof e.id === 'string' && e.id) ||
    undefined;
  const gid = (typeof e.groupId === 'string' && e.groupId) || undefined;
  return (
    (cid !== undefined && Object.hasOwn(verdicts, cid)) ||
    (gid !== undefined && Object.hasOwn(verdicts, gid))
  );
};

const stripAuthored = (
  node: Readonly<Record<string, unknown>>,
  omitKids = false
) => {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(node)) {
    if (
      !isSafeObjectKey(k) ||
      isReviewKey(k) ||
      (omitKids && k === 'children')
    ) {
      continue;
    }
    out[k] = cloneValue(node[k]);
  }
  return out;
};

const sameMarks = (a: TextNode, b: TextNode) => {
  const ak = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined && a[k] !== false
  );
  const bk = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined && b[k] !== false
  );
  return (
    ak.length === bk.length &&
    ak.every((k) => Object.hasOwn(b, k) && sameValue(a[k], b[k]))
  );
};

const coalesceText = (nodes: Descendant[]): Descendant[] => {
  if (nodes.length <= 1) return nodes;
  let merged: Descendant[] | null = null;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const prev = merged ? merged.at(-1) : i > 0 ? nodes[i - 1] : undefined;
    if (prev && isTextNode(prev) && isTextNode(n) && sameMarks(prev, n)) {
      merged ??= nodes.slice(0, i);
      merged[merged.length - 1] = { ...prev, text: prev.text + n.text };
      continue;
    }
    if (merged) merged.push(n);
  }
  return merged ?? nodes;
};

const collectAcceptedInfo = (
  node: Readonly<Record<string, unknown>>,
  verdicts?: Readonly<Record<string, unknown>>
) => {
  let hasInsert = false;
  let hasDelete = false;
  let hasWrap = false;
  let hasSplit = false;
  const reverts: Array<Record<string, unknown>> = [];
  if (Array.isArray(node.authored)) {
    for (const item of node.authored) {
      if (!isPlainRecord(item) || isSettled(item, verdicts)) continue;
      if (item.kind === 'insert') hasInsert = true;
      else if (item.kind === 'delete') hasDelete = true;
      else if (item.kind === 'wrap') hasWrap = true;
      else if (item.kind === 'split') hasSplit = true;
      else if (item.kind === 'format' || item.kind === 'update') {
        reverts.push(item);
      }
    }
  }
  let bare = node.suggestion === true;
  for (const k of Object.keys(node)) {
    if (!k.startsWith('suggestion_')) continue;
    const e = node[k];
    if (e === true) bare = true;
    else if (isPlainRecord(e)) {
      if (e.type === 'insert') hasInsert = true;
      else if (e.type === 'delete') hasDelete = true;
    }
  }
  if (
    (bare && !hasDelete) ||
    (isElementNode(node) && node.type === 'suggestion')
  ) {
    hasInsert = true;
  }
  return { hasInsert, hasSplit, hasWrap, reverts };
};

const setOrDel = (t: Record<string, unknown>, k: string, v: unknown) => {
  if (v === undefined) delete t[k];
  else t[k] = cloneValue(v);
};

const applyReverts = (
  target: Record<string, unknown>,
  reverts: ReadonlyArray<Record<string, unknown>>
) => {
  for (let i = reverts.length - 1; i >= 0; i--) {
    const e = reverts[i];
    if (typeof e.key === 'string' && isSafeObjectKey(e.key)) {
      if (e.key === 'children' || e.key === 'text') continue;
      const pv = Object.hasOwn(e, 'before')
        ? e.before
        : isPlainRecord(e.prev) && Object.hasOwn(e.prev, e.key)
          ? e.prev[e.key]
          : undefined;
      setOrDel(target, e.key, pv);
    } else if (isPlainRecord(e.prev)) {
      for (const k of Object.keys(e.prev)) {
        if (isSafeObjectKey(k) && k !== 'children' && k !== 'text') {
          setOrDel(target, k, e.prev[k]);
        }
      }
    }
  }
};

const resolveAccepted = (
  nodes: readonly Descendant[],
  verdicts?: Readonly<Record<string, unknown>>
): Descendant[] => {
  const out: Descendant[] = [];
  for (const n of nodes) {
    const { hasInsert, hasSplit, hasWrap, reverts } = collectAcceptedInfo(
      n,
      verdicts
    );
    if (hasInsert) continue;
    if (isTextNode(n)) {
      const cleaned = stripAuthored(n);
      if (reverts.length) applyReverts(cleaned, reverts);
      out.push(cleaned as TextNode);
      continue;
    }
    if (isElementNode(n)) {
      const hadInline = n.children.some(isTextNode) || BLOCK_LIKE.has(n.type);
      const kids = resolveAccepted(n.children, verdicts);
      if (hasWrap) {
        out.push(...kids);
        continue;
      }
      if (n.children.length && !kids.length) {
        if (hadInline) kids.push({ text: '' });
        else continue;
      }
      const prev = out.at(-1);
      if (hasSplit && prev && isElementNode(prev)) {
        out[out.length - 1] = {
          ...prev,
          children: coalesceText([...prev.children, ...kids]),
        };
        continue;
      }
      const cleaned = stripAuthored(n, true);
      if (reverts.length) applyReverts(cleaned, reverts);
      cleaned.children = kids;
      out.push(cleaned as ElementNode);
    }
  }
  return coalesceText(out);
};

const projectAccepted = (doc: DocumentValue): AuthoredDocumentProjection => {
  const rawVerdicts = doc.records?.['authored-verdicts'];
  const verdicts =
    rawVerdicts && Object.keys(rawVerdicts).length ? rawVerdicts : undefined;
  const children = resolveAccepted(doc.children, verdicts);
  let roots: Record<string, readonly ElementNode[]> | undefined;
  if (doc.roots) {
    roots = Object.create(null) as Record<string, readonly ElementNode[]>;
    for (const k of Object.keys(doc.roots)) {
      const rc = isSafeObjectKey(k)
        ? readNamedRootChildren(doc.roots, k)
        : undefined;
      if (rc) {
        roots[k] = resolveAccepted(rc, verdicts) as readonly ElementNode[];
      }
    }
  }
  let records: DocumentValue['records'];
  if (doc.records) {
    const next = Object.create(null) as Record<
      string,
      Readonly<Record<string, Readonly<Record<string, unknown>>>>
    >;
    let count = 0;
    for (const col of Object.keys(doc.records)) {
      if (
        !isSafeObjectKey(col) ||
        col === 'suggestions' ||
        col.startsWith('authored-')
      ) {
        continue;
      }
      next[col] = cloneRecordSet(doc.records[col]);
      count += 1;
    }
    if (count) records = next as DocumentValue['records'];
  }
  return Object.freeze({
    diagnostics: Object.freeze([]),
    document: {
      children: children as readonly ElementNode[],
      ...(roots ? { roots } : {}),
      ...(records ? { records } : {}),
      ...(doc.meta ? { meta: cloneValue(doc.meta) } : {}),
    },
    ok: true,
  });
};

const pendingCount = (doc: DocumentValue): number => {
  const ids = new Set<string>();
  const visit = (nodes: readonly Descendant[]) => {
    for (const n of nodes) {
      const marks = (n as { authored?: unknown }).authored;
      if (Array.isArray(marks)) {
        for (const m of marks) {
          if (!isPlainRecord(m)) continue;
          const id =
            typeof m.change === 'string'
              ? m.change
              : typeof m.id === 'string'
                ? m.id
                : undefined;
          if (id) ids.add(id);
        }
      }
      if (isElementNode(n)) visit(n.children);
    }
  };
  visit(doc.children);
  for (const rc of Object.values(doc.roots ?? {})) visit(rc);
  for (const k of Object.keys(doc.records?.suggestions ?? {})) ids.add(k);
  return ids.size;
};

const repairAuthored = (
  doc: DocumentValue,
  schema: MigrationSchema,
  options?: Readonly<{ elementIds?: 'fill' | 'mint' }>
): DocumentValue => {
  const isDeleted = (n: Descendant) => {
    const marks = isElementNode(n) ? Reflect.get(n, 'authored') : undefined;
    return (
      Array.isArray(marks) &&
      marks.some((m) => isPlainRecord(m) && m.kind === 'delete')
    );
  };
  if (!doc.children.length || !doc.children.every(isDeleted)) return doc;
  const reserves = doc.records?.['authored-reserves'];
  if (reserves && Object.keys(reserves).length) return doc;
  const reserveId =
    options?.elementIds === 'fill'
      ? 'fill.reserve.0'
      : `${fnv1a64(
          `reserve:${schema.identity().id ?? 'doc'}:${doc.children.length}`
        )
          .toString(36)
          .padStart(8, '0')}.r0`;
  return {
    ...doc,
    records: {
      ...doc.records,
      'authored-reserves': {
        main: {
          node: { children: [{ text: '' }], id: reserveId, type: 'paragraph' },
          root: 'main',
        },
      },
    },
  };
};

export const registerAuthored = (
  target: object,
  schema: MigrationSchema
): void => {
  capabilities.set(
    target,
    Object.freeze({
      pending: pendingCount,
      projectDecided: projectAccepted,
      repair: (doc) => repairAuthored(doc, schema, { elementIds: 'mint' }),
      repairWithChange: (doc, opts) => {
        const document = repairAuthored(doc, schema, {
          elementIds: opts?.elementIds ?? 'mint',
        });
        return { change: computeDocumentChange(doc, document), document };
      },
    })
  );
};

export const findAuthored = (target: object) => capabilities.get(target);
export const requireAuthored = (target: object): DocumentMigrationAuthored => {
  const cap = capabilities.get(target);
  if (!cap) {
    throw new Error(
      'Persisted authored metadata requires the authored plugin in the migration target.'
    );
  }
  return cap;
};
