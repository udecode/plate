import * as React from 'react';

import {
  type Descendant,
  type Editor,
  getEditableElement,
  indexGet,
  isElementNode,
  isTextNode,
  nodeKey,
  type NodeKey,
  nodesById,
  nodesGet,
  nodesPath,
  type Path,
  pathCompare,
  pathEquals,
  pathIsDescendant,
  type Point,
  type Range,
  rangeEdges,
  schemaGet,
  selectionGet,
  selectionSet,
  type TextNode,
} from '../../../core';
import {
  type InkStrokeTextBinding,
  inkStrokeTextBindingIndex,
  inkStrokeTextBindingsIndex,
  sameStrokeTextBinding,
} from '../../../features/ink/lib/inkStrokeText.internal';
import { useEditableRef } from '../../../react/primitives';
import { subscribeInkViewState } from './inkLayerHost.internal';
import {
  bindInkStrokeView,
  clamp01,
  currentStrokeTimeMs,
  getStrokeRuntime,
  isViewBlurred,
  paintInkStrokePlayback,
  readInkStrokePayload,
  setViewBlurred,
  subscribeStrokeRuntime,
  unbindInkStrokeView,
} from './inkStrokePlayback.internal';

type NodeEntry<T extends Descendant = Descendant> = readonly [T, Path];

type InlineReplaceDecoration<TContent = unknown> = Readonly<{
  anchor?: Point;
  attributes?: Readonly<Record<string, unknown>>;
  content?: TContent;
  focus?: Point;
  key?: string;
  kind?: string;
  range?: Range;
  render?: () => TContent;
  value?: unknown;
  [key: string]: unknown;
}>;

type TimelineLike<TSnap = Readonly<{ timeMs: number }>> = Readonly<{
  getSnapshot: () => TSnap;
  subscribe: (listener: (snapshot: TSnap) => void) => () => void;
}>;

function useTimelineFrame<TSnap = Readonly<{ timeMs: number }>>(
  timeline: TimelineLike<TSnap> | null | undefined,
  onFrame: (snapshot: TSnap) => void
): void {
  React.useEffect(() => {
    if (!timeline) return undefined;
    onFrame(timeline.getSnapshot());

    return timeline.subscribe((snapshot) => {
      onFrame(snapshot ?? timeline.getSnapshot());
    });
  }, [onFrame, timeline]);
}

export type {
  InkStrokeBlobStore,
  InkStrokePlaybackOptions,
  InkStrokeTextPaintContext,
  InkStrokeTextPainter,
  InkStrokeTimeline,
  InkStrokeTimelineSnapshot,
  InkStrokeTipAnchor,
} from './inkStrokePlayback.internal';
export {
  registerInkStrokePayload,
  resolveInkStrokeTipAnchor,
  setInkStrokeBlobStore,
  setInkStrokePlaybackTime,
  setInkStrokePlaybackTimeline,
  storeInkStrokePayload,
} from './inkStrokePlayback.internal';

const EMPTY_DECORATIONS: ReadonlyArray<
  InlineReplaceDecoration<React.ReactNode>
> = Object.freeze([]);

type NonVoidTextLeaf = Readonly<{
  end: number;
  node: TextNode;
  path: Path;
  start: number;
}>;

const collectNonVoidTextLeaves = (
  schema: Editor['state']['schema'],
  block: Descendant,
  blockPath: Path
): readonly NonVoidTextLeaf[] => {
  const leaves: NonVoidTextLeaf[] = [];
  let offset = 0;

  const walk = (node: Descendant, path: Path) => {
    if (isTextNode(node)) {
      const start = offset;
      const end = start + node.text.length;

      leaves.push({ end, node, path, start });
      offset = end;

      return;
    }
    if (!isElementNode(node)) return;
    if (schema.isInline(node) && schema.isVoid(node)) return;

    for (let index = 0; index < node.children.length; index += 1) {
      walk(node.children[index], [...path, index]);
    }
  };

  if (isElementNode(block)) {
    for (let index = 0; index < block.children.length; index += 1) {
      walk(block.children[index], [...blockPath, index]);
    }
  }

  return leaves;
};

const firstPrimaryTextPath = (
  schema: Editor['state']['schema'],
  block: Descendant,
  blockPath: Path
): Path | null => {
  for (const leaf of collectNonVoidTextLeaves(schema, block, blockPath)) {
    if (leaf.node.text.length > 0) return leaf.path;
  }

  return null;
};

