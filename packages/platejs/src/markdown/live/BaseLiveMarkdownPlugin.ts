import {
  blockAt,
  decorationFacet,
  definePlugin,
  Delete,
  type Descendant,
  type Editor,
  getEditorReadOnlyState,
  getEditorViewingState,
  getPluginViewStore,
  hasPlugin,
  InsertBreak,
  isEditorComposing,
  isElementNode,
  isTextNode,
  keymap,
  lifecycleFacet,
  type NodeKey,
  nodeKey,
  nodesPath,
  override,
  type Path,
  pluginStoreFacet,
  provide,
  selectionGet,
  setEditorViewing,
  type StateStore,
  subscribeEditorViewState,
} from '../../core';
import type {
  Decoration,
  MarkDecoration,
  NodeDecoration,
  ReplaceDecoration,
  WidgetDecoration,
} from '../../core/public-types';
import { resolveEditorFromTarget } from '../../core/tx-internal';
import {
  handleLiveMarkdownBackspace,
  handleLiveMarkdownInsertBreak,
  handleLiveMarkdownTab,
  handleLiveMarkdownVerticalArrow,
} from './commands.internal';
import {
  blockStateText,
  commitChangedBlockIndices,
  COMPOSING_REVEAL_CACHE,
  ensureDocScanCache,
  firstLineOf,
  getBlockSelectionSpan,
  getLeafOffsetInBlock,
  INITIAL_BLOCK_STATE,
  isLiveMarkdownCodeContext,
  type LiveMarkdownMode,
  type LiveMarkdownOptions,
  type LiveMarkdownReveal,
  type LiveMarkdownSyntaxOptions,
  type LiveMarkdownViewState,
  parseBlock,
  resolveOptions,
  type RevealToken,
} from './scanner.internal';

export {
  isLiveMarkdownCodeContext,
  type LiveMarkdownMode,
  type LiveMarkdownOptions,
  type LiveMarkdownReveal,
  type LiveMarkdownSyntaxOptions,
  type LiveMarkdownViewState,
};

type PointerGuardState = {
  dragging: boolean;
  flushPending: Set<() => void>;
};

const EMPTY_DECORATIONS: readonly Decoration[] =
  /*#__PURE__*/
  Object.freeze([]);
const MAX_KEYED_DIRTY_BLOCKS = 64;
const OWNED_VIEWING =
  /*#__PURE__*/
  new WeakMap<Editor, boolean>();
const EXPLICIT_MODE_EDITORS =
  /*#__PURE__*/
  new WeakSet<Editor>();
const POINTER_GUARDS =
  /*#__PURE__*/
  new WeakMap<Editor, PointerGuardState>();

const getViewStore = (
  editor: Editor
): StateStore<LiveMarkdownViewState> | undefined =>
  hasPlugin(editor, 'live_markdown')
    ? getPluginViewStore<LiveMarkdownViewState>(editor, 'live_markdown')
    : undefined;

const parentViewOf = (editor: Editor): Editor | undefined => {
  const parent = (editor as { readonly editor?: Editor }).editor;
  return parent && typeof parent === 'object' && parent !== editor
    ? parent
    : undefined;
};

const viewChainOf = (editor: Editor): Editor[] => {
  const chain: Editor[] = [];
  let cur: Editor | undefined = editor;
  while (cur && !chain.includes(cur)) {
    chain.push(cur);
    cur = parentViewOf(cur);
  }
  return chain;
};

const releaseParentOwnedViewing = (editor: Editor): void => {
  for (const cur of viewChainOf(editor)) {
    if (cur === editor) continue;
    if (OWNED_VIEWING.get(cur)) {
      OWNED_VIEWING.set(cur, false);
      if (!getEditorReadOnlyState(cur)) {
        setEditorViewing(cur, false);
      }
    }
  }
};

/** Internal helper keeping view-local read-only synced with `'read'` mode. */
export const syncLiveMarkdownReadMode = (
  editor: Editor,
  mode: LiveMarkdownMode
): void => {
  releaseParentOwnedViewing(editor);
  if (mode === 'read') {
    if (!getEditorViewingState(editor)) {
      OWNED_VIEWING.set(editor, true);
      setEditorViewing(editor, true);
    }
    return;
  }
  if (OWNED_VIEWING.get(editor)) {
    OWNED_VIEWING.set(editor, false);
    if (!getEditorReadOnlyState(editor)) {
      setEditorViewing(editor, false);
    }
  }
};

