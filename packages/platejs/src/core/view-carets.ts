import { getNodeAt, isSafeObjectKey } from './clone';
import { getRawSession, unwrapProjectionOrigin } from './commit-pipeline';
import type { Editor } from './editor-types';
import type { InternalSession } from './session';
import { applyStep, getNodeAtDoc } from './steps';
import { SelectionApi } from './tree-api';
import {
  type Commit,
  type Descendant,
  type DocumentValue,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
  type Selection,
} from './types';

interface KeyedTextSelection {
  readonly anchorKey: NodeKey;
  anchorOffset: number;
  readonly focusKey: NodeKey;
  focusOffset: number;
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

const CARET_BOOKS = new WeakMap<Editor, Map<string, CaretState>>();
const VIEW_ROOTS = new WeakMap<Editor, string>();
const VIEW_ALIASES = new WeakMap<Editor, Editor>();
const ACTIVE_ACTORS = new WeakMap<Editor, Editor[]>();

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
  return CARET_BOOKS.get(rootEditor)?.get(rootKey);
}

function getOrCreateCaretState(
  rootEditor: Editor,
  rootKey: string
): CaretState {
  let buckets = CARET_BOOKS.get(rootEditor);
  if (!buckets) {
    buckets = new Map();
    CARET_BOOKS.set(rootEditor, buckets);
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

function normalizeBookmarkRoot(root: unknown): string | undefined {
  return typeof root === 'string' && root.length > 0 && root !== 'main'
    ? root
    : undefined;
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
  try {
    const fromRange = normalizeBookmarkRoot(SelectionApi.root(sel));
    if (fromRange) return fromRange;
  } catch {
    // Cross-root selections fall back to the main root key.
  }
  return 'main';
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
    (() => {
      try {
        return normalizeBookmarkRoot(SelectionApi.root(sel));
      } catch {
        return undefined;
      }
    })();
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
  const anchorKey = session.hasNodeKey(anchorNode)
    ? session.getNodeKey(anchorNode)
    : session.getNodeKey(unwrapProjectionOrigin(anchorNode));
  const focusKey = session.hasNodeKey(focusNode)
    ? session.getNodeKey(focusNode)
    : session.getNodeKey(unwrapProjectionOrigin(focusNode));
  return {
    root,
    selection: {
      anchorKey,
      anchorOffset: Math.max(
        0,
        Math.min(sel.anchor.offset, anchorNode.text.length)
      ),
      focusKey,
      focusOffset: Math.max(
        0,
        Math.min(sel.focus.offset, focusNode.text.length)
      ),
      kind: 'text',
    },
  };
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
  state.bookmarks.set(view, {
    generation,
    root: keyed.root,
    selection: keyed.selection,
  });
}

function mapOffsetAcrossSplice(
  offset: number,
  stepOffset: number,
  removedLen: number,
  insertLen: number
): number {
  if (offset < stepOffset) return offset;
  if (offset >= stepOffset + removedLen) {
    return offset - removedLen + insertLen;
  }
  return stepOffset + insertLen;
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

function getActiveViewCaretActor(rootEditor: Editor): Editor {
  const top = ACTIVE_ACTORS.get(rootEditor)?.at(-1);
  return top ? canonicalView(top) : canonicalView(rootEditor);
}

/** Internal commit hook invoked by `core/editor.ts` on every published commit. */
export function onViewCaretCommit(rootEditor: Editor, commit: Commit): void {
  const buckets = CARET_BOOKS.get(rootEditor);
  if (!buckets || buckets.size === 0) return;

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
        if (step.kind === 'spliceText') {
          const leaf = getNodeAtDoc(stepDoc, step.path, step.root);
          if (leaf && isTextNode(leaf) && session.hasNodeKey(leaf)) {
            const leafKey = session.getNodeKey(leaf);
            const remLen = step.removed.length;
            const insLen = step.insert.length;
            const stepRoot = normalizeBookmarkRoot(step.root);
            for (const state of buckets.values()) {
              for (const bm of state.bookmarks.values()) {
                if (bm.selection.kind !== 'text' || bm.root !== stepRoot) {
                  continue;
                }
                if (bm.selection.anchorKey === leafKey) {
                  bm.selection.anchorOffset = mapOffsetAcrossSplice(
                    bm.selection.anchorOffset,
                    step.offset,
                    remLen,
                    insLen
                  );
                }
                if (bm.selection.focusKey === leafKey) {
                  bm.selection.focusOffset = mapOffsetAcrossSplice(
                    bm.selection.focusOffset,
                    step.offset,
                    remLen,
                    insLen
                  );
                }
              }
            }
          }
        } else if (step.kind === 'splitNode') {
          const leaf = getNodeAtDoc(stepDoc, step.path, step.root);
          const nextDoc = multiStep ? applyStep(stepDoc, step) : commit.after;
          if (leaf && isTextNode(leaf) && session.hasNodeKey(leaf)) {
            const leftKey = session.getNodeKey(leaf);
            const rightPath: Path = [
              ...step.path.slice(0, -1),
              (step.path.at(-1) ?? 0) + 1,
            ];
            const rightLeaf = getNodeAtDoc(nextDoc, rightPath, step.root);
            const rightKey =
              rightLeaf &&
              isTextNode(rightLeaf) &&
              session.hasNodeKey(rightLeaf)
                ? session.getNodeKey(rightLeaf)
                : null;
            const stepRoot = normalizeBookmarkRoot(step.root);
            if (rightKey !== null) {
              for (const state of buckets.values()) {
                for (const bm of state.bookmarks.values()) {
                  if (bm.selection.kind !== 'text' || bm.root !== stepRoot) {
                    continue;
                  }
                  let { anchorKey, anchorOffset, focusKey, focusOffset } =
                    bm.selection;
                  let changed = false;
                  if (anchorKey === leftKey && anchorOffset > step.position) {
                    anchorKey = rightKey;
                    anchorOffset -= step.position;
                    changed = true;
                  }
                  if (focusKey === leftKey && focusOffset > step.position) {
                    focusKey = rightKey;
                    focusOffset -= step.position;
                    changed = true;
                  }
                  if (changed) {
                    bm.selection = {
                      anchorKey,
                      anchorOffset,
                      focusKey,
                      focusOffset,
                      kind: 'text',
                    };
                  }
                }
              }
            }
          }
          stepDoc = nextDoc;
          continue;
        } else if (step.kind === 'joinNodes') {
          const curIdx = step.path.at(-1) ?? 0;
          if (curIdx > 0) {
            const prevPath: Path = [...step.path.slice(0, -1), curIdx - 1];
            const prevLeaf = getNodeAtDoc(stepDoc, prevPath, step.root);
            const curLeaf = getNodeAtDoc(stepDoc, step.path, step.root);
            if (
              prevLeaf &&
              curLeaf &&
              isTextNode(prevLeaf) &&
              isTextNode(curLeaf) &&
              session.hasNodeKey(prevLeaf) &&
              session.hasNodeKey(curLeaf)
            ) {
              const prevKey = session.getNodeKey(prevLeaf);
              const curKey = session.getNodeKey(curLeaf);
              const stepRoot = normalizeBookmarkRoot(step.root);
              for (const state of buckets.values()) {
                for (const bm of state.bookmarks.values()) {
                  if (bm.selection.kind !== 'text' || bm.root !== stepRoot) {
                    continue;
                  }
                  let { anchorKey, anchorOffset, focusKey, focusOffset } =
                    bm.selection;
                  let changed = false;
                  if (anchorKey === curKey) {
                    anchorKey = prevKey;
                    anchorOffset += step.position;
                    changed = true;
                  }
                  if (focusKey === curKey) {
                    focusKey = prevKey;
                    focusOffset += step.position;
                    changed = true;
                  }
                  if (changed) {
                    bm.selection = {
                      anchorKey,
                      anchorOffset,
                      focusKey,
                      focusOffset,
                      kind: 'text',
                    };
                  }
                }
              }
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
    const actor = getActiveViewCaretActor(rootEditor);
    const actorRootKey = VIEW_ROOTS.get(actor);
    const state =
      actorRootKey !== undefined ? buckets.get(actorRootKey) : undefined;
    if (state && state.mountedViews.has(actor)) {
      if (
        state.owner &&
        state.owner !== actor &&
        commit.selectionBefore &&
        getSelectionRootKey(commit.selectionBefore) === actorRootKey
      ) {
        parkSelectionForView(
          state,
          rootEditor,
          state.owner,
          commit.selectionBefore,
          commit.before,
          state.generation
        );
      }
      state.owner = actor;
      state.bookmarks.delete(actor);
      state.generation += 1;
    }
  }
}

/** Removes a destroyed view from its session's caret book if still registered. */
export function unregisterMountedView(view: Editor): void {
  const canonical = canonicalView(view);
  const rootEditor = unwrapRootEditor(canonical);
  const rootKey = VIEW_ROOTS.get(canonical) ?? getViewRootKey(canonical);
  const state = getCaretState(rootEditor, rootKey);
  if (state) {
    state.mountedViews.delete(canonical);
    state.bookmarks.delete(canonical);
    if (state.owner === canonical) {
      state.owner =
        state.mountedViews.size > 0 ? [...state.mountedViews][0] : null;
    }
    if (state.mountedViews.size === 0 && state.bookmarks.size === 0) {
      CARET_BOOKS.get(rootEditor)?.delete(rootKey);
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
    if (prevState) {
      prevState.mountedViews.delete(canonical);
      prevState.bookmarks.delete(canonical);
      if (prevState.owner === canonical) {
        prevState.owner =
          prevState.mountedViews.size > 0
            ? [...prevState.mountedViews][0]
            : null;
      }
    }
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
  const state = getCaretState(
    unwrapRootEditor(canonical),
    getViewRootKey(canonical)
  );
  if (!state) return false;
  return state.mountedViews.has(canonical)
    ? state.mountedViews.size > 1
    : state.mountedViews.size > 0;
}

/** Returns true when `view` currently owns the shared live caret (or has no peers). */
export function holdsViewCaret(view: Editor): boolean {
  const canonical = canonicalView(view);
  const state = getCaretState(
    unwrapRootEditor(canonical),
    getViewRootKey(canonical)
  );
  if (!state) return true;
  if (state.mountedViews.size <= 1) return true;
  return state.owner === null || state.owner === canonical;
}

/** Returns the monotonic placement generation for `view`'s session root. */
export function getViewPlacementGeneration(view: Editor): number {
  const canonical = canonicalView(view);
  return (
    getCaretState(unwrapRootEditor(canonical), getViewRootKey(canonical))
      ?.generation ?? 0
  );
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
    bookmark.selection.anchorKey
  );
  const focusHit =
    bookmark.selection.focusKey === bookmark.selection.anchorKey
      ? anchorHit
      : findLeafByKey(children, session, bookmark.selection.focusKey);
  if (
    !anchorHit ||
    !focusHit ||
    !isTextNode(anchorHit.node) ||
    !isTextNode(focusHit.node)
  ) {
    return null;
  }
  const rootProp = bookmark.root ? { root: bookmark.root } : {};
  const anchor: Point = {
    offset: Math.max(
      0,
      Math.min(bookmark.selection.anchorOffset, anchorHit.node.text.length)
    ),
    path: anchorHit.path,
    ...rootProp,
  };
  const focus: Point = {
    offset: Math.max(
      0,
      Math.min(bookmark.selection.focusOffset, focusHit.node.text.length)
    ),
    path: focusHit.path,
    ...rootProp,
  };
  return {
    anchor,
    focus,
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
  const liveSel = rootEditor.read.selection();
  if (
    state.owner &&
    state.owner !== canonical &&
    liveSel &&
    getSelectionRootKey(liveSel) === rootKey
  ) {
    parkSelectionForView(
      state,
      rootEditor,
      state.owner,
      liveSel,
      rootEditor.read.value(),
      state.generation
    );
  }
  state.owner = canonical;
  state.bookmarks.delete(canonical);
  state.generation += 1;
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
