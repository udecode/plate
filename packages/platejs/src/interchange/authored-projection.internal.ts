import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Path,
  type TextNode,
} from '../core';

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
const isMeta = (k: string) =>
  k === 'authored' ||
  k === 'suggestion' ||
  k === 'suggestionId' ||
  k.startsWith('suggestion_');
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
  for (const k of Object.keys(rec)) {
    if (k.startsWith('suggestion_') && isObj(rec[k])) out.push(rec[k]);
  }
  return out;
};

const hasInlinePending = (
  nodes: readonly Descendant[],
  verdicts: Readonly<Rec> | undefined
): boolean =>
  nodes.some((node) => {
    const rec = node as Rec;
    if (rec.type === 'suggestion') return true;
    const entries = readEntries(rec);
    if (
      entries.some((e) => {
        const id = entryId(e);
        const v = id ? readVerdict(verdicts, id) : null;
        return v === null || v === 'contested';
      }) ||
      (rec.suggestion === true && !entries.length)
    ) {
      return true;
    }
    return isElementNode(node) && hasInlinePending(node.children, verdicts);
  });

/** Checks whether a document has unsettled pending authored suggestions without importing `authored/`. */
export function hasPendingAuthoredDocument(doc: DocumentValue): boolean {
  const rawVerdicts = doc.records?.['authored-verdicts'];
  const verdicts = isObj(rawVerdicts) ? rawVerdicts : undefined;
  const sugCol = doc.records?.suggestions;
  if (isObj(sugCol) && Object.keys(sugCol).length > 0) return true;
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
  nodes: readonly Descendant[],
  mode: ProjectionMode,
  verdicts: Readonly<Rec> | undefined
): Descendant[] => {
  const out: Descendant[] = [];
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
    if (unwrap || rec.type === 'suggestion') {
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

const collectOwnedRoots = (nodes: readonly Descendant[], out: Set<string>) => {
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
  doc: DocumentValue,
  options: Readonly<{ readonly projection: ProjectionMode }>
): Readonly<{ readonly document: DocumentValue }> {
  const mode = options.projection;
  const rawVerdicts = doc.records?.['authored-verdicts'];
  const verdicts = isObj(rawVerdicts) ? rawVerdicts : undefined;
  const cloned = cloneValue(doc) as {
    children: Descendant[];
    meta?: DocumentValue['meta'];
    records?: Record<string, Record<string, Readonly<Rec>>>;
    roots?: Record<string, Descendant[]>;
  };

  if (mode === 'proposed' && isObj(cloned.records?.suggestions)) {
    const grouped = new Map<
      string,
      Array<{
        kind?: string;
        offset?: number;
        path?: Path;
        root?: string;
        text?: string;
      }>
    >();
    for (const raw of Object.values(cloned.records.suggestions)) {
      if (
        !isObj(raw) ||
        !Array.isArray(raw.path) ||
        typeof raw.offset !== 'number'
      ) {
        continue;
      }
      const rootKey = typeof raw.root === 'string' ? raw.root : 'main';
      const key = `${rootKey}:${raw.path.join(',')}`;
      const list = grouped.get(key) ?? [];
      list.push(raw);
      grouped.set(key, list);
    }
    for (const list of grouped.values()) {
      list.sort((a, b) => (b.offset ?? 0) - (a.offset ?? 0));
      for (const sug of list) {
        const rootNodes =
          sug.root && sug.root !== 'main'
            ? cloned.roots && Object.hasOwn(cloned.roots, sug.root)
              ? cloned.roots[sug.root]
              : undefined
            : cloned.children;
        if (!rootNodes || !sug.path?.length) continue;
        let cur: Descendant | undefined = rootNodes[sug.path[0]];
        for (let i = 1; i < sug.path.length; i += 1) {
          cur =
            cur && isElementNode(cur) ? cur.children[sug.path[i]] : undefined;
        }
        if (!cur || !isTextNode(cur)) continue;
        const offset = Math.max(0, Math.min(sug.offset ?? 0, cur.text.length));
        const txt = typeof sug.text === 'string' ? sug.text : '';
        if (sug.kind === 'insert') {
          (cur as { text: string }).text =
            cur.text.slice(0, offset) + txt + cur.text.slice(offset);
        } else if (sug.kind === 'delete') {
          (cur as { text: string }).text =
            cur.text.slice(0, offset) + cur.text.slice(offset + txt.length);
        }
      }
    }
  }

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
  return { document: cloned };
}