const resolvePointerCharOffset = (
  host: HTMLElement,
  clientX: number,
  clientY: number,
  totalLength: number
): number => {
  if (totalLength <= 0) return 0;

  const strut = host.querySelector<HTMLElement>('[data-ink-stroke-strut]');
  const textNode = strut?.firstChild;
  const doc = host.ownerDocument;

  if (
    textNode &&
    textNode.nodeType === 3 &&
    typeof doc?.createRange === 'function'
  ) {
    const textLength = Math.min(totalLength, textNode.textContent?.length ?? 0);

    if (textLength > 0) {
      const range = doc.createRange();

      range.setStart(textNode, 0);
      range.setEnd(textNode, textLength);

      const lineRects = Array.from(range.getClientRects()).filter(
        (rect) => rect.width > 0 || rect.height > 0
      );

      if (lineRects.length > 1) {
        let bestOffset = 0;
        let bestScore = Number.POSITIVE_INFINITY;

        for (let offset = 0; offset <= textLength; offset += 1) {
          const caretEnd = Math.min(textLength, offset + 1);
          const caretStart = offset < textLength ? offset : offset - 1;

          range.setStart(textNode, caretStart);
          range.setEnd(textNode, caretEnd);

          const rect = range.getBoundingClientRect();

          if (rect.width <= 0 && rect.height <= 0) continue;

          const edgeX = offset < textLength ? rect.left : rect.right;
          const dy =
            clientY < rect.top
              ? rect.top - clientY
              : clientY > rect.bottom
                ? clientY - rect.bottom
                : 0;
          const dx = Math.abs(clientX - edgeX);
          const score = dy * 1000 + dx;

          if (score < bestScore) {
            bestScore = score;
            bestOffset = offset;
          }
        }

        if (Number.isFinite(bestScore)) return bestOffset;
      }
    }
  }

  const rect = host.getBoundingClientRect();
  const ratio =
    rect.width > 0 ? clamp01((clientX - rect.left) / rect.width) : 1;

  return Math.round(ratio * totalLength);
};

const resolveLeafPointForOffset = (
  leaves: readonly NonVoidTextLeaf[],
  targetOffset: number
): Readonly<{ offset: number; path: Path }> | null => {
  if (leaves.length === 0) return null;

  const nonEmptyLeaves = leaves.filter((leaf) => leaf.node.text.length > 0);
  const candidates = nonEmptyLeaves.length > 0 ? nonEmptyLeaves : leaves;

  for (const leaf of candidates) {
    if (targetOffset <= leaf.end) {
      return {
        offset: Math.max(
          0,
          Math.min(leaf.node.text.length, targetOffset - leaf.start)
        ),
        path: leaf.path,
      };
    }
  }

  const last = candidates.at(-1);

  if (!last) return null;

  return { offset: last.node.text.length, path: last.path };
};

const isBlockTargetedBySelection = (
  editor: Editor,
  blockPath: Path
): boolean => {
  if (isViewBlurred(editor)) return false;

  const selection = selectionGet(editor);

  if (!selection) return false;

  const [start, end] = rangeEdges(selection);

  if (
    pathEquals(start.path, blockPath) ||
    pathIsDescendant(start.path, blockPath) ||
    pathEquals(end.path, blockPath) ||
    pathIsDescendant(end.path, blockPath)
  ) {
    return true;
  }

  return (
    pathCompare(start.path, blockPath) < 0 &&
    pathCompare(end.path, blockPath) > 0
  );
};

const collectTextNodeKeys = (editor: Editor, blockPath: Path): NodeKey[] => {
  const keys: NodeKey[] = [];
  const block = nodesGet(editor, blockPath)?.[0];

  if (!block || !isElementNode(block)) return keys;

  const schema = schemaGet(editor);
  const walk = (node: Descendant) => {
    if (isTextNode(node)) {
      const key = nodeKey(editor, node);

      if (key) keys.push(key);

      return;
    }
    if (!isElementNode(node)) return;
    if (schema.isInline(node) && schema.isVoid(node)) return;

    for (const child of node.children) walk(child);
  };

  for (const child of block.children) walk(child);

  return keys;
};

