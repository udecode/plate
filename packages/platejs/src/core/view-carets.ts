import { getNodeAt } from './clone';
import {
  getDocRootNodes,
  getRawSession,
  unwrapProjectionOrigin,
} from './commit-pipeline';
import type { Editor } from './editor-types';
import { getOrInit, isFunction } from './plugin-utils';
import { childrenGet, valueGet } from './queries/roots';
import { selectionGet } from './queries/selection';
import { trySelectionRoot } from './selection-root';
import type { InternalSession } from './session';
import {
  mapSpliceOffset,
  normalizeMappedRoot as normalizeBookmarkRoot,
} from './step-mapping';
import { applyStep, getNodeAtDoc } from './steps';
import { clampLeafOffset } from './tx-delete';
import { optRoot } from './tx-utils';
import {
  type Commit,
  type Descendant,
  type DocumentValue,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type Selection,
  type TextNode,
} from './types';

interface KeyedPoint {
  key: NodeKey;
  offset: number;
}
type KeyedSelection =
  | {
      readonly anchor: KeyedPoint;
      readonly focus: KeyedPoint;
      readonly kind: 'text';
    }
  | Readonly<{ readonly kind: 'raw'; readonly selection: Selection }>;
interface ViewCaretBookmark {
  generation: number;
  readonly root: string | undefined;
  selection: KeyedSelection;
}
interface CaretState {
  readonly bookmarks: Map<Editor, ViewCaretBookmark>;
  generation: number;
  readonly mountedViews: Set<Editor>;
  owner: Editor | null;
}
interface CaretBook {
  readonly buckets: Map<string, CaretState>;
  readonly commit: typeof updateViewCarets;
  readonly place: typeof getActiveViewCaretActor;
  readonly unregister: typeof unregisterMountedView;
}
type KeyLookupSession = Pick<InternalSession, 'getNodeKey' | 'hasNodeKey'>;

const CARET_BOOKS =
  /*#__PURE__*/
  new WeakMap<Editor, CaretBook>();
const VIEW_ROOTS =
  /*#__PURE__*/
  new WeakMap<Editor, string>();
const VIEW_ALIASES =
  /*#__PURE__*/
  new WeakMap<Editor, Editor>();
const ACTIVE_ACTORS =
  /*#__PURE__*/
  new WeakMap<Editor, Editor[]>();
const PLACEMENTS =
  /*#__PURE__*/
  new WeakMap<Selection, Editor>();

/** Links an aliased view editor so its caret state tracks a target editor. */
export function aliasViewCaret(alias: Editor, target: Editor): void {
  if (alias !== target) VIEW_ALIASES.set(alias, target);
}

function canonicalView(view: Editor): Editor {
  let cur = view;
  for (let hops = 0; hops < 16; hops += 1) {
    const next = VIEW_ALIASES.get(cur);
    if (!next || next === cur) break;
    cur = next;
  }
  return cur;
}

function unwrapRootEditor(view: Editor): Editor {
  let cur = canonicalView(view) as Editor & { readonly editor?: Editor };
  while (cur.editor && cur.editor !== cur) {
    cur = canonicalView(cur.editor);
  }
  return cur;
}

const getViewRootKey = (canonical: Editor): string =>
  VIEW_ROOTS.get(canonical) ??
  normalizeBookmarkRoot(canonical.state?.root) ??
  'main';

const resolveView = (view: Editor, explicitRoot?: string) => {
  const canonical = canonicalView(view);
  const rootEditor = unwrapRootEditor(canonical);
  const rootKey =
    explicitRoot !== undefined
      ? (normalizeBookmarkRoot(explicitRoot) ?? 'main')
      : getViewRootKey(canonical);
  return { canonical, rootEditor, rootKey };
};

const getCaretState = (rootEditor: Editor, rootKey: string) =>
  CARET_BOOKS.get(rootEditor)?.buckets.get(rootKey);

const getOrCreateCaretState = (
  rootEditor: Editor,
  rootKey: string
): CaretState => {
  const { buckets } = getOrInit(CARET_BOOKS, rootEditor, () => ({
    buckets: new Map(),
    commit: updateViewCarets,
    place: getActiveViewCaretActor,
    unregister: unregisterMountedView,
  }));
  return getOrInit(buckets, rootKey, () => ({
    bookmarks: new Map(),
    generation: 0,
    mountedViews: new Set(),
    owner: null,
  }));
};

const getSelectionRootKey = (sel: Selection): string =>
  normalizeBookmarkRoot('root' in sel ? sel.root : undefined) ??
  normalizeBookmarkRoot(trySelectionRoot(sel)) ??
  'main';

const getSessionForKeyLookup = (editor: Editor): KeyLookupSession | null => {
  const raw = getRawSession(editor) as Partial<InternalSession> | null;
  return raw && isFunction(raw.getNodeKey) && isFunction(raw.hasNodeKey)
    ? (raw as KeyLookupSession)
    : null;
};

