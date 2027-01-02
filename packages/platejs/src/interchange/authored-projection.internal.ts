import {
  contributionFacet,
  type DocumentJSON,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeJSON,
  reviewFacet,
  type ReviewSource,
  type TextNode,
  valueOf,
} from '../core';
import { cloneValue, isSafeObjectKey } from './json-helpers';

type ProjectionMode = 'accepted' | 'proposed';
type Rec = Record<string, unknown>;
type Verdict = 'accepted' | 'contested' | 'rejected' | null;
type Entry = {
  readonly before?: unknown;
  readonly change?: unknown;
  readonly changeId?: unknown;
  readonly groupId?: unknown;
  readonly id?: unknown;
  readonly key?: unknown;
  readonly kind?: unknown;
  readonly prev?: unknown;
  readonly type?: unknown;
};

const isObj = (v: unknown): v is Rec =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isMeta = (k: string) => k === 'authored';
const entryId = (e: Entry) => {
  const r = e.id ?? e.changeId ?? e.change ?? e.groupId;
  return typeof r === 'string' ? r : '';
};

const parseVerdict = (entry: unknown): Verdict => {
  const raw = isObj(entry)
    ? (entry.outcome ??
      entry.verdict ??
      entry.status ??
      entry.action ??
      entry.decision)
    : entry;
  return raw === 'accepted' || raw === 'accept'
    ? 'accepted'
    : raw === 'rejected' || raw === 'reject'
      ? 'rejected'
      : raw === 'contested'
        ? 'contested'
        : null;
};

const readVerdict = (
  verdicts: Readonly<Rec> | undefined,
  id: string
): Verdict => {
  if (!verdicts || !id) return null;
  let acc = false;
  let rej = false;
  let con = false;
  const mark = (v: Verdict) => {
    if (v === 'contested') con = true;
    else if (v === 'accepted') acc = true;
    else if (v === 'rejected') rej = true;
  };
  if (Object.hasOwn(verdicts, id)) mark(parseVerdict(verdicts[id]));
  for (const [k, val] of Object.entries(verdicts)) {
    if (
      k === `${id}:accepted` ||
      k === `${id}:rejected` ||
      k === `${id}:contested`
    ) {
      mark(parseVerdict(val));
    } else if (
      isObj(val) &&
      (val.change === id || val.changeId === id || val.groupId === id)
    ) {
      mark(parseVerdict(val));
    }
  }
  return con || (acc && rej)
    ? 'contested'
    : acc
      ? 'accepted'
      : rej
        ? 'rejected'
        : null;
};

const readEntries = (rec: Rec): Entry[] => {
  const out: Entry[] = [];
  if (Array.isArray(rec.authored)) {
    for (const item of rec.authored) if (isObj(item)) out.push(item);
  } else if (isObj(rec.authored)) out.push(rec.authored);
  return out;
};

const hasInlinePending = (
  nodes: readonly NodeJSON[],
  verdicts: Readonly<Rec> | undefined
): boolean =>
  nodes.some((node) => {
    const rec = node as Rec;
    const entries = readEntries(rec);
    if (
      entries.some((e) => {
        const id = entryId(e);
        const v = id ? readVerdict(verdicts, id) : null;
        return v === null || v === 'contested';
      })
    ) {
      return true;
    }
    return isElementNode(node) && hasInlinePending(node.children, verdicts);
  });

const getLiveReview = (editor: Editor) => {
  const source: ReviewSource | undefined =
    editor.plugins.getFacet(reviewFacet) ??
    (editor.plugins
      .getFacet(contributionFacet)
      .find(({ id }) => id === 'authored.changes')?.value as
      | ReviewSource
      | undefined);
  return source?.(editor);
};

/** Checks whether a live editor's Model B review ledger has unsettled pending proposals. */
export function hasLivePendingAuthored(editor: Editor): boolean {
  const review = getLiveReview(editor);
  if (!review) return false;
  for (const proposal of review.ledger.proposals()) {
    if (proposal.status === 'pending' && proposal.changes.length > 0) {
      return true;
    }
  }
  return false;
}

/** Projects a live editor's Model B review ledger into `'accepted'` (base) or `'proposed'` DocumentJSON. */
export function projectLiveAuthoredDocument(
  editor: Editor,
  projection: ProjectionMode
): DocumentJSON {
  const review = getLiveReview(editor);
  if (!review) return valueOf(editor);
  const lens =
    projection === 'accepted'
      ? ({ kind: 'base' } as const)
      : ({ kind: 'proposed' } as const);
  return review.ledger.project(lens).doc.toJSON();
}

/** Checks whether a document has unsettled pending authored suggestions without importing `authored/`. */
export function hasPendingAuthoredDocument(doc: DocumentJSON): boolean {
  const rawVerdicts = doc.records?.['authored-verdicts'];
  const verdicts = isObj(rawVerdicts) ? rawVerdicts : undefined;
  const changes = doc.records?.['authored-changes'];
  if (
    isObj(changes) &&
    Object.keys(changes).some(
      (k) => isSafeObjectKey(k) && readVerdict(verdicts, k) === null
    )
  ) {
    return true;
  }
  return (
    hasInlinePending(doc.children, verdicts) ||
    Boolean(
      doc.roots &&
      Object.values(doc.roots).some(
        (r) => Array.isArray(r) && hasInlinePending(r, verdicts)
      )
    )
  );
}

