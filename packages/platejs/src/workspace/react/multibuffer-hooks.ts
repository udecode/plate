import {
  type ReactNode,
  useCallback,
  useMemo,
  useSyncExternalStore,
} from 'react';

import type { Editor, Range } from '../../core';
import type {
  MultiBuffer,
  MultiBufferExcerpt,
  MultiBufferSnapshot,
} from '../multibuffer';

/** Options customizing excerpt headers, footers, and cursors for a multibuffer. */
export interface MultiBufferDecorationOptions {
  readonly cursorAttributes?: Readonly<Record<string, unknown>>;
  readonly id?: string;
  readonly renderCursor?: (range: Range, index: number) => ReactNode;
  readonly renderExcerptFooter?: (excerpt: MultiBufferExcerpt) => ReactNode;
  readonly renderExcerptHeader?: (excerpt: MultiBufferExcerpt) => ReactNode;
  readonly selectionAttributes?: Readonly<Record<string, unknown>>;
}

/** Widget decoration entry anchored to a composite block inside a multibuffer. */
export type MultiBufferDecorationItem = {
  readonly at: readonly [number];
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly block: true;
  readonly blockIndex: number;
  readonly excerpt: MultiBufferExcerpt;
  readonly key: string;
  readonly kind: 'widget';
  readonly render: () => ReactNode;
  readonly rendered?: ReactNode;
  readonly side: -1 | 1;
  readonly slot: 'footer' | 'header';
};

/** Creates a decoration source rendering excerpt headers and footers for a multibuffer. */
export function createMultiBufferDecorationSource<TCompositeEditor = Editor>(
  multiBuffer: MultiBuffer<TCompositeEditor>,
  options: MultiBufferDecorationOptions = {}
) {
  const buildDecorations = (ctx?: {
    readonly entry?: readonly [unknown, readonly number[]];
  }): readonly MultiBufferDecorationItem[] => {
    const entryPath = ctx?.entry?.[1];
    if (entryPath && entryPath.length !== 1) {
      return [];
    }
    const filterBlockIndex = entryPath ? entryPath[0] : undefined;
    const out: MultiBufferDecorationItem[] = [];
    const pushSlot = (
      excerpt: MultiBufferExcerpt,
      slot: 'footer' | 'header',
      blockIndex: number,
      side: -1 | 1,
      renderExcerpt: ((excerpt: MultiBufferExcerpt) => ReactNode) | undefined
    ) => {
      if (
        !renderExcerpt ||
        (filterBlockIndex !== undefined && filterBlockIndex !== blockIndex)
      ) {
        return;
      }
      out.push({
        at: [blockIndex],
        attributes: {
          'data-multibuffer-excerpt': excerpt.id,
          'data-multibuffer-slot': slot,
          ...options.selectionAttributes,
        },
        block: true,
        blockIndex,
        excerpt,
        key: `mb-${excerpt.id}-${slot}-${blockIndex}`,
        kind: 'widget',
        render: () => renderExcerpt(excerpt),
        rendered: renderExcerpt(excerpt),
        side,
        slot,
      });
    };

    for (const excerpt of multiBuffer.excerpts()) {
      pushSlot(
        excerpt,
        'header',
        excerpt.startBlockIndex,
        -1,
        options.renderExcerptHeader
      );
      pushSlot(
        excerpt,
        'footer',
        Math.max(excerpt.startBlockIndex, excerpt.endBlockIndex - 1),
        1,
        options.renderExcerptFooter
      );
    }
    return out;
  };

  return Object.freeze({
    getDecorations: () => buildDecorations(),
    id: options.id ?? 'workspace-multibuffer',
    observe: ({ refresh }: { readonly refresh: (arg?: unknown) => void }) =>
      multiBuffer.subscribe(() => {
        refresh({ nodeKeys: 'all' });
      }),
    read: buildDecorations,
  });
}

/** Resolved node-ID or path anchor target inside a composite multibuffer. */
export type MultiBufferAnchorTarget =
  | Readonly<{ id: string; kind: 'node-id' }>
  | Readonly<{ kind: 'node-path'; path: readonly number[] }>;

/** Resolves an excerpt block reference to an anchor target in the composite buffer. */
export function resolveMultiBufferAnchorTarget<TCompositeEditor = Editor>(
  multiBuffer: MultiBuffer<TCompositeEditor>,
  excerptId: string,
  target?: Readonly<{ blockId?: string; localBlockIndex?: number }>
): MultiBufferAnchorTarget | null {
  const compositeBlockIndex = multiBuffer.toCompositeBlockIndex(
    excerptId,
    target?.blockId ?? target?.localBlockIndex ?? 0
  );
  if (compositeBlockIndex === null) return null;
  const loc = multiBuffer.locateBlock(compositeBlockIndex);
  if (!loc) return null;
  return loc.compositeBlockId.length > 0
    ? { id: loc.compositeBlockId, kind: 'node-id' as const }
    : { kind: 'node-path' as const, path: [compositeBlockIndex] };
}