/** Internal helper syncing a view's `viewStore` to its resolved mode on mount. */
export const syncLiveMarkdownViewStore = (editor: Editor): LiveMarkdownMode => {
  releaseParentOwnedViewing(editor);
  const resolved = liveMarkdownGetMode(editor);
  const store = getViewStore(editor);
  if (
    store &&
    !EXPLICIT_MODE_EDITORS.has(editor) &&
    store.get('mode') !== resolved
  ) {
    store.set({ mode: resolved });
  }
  return resolved;
};

/** Internal helper keeping `'read'` viewing locked if host `readOnly` toggles off. */
export const observeLiveMarkdownReadLock = (editor: Editor): (() => void) =>
  subscribeEditorViewState(editor, () => {
    if (
      liveMarkdownGetMode(editor) === 'read' &&
      !getEditorViewingState(editor)
    ) {
      OWNED_VIEWING.set(editor, true);
      setEditorViewing(editor, true);
    }
  });

/** Returns the active view-local `LiveMarkdownPlugin` mode (`'live' | 'source' | 'read'`). */
export function liveMarkdownGetMode(editor: Editor): LiveMarkdownMode {
  for (const cur of viewChainOf(editor)) {
    const store = getViewStore(cur);
    if (!store) continue;
    const mode = store.get('mode');
    if (
      (mode === 'live' || mode === 'source' || mode === 'read') &&
      EXPLICIT_MODE_EDITORS.has(cur)
    ) {
      return mode;
    }
  }
  const own = getViewStore(editor)?.get('mode');
  if (own === 'live' || own === 'source' || own === 'read') return own;
  return resolveOptions(editor).defaultMode;
}

/** Updates the active view-local `LiveMarkdownPlugin` mode (`'live' | 'source' | 'read'`). */
export function liveMarkdownSetMode(
  editor: Editor,
  mode: LiveMarkdownMode
): LiveMarkdownMode {
  EXPLICIT_MODE_EDITORS.add(editor);
  const store = getViewStore(editor);
  if (store && store.get('mode') !== mode) {
    store.set({ mode });
  }
  syncLiveMarkdownReadMode(editor, mode);
  return mode;
}

/** Internal helper subscribing to mode updates along a view's scope chain. */
export function subscribeLiveMarkdownMode(
  editor: Editor,
  listener: () => void
): () => void {
  const ownStore = getViewStore(editor);
  const syncInherited = () => {
    const resolved = liveMarkdownGetMode(editor);
    if (
      ownStore &&
      !EXPLICIT_MODE_EDITORS.has(editor) &&
      ownStore.get('mode') !== resolved
    ) {
      ownStore.set({ mode: resolved });
      return;
    }
    listener();
  };
  const unsubs: Array<() => void> = [];
  for (const cur of viewChainOf(editor)) {
    const st = getViewStore(cur);
    if (!st) continue;
    unsubs.push(st.subscribe(cur === editor ? listener : syncInherited));
  }
  return () => {
    for (const u of unsubs) u();
  };
}

/** Internal pointer-drag reveal deferral hook used by `LiveMarkdownPlugin`'s React slot. */
export function setLiveMarkdownPointerDragging(
  editor: Editor,
  dragging: boolean
): void {
  let state = POINTER_GUARDS.get(editor);
  if (!state) {
    state = { dragging: false, flushPending: new Set() };
    POINTER_GUARDS.set(editor, state);
  }
  if (state.dragging === dragging) return;
  state.dragging = dragging;
  if (!dragging) flushLiveMarkdownDeferred(editor);
}

/** Internal helper flushing deferred reveal refreshes after pointer drag or IME composition ends. */
export function flushLiveMarkdownDeferred(editor: Editor): void {
  const state = POINTER_GUARDS.get(editor);
  if (!state || state.dragging || state.flushPending.size === 0) return;
  const fns = [...state.flushPending];
  state.flushPending.clear();
  for (const fn of fns) fn();
}

const isPointerDragging = (editor: Editor): boolean =>
  Boolean(POINTER_GUARDS.get(editor)?.dragging);

const scheduleAfterPointerDrag = (editor: Editor, fn: () => void): void => {
  let state = POINTER_GUARDS.get(editor);
  if (!state) {
    state = { dragging: false, flushPending: new Set() };
    POINTER_GUARDS.set(editor, state);
  }
  state.flushPending.add(fn);
};