function toKeyedSelection(
  rootEditor: Editor,
  sel: Selection,
  doc: DocumentValue
): {
  readonly root: string | undefined;
  readonly selection: KeyedSelection;
} | null {
  if (sel.kind !== 'text') {
    return {
      root: 'root' in sel ? normalizeBookmarkRoot(sel.root) : undefined,
      selection: { kind: 'raw', selection: sel },
    };
  }
  const session = getSessionForKeyLookup(rootEditor);
  if (!session) return null;
  const root =
    normalizeBookmarkRoot(sel.root) ??
    normalizeBookmarkRoot(trySelectionRoot(sel));
  const nodes = getDocRootNodes(doc, root);
  const anchorNode = getNodeAt(nodes, sel.anchor.path);
  const focusNode = getNodeAt(nodes, sel.focus.path);
  if (!isTextNode(anchorNode) || !isTextNode(focusNode)) return null;
  const keyed = (node: TextNode, offset: number): KeyedPoint => ({
    key: session.getNodeKey(
      session.hasNodeKey(node) ? node : unwrapProjectionOrigin(node)
    ),
    offset: clampLeafOffset(offset, node),
  });
  return {
    root,
    selection: {
      anchor: keyed(anchorNode, sel.anchor.offset),
      focus: keyed(focusNode, sel.focus.offset),
      kind: 'text',
    },
  };
}

function findLeafByKey(
  children: readonly Descendant[],
  session: KeyLookupSession,
  targetKey: NodeKey,
  prefix: Path = []
): { readonly node: Descendant; readonly path: Path } | null {
  for (let i = 0; i < children.length; i += 1) {
    const node = children[i];
    const path = [...prefix, i];
    const origin = unwrapProjectionOrigin(node);
    if (
      (session.hasNodeKey(node) && session.getNodeKey(node) === targetKey) ||
      (origin !== node &&
        session.hasNodeKey(origin) &&
        session.getNodeKey(origin) === targetKey)
    ) {
      return { node, path };
    }
    if (isElementNode(node)) {
      const hit = findLeafByKey(node.children, session, targetKey, path);
      if (hit) return hit;
    }
  }
  return null;
}

function parkSelectionForView(
  state: CaretState,
  rootEditor: Editor,
  view: Editor,
  sel: Selection,
  doc: DocumentValue,
  generation: number
): void {
  const keyed = toKeyedSelection(rootEditor, sel, doc);
  if (keyed) state.bookmarks.set(view, { generation, ...keyed });
}

function updateBookmarks(
  buckets: Map<string, CaretState>,
  root: string | undefined,
  from: NodeKey,
  update: (point: KeyedPoint) => void
) {
  const stepRoot = normalizeBookmarkRoot(root);
  for (const state of buckets.values()) {
    for (const bookmark of state.bookmarks.values()) {
      const { selection } = bookmark;
      if (selection.kind !== 'text' || bookmark.root !== stepRoot) continue;
      if (selection.anchor.key === from) update(selection.anchor);
      if (selection.focus.key === from) update(selection.focus);
    }
  }
}

/** Runs `fn` while attributing any commits on `view`'s root editor to `view`. */
export function withViewCaretActor<T>(view: Editor, fn: () => T): T {
  const canonical = canonicalView(view);
  const root = unwrapRootEditor(canonical);
  const stack = getOrInit(ACTIVE_ACTORS, root, () => []);
  stack.push(canonical);
  try {
    return fn();
  } finally {
    stack.pop();
    if (!stack.length) ACTIVE_ACTORS.delete(root);
  }
}

export function getActiveViewCaretActor(editor: Editor): Editor {
  const root = unwrapRootEditor(editor);
  return ACTIVE_ACTORS.get(root)?.at(-1) ?? root;
}

// The nested view's actor stack unwinds before the outer transaction publishes.
export function recordViewPlacement(
  editor: Editor,
  selection: Selection
): void {
  const book = CARET_BOOKS.get(editor);
  if (book) PLACEMENTS.set(selection, book.place(editor));
}

export function holdsDraftCaret(view: Editor, selection: Selection): boolean {
  const actor = PLACEMENTS.get(selection);
  return actor ? actor === canonicalView(view) : holdsViewCaret(view);
}

/** Internal commit hook invoked by `core/editor.ts` on every published commit. */
export function onViewCaretCommit(rootEditor: Editor, commit: Commit): void {
  const book = CARET_BOOKS.get(rootEditor);
  if (book?.buckets.size) book.commit(rootEditor, commit, book.buckets);
}