/** Subscribes to snapshots of a composite MultiBuffer instance. */
export function useMultiBuffer<TCompositeEditor = Editor>(
  multiBuffer: MultiBuffer<TCompositeEditor>
): MultiBufferSnapshot {
  const subscribe = useCallback(
    (onChange: () => void) => multiBuffer.subscribe(onChange),
    [multiBuffer]
  );
  const getSnapshot = useCallback(() => multiBuffer.snapshot(), [multiBuffer]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

type MultiBufferAnchorGeometryValue = Readonly<{
  height: number;
  left: number;
  target: MultiBufferAnchorTarget;
  top: number;
  width: number;
}>;

function findMultiBufferAnchorElement(
  rootEl: HTMLElement,
  anchorTarget: MultiBufferAnchorTarget
): HTMLElement | null {
  const wantAttr =
    anchorTarget.kind === 'node-id' ? 'data-block-id' : 'data-editor-path';
  const wantVal =
    anchorTarget.kind === 'node-id'
      ? anchorTarget.id
      : anchorTarget.path.join(',');
  const stack: Element[] = [rootEl];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) continue;
    if (cur.getAttribute?.(wantAttr) === wantVal) {
      return cur as HTMLElement;
    }
    const { children } = cur;
    for (let i = children.length - 1; i >= 0; i -= 1) {
      stack.push(children[i]);
    }
  }
  return null;
}

function createMultiBufferAnchorGeometryStore<TCompositeEditor>(
  multiBuffer: MultiBuffer<TCompositeEditor>,
  target: MultiBufferAnchorTarget | null,
  containerRef: { readonly current: HTMLElement | null } | undefined,
  editableRef: { readonly current: HTMLElement | null } | undefined,
  epsilon: number
) {
  let current: MultiBufferAnchorGeometryValue | null = null;
  const listeners = new Set<() => void>();
  const measure = () => {
    let next: MultiBufferAnchorGeometryValue | null = null;
    if (target) {
      const rootEl = editableRef?.current ?? containerRef?.current ?? null;
      const nodeEl = rootEl
        ? findMultiBufferAnchorElement(rootEl, target)
        : null;
      if (nodeEl && typeof nodeEl.getBoundingClientRect === 'function') {
        const rect = nodeEl.getBoundingClientRect();
        const containerRect = containerRef?.current?.getBoundingClientRect();
        next = {
          height: rect.height,
          left: containerRect ? rect.left - containerRect.left : rect.left,
          target,
          top: containerRect ? rect.top - containerRect.top : rect.top,
          width: rect.width,
        };
      }
    }
    const same =
      current === next ||
      (current !== null &&
        next !== null &&
        current.target === next.target &&
        Math.abs(current.top - next.top) <= epsilon &&
        Math.abs(current.left - next.left) <= epsilon &&
        Math.abs(current.width - next.width) <= epsilon &&
        Math.abs(current.height - next.height) <= epsilon);
    if (!same) {
      current = next;
      for (const l of listeners) l();
    }
  };
  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      const unsub = multiBuffer.subscribe(measure);
      queueMicrotask(measure);
      return () => {
        listeners.delete(listener);
        unsub();
      };
    },
  };
}

/** Subscribes to layout-stable anchor geometry for an excerpt inside a composite MultiBuffer. */
export function useMultiBufferAnchorGeometry<TCompositeEditor = Editor>(
  multiBuffer: MultiBuffer<TCompositeEditor>,
  excerptId: string | null | undefined,
  options?: Readonly<{
    blockId?: string;
    containerRef?: { readonly current: HTMLElement | null };
    editableRef?: { readonly current: HTMLElement | null };
    epsilon?: number;
    localBlockIndex?: number;
  }>
): MultiBufferAnchorGeometryValue | null {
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

  const containerRef = options?.containerRef;
  const editableRef = options?.editableRef;
  const epsilon = options?.epsilon ?? 0.5;

  const geometryStore = useMemo(
    () =>
      createMultiBufferAnchorGeometryStore(
        multiBuffer,
        target,
        containerRef,
        editableRef,
        epsilon
      ),
    [containerRef, editableRef, epsilon, multiBuffer, target]
  );

  return useSyncExternalStore(
    geometryStore.subscribe,
    geometryStore.getSnapshot,
    geometryStore.getSnapshot
  );
}
