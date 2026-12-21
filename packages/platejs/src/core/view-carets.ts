import { getNodeAt, isSafeObjectKey } from './clone';
import { getRawSession, unwrapProjectionOrigin } from './commit-pipeline';
import type { Editor } from './editor-types';
import { trySelectionRoot } from './selection-root';
import type { InternalSession } from './session';
import {
  mapSpliceOffset,
  normalizeMappedRoot as normalizeBookmarkRoot,
} from './step-mapping';
import { applyStep, getNodeAtDoc } from './steps';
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

interface KeyedTextSelection {
  readonly anchor: KeyedPoint;
  readonly focus: KeyedPoint;
  readonly kind: 'text';
}

type KeyedSelection =
  | KeyedTextSelection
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
}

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
  if (alias === target) return;
  VIEW_ALIASES.set(alias, target);
}

function canonicalView(view: Editor): Editor {
  let cur = view;
  let hops = 0;
  while (hops < 16) {
    const next = VIEW_ALIASES.get(cur);
    if (!next || next === cur) break;
    cur = next;
    hops += 1;
  }
  return cur;
}

function unwrapRootEditor(view: Editor): Editor {
  let cur = canonicalView(view) as Editor & { readonly editor?: Editor };
  while (cur.editor && cur.editor !== cur) {
    cur = canonicalView(cur.editor) as Editor & { readonly editor?: Editor };
  }
  return cur;
}

function getCaretState(
  rootEditor: Editor,
  rootKey: string
): CaretState | undefined {
  return CARET_BOOKS.get(rootEditor)?.buckets.get(rootKey);
}

function viewState(canonical: Editor) {
  return getCaretState(unwrapRootEditor(canonical), getViewRootKey(canonical));
}

function getOrCreateCaretState(
  rootEditor: Editor,
  rootKey: string
): CaretState {
  let buckets = CARET_BOOKS.get(rootEditor)?.buckets;
  if (!buckets) {
    buckets = new Map();
    CARET_BOOKS.set(rootEditor, {
      buckets,
      commit: updateViewCarets,
      place: getActiveViewCaretActor,
    });
  }
  let state = buckets.get(rootKey);
  if (!state) {
    state = {
      bookmarks: new Map(),
      generation: 0,
      mountedViews: new Set(),
      owner: null,
    };
    buckets.set(rootKey, state);
  }
  return state;
}

function getViewRootKey(view: Editor): string {
  const canonical = canonicalView(view);
  return (
    VIEW_ROOTS.get(canonical) ??
    normalizeBookmarkRoot(canonical.read?.view?.root?.()) ??
    'main'
  );
}

function getSelectionRootKey(sel: Selection): string {
  const direct = normalizeBookmarkRoot('root' in sel ? sel.root : undefined);
  if (direct) return direct;
  return normalizeBookmarkRoot(trySelectionRoot(sel)) ?? 'main';
}

function getDocRootChildren(
  doc: DocumentValue,
  root: string | undefined
): readonly Descendant[] {
  if (root === undefined) return doc.children;
  return isSafeObjectKey(root) && doc.roots && Object.hasOwn(doc.roots, root)
    ? doc.roots[root]
    : [];
}

function getSessionForKeyLookup(
  editor: Editor
): Pick<InternalSession, 'getNodeKey' | 'hasNodeKey'> | null {
  const raw = getRawSession(editor) as Partial<InternalSession> | null;
  if (
    raw &&
    typeof raw.getNodeKey === 'function' &&
    typeof raw.hasNodeKey === 'function'
  ) {
    return raw as Pick<InternalSession, 'getNodeKey' | 'hasNodeKey'>;
  }
  return null;
}