const applyReverts = (target: Rec, entries: readonly Entry[]) => {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    const prevObj = isObj(entry.prev) ? entry.prev : null;
    if (typeof entry.key === 'string' && isSafeObjectKey(entry.key)) {
      if (entry.key === 'children' || entry.key === 'text') continue;
      const pv = Object.hasOwn(entry, 'before')
        ? entry.before
        : prevObj && Object.hasOwn(prevObj, entry.key)
          ? prevObj[entry.key]
          : undefined;
      if (pv === undefined) delete target[entry.key];
      else target[entry.key] = cloneValue(pv);
    } else if (prevObj) {
      for (const k of Object.keys(prevObj)) {
        if (!isSafeObjectKey(k) || k === 'children' || k === 'text') continue;
        if (prevObj[k] === undefined) delete target[k];
        else target[k] = cloneValue(prevObj[k]);
      }
    }
  }
};

const resolveNodes = (
  nodes: readonly NodeJSON[],
  mode: ProjectionMode,
  verdicts: Readonly<Rec> | undefined
): NodeJSON[] => {
  const out: NodeJSON[] = [];
  for (const node of nodes) {
    const rec = node as Rec;
    const entries = readEntries(rec);
    let drop = false;
    let unwrap = false;
    const reverts: Entry[] = [];
    for (const e of entries) {
      const k = e.kind ?? e.type;
      const v = readVerdict(verdicts, entryId(e));
      const eff: ProjectionMode =
        v === 'accepted' ? 'proposed' : v === 'rejected' ? 'accepted' : mode;
      if (
        (eff === 'accepted' && k === 'insert') ||
        (eff === 'proposed' && (k === 'delete' || k === 'remove'))
      ) {
        drop = true;
        break;
      }
      if (
        (eff === 'accepted' && k === 'wrap') ||
        (eff === 'proposed' && k === 'unwrap')
      ) {
        unwrap = true;
      }
      if (
        eff === 'accepted' &&
        (k === 'format' || k === 'update' || k === 'set')
      ) {
        reverts.push(e);
      }
    }
    if (drop) continue;
    const next: Rec = {};
    for (const [k, v] of Object.entries(rec)) {
      if (k !== 'children' && !isMeta(k)) next[k] = cloneValue(v);
    }
    if (reverts.length) applyReverts(next, reverts);
    if (isTextNode(node)) {
      out.push(next as unknown as TextNode);
      continue;
    }
    if (!isElementNode(node)) continue;
    const kids = resolveNodes(node.children, mode, verdicts);
    if (unwrap) {
      out.push(...kids);
      continue;
    }
    if (node.children.length > 0 && !kids.length) {
      if (!node.children.some(isTextNode)) continue;
      kids.push({ text: '' });
    }
    next.children = kids.length ? kids : [{ text: '' }];
    out.push(next as unknown as ElementNode);
  }
  return out;
};

const collectOwnedRoots = (nodes: readonly NodeJSON[], out: Set<string>) => {
  for (const n of nodes) {
    if (!isElementNode(n)) continue;
    if (n.childRoots) {
      for (const name of Object.values(n.childRoots)) {
        if (typeof name === 'string') out.add(name);
      }
    }
    collectOwnedRoots(n.children, out);
  }
};

/** Purely projects a document into `'accepted'` or `'proposed'` form without importing `authored/`. */
export function projectAuthoredDocument(
  doc: DocumentJSON,
  options: Readonly<{ readonly projection: ProjectionMode }>
): Readonly<{ readonly document: DocumentJSON }> {
  const mode = options.projection;
  const rawVerdicts = doc.records?.['authored-verdicts'];
  const verdicts = isObj(rawVerdicts) ? rawVerdicts : undefined;
  const cloned = cloneValue(doc) as {
    children: NodeJSON[];
    meta?: DocumentJSON['meta'];
    records?: Record<string, Record<string, Readonly<Rec>>>;
    roots?: Record<string, NodeJSON[]>;
  };

  cloned.children = resolveNodes(cloned.children, mode, verdicts);
  if (cloned.roots) {
    const rootsMap = cloned.roots;
    for (const k of Object.keys(rootsMap)) {
      if (!isSafeObjectKey(k) || !Object.hasOwn(rootsMap, k)) continue;
      const nodes = rootsMap[k];
      if (Array.isArray(nodes)) {
        rootsMap[k] = resolveNodes(nodes, mode, verdicts);
      }
    }
    if (doc.roots) {
      const owned = new Set<string>();
      collectOwnedRoots(doc.children, owned);
      for (const nodes of Object.values(doc.roots)) {
        if (Array.isArray(nodes)) collectOwnedRoots(nodes, owned);
      }
      if (owned.size) {
        const visible = new Set(
          Object.keys(rootsMap).filter((n) => !owned.has(n))
        );
        collectOwnedRoots(cloned.children, visible);
        for (const name of visible) {
          if (Object.hasOwn(rootsMap, name)) {
            collectOwnedRoots(rootsMap[name], visible);
          }
        }
        for (const name of owned) {
          if (!visible.has(name)) delete rootsMap[name];
        }
      }
    }
  }
  if (cloned.records) {
    const nextRecs: Record<
      string,
      Record<string, Readonly<Rec>>
    > = Object.create(null);
    let kept = 0;
    for (const k of Object.keys(cloned.records)) {
      if (
        isSafeObjectKey(k) &&
        k !== 'suggestions' &&
        !k.startsWith('authored-')
      ) {
        nextRecs[k] = cloned.records[k];
        kept += 1;
      }
    }
    if (kept > 0) cloned.records = nextRecs;
    else delete cloned.records;
  }
  return { document: cloned as unknown as DocumentJSON };
}