function updateViewCarets(
  rootEditor: Editor,
  commit: Commit,
  buckets: Map<string, CaretState>
): void {
  let hasMounted = false;
  let hasBookmarks = false;
  for (const state of buckets.values()) {
    if (state.mountedViews.size) hasMounted = true;
    if (state.bookmarks.size) hasBookmarks = true;
  }
  if (!hasMounted && !hasBookmarks) return;

  if (commit.docChanged && hasBookmarks && commit.steps.length) {
    const session = getSessionForKeyLookup(rootEditor);
    if (session) {
      let stepDoc = commit.before;
      const multi = commit.steps.length > 1;
      for (const step of commit.steps) {
        if (step.kind === 'spliceText' || step.kind === 'splitNode') {
          const leaf = getNodeAtDoc(stepDoc, step.path, step.root);
          if (step.kind === 'splitNode') {
            stepDoc = multi ? applyStep(stepDoc, step) : commit.after;
          }
          if (isTextNode(leaf) && session.hasNodeKey(leaf)) {
            const key = session.getNodeKey(leaf);
            if (step.kind === 'spliceText') {
              const { insert, offset, removed } = step;
              updateBookmarks(buckets, step.root, key, (pt) => {
                pt.offset = mapSpliceOffset(
                  pt.offset,
                  offset,
                  removed.length,
                  insert.length
                );
              });
            } else {
              const right = getNodeAtDoc(
                stepDoc,
                [...step.path.slice(0, -1), (step.path.at(-1) ?? 0) + 1],
                step.root
              );
              if (isTextNode(right) && session.hasNodeKey(right)) {
                const rightKey = session.getNodeKey(right);
                updateBookmarks(buckets, step.root, key, (pt) => {
                  if (pt.offset > step.position) {
                    pt.key = rightKey;
                    pt.offset -= step.position;
                  }
                });
              }
            }
          }
          if (step.kind === 'splitNode') continue;
        } else if (step.kind === 'joinNodes') {
          const index = step.path.at(-1) ?? 0;
          if (index > 0) {
            const left = getNodeAtDoc(
              stepDoc,
              [...step.path.slice(0, -1), index - 1],
              step.root
            );
            const right = getNodeAtDoc(stepDoc, step.path, step.root);
            if (
              isTextNode(left) &&
              isTextNode(right) &&
              session.hasNodeKey(left) &&
              session.hasNodeKey(right)
            ) {
              const leftKey = session.getNodeKey(left);
              updateBookmarks(
                buckets,
                step.root,
                session.getNodeKey(right),
                (pt) => {
                  pt.key = leftKey;
                  pt.offset += step.position;
                }
              );
            }
          }
        }
        if (multi && step.kind !== 'setSelection') {
          try {
            stepDoc = applyStep(stepDoc, step);
          } catch {
            stepDoc = commit.after;
          }
        }
      }
    }
  }

  const rawMeta = commit.meta as Record<string, unknown>;
  if (
    !commit.selectionChanged ||
    rawMeta.skipViewCaret === true ||
    rawMeta.withoutPlacement === true ||
    commit.tags.includes('without-placement')
  ) {
    return;
  }
  const actor =
    (commit.selectionAfter && PLACEMENTS.get(commit.selectionAfter)) ??
    getActiveViewCaretActor(rootEditor);
  if (commit.selectionAfter) PLACEMENTS.delete(commit.selectionAfter);
  const actorRootKey = VIEW_ROOTS.get(actor);
  if (actor === rootEditor && commit.selectionAfter) {
    const bucket = buckets.get(getSelectionRootKey(commit.selectionAfter));
    if (bucket) bucket.owner = null;
  }
  const state =
    actorRootKey !== undefined ? buckets.get(actorRootKey) : undefined;
  if (state?.mountedViews.has(actor)) {
    takeOwnership(
      state,
      rootEditor,
      actor,
      actorRootKey,
      commit.selectionBefore,
      commit.before
    );
  }
}

function takeOwnership(
  state: CaretState,
  rootEditor: Editor,
  actor: Editor,
  rootKey: string | undefined,
  previous: Selection | null,
  before?: DocumentValue
) {
  if (
    state.owner &&
    state.owner !== actor &&
    previous &&
    getSelectionRootKey(previous) === rootKey
  ) {
    parkSelectionForView(
      state,
      rootEditor,
      state.owner,
      previous,
      before ?? valueGet(rootEditor),
      state.generation
    );
  }
  state.owner = actor;
  state.bookmarks.delete(actor);
  state.generation += 1;
}

function detachView(state: CaretState, view: Editor) {
  state.mountedViews.delete(view);
  state.bookmarks.delete(view);
  if (state.owner === view) {
    state.owner = state.mountedViews.values().next().value ?? null;
  }
}