function activeSelectionBlockKeys(editor: Editor): Set<NodeKey> {
  const keys = new Set<NodeKey>();
  const sel = selectionGet(editor);
  if (!sel || sel.kind !== 'text') return keys;
  const { root } = sel;
  const minB = Math.min(sel.anchor.path[0], sel.focus.path[0]);
  const maxB = Math.max(sel.anchor.path[0], sel.focus.path[0]);
  if (maxB - minB > MAX_KEYED_DIRTY_BLOCKS) return keys;
  for (let i = minB; i <= maxB; i += 1) {
    const blk = blockAt(editor, i, root);
    if (blk) {
      const k = nodeKey(editor, blk);
      if (k !== null) keys.add(k);
    }
  }
  return keys;
}

function readBlockDecorations(
  editor: Editor,
  entry: readonly [Descendant, Path],
  isStatic = false
): readonly Decoration[] {
  const [node, path] = entry;
  if (!path.length) return EMPTY_DECORATIONS;
  const blockIndex = path[0];
  const rawMode = liveMarkdownGetMode(editor);
  const mode: LiveMarkdownMode =
    isStatic && rawMode !== 'source' ? 'read' : rawMode;
  const lastCommit = isStatic ? null : editor.lastCommit?.();
  const commitIndices =
    lastCommit && lastCommit.docChanged
      ? commitChangedBlockIndices(lastCommit)
      : null;

  if (isElementNode(node)) {
    if (path.length !== 1) return EMPTY_DECORATIONS;
    if (mode === 'source') {
      const dec: NodeDecoration = {
        at: path,
        attributes: { 'data-live-markdown-mode': 'source' },
        kind: 'node',
      };
      return [dec];
    }
    const options = resolveOptions(editor);
    const [cache] = ensureDocScanCache(
      editor,
      undefined,
      options,
      commitIndices
    );
    const stateBefore = cache.statesBefore[blockIndex] ?? INITIAL_BLOCK_STATE;
    const nextBlock = blockAt(editor, blockIndex + 1);
    const nextFirst =
      nextBlock && isElementNode(nextBlock)
        ? firstLineOf(blockStateText(nextBlock))
        : '';
    const parsed = parseBlock(node, stateBefore, nextFirst, options);
    const selSpan =
      mode === 'read' ? null : getBlockSelectionSpan(editor, node, blockIndex);
    const active = Boolean(
      selSpan !== null || (mode !== 'read' && options.reveal === 'always')
    );
    const dec: NodeDecoration = {
      at: path,
      attributes: {
        ...parsed.blockAttrs,
        'data-live-markdown-mode': mode,
        ...(active && { 'data-live-markdown-active': 'true' }),
      },
      kind: 'node',
    };
    return [dec];
  }

  if (!isTextNode(node)) return EMPTY_DECORATIONS;
  if (mode === 'source' && isStatic) return EMPTY_DECORATIONS;

  const block = blockAt(editor, blockIndex);
  if (!block || !isElementNode(block)) return EMPTY_DECORATIONS;
  const options = resolveOptions(editor);
  const [cache] = ensureDocScanCache(editor, undefined, options, commitIndices);
  const stateBefore = cache.statesBefore[blockIndex] ?? INITIAL_BLOCK_STATE;
  const nextBlock = blockAt(editor, blockIndex + 1);
  const nextFirst =
    nextBlock && isElementNode(nextBlock)
      ? firstLineOf(blockStateText(nextBlock))
      : '';
  const parsed = parseBlock(block, stateBefore, nextFirst, options);
  if (!parsed.tokens.length) return EMPTY_DECORATIONS;

  const [leafStart, leafEnd] = getLeafOffsetInBlock(block, path);
  if (leafEnd <= leafStart) return EMPTY_DECORATIONS;

  if (mode === 'source') {
    const decorations: Decoration[] = [];
    let keySeq = 0;
    for (const token of parsed.tokens) {
      if (token.end <= leafStart || token.start >= leafEnd) continue;
      let href: string | undefined;
      for (const m of token.marks) {
        const candidate = m.attrs['data-live-markdown-href'];
        if (candidate) {
          href = candidate;
          break;
        }
      }
      if (!href) continue;
      const a = Math.max(token.start, leafStart) - leafStart;
      const b = Math.min(token.end, leafEnd) - leafStart;
      if (b <= a) continue;
      const dec: MarkDecoration = {
        attributes: { 'data-live-markdown-href': href },
        key: `lmd-src-href-${blockIndex}-${keySeq}`,
        kind: 'mark',
        range: {
          anchor: { offset: a, path },
          focus: { offset: b, path },
        },
      };
      keySeq += 1;
      decorations.push(dec);
    }
    return decorations.length ? decorations : EMPTY_DECORATIONS;
  }

  const selSpan =
    mode === 'read' ? null : getBlockSelectionSpan(editor, block, blockIndex);

  const decorations: Decoration[] = [];
  let keySeq = 0;

  const isTokenRevealed = (token: RevealToken): boolean => {
    if (mode === 'read') return false;
    if (options.reveal === 'always') return true;
    if (!selSpan) return false;
    const [selStart, selEnd] = selSpan;
    if (options.reveal === 'line') {
      for (const line of parsed.lines) {
        if (token.start >= line.start && token.start <= line.end) {
          return line.start <= selEnd && selStart <= line.end;
        }
      }
    }
    return token.start <= selEnd && selStart <= token.end;
  };

  for (const token of parsed.tokens) {
    if (token.end <= leafStart || token.start >= leafEnd) continue;
    const revealed = isTokenRevealed(token);

    for (const d of token.delimiters) {
      const a = Math.max(d.start, leafStart) - leafStart;
      const b = Math.min(d.end, leafEnd) - leafStart;
      if (b <= a) continue;
      if (revealed) {
        const mark: MarkDecoration = {
          attributes: d.tablePipe
            ? {
                'data-live-markdown': 'syntax',
                'data-live-markdown-table-pipe': d.tablePipe,
              }
            : { 'data-live-markdown': 'syntax' },
          key: `lmd-syn-${blockIndex}-${(keySeq += 1)}`,
          kind: 'mark',
          range: {
            anchor: { offset: a, path },
            focus: { offset: b, path },
          },
        };
        decorations.push(mark);
      } else {
        const attrs: Record<string, string> =
          d.kind === 'task-marker'
            ? {
                'data-checked': d.taskChecked ? 'true' : 'false',
                'data-live-markdown': 'task-marker',
                'data-live-markdown-task-offset': String(
                  d.taskBracketOffset ?? d.start
                ),
              }
            : d.kind === 'list-bullet'
              ? { 'data-live-markdown': 'list-bullet' }
              : { 'data-live-markdown': 'hidden' };
        const rep: ReplaceDecoration = {
          atomic: false,
          attributes: attrs,
          key: `lmd-rep-${blockIndex}-${d.start}-${d.end}`,
          kind: 'replace',
          range: {
            anchor: { offset: a, path },
            focus: { offset: b, path },
          },
        };
        decorations.push(rep);
      }
    }

    if (token.emptyWidgets) {
      for (const ew of token.emptyWidgets) {
        if (ew.at < leafStart || ew.at > leafEnd) continue;
        const w: WidgetDecoration = {
          at: { offset: ew.at - leafStart, path },
          attributes: {
            'data-live-markdown': 'table-cell',
            'data-live-markdown-cell': ew.cellKey,
            ...(ew.align === 'center' || ew.align === 'right'
              ? { 'data-live-markdown-align': ew.align }
              : {}),
          },
          key: `lmd-ec-${blockIndex}-${ew.cellKey}-${ew.at}`,
          kind: 'widget',
          side: 0,
        };
        decorations.push(w);
      }
    }

    for (const m of token.marks) {
      const a = Math.max(m.start, leafStart) - leafStart;
      const b = Math.min(m.end, leafEnd) - leafStart;
      if (b <= a) continue;
      const mark: MarkDecoration = {
        attributes: m.attrs,
        key: `lmd-m-${blockIndex}-${(keySeq += 1)}`,
        kind: 'mark',
        range: {
          anchor: { offset: a, path },
          focus: { offset: b, path },
        },
      };
      decorations.push(mark);
    }
  }

  return decorations;
}