/**
 * Inline replace decoration widget rendering live stroke-playback geometry over
 * an editable Plate text node. Clicking it moves selection into the underlying
 * text node so the visitor can select, edit, and export it natively.
 */
function InkStrokeTextWidget({
  binding,
  editor,
}: Readonly<{
  binding: InkStrokeTextBinding;
  editor: Editor;
}>) {
  const editableRef = useEditableRef();
  const hostRef = React.useRef<HTMLSpanElement>(null);
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const [runtimeVersion, setRuntimeVersion] = React.useState(0);

  React.useEffect(
    () =>
      subscribeStrokeRuntime(editor, () => {
        setRuntimeVersion((v) => v + 1);
      }),
    [editor]
  );

  const runtime = getStrokeRuntime(editor);
  const payload = readInkStrokePayload(editor, binding.blobUri);
  const timeline = runtime.staticTimeMs === null ? runtime.timeline : null;
  const bleedY = payload?.bleedY ?? 0;
  const bleedPct =
    payload && payload.height > 0 ? (bleedY / payload.height) * 100 : 0;

  const paintAt = React.useCallback(
    (timeMs: number) => {
      const canvas = canvasRef.current;
      const host = hostRef.current;

      if (!canvas || !host || !payload) return;

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const width = host.clientWidth;
      const hostHeight = host.clientHeight;

      if (width <= 0 || hostHeight <= 0) return;

      const canvasHeight =
        payload.height > 0
          ? hostHeight * ((payload.height + bleedY * 2) / payload.height)
          : hostHeight;
      const backingWidth = Math.max(1, Math.round(width * dpr));
      const backingHeight = Math.max(1, Math.round(canvasHeight * dpr));

      if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
        canvas.width = backingWidth;
        canvas.height = backingHeight;
      }

      const context = canvas.getContext('2d');

      if (!context) return;

      const painter = runtime.paint ?? paintInkStrokePlayback;

      painter(context, {
        binding,
        canvas,
        dpr,
        height: canvasHeight,
        payload,
        timeMs,
        width,
      });
    },
    [binding, bleedY, payload, runtime]
  );

  useTimelineFrame(timeline, (snapshot) => {
    const mapped = runtime.mapTimeMs
      ? runtime.mapTimeMs(snapshot.timeMs)
      : snapshot.timeMs;

    paintAt(mapped);
  });

  React.useLayoutEffect(() => {
    const editable = editableRef.current;

    bindInkStrokeView(editor, editable);

    return () => {
      unbindInkStrokeView(editor, editable);
    };
  }, [editableRef, editor]);

  React.useLayoutEffect(() => {
    const host = hostRef.current;

    if (!host || !payload) return undefined;

    const repaint = () => paintAt(currentStrokeTimeMs(runtime));
    const Observer =
      host.ownerDocument.defaultView?.ResizeObserver ??
      globalThis.ResizeObserver;
    const observer = Observer ? new Observer(repaint) : null;

    observer?.observe(host);
    repaint();

    return () => {
      observer?.disconnect();
    };
  }, [paintAt, payload, runtime, runtimeVersion]);

  const handlePointerDown = (event: React.PointerEvent<HTMLSpanElement>) => {
    if (event.button !== 0 || editor.state.readOnly) return;

    const entry = nodesById(editor, binding.blockId);

    if (!entry) return;

    const blockPath = nodesPath(editor, entry.key);

    if (!blockPath) return;

    const leaves = collectNonVoidTextLeaves(
      editor.state.schema,
      entry.node,
      blockPath
    );
    const totalLength = leaves.at(-1)?.end ?? 0;
    const targetOffset = resolvePointerCharOffset(
      event.currentTarget,
      event.clientX,
      event.clientY,
      totalLength
    );
    const point = resolveLeafPointForOffset(leaves, targetOffset);

    if (!point) return;

    // native-override: prevent contentEditable=false replace widget from stealing focus from editable text
    event.preventDefault();
    setViewBlurred(editor, false);
    if (!editor.state.readOnly) {
      editor.update((tx) => {
        selectionSet(tx, {
          anchor: point,
          focus: point,
        });
      });
    }
    editableRef.current?.focus({ preventScroll: true });
  };

  return (
    <span
      aria-label={binding.liveText}
      data-ink-stroke-block={binding.blockId}
      data-ink-stroke-widget=""
      onPointerDown={handlePointerDown}
      ref={hostRef}
      role="img"
      style={{
        cursor: 'text',
        display: 'block',
        height: '100%',
        position: 'relative',
        userSelect: 'none',
        width: '100%',
      }}
    >
      <span
        aria-hidden
        data-ink-stroke-strut=""
        style={{
          display: 'block',
          maxHeight: '100%',
          overflow: 'hidden',
          pointerEvents: 'none',
          visibility: 'hidden',
          whiteSpace: 'pre-wrap',
        }}
      >
        {binding.liveText.trim() ? binding.liveText : '\u200B'}
      </span>
      <canvas
        aria-hidden
        ref={canvasRef}
        style={{
          height: `${100 + bleedPct * 2}%`,
          left: 0,
          pointerEvents: 'none',
          position: 'absolute',
          top: `${-bleedPct}%`,
          width: '100%',
        }}
      />
    </span>
  );
}

