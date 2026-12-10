import {
  type ReactNode,
  useCallback,
  useMemo,
  useSyncExternalStore,
} from 'react';

import type {
  Decoration,
  DecorationAttributes,
  DecorationSource,
} from '../../interfaces/decoration';
import type { Editor } from '../../interfaces/editor';
import { RangeApi, type Range } from '../../interfaces/range';
import { SelectionApi } from '../../interfaces/selection';
import type {
  AnchorGeometry,
  AnchorGeometryOptions,
  NodeAnchorTarget,
} from '../../react/anchor-geometry';
import { useAnchorGeometry } from '../../react/hooks/use-anchor-geometry';
import type {
  MultiBuffer,
  MultiBufferExcerpt,
  MultiBufferSnapshot,
} from '../multibuffer/multibuffer';

/** Options controlling `#5` excerpt chrome and secondary multi-cursor decorations. */
export type MultiBufferDecorationOptions = Readonly<{
  cursorAttributes?: DecorationAttributes;
  id?: string;
  renderCursor?: (range: Range, index: number) => ReactNode;
  renderExcerptFooter?: (excerpt: MultiBufferExcerpt) => ReactNode;
  renderExcerptHeader?: (excerpt: MultiBufferExcerpt) => ReactNode;
  selectionAttributes?: DecorationAttributes;
}>;

const DEFAULT_CURSOR_ATTRIBUTES: DecorationAttributes = Object.freeze({
  'aria-hidden': true,
  'data-multibuffer-cursor': 'true',
});

const DEFAULT_SELECTION_ATTRIBUTES: DecorationAttributes = Object.freeze({
  'data-multibuffer-selection': 'true',
});

const DEFAULT_HEADER_ATTRIBUTES: DecorationAttributes = Object.freeze({
  'data-multibuffer-header': 'true',
});

const DEFAULT_FOOTER_ATTRIBUTES: DecorationAttributes = Object.freeze({
  'data-multibuffer-footer': 'true',
});

/**
 * Resolve an excerpt (or a specific block within it) into a `#12`
 * `NodeAnchorTarget` on the composite `MultiBuffer.editor`.
 */
export const resolveMultiBufferAnchorTarget = <
  TCompositeEditor extends Editor = Editor,
>(
  multiBuffer: MultiBuffer<TCompositeEditor>,
  excerptId: string,
  target?: Readonly<{ blockId?: string; localBlockIndex?: number }>
): NodeAnchorTarget | null => {
  const compositeBlockIndex = multiBuffer.toCompositeBlockIndex(
    excerptId,
    target?.blockId ?? target?.localBlockIndex ?? 0
  );

  if (compositeBlockIndex === null) return null;

  const location = multiBuffer.locateBlock(compositeBlockIndex);

  if (!location) return null;

  return location.compositeBlockId.length > 0
    ? Object.freeze({
        id: location.compositeBlockId,
        kind: 'node-id' as const,
      })
    : Object.freeze({
        kind: 'node-path' as const,
        path: [compositeBlockIndex],
      });
};

/**
 * Read-only StrictMode-safe React subscription to a `MultiBuffer` snapshot
 * backed by `useSyncExternalStore`. Own `createMultiBuffer` once beside the
 * `Workspace` so StrictMode double-renders never spawn duplicate subscriptions.
 */
