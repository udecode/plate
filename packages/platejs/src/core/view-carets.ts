import { getNodeAt } from './clone';
import {
  getDocRootNodes,
  getRawSession,
  peekActiveViewActor,
  unwrapParentEditor,
  unwrapProjectionOrigin,
  VIEW_CARET_HOOKS,
  withActiveViewActor,
} from './commit-pipeline';
import type { Editor } from './editor-types';
import { walkNodeEntries } from './node-query';
import { getOrInit, isFunction } from './plugin-utils';
import { childrenGet, valueGet } from './queries/roots';
import { selectionGet } from './queries/selection';
import { trySelectionRoot } from './selection-root';
import type { InternalSession } from './session';
import {
  mapSpliceOffset,
  normalizeMappedRoot as normRoot,
} from './step-mapping';
import { applyStep, getNodeAtDoc } from './steps';
import { clampLeafOffset } from './tx-delete';
import { optRoot } from './tx-utils';
import {
  type Commit,
  type Descendant,
  type DocumentValue,
  isTextNode,
  type NodeKey,
  type Path,
  type Selection,
  type TextNode,
} from './types';

type KeySession = Pick<InternalSession, 'getNodeKey' | 'hasNodeKey'>;
const nodeKeyOf = (s: KeySession | undefined, n: object) =>
  s?.hasNodeKey(n) ? s.getNodeKey(n) : undefined;
const walkList = (
  list: readonly Descendant[],
  match?: (n: Descendant, p: Path) => boolean
) =>
  walkNodeEntries(
    (p) => getNodeAt(list, p),
    list.length,
    (i) => list[i],
    { match }
  );

type KeyedPt = { key: NodeKey; offset: number };
type KeyedSel =
  | { readonly anchor: KeyedPt; readonly focus: KeyedPt; readonly kind: 'text' }
  | { readonly kind: 'raw'; readonly selection: Selection };
type Bookmark = { gen: number; readonly root?: string; sel: KeyedSel };
type CaretState = {
  readonly bookmarks: Map<Editor, Bookmark>;
  gen: number;
  readonly mounted: Set<Editor>;
  owner: Editor | null;
};
type EdSlot = {
  alias?: Editor;
  books?: Map<string, CaretState>;
  root?: string;
};

const ED =
  /*#__PURE__*/
  new WeakMap<Editor, EdSlot>();
const PLACEMENTS =
  /*#__PURE__*/
  new WeakMap<Selection, Editor>();

const initCaretHooks = () => {
  VIEW_CARET_HOOKS.onCommit = onViewCaretCommit;
  VIEW_CARET_HOOKS.onPlace = recordViewPlacement;
  VIEW_CARET_HOOKS.unregister = unregisterViewIfTracked;
  VIEW_CARET_HOOKS.withActor = withViewCaretActor;
};

const slot = (ed: Editor): EdSlot => {
  initCaretHooks();
  return getOrInit(ED, ed, (): EdSlot => ({}));
};

/** Links an aliased view editor so its caret state tracks a target editor. */
export function aliasViewCaret(alias: Editor, target: Editor): void {
  if (alias !== target) slot(alias).alias = target;
}

const canon = (view: Editor): Editor => {
  let cur = view;
  for (let i = 0; i < 16; i += 1) {
    const n = ED.get(cur)?.alias;
    if (!n || n === cur) break;
    cur = n;
  }
  return cur;
};
const rootOf = (v: Editor) => canon(unwrapParentEditor(canon(v)));
const resolve = (v: Editor, expRoot?: string) => {
  const c = canon(v);
  const r = rootOf(c);
  const rk =
    expRoot !== undefined
      ? normRoot(expRoot)
      : (ED.get(c)?.root ?? normRoot(c.state?.root));
  const k = rk ?? 'main';
  return [c, ED.get(r)?.books?.get(k), r, k] as const;
};
const getOrCreate = (r: Editor, k: string): CaretState => {
  const rs = slot(r);
  rs.books ??= new Map();
  return getOrInit(rs.books, k, () => ({
    bookmarks: new Map(),
    gen: 0,
    mounted: new Set(),
    owner: null,
  }));
};
const selRootKey = (s: Selection) =>
  normRoot('root' in s ? s.root : undefined) ??
  normRoot(trySelectionRoot(s)) ??
  'main';
const lookupSess = (ed: Editor): KeySession | null => {
  const raw = getRawSession(ed) as Partial<InternalSession> | null;
  return raw && isFunction(raw.getNodeKey) && isFunction(raw.hasNodeKey)
    ? (raw as KeySession)
    : null;
};
const findLeaf = (kids: readonly Descendant[], s: KeySession, k: NodeKey) => {
  for (const [node, path] of walkList(kids)) {
    const o = unwrapProjectionOrigin(node);
    if (nodeKeyOf(s, node) === k || (o !== node && nodeKeyOf(s, o) === k)) {
      return { node, path };
    }
  }
  return null;
};