/** Build the `decorate` source installed on `InkPlugin` for stroke-backed editable text. */
export const createInkStrokeTextDecoration = () => ({
  inlineReplacements: true,
  observe: ({
    editor,
    refresh,
  }: Readonly<{
    editor: Editor;
    refresh: (
      input: Readonly<{ nodeKeys: 'all' | readonly NodeKey[] }>
    ) => void;
  }>) => {
    const readSelectedBoundBlocks = (): Set<string> => {
      const bindings = indexGet(editor, inkStrokeTextBindingsIndex);

      if (bindings.length === 0 || editor.state.readOnly) {
        return new Set();
      }

      const selected = new Set<string>();

      for (const binding of bindings) {
        const blockPath = nodesPath(editor, binding.key);

        if (blockPath && isBlockTargetedBySelection(editor, blockPath)) {
          selected.add(binding.blockId);
        }
      }

      return selected;
    };

    const snapshotBindings = (): Map<string, InkStrokeTextBinding> =>
      new Map(
        indexGet(editor, inkStrokeTextBindingsIndex).map(
          (binding) => [binding.blockId, binding] as const
        )
      );

    let lastBindings = snapshotBindings();
    let lastSelected = readSelectedBoundBlocks();
    let lastReadOnly = editor.state.readOnly;

    const syncDiff = () => {
      const nextBindings = snapshotBindings();
      const nextReadOnly = editor.state.readOnly;

      if (lastBindings.size === 0 && nextBindings.size === 0) {
        lastReadOnly = nextReadOnly;
        return;
      }

      const nextSelected = readSelectedBoundBlocks();
      const dirtyBlockIds = new Set<string>();
      const readOnlyFlipped = nextReadOnly !== lastReadOnly;

      for (const [blockId, binding] of nextBindings) {
        const prev = lastBindings.get(blockId) ?? null;

        if (
          readOnlyFlipped ||
          !sameStrokeTextBinding(prev, binding) ||
          lastSelected.has(blockId) !== nextSelected.has(blockId)
        ) {
          dirtyBlockIds.add(blockId);
        }
      }

      for (const blockId of lastBindings.keys()) {
        if (!nextBindings.has(blockId)) dirtyBlockIds.add(blockId);
      }

      lastBindings = nextBindings;
      lastSelected = nextSelected;
      lastReadOnly = nextReadOnly;

      if (dirtyBlockIds.size === 0) return;

      const nodeKeys: NodeKey[] = [];

      for (const blockId of dirtyBlockIds) {
        const entry = nodesById(editor, blockId);

        if (!entry) continue;

        const blockPath = nodesPath(editor, entry.key);

        if (!blockPath) continue;

        nodeKeys.push(entry.key, ...collectTextNodeKeys(editor, blockPath));
      }

      if (nodeKeys.length > 0) {
        refresh({ nodeKeys });
      }
    };

    const stopCommit = editor.subscribeCommit((commit) => {
      if (
        lastBindings.size === 0 &&
        !commit.changed.hasAny('document') &&
        !commit.changed.hasAny('records')
      ) {
        return;
      }
      syncDiff();
    });
    const stopViewState = subscribeInkViewState(editor, (change) => {
      if (change === 'readOnly' && lastBindings.size > 0) syncDiff();
    });

    const runtime = getStrokeRuntime(editor);
    let attachedEditable: HTMLElement | null = null;
    const onFocusIn = () => {
      if (!isViewBlurred(editor)) return;
      setViewBlurred(editor, false);
      syncDiff();
    };
    const onFocusOut = (event: FocusEvent) => {
      const nextTarget = event.relatedTarget;

      if (
        attachedEditable &&
        nextTarget instanceof Node &&
        attachedEditable.contains(nextTarget)
      ) {
        return;
      }
      if (isViewBlurred(editor)) return;
      setViewBlurred(editor, true);
      syncDiff();
    };
    const syncEditableFocusListeners = () => {
      const nextEditable =
        runtime.views.get(editor)?.editable ?? getEditableElement(editor);

      if (nextEditable === attachedEditable) return;
      attachedEditable?.removeEventListener('focusin', onFocusIn);
      attachedEditable?.removeEventListener('focusout', onFocusOut);
      attachedEditable = nextEditable;
      attachedEditable?.addEventListener('focusin', onFocusIn);
      attachedEditable?.addEventListener('focusout', onFocusOut);
    };
    const stopRuntime = subscribeStrokeRuntime(editor, () => {
      syncEditableFocusListeners();
    });

    syncEditableFocusListeners();

    return () => {
      stopCommit();
      stopViewState();
      stopRuntime();
      attachedEditable?.removeEventListener('focusin', onFocusIn);
      attachedEditable?.removeEventListener('focusout', onFocusOut);
      runtime.views.delete(editor);
    };
  },
  read: ({
    editor,
    entry: [node, path],
  }: Readonly<{
    editor: Editor;
    entry: NodeEntry;
  }>): ReadonlyArray<InlineReplaceDecoration<React.ReactNode>> => {
    if (!isTextNode(node) || node.text.length === 0 || path.length < 2) {
      return EMPTY_DECORATIONS;
    }

    if (indexGet(editor, inkStrokeTextBindingsIndex).length === 0) {
      return EMPTY_DECORATIONS;
    }

    const schema = schemaGet(editor);
    let boundBlock: Descendant | null = null;
    let boundBlockPath: Path | null = null;
    let binding: InkStrokeTextBinding | null = null;

    for (let depth = path.length - 1; depth >= 1; depth -= 1) {
      const ancestorPath = path.slice(0, depth);
      const ancestor = nodesGet(editor, ancestorPath)?.[0];

      if (!ancestor || !isElementNode(ancestor)) {
        return EMPTY_DECORATIONS;
      }
      if (schema.isInline(ancestor) && schema.isVoid(ancestor)) {
        return EMPTY_DECORATIONS;
      }

      const blockId = typeof ancestor.id === 'string' ? ancestor.id : null;

      if (blockId) {
        const candidate = indexGet(editor, inkStrokeTextBindingIndex, blockId);

        if (candidate) {
          boundBlock = ancestor;
          boundBlockPath = ancestorPath;
          binding = candidate;
          break;
        }
      }

      if (!schema.isInline(ancestor)) break;
    }

    if (
      !boundBlock ||
      !boundBlockPath ||
      !binding ||
      binding.mode !== 'stroke' ||
      binding.textModified
    ) {
      return EMPTY_DECORATIONS;
    }

    if (
      !editor.state.readOnly &&
      isBlockTargetedBySelection(editor, boundBlockPath)
    ) {
      return EMPTY_DECORATIONS;
    }

    const primaryPath = firstPrimaryTextPath(
      schema,
      boundBlock,
      boundBlockPath
    );

    if (!primaryPath) return EMPTY_DECORATIONS;

    const isPrimaryLeaf = pathEquals(path, primaryPath);

    return [
      {
        attributes: {
          'data-ink-stroke-text': binding.blockId,
          'data-ink-stroke-uri': binding.blobUri,
          style: isPrimaryLeaf
            ? { display: 'block', height: '100%', width: '100%' }
            : { display: 'none' },
        },
        key: `ink-stroke-text:${binding.blockId}:${path.join('.')}`,
        kind: 'replace',
        range: {
          anchor: { offset: 0, path },
          focus: { offset: node.text.length, path },
        },
        render: isPrimaryLeaf
          ? () => <InkStrokeTextWidget binding={binding} editor={editor} />
          : () => null,
        value: binding,
      },
    ];
  },
  static: false,
});