const defaultLiveMarkdownOptions: LiveMarkdownOptions = {
  commands: true,
  defaultMode: 'live',
  reveal: 'token',
  syntax: {
    highlight: true,
    math: true,
    wikilink: true,
  },
};

/**
 * Headless Bear 2 / Obsidian-style live Markdown preview plugin.
 *
 * Decorates plain-text Markdown paragraphs with inline replace and mark
 * decorations that hide syntax delimiters when the caret leaves a token and
 * reveal them on caret entry without mutating the document.
 */
export const BaseLiveMarkdownPlugin =
  /*#__PURE__*/
  definePlugin({
    build: ({ options }) => [
      provide(pluginStoreFacet, {
        initialState: (): LiveMarkdownViewState => ({ mode: 'live' }),
        initialViewState: (
          opts?: LiveMarkdownOptions
        ): LiveMarkdownViewState => ({
          mode: opts?.defaultMode ?? options.defaultMode ?? 'live',
        }),
        key: 'live_markdown',
      }),
      provide(lifecycleFacet, {
        key: 'live_markdown',
        mount: ({ editor }) => {
          const vs = getPluginViewStore<LiveMarkdownViewState>(
            editor,
            'live_markdown'
          );
          const initialMode = EXPLICIT_MODE_EDITORS.has(editor)
            ? liveMarkdownGetMode(editor)
            : (options.defaultMode ?? vs.get('mode') ?? 'live');
          if (vs.get('mode') !== initialMode) {
            vs.set({ mode: initialMode });
          }
          if (parentViewOf(editor)) {
            syncLiveMarkdownReadMode(editor, initialMode);
          }
          const stopView = vs.subscribe(() => {
            if (parentViewOf(editor)) {
              syncLiveMarkdownReadMode(editor, liveMarkdownGetMode(editor));
            }
          });
          const stopReadLock = parentViewOf(editor)
            ? observeLiveMarkdownReadLock(editor)
            : undefined;
          return () => {
            stopView();
            stopReadLock?.();
            if (OWNED_VIEWING.get(editor)) {
              OWNED_VIEWING.set(editor, false);
              if (!getEditorReadOnlyState(editor)) {
                setEditorViewing(editor, false);
              }
            }
          };
        },
      }),
      provide(decorationFacet, {
        decorate: {
          observe: ({
            editor,
            refresh,
          }: {
            readonly editor: Editor;
            readonly refresh: (opts?: unknown) => void;
          }) => {
            let prevKeys = activeSelectionBlockKeys(editor);
            const initSel = selectionGet(editor);
            let prevWasLarge = Boolean(
              initSel?.kind === 'text' &&
              Math.abs(initSel.focus.path[0] - initSel.anchor.path[0]) >
                MAX_KEYED_DIRTY_BLOCKS
            );
            let prevSelKey = '';
            let deferredKeys: Set<NodeKey> | 'all' | null = null;

            const selectionSignature = (): string => {
              const sel = selectionGet(editor);
              if (!sel || sel.kind !== 'text') return '';
              return `${sel.anchor.path.join('.')}:${sel.anchor.offset}-${sel.focus.path.join('.')}:${sel.focus.offset}`;
            };
            prevSelKey = selectionSignature();

            const flushRefresh = (target: Set<NodeKey> | 'all') => {
              if (target === 'all') {
                refresh({ nodeKeys: 'all' });
                return;
              }
              if (target.size > MAX_KEYED_DIRTY_BLOCKS) {
                refresh({ nodeKeys: 'all' });
                return;
              }
              if (target.size > 0) {
                refresh({ nodeKeys: [...target] });
              }
            };

            const flushDeferred = () => {
              if (!deferredKeys) return;
              const next = deferredKeys;
              deferredKeys = null;
              flushRefresh(next);
            };

            const enqueueDirty = (dirty: Set<NodeKey> | 'all') => {
              if (isPointerDragging(editor) || isEditorComposing(editor)) {
                if (dirty === 'all' || deferredKeys === 'all') {
                  deferredKeys = 'all';
                } else {
                  deferredKeys ??= new Set();
                  for (const k of dirty) deferredKeys.add(k);
                }
                scheduleAfterPointerDrag(editor, flushDeferred);
                return;
              }
              flushRefresh(dirty);
            };

            const stopCommit = editor.subscribe((commit) => {
              const mode = liveMarkdownGetMode(editor);
              const resolvedOptions = resolveOptions(editor);
              const dirty = new Set<NodeKey>();
              let forceAll = false;

              let commitIndices: readonly number[] | null = null;
              if (commit.docChanged) {
                if (!isEditorComposing(editor)) {
                  COMPOSING_REVEAL_CACHE.get(editor)?.clear();
                }
                commitIndices = commitChangedBlockIndices(commit);
                const [scanCache] = ensureDocScanCache(
                  editor,
                  undefined,
                  resolvedOptions,
                  commitIndices
                );
                const changedIndices = [...scanCache.pendingDirtyIndices];
                scanCache.pendingDirtyIndices.clear();
                if (changedIndices.length > MAX_KEYED_DIRTY_BLOCKS) {
                  forceAll = true;
                } else {
                  for (const idx of changedIndices) {
                    const blk = blockAt(editor, idx);
                    const k = blk ? nodeKey(editor, blk) : null;
                    if (k !== null) dirty.add(k);
                  }
                }
              }

              const nextSelKey = selectionSignature();
              if (nextSelKey !== prevSelKey) {
                prevSelKey = nextSelKey;
                if (!isEditorComposing(editor)) {
                  COMPOSING_REVEAL_CACHE.get(editor)?.clear();
                }
                const nextKeys = activeSelectionBlockKeys(editor);
                const sel = selectionGet(editor);
                const spansLarge = Boolean(
                  sel?.kind === 'text' &&
                  Math.abs(sel.focus.path[0] - sel.anchor.path[0]) >
                    MAX_KEYED_DIRTY_BLOCKS
                );
                if (mode === 'live' && resolvedOptions.reveal !== 'always') {
                  if (spansLarge || prevWasLarge) {
                    forceAll = true;
                  } else {
                    for (const k of prevKeys) {
                      if (nodesPath(editor, k)) dirty.add(k);
                    }
                    for (const k of nextKeys) dirty.add(k);
                  }
                }
                prevWasLarge = spansLarge;
                prevKeys = nextKeys;
              }

              if (
                commit.docChanged &&
                commitIndices &&
                !forceAll &&
                dirty.size > 0
              ) {
                for (const idx of commitIndices) {
                  const blk = blockAt(editor, idx);
                  const bk = blk ? nodeKey(editor, blk) : null;
                  if (bk !== null) dirty.delete(bk);
                }
              }

              if (forceAll) {
                enqueueDirty('all');
              } else if (dirty.size > 0) {
                enqueueDirty(dirty);
              }
            });

            const stopView = subscribeLiveMarkdownMode(editor, () => {
              prevKeys = activeSelectionBlockKeys(editor);
              deferredKeys = null;
              refresh({ nodeKeys: 'all' });
            });

            return () => {
              stopCommit();
              stopView?.();
              POINTER_GUARDS.get(editor)?.flushPending.delete(flushDeferred);
            };
          },
          read: ({
            editor,
            entry,
            static: isStatic,
          }: {
            readonly editor: Editor;
            readonly entry: readonly [Descendant, Path];
            readonly static?: boolean;
          }) => readBlockDecorations(editor, entry, Boolean(isStatic)),
          static: true,
        },
        pluginKey: 'live_markdown',
      }),
      ...(options.commands === false
        ? []
        : [
            keymap('live_markdown', {
              indent: {
                handler: ({ editor }) =>
                  handleLiveMarkdownTab(editor, false, liveMarkdownGetMode),
                keys: 'tab',
              },
              outdent: {
                handler: ({ editor }) =>
                  handleLiveMarkdownTab(editor, true, liveMarkdownGetMode),
                keys: 'shift+tab',
              },
              tableArrowDown: {
                handler: ({ editor, event }) =>
                  handleLiveMarkdownVerticalArrow(
                    editor,
                    1,
                    false,
                    liveMarkdownGetMode,
                    event
                  ),
                keys: 'arrowdown',
              },
              tableArrowUp: {
                handler: ({ editor, event }) =>
                  handleLiveMarkdownVerticalArrow(
                    editor,
                    -1,
                    false,
                    liveMarkdownGetMode,
                    event
                  ),
                keys: 'arrowup',
              },
              tableShiftArrowDown: {
                handler: ({ editor, event }) =>
                  handleLiveMarkdownVerticalArrow(
                    editor,
                    1,
                    true,
                    liveMarkdownGetMode,
                    event
                  ),
                keys: 'shift+arrowdown',
              },
              tableShiftArrowUp: {
                handler: ({ editor, event }) =>
                  handleLiveMarkdownVerticalArrow(
                    editor,
                    -1,
                    true,
                    liveMarkdownGetMode,
                    event
                  ),
                keys: 'shift+arrowup',
              },
            }),
            override(InsertBreak, ({ next, tx }) =>
              handleLiveMarkdownInsertBreak(
                resolveEditorFromTarget(tx),
                tx,
                liveMarkdownGetMode
              )
                ? true
                : next()
            ),
            override(Delete, ({ input, next, tx }) =>
              handleLiveMarkdownBackspace(
                resolveEditorFromTarget(tx),
                tx,
                input,
                liveMarkdownGetMode
              )
                ? true
                : next()
            ),
          ]),
    ],
    key: 'live_markdown',
    options: defaultLiveMarkdownOptions,
  });