export const useMultiBuffer = <TCompositeEditor extends Editor = Editor>(
  multiBuffer: MultiBuffer<TCompositeEditor>
): MultiBufferSnapshot => {
  const subscribe = useCallback(
    (onStoreChange: () => void) => multiBuffer.subscribe(onStoreChange),
    [multiBuffer]
  );
  const getSnapshot = useCallback(() => multiBuffer.snapshot(), [multiBuffer]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};

/**
 * Subscribe to `#12` layout-stable `AnchorGeometry` for an excerpt (or a
 * specific block inside it) inside `multiBuffer.editor`.
 */
export const useMultiBufferAnchorGeometry = <
  TCompositeEditor extends Editor = Editor,
>(
  multiBuffer: MultiBuffer<TCompositeEditor>,
  excerptId: string | null | undefined,
  options?: AnchorGeometryOptions &
    Readonly<{ blockId?: string; localBlockIndex?: number }>
): AnchorGeometry | null => {
  const snapshot = useMultiBuffer(multiBuffer);
  const blockId = options?.blockId;
  const localBlockIndex = options?.localBlockIndex;

  const target = useMemo(() => {
    void snapshot.revision;
    if (!excerptId) return null;

    return resolveMultiBufferAnchorTarget(multiBuffer, excerptId, {
      ...(blockId !== undefined ? { blockId } : {}),
      ...(localBlockIndex !== undefined ? { localBlockIndex } : {}),
    });
  }, [blockId, excerptId, localBlockIndex, multiBuffer, snapshot.revision]);

  return useAnchorGeometry(target, {
    ...(options?.containerRef !== undefined
      ? { containerRef: options.containerRef }
      : {}),
    ...(options?.editableRef !== undefined
      ? { editableRef: options.editableRef }
      : {}),
    ...(options?.epsilon !== undefined ? { epsilon: options.epsilon } : {}),
    editor: multiBuffer.editor,
  });
};

/**
 * Create a `#5` `DecorationSource` rendering excerpt header/footer widgets
 * (without inserting fake AST blocks) and secondary multi-cursor carets and
 * selection highlights inside `<EditorRoot editor={mb.editor} decorations={[source]}><EditorContent /></EditorRoot>`.
 *
 * Non-ready or zero-block excerpts attach their header widgets to the nearest
 * ready block in composite order (negative `side` before the next ready block,
 * positive `side` after the last ready block when trailing). When `blockCount === 0`,
 * render empty-state chrome outside `<EditorContent>`.
 */
export const createMultiBufferDecorationSource = <
  TCompositeEditor extends Editor = Editor,
>(
  multiBuffer: MultiBuffer<TCompositeEditor>,
  options: MultiBufferDecorationOptions = {}
): DecorationSource<TCompositeEditor, ReactNode> => {
  const sourceId = options.id ?? 'workspace-multibuffer';
  const cursorAttributes =
    options.cursorAttributes ?? DEFAULT_CURSOR_ATTRIBUTES;
  const selectionAttributes =
    options.selectionAttributes ?? DEFAULT_SELECTION_ATTRIBUTES;

  let cachedRevision = -1;
  let cachedExcerpts: readonly MultiBufferExcerpt[] = [];
  const getExcerptsForRevision = (revision: number) => {
    if (cachedRevision !== revision) {
      cachedExcerpts = multiBuffer.excerpts();
      cachedRevision = revision;
    }

    return cachedExcerpts;
  };

  return Object.freeze({
    id: sourceId,
    observe: ({ refresh }) =>
      multiBuffer.subscribe(() => {
        refresh({ nodeKeys: 'all' });
      }),
    read: ({ entry }) => {
      // Only top-level composite blocks host excerpt widgets and block-scoped secondary cursors.
      if (entry[1].length !== 1) return [];

      const blockIndex = entry[1][0];
      const snapshot = multiBuffer.snapshot();

      if (snapshot.blockCount === 0) return [];

      const loc = multiBuffer.locateBlock(blockIndex);

      if (!loc) return [];

      const ex = loc.excerpt;
      const decorations: Array<Decoration<ReactNode>> = [];

      if (loc.localBlockIndex === 0 && options.renderExcerptHeader) {
        const renderHeader = options.renderExcerptHeader;

        // Attach any immediately preceding zero-block excerpts above this ready excerpt.
        if (ex.excerptIndex > 0) {
          const allExcerpts = getExcerptsForRevision(snapshot.revision);
          let zeroOffset = 0;

          for (let i = ex.excerptIndex - 1; i >= 0; i -= 1) {
            const prev = allExcerpts[i];

            if (prev.blockCount > 0) break;
            zeroOffset += 1;
            decorations.push({
              at: [blockIndex],
              attributes: DEFAULT_HEADER_ATTRIBUTES,
              block: true,
              key: `${sourceId}:header:${prev.id}`,
              kind: 'widget',
              render: () => renderHeader(prev),
              side: -(1 + zeroOffset),
              value: prev,
            });
          }
        }

        decorations.push({
          at: [blockIndex],
          attributes: DEFAULT_HEADER_ATTRIBUTES,
          block: true,
          key: `${sourceId}:header:${ex.id}`,
          kind: 'widget',
          render: () => renderHeader(ex),
          side: -1,
          value: ex,
        });
      }

      if (loc.localBlockIndex === ex.blockCount - 1) {
        if (options.renderExcerptFooter) {
          const renderFooter = options.renderExcerptFooter;

          decorations.push({
            at: [blockIndex],
            attributes: DEFAULT_FOOTER_ATTRIBUTES,
            block: true,
            key: `${sourceId}:footer:${ex.id}`,
            kind: 'widget',
            render: () => renderFooter(ex),
            side: 1,
            value: ex,
          });
        }

        // Attach any trailing zero-block excerpts after the final ready block.
        if (
          blockIndex === snapshot.blockCount - 1 &&
          ex.excerptIndex + 1 < snapshot.excerptCount &&
          options.renderExcerptHeader
        ) {
          const renderHeader = options.renderExcerptHeader;
          const allExcerpts = getExcerptsForRevision(snapshot.revision);
          let trailingOffset = 0;

          for (let i = ex.excerptIndex + 1; i < allExcerpts.length; i += 1) {
            const next = allExcerpts[i];

            if (next.blockCount > 0) break;
            trailingOffset += 1;
            decorations.push({
              at: [blockIndex],
              attributes: DEFAULT_HEADER_ATTRIBUTES,
              block: true,
              key: `${sourceId}:header:${next.id}`,
              kind: 'widget',
              render: () => renderHeader(next),
              side: 1 + trailingOffset,
              value: next,
            });
          }
        }
      }

      const sel = snapshot.selection;

      if (sel && SelectionApi.isMultiRange(sel)) {
        for (let i = 0; i < sel.ranges.length; i += 1) {
          if (i === sel.primaryIndex) continue;
          const range = sel.ranges[i];
          const startBlock = RangeApi.start(range).path[0];

          if (
            options.selectionAttributes !== undefined &&
            RangeApi.isExpanded(range) &&
            startBlock === blockIndex
          ) {
            decorations.push({
              attributes: selectionAttributes,
              key: `${sourceId}:selection:${i}`,
              kind: 'mark',
              range,
            });
          }
          if (options.renderCursor && range.focus.path[0] === blockIndex) {
            const { renderCursor } = options;

            decorations.push({
              at: range.focus,
              attributes: cursorAttributes,
              block: false,
              key: `${sourceId}:cursor:${i}`,
              kind: 'widget',
              render: () => renderCursor(range, i),
              side: 0,
              value: range.focus,
            });
          }
        }
      }

      return decorations;
    },
  });
};
