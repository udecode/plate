import {
  blockAt,
  type Descendant,
  type Editor,
  type ElementNode,
  isEditorComposing,
  isElementNode,
  isTextNode,
  type NodeKey,
  nodeKey,
  nodesPath,
  type Path,
  selectionGet,
} from '../../core';
import type {
  Decoration,
  MarkDecoration,
  NodeDecoration,
  ReplaceDecoration,
  WidgetDecoration,
} from '../../core/public-types';
import { parseBlock } from './block-parse.internal';
import { blockStateText } from './block-state.internal';
import {
  blockElementAt,
  commitChangedBlockIndices,
  COMPOSING_REVEAL_CACHE,
  ensureDocScanCache,
  getBlockSelectionSpan,
  getLeafOffsetInBlock,
} from './doc-cache.internal';
import {
  firstLineOf,
  INITIAL_BLOCK_STATE,
  type LiveMarkdownMode,
  type ParsedBlock,
  type ResolvedOptions,
  resolveOptions,
  type RevealToken,
} from './types.internal';
import {
  isPointerDragging,
  liveMarkdownGetMode,
  removeDeferredFlush,
  scheduleAfterPointerDrag,
  subscribeLiveMarkdownMode,
} from './view-state.internal';

const EMPTY_DECORATIONS: readonly Decoration[] =
  /*#__PURE__*/
  Object.freeze([]);
const MAX_KEYED_DIRTY_BLOCKS = 64;

const isLargeTextSelection = (editor: Editor): boolean => {
  const sel = selectionGet(editor);
  return Boolean(
    sel?.kind === 'text' &&
    Math.abs(sel.focus.path[0] - sel.anchor.path[0]) > MAX_KEYED_DIRTY_BLOCKS
  );
};

function clippedRange(
  start: number,
  end: number,
  leafStart: number,
  leafEnd: number,
  path: Path
) {
  const a = Math.max(start, leafStart) - leafStart;
  const b = Math.min(end, leafEnd) - leafStart;
  return b > a
    ? { anchor: { offset: a, path }, focus: { offset: b, path } }
    : null;
}

function activeSelectionBlockKeys(editor: Editor): Set<NodeKey> {
  const keys = new Set<NodeKey>();
  const sel = selectionGet(editor);
  if (!sel || sel.kind !== 'text') return keys;
  const minB = Math.min(sel.anchor.path[0], sel.focus.path[0]);
  const maxB = Math.max(sel.anchor.path[0], sel.focus.path[0]);
  if (maxB - minB > MAX_KEYED_DIRTY_BLOCKS) return keys;
  for (let i = minB; i <= maxB; i += 1) {
    const blk = blockAt(editor, i, sel.root);
    const k = blk ? nodeKey(editor, blk) : null;
    if (k !== null) keys.add(k);
  }
  return keys;
}

function parseBlockAt(
  editor: Editor,
  block: ElementNode,
  blockIndex: number,
  options: ResolvedOptions,
  commitIndices: readonly number[] | null
): ParsedBlock {
  const [cache] = ensureDocScanCache(editor, undefined, options, commitIndices);
  const stateBefore = cache.statesBefore[blockIndex] ?? INITIAL_BLOCK_STATE;
  const nextBlock = blockElementAt(editor, blockIndex + 1);
  const nextFirst = nextBlock ? firstLineOf(blockStateText(nextBlock)) : '';
  return parseBlock(block, stateBefore, nextFirst, options);
}