function parkSel(
  st: CaretState,
  rootEd: Editor,
  view: Editor,
  sel: Selection,
  doc: DocumentValue,
  gen: number
) {
  if (sel.kind !== 'text') {
    const root = 'root' in sel ? normRoot(sel.root) : undefined;
    st.bookmarks.set(view, { gen, root, sel: { kind: 'raw', selection: sel } });
    return;
  }
  const s = lookupSess(rootEd);
  if (!s) return;
  const root = normRoot(sel.root) ?? normRoot(trySelectionRoot(sel));
  const nodes = getDocRootNodes(doc, root);
  const a = getNodeAt(nodes, sel.anchor.path);
  const f = getNodeAt(nodes, sel.focus.path);
  if (!isTextNode(a) || !isTextNode(f)) return;
  const mk = (n: TextNode, off: number): KeyedPt => ({
    key: s.getNodeKey(s.hasNodeKey(n) ? n : unwrapProjectionOrigin(n)),
    offset: clampLeafOffset(off, n),
  });
  st.bookmarks.set(view, {
    gen,
    root,
    sel: {
      anchor: mk(a, sel.anchor.offset),
      focus: mk(f, sel.focus.offset),
      kind: 'text',
    },
  });
}

function takeOwnership(
  st: CaretState,
  rootEd: Editor,
  actor: Editor,
  rKey: string | undefined,
  prev: Selection | null,
  before?: DocumentValue
) {
  if (st.owner && st.owner !== actor && prev && selRootKey(prev) === rKey) {
    parkSel(st, rootEd, st.owner, prev, before ?? valueGet(rootEd), st.gen);
  }
  st.owner = actor;
  st.bookmarks.delete(actor);
  st.gen += 1;
}

const detach = (st: CaretState, v: Editor) => {
  st.mounted.delete(v);
  st.bookmarks.delete(v);
  if (st.owner === v) st.owner = st.mounted.values().next().value ?? null;
};

const unregister = (v: Editor) => {
  const [c, st, r, k] = resolve(v);
  if (st) {
    detach(st, c);
    if (!st.mounted.size && !st.bookmarks.size) ED.get(r)?.books?.delete(k);
  }
  const cs = ED.get(c);
  if (cs) cs.root = undefined;
};

/** Runs `fn` while attributing any commits on `view`'s root editor to `view`. */
function withViewCaretActor<T>(view: Editor, fn: () => T): T {
  const c = canon(view);
  return withActiveViewActor(rootOf(c), c, fn);
}

export function getActiveViewCaretActor(editor: Editor): Editor {
  const r = rootOf(editor);
  const active = peekActiveViewActor(r);
  return active ? canon(active) : r;
}

// The nested view's actor stack unwinds before the outer transaction publishes.
function recordViewPlacement(editor: Editor, selection: Selection): void {
  if (ED.get(editor)?.books) {
    PLACEMENTS.set(selection, getActiveViewCaretActor(editor));
  }
}

export function holdsDraftCaret(view: Editor, selection: Selection): boolean {
  const a = PLACEMENTS.get(selection);
  return a ? a === canon(view) : holdsViewCaret(view);
}

/** Internal commit hook invoked by `core/editor.ts` on every published commit. */
function onViewCaretCommit(rootEditor: Editor, commit: Commit): void {
  const buckets = ED.get(rootEditor)?.books;
  if (!buckets?.size) return;
  const states = [...buckets.values()];
  if (!states.some((st) => st.mounted.size || st.bookmarks.size)) return;

  const hasBm = states.some((st) => st.bookmarks.size);
  const s =
    commit.docChanged && commit.steps.length && hasBm
      ? lookupSess(rootEditor)
      : null;
  if (s) {
    let doc = commit.before;
    const multi = commit.steps.length > 1;
    const tk = (p: Path, r?: string) => {
      const n = getNodeAtDoc(doc, p, r);
      return isTextNode(n) ? nodeKeyOf(s, n) : undefined;
    };
    const sib = (p: Path, d: number) => [
      ...p.slice(0, -1),
      (p.at(-1) ?? 0) + d,
    ];
    const upd = (
      r: string | undefined,
      from: NodeKey,
      fn: (pt: KeyedPt) => void
    ) => {
      const sr = normRoot(r);
      for (const st of states) {
        for (const bm of st.bookmarks.values()) {
          if (bm.sel.kind !== 'text' || bm.root !== sr) continue;
          if (bm.sel.anchor.key === from) fn(bm.sel.anchor);
          if (bm.sel.focus.key === from) fn(bm.sel.focus);
        }
      }
    };
    for (const step of commit.steps) {
      if (step.kind === 'spliceText') {
        const k = tk(step.path, step.root);
        const { insert, offset, removed } = step;
        if (k !== undefined) {
          upd(step.root, k, (pt) => {
            pt.offset = mapSpliceOffset(
              pt.offset,
              offset,
              removed.length,
              insert.length
            );
          });
        }
      } else if (step.kind === 'splitNode') {
        const k = tk(step.path, step.root);
        doc = multi ? applyStep(doc, step) : commit.after;
        const rk =
          k !== undefined ? tk(sib(step.path, 1), step.root) : undefined;
        if (k !== undefined && rk !== undefined) {
          upd(step.root, k, (pt) => {
            if (pt.offset > step.position) {
              pt.key = rk;
              pt.offset -= step.position;
            }
          });
        }
        continue;
      } else if (step.kind === 'joinNodes') {
        const idx = step.path.at(-1) ?? 0;
        const lk = idx > 0 ? tk(sib(step.path, -1), step.root) : undefined;
        const rk = lk !== undefined ? tk(step.path, step.root) : undefined;
        if (lk !== undefined && rk !== undefined) {
          upd(step.root, rk, (pt) => {
            pt.key = lk;
            pt.offset += step.position;
          });
        }
      }
      if (multi && step.kind !== 'setSelection') {
        try {
          doc = applyStep(doc, step);
        } catch {
          doc = commit.after;
        }
      }
    }
  }

  const m = commit.meta as Record<string, unknown>;
  const skip =
    !commit.selectionChanged ||
    m.skipViewCaret === true ||
    m.withoutPlacement === true;
  if (skip || commit.tags.includes('without-placement')) return;
  const sa = commit.selectionAfter;
  const actor =
    (sa && PLACEMENTS.get(sa)) ?? getActiveViewCaretActor(rootEditor);
  if (sa) PLACEMENTS.delete(sa);
  const ark = ED.get(actor)?.root;
  if (actor === rootEditor && sa) {
    const b = buckets.get(selRootKey(sa));
    if (b) b.owner = null;
  }
  const st = ark !== undefined ? buckets.get(ark) : undefined;
  if (st?.mounted.has(actor)) {
    takeOwnership(
      st,
      rootEditor,
      actor,
      ark,
      commit.selectionBefore,
      commit.before
    );
  }
}