function unregisterMountedView(view: Editor): void {
  const { canonical, rootEditor, rootKey } = resolveView(view);
  const state = getCaretState(rootEditor, rootKey);
  if (state) {
    detachView(state, canonical);
    if (!state.mountedViews.size && !state.bookmarks.size) {
      CARET_BOOKS.get(rootEditor)?.buckets.delete(rootKey);
    }
  }
  VIEW_ROOTS.delete(canonical);
}

export function unregisterViewIfTracked(rootEd: Editor, view: Editor): void {
  CARET_BOOKS.get(rootEd)?.unregister(view);
}

/** Registers a mounted view in its session's caret book; returns an unregister cleanup. */
export function registerMountedView(view: Editor, root?: string): () => void {
  const { canonical, rootEditor, rootKey } = resolveView(
    view,
    root ?? canonicalView(view)?.state.root
  );
  const prevRootKey = VIEW_ROOTS.get(canonical);
  if (prevRootKey !== undefined && prevRootKey !== rootKey) {
    const prevState = getCaretState(rootEditor, prevRootKey);
    if (prevState) detachView(prevState, canonical);
  }
  VIEW_ROOTS.set(canonical, rootKey);
  const state = getOrCreateCaretState(rootEditor, rootKey);
  state.mountedViews.add(canonical);
  state.owner ??= canonical;
  return () => unregisterMountedView(canonical);
}

/** Returns true when at least one other mounted view shares `view`'s session root. */
export function hasPeerViews(view: Editor): boolean {
  const { canonical, rootEditor, rootKey } = resolveView(view);
  const state = getCaretState(rootEditor, rootKey);
  return Boolean(
    state &&
    state.mountedViews.size > (state.mountedViews.has(canonical) ? 1 : 0)
  );
}

/** Returns true when `view` currently owns the shared live caret (or has no peers). */
export function holdsViewCaret(view: Editor): boolean {
  const { canonical, rootEditor, rootKey } = resolveView(view);
  const state = getCaretState(rootEditor, rootKey);
  return (
    !state ||
    state.mountedViews.size <= 1 ||
    state.owner === null ||
    state.owner === canonical
  );
}

/** Returns the monotonic placement generation for `view`'s session root. */
export function getViewPlacementGeneration(view: Editor): number {
  const { rootEditor, rootKey } = resolveView(view);
  return getCaretState(rootEditor, rootKey)?.generation ?? 0;
}

/** Returns true when a placement occurred on `view`'s session root since `gen`. */
export const wasViewPlacedSince = (view: Editor, gen: number): boolean =>
  getViewPlacementGeneration(view) > gen;

/** Resolves `view`'s parked bookmark against the current live document, or null if absent/deleted. */
export function resolveParkedViewCaret(view: Editor): Selection | null {
  const { canonical, rootEditor, rootKey } = resolveView(view);
  const bookmark = getCaretState(rootEditor, rootKey)?.bookmarks.get(canonical);
  if (!bookmark) return null;
  if (bookmark.selection.kind === 'raw') return bookmark.selection.selection;
  const session = getSessionForKeyLookup(rootEditor);
  if (!session) return null;
  const children = childrenGet(canonical, bookmark.root);
  const { anchor, focus } = bookmark.selection;
  const anchorHit = findLeafByKey(children, session, anchor.key);
  const focusHit =
    focus.key === anchor.key
      ? anchorHit
      : findLeafByKey(children, session, focus.key);
  if (!isTextNode(anchorHit?.node) || !isTextNode(focusHit?.node)) return null;
  const rootProp = optRoot(bookmark.root);
  return {
    anchor: {
      offset: clampLeafOffset(anchor.offset, anchorHit.node),
      path: anchorHit.path,
      ...rootProp,
    },
    focus: {
      offset: clampLeafOffset(focus.offset, focusHit.node),
      path: focusHit.path,
      ...rootProp,
    },
    kind: 'text',
    ...rootProp,
  };
}

/** Parks a bookmark for `view` without taking caret ownership or mutating live selection. */
export function keepViewBookmark(
  view: Editor,
  sel: Selection,
  receipt: number
): void {
  const { canonical, rootEditor, rootKey } = resolveView(view);
  parkSelectionForView(
    getOrCreateCaretState(rootEditor, rootKey),
    rootEditor,
    canonical,
    sel,
    valueGet(canonical),
    receipt
  );
}

/** Claims caret ownership for `view`, parking the previous owner and committing `sel`. */
export function claimViewCaret(
  view: Editor,
  sel: Selection,
  opts?: { readonly origin?: string }
): void {
  const { canonical, rootEditor, rootKey } = resolveView(view);
  takeOwnership(
    getOrCreateCaretState(rootEditor, rootKey),
    rootEditor,
    canonical,
    rootKey,
    selectionGet(rootEditor)
  );
  view.tx((tx) => tx.setSelection(sel), {
    origin: opts?.origin ?? 'view-caret:claim',
    save: false,
    skipViewCaret: true,
  });
}