export function readBlockDecorations(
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
  const commitIndices = lastCommit?.docChanged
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
    const parsed = parseBlockAt(
      editor,
      node,
      blockIndex,
      options,
      commitIndices
    );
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

  if (!isTextNode(node) || (mode === 'source' && isStatic)) {
    return EMPTY_DECORATIONS;
  }

  const block = blockElementAt(editor, blockIndex);
  if (!block) return EMPTY_DECORATIONS;
  const options = resolveOptions(editor);
  const parsed = parseBlockAt(
    editor,
    block,
    blockIndex,
    options,
    commitIndices
  );
  if (!parsed.tokens.length) return EMPTY_DECORATIONS;

  const [leafStart, leafEnd] = getLeafOffsetInBlock(block, path);
  if (leafEnd <= leafStart) return EMPTY_DECORATIONS;

  const decorations: Decoration[] = [];
  let keySeq = 0;
  const pushMark = (
    attrs: Readonly<Record<string, string>>,
    key: string,
    range: NonNullable<ReturnType<typeof clippedRange>>
  ) => {
    const dec: MarkDecoration = { attributes: attrs, key, kind: 'mark', range };
    decorations.push(dec);
  };

  if (mode === 'source') {
    for (const token of parsed.tokens) {
      if (token.end <= leafStart || token.start >= leafEnd) continue;
      const href = token.marks.find((m) => m.attrs['data-live-markdown-href'])
        ?.attrs['data-live-markdown-href'];
      const range = href
        ? clippedRange(token.start, token.end, leafStart, leafEnd, path)
        : null;
      if (!href || !range) continue;
      pushMark(
        { 'data-live-markdown-href': href },
        `lmd-src-href-${blockIndex}-${keySeq}`,
        range
      );
      keySeq += 1;
    }
    return decorations.length ? decorations : EMPTY_DECORATIONS;
  }

  const selSpan =
    mode === 'read' ? null : getBlockSelectionSpan(editor, block, blockIndex);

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
      const range = clippedRange(d.start, d.end, leafStart, leafEnd, path);
      if (!range) continue;
      if (revealed) {
        pushMark(
          d.tablePipe
            ? {
                'data-live-markdown': 'syntax',
                'data-live-markdown-table-pipe': d.tablePipe,
              }
            : { 'data-live-markdown': 'syntax' },
          `lmd-syn-${blockIndex}-${(keySeq += 1)}`,
          range
        );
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
          range,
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
      const range = clippedRange(m.start, m.end, leafStart, leafEnd, path);
      if (range) {
        pushMark(m.attrs, `lmd-m-${blockIndex}-${(keySeq += 1)}`, range);
      }
    }
  }

  return decorations;
}

export function observeLiveMarkdownDecorations({
  editor,
  refresh,
}: {
  readonly editor: Editor;
  readonly refresh: (opts?: unknown) => void;
}): () => void {
  let prevKeys = activeSelectionBlockKeys(editor);
  let prevWasLarge = isLargeTextSelection(editor);
  let deferredKeys: Set<NodeKey> | 'all' | null = null;

  const selectionSignature = (): string => {
    const sel = selectionGet(editor);
    if (!sel || sel.kind !== 'text') return '';
    return `${sel.anchor.path.join('.')}:${sel.anchor.offset}-${sel.focus.path.join('.')}:${sel.focus.offset}`;
  };
  let prevSelKey = selectionSignature();

  const flushRefresh = (target: Set<NodeKey> | 'all') => {
    if (target === 'all' || target.size > MAX_KEYED_DIRTY_BLOCKS) {
      refresh({ nodeKeys: 'all' });
    } else if (target.size > 0) {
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
      const spansLarge = isLargeTextSelection(editor);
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

    if (commit.docChanged && commitIndices && !forceAll && dirty.size > 0) {
      for (const idx of commitIndices) {
        const blk = blockAt(editor, idx);
        const bk = blk ? nodeKey(editor, blk) : null;
        if (bk !== null) dirty.delete(bk);
      }
    }

    if (forceAll) enqueueDirty('all');
    else if (dirty.size > 0) enqueueDirty(dirty);
  });

  const stopView = subscribeLiveMarkdownMode(editor, () => {
    prevKeys = activeSelectionBlockKeys(editor);
    deferredKeys = null;
    refresh({ nodeKeys: 'all' });
  });

  return () => {
    stopCommit();
    stopView();
    removeDeferredFlush(editor, flushDeferred);
  };
}