function toKeyedSelection(
  rootEditor: Editor,
  sel: Selection,
  doc: DocumentValue
): {
  readonly root: string | undefined;
  readonly selection: KeyedSelection;
} | null {
  if (sel.kind !== 'text') {
    const root = 'root' in sel ? normalizeBookmarkRoot(sel.root) : undefined;
    return {
      root,
      selection: { kind: 'raw', selection: sel },
    };
  }
  const session = getSessionForKeyLookup(rootEditor);
  if (!session) return null;
  const root =
    normalizeBookmarkRoot(sel.root) ??
    normalizeBookmarkRoot(trySelectionRoot(sel));
  const anchorNode = getNodeAt(getDocRootChildren(doc, root), sel.anchor.path);
  const focusNode = getNodeAt(getDocRootChildren(doc, root), sel.focus.path);
  if (
    !anchorNode ||
    !focusNode ||
    !isTextNode(anchorNode) ||
    !isTextNode(focusNode)
  ) {
    return null;
  }
  const keyed = (node: TextNode, offset: number): KeyedPoint => ({
    key: session.getNodeKey(
      session.hasNodeKey(node) ? node : unwrapProjectionOrigin(node)
    ),
    offset: clampOffset(offset, node),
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

function clampOffset(offset: number, leaf: TextNode) {
  return Math.max(0, Math.min(offset, leaf.text.length));
}

function findLeafByKey(
  children: readonly Descendant[],
  session: Pick<InternalSession, 'getNodeKey' | 'hasNodeKey'>,
  targetKey: NodeKey
): { readonly node: Descendant; readonly path: Path } | null {
  const walk = (
    list: readonly Descendant[],
    prefix: Path
  ): { readonly node: Descendant; readonly path: Path } | null => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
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
        const hit = walk(node.children, path);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(children, []);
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
  if (!keyed) return;
  state.bookmarks.set(view, { generation, ...keyed });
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
  let stack = ACTIVE_ACTORS.get(root);
  if (!stack) {
    stack = [];
    ACTIVE_ACTORS.set(root, stack);
  }
  stack.push(canonical);
  try {
    return fn();
  } finally {
    stack.pop();
    if (stack.length === 0) ACTIVE_ACTORS.delete(root);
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
  let hasAnyMounted = false;
  let hasAnyBookmarks = false;
  for (const state of buckets.values()) {
    if (state.mountedViews.size > 0) hasAnyMounted = true;
    if (state.bookmarks.size > 0) hasAnyBookmarks = true;
  }
  if (!hasAnyMounted && !hasAnyBookmarks) return;

  if (commit.docChanged && hasAnyBookmarks && commit.steps.length > 0) {
    const session = getSessionForKeyLookup(rootEditor);
    if (session) {
      let stepDoc = commit.before;
      const multiStep = commit.steps.length > 1;
      for (const step of commit.steps) {
        if (step.kind === 'spliceText' || step.kind === 'splitNode') {
          const leaf = getNodeAtDoc(stepDoc, step.path, step.root);
          if (step.kind === 'splitNode') {
            stepDoc = multiStep ? applyStep(stepDoc, step) : commit.after;
          }
          if (isTextNode(leaf) && session.hasNodeKey(leaf)) {
            const key = session.getNodeKey(leaf);
            if (step.kind === 'spliceText') {
              const removed = step.removed.length;
              const inserted = step.insert.length;
              updateBookmarks(buckets, step.root, key, (point) => {
                point.offset = mapSpliceOffset(
                  point.offset,
                  step.offset,
                  removed,
                  inserted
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
                updateBookmarks(buckets, step.root, key, (point) => {
                  if (point.offset > step.position) {
                    point.key = rightKey;
                    point.offset -= step.position;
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
                (point) => {
                  point.key = leftKey;
                  point.offset += step.position;
                }
              );
            }
          }
        }
        if (multiStep && step.kind !== 'setSelection') {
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
  const skipViewCaret =
    rawMeta.skipViewCaret === true ||
    rawMeta.withoutPlacement === true ||
    commit.tags.includes('without-placement');

  if (commit.selectionChanged && !skipViewCaret) {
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
    if (state && state.mountedViews.has(actor)) {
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
      before ?? rootEditor.read.value(),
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

/** Removes a destroyed view from its session's caret book if still registered. */
export function unregisterMountedView(view: Editor): void {
  const canonical = canonicalView(view);
  const rootEditor = unwrapRootEditor(canonical);
  const rootKey = VIEW_ROOTS.get(canonical) ?? getViewRootKey(canonical);
  const state = getCaretState(rootEditor, rootKey);
  if (state) {
    detachView(state, canonical);
    if (state.mountedViews.size === 0 && state.bookmarks.size === 0) {
      CARET_BOOKS.get(rootEditor)?.buckets.delete(rootKey);
    }
  }
  VIEW_ROOTS.delete(canonical);
}

/** Registers a mounted view in its session's caret book; returns an unregister cleanup. */
export function registerMountedView(view: Editor, root?: string): () => void {
  const canonical = canonicalView(view);
  const rootEditor = unwrapRootEditor(canonical);
  const rootKey =
    normalizeBookmarkRoot(root ?? canonical.read?.view?.root?.()) ?? 'main';
  const prevRootKey = VIEW_ROOTS.get(canonical);
  if (prevRootKey !== undefined && prevRootKey !== rootKey) {
    const prevState = getCaretState(rootEditor, prevRootKey);
    if (prevState) detachView(prevState, canonical);
  }
  VIEW_ROOTS.set(canonical, rootKey);
  const state = getOrCreateCaretState(rootEditor, rootKey);
  state.mountedViews.add(canonical);
  if (state.owner === null) {
    state.owner = canonical;
  }
  return () => {
    unregisterMountedView(canonical);
  };
}

/** Returns true when at least one other mounted view shares `view`'s session root. */
export function hasPeerViews(view: Editor): boolean {
  const canonical = canonicalView(view);
  const state = viewState(canonical);
  if (!state) return false;
  return state.mountedViews.has(canonical)
    ? state.mountedViews.size > 1
    : state.mountedViews.size > 0;
}

/** Returns true when `view` currently owns the shared live caret (or has no peers). */
export function holdsViewCaret(view: Editor): boolean {
  const canonical = canonicalView(view);
  const state = viewState(canonical);
  if (!state) return true;
  if (state.mountedViews.size <= 1) return true;
  return state.owner === null || state.owner === canonical;
}

/** Returns the monotonic placement generation for `view`'s session root. */
export function getViewPlacementGeneration(view: Editor): number {
  const canonical = canonicalView(view);
  return viewState(canonical)?.generation ?? 0;
}

/** Returns true when a placement occurred on `view`'s session root since `gen`. */
export function wasViewPlacedSince(view: Editor, gen: number): boolean {
  return getViewPlacementGeneration(view) > gen;
}

/** Resolves `view`'s parked bookmark against the current live document, or null if absent/deleted. */
export function resolveParkedViewCaret(view: Editor): Selection | null {
  const canonical = canonicalView(view);
  const rootEditor = unwrapRootEditor(canonical);
  const state = getCaretState(rootEditor, getViewRootKey(canonical));
  if (!state) return null;
  const bookmark = state.bookmarks.get(canonical);
  if (!bookmark) return null;
  if (bookmark.selection.kind === 'raw') {
    return bookmark.selection.selection;
  }
  const session = getSessionForKeyLookup(rootEditor);
  if (!session) return null;
  const children = canonical.read.children(bookmark.root);
  const anchorHit = findLeafByKey(
    children,
    session,
    bookmark.selection.anchor.key
  );
  const focusHit =
    bookmark.selection.focus.key === bookmark.selection.anchor.key
      ? anchorHit
      : findLeafByKey(children, session, bookmark.selection.focus.key);
  if (
    !anchorHit ||
    !focusHit ||
    !isTextNode(anchorHit.node) ||
    !isTextNode(focusHit.node)
  ) {
    return null;
  }
  const rootProp = bookmark.root ? { root: bookmark.root } : {};
  return {
    anchor: {
      offset: clampOffset(bookmark.selection.anchor.offset, anchorHit.node),
      path: anchorHit.path,
      ...rootProp,
    },
    focus: {
      offset: clampOffset(bookmark.selection.focus.offset, focusHit.node),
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
  const canonical = canonicalView(view);
  const rootEditor = unwrapRootEditor(canonical);
  const state = getOrCreateCaretState(rootEditor, getViewRootKey(canonical));
  parkSelectionForView(
    state,
    rootEditor,
    canonical,
    sel,
    canonical.read.value(),
    receipt
  );
}

/** Claims caret ownership for `view`, parking the previous owner and committing `sel`. */
export function claimViewCaret(
  view: Editor,
  sel: Selection,
  opts?: { readonly origin?: string }
): void {
  const canonical = canonicalView(view);
  const rootEditor = unwrapRootEditor(canonical);
  const rootKey = getViewRootKey(canonical);
  const state = getOrCreateCaretState(rootEditor, rootKey);
  takeOwnership(
    state,
    rootEditor,
    canonical,
    rootKey,
    rootEditor.read.selection()
  );
  view.tx(
    (tx) => {
      tx.setSelection(sel);
    },
    {
      origin: opts?.origin ?? 'view-caret:claim',
      save: false,
      skipViewCaret: true,
    }
  );
}