function unregisterViewIfTracked(rootEd: Editor, view: Editor): void {
  if (ED.get(rootEd)?.books) unregister(view);
}

/** Registers a mounted view in its session's caret book; returns an unregister cleanup. */
export function registerMountedView(view: Editor, root?: string): () => void {
  const [c, , r, k] = resolve(view, root ?? canon(view)?.state.root);
  const cs = slot(c);
  if (cs.root !== undefined && cs.root !== k) {
    const ps = ED.get(r)?.books?.get(cs.root);
    if (ps) detach(ps, c);
  }
  cs.root = k;
  const st = getOrCreate(r, k);
  st.mounted.add(c);
  st.owner ??= c;
  return () => unregister(c);
}

/** Returns true when at least one other mounted view shares `view`'s session root. */
export function hasPeerViews(view: Editor): boolean {
  const [c, st] = resolve(view);
  return Boolean(st && st.mounted.size > (st.mounted.has(c) ? 1 : 0));
}

/** Returns true when `view` currently owns the shared live caret (or has no peers). */
export function holdsViewCaret(view: Editor): boolean {
  const [c, st] = resolve(view);
  return !st || st.mounted.size <= 1 || st.owner === null || st.owner === c;
}

/** Returns the monotonic placement generation for `view`'s session root. */
export function getViewPlacementGeneration(view: Editor): number {
  return resolve(view)[1]?.gen ?? 0;
}

/** Returns true when a placement occurred on `view`'s session root since `gen`. */
export const wasViewPlacedSince = (view: Editor, gen: number): boolean =>
  getViewPlacementGeneration(view) > gen;

/** Resolves `view`'s parked bookmark against the current live document, or null if absent/deleted. */
export function resolveParkedViewCaret(view: Editor): Selection | null {
  const [c, st, r] = resolve(view);
  const bm = st?.bookmarks.get(c);
  if (!bm) return null;
  if (bm.sel.kind === 'raw') return bm.sel.selection;
  const s = lookupSess(r);
  if (!s) return null;
  const kids = childrenGet(c, bm.root);
  const { anchor, focus } = bm.sel;
  const a = findLeaf(kids, s, anchor.key);
  const f = focus.key === anchor.key ? a : findLeaf(kids, s, focus.key);
  if (!isTextNode(a?.node) || !isTextNode(f?.node)) return null;
  const rp = optRoot(bm.root);
  const pt = (p: KeyedPt, node: TextNode, path: Path) => ({
    offset: clampLeafOffset(p.offset, node),
    path,
    ...rp,
  });
  return {
    anchor: pt(anchor, a.node, a.path),
    focus: pt(focus, f.node, f.path),
    kind: 'text',
    ...rp,
  };
}

/** Parks a bookmark for `view` without taking caret ownership or mutating live selection. */
export function keepViewBookmark(
  view: Editor,
  sel: Selection,
  receipt: number
): void {
  const [c, , r, k] = resolve(view);
  parkSel(getOrCreate(r, k), r, c, sel, valueGet(c), receipt);
}

/** Claims caret ownership for `view`, parking the previous owner and committing `sel`. */
export function claimViewCaret(
  view: Editor,
  sel: Selection,
  opts?: { readonly origin?: string }
): void {
  const [c, , r, k] = resolve(view);
  takeOwnership(getOrCreate(r, k), r, c, k, selectionGet(r));
  view.tx((tx) => tx.setSelection(sel), {
    origin: opts?.origin ?? 'view-caret:claim',
    save: false,
    skipViewCaret: true,
  });
}
