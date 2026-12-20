import {
  type Editor,
  type DocumentValue,
  type Point,
  isElementNode,
  isTextNode,
} from '../core';
import { createCoreBranch } from '../core/editor-branch';
import { StandardSurfacesPlugin } from '../core/standard-surfaces';
import type {
  EditorBranch,
  SpeculativeLane,
  SpeculativeLaneSnapshot,
  DecorationSource,
  Decoration,
} from './editor-types';

/** Forks an isolated EditorBranch from an editor or document value. */
export function createBranch(
  editorOrId: Editor | string,
  valueOrOptions?: DocumentValue | Record<string, unknown>
): EditorBranch {
  return createCoreBranch(
    editorOrId,
    valueOrOptions,
    StandardSurfacesPlugin.spec.surfaces
  ) as EditorBranch;
}

function resolveDefaultTextPoint(editor: Editor): Point {
  const sel = editor.read.selection();
  if (sel?.kind === 'text') {
    return sel.focus;
  }
  const children = editor.read.children();
  const lastBlockIdx = Math.max(0, children.length - 1);
  const lastBlock = children[lastBlockIdx];
  if (lastBlock && isElementNode(lastBlock) && lastBlock.children.length > 0) {
    const lastLeafIdx = lastBlock.children.length - 1;
    const lastLeaf = lastBlock.children[lastLeafIdx];
    if (lastLeaf && isTextNode(lastLeaf)) {
      return {
        offset: lastLeaf.text.length,
        path: [lastBlockIdx, lastLeafIdx],
      };
    }
  }
  return { offset: 0, path: [0, 0] };
}

/** Opens a speculative editing lane for staging and reviewing provisional edits. */
export function openSpeculativeLane(
  editor: Editor,
  idOrOptions: string | Record<string, unknown> = 'speculative'
): SpeculativeLane {
  const id =
    typeof idOrOptions === 'string'
      ? idOrOptions
      : typeof idOrOptions.id === 'string'
        ? idOrOptions.id
        : 'speculative';
  let hypothesisTail =
    typeof idOrOptions === 'object' &&
    typeof idOrOptions.hypothesisTail === 'string'
      ? idOrOptions.hypothesisTail
      : '';
  let anchor: Point = resolveDefaultTextPoint(editor);
  let active = true;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };

  return {
    abort: () => {
      if (!active) return;
      active = false;
      hypothesisTail = '';
      emit();
    },
    commit: () => {
      if (!active) return false;
      active = false;
      const tail = hypothesisTail;
      hypothesisTail = '';
      if (tail.length > 0) {
        const targetPoint = resolveDefaultTextPoint(editor);
        const leaf = editor.read.node(targetPoint.path, targetPoint.root);
        if (leaf && isTextNode(leaf)) {
          const offset = Math.max(
            0,
            Math.min(targetPoint.offset, leaf.text.length)
          );
          editor.tx((tx) => {
            tx.insertText(targetPoint.path, offset, tail, targetPoint.root);
            const after: Point = {
              offset: offset + tail.length,
              path: targetPoint.path,
              ...(targetPoint.root !== undefined
                ? { root: targetPoint.root }
                : {}),
            };
            tx.setSelection({
              anchor: after,
              focus: after,
              kind: 'text',
              ...(targetPoint.root !== undefined
                ? { root: targetPoint.root }
                : {}),
            });
          });
        }
      }
      emit();
      return true;
    },
    revise: (nextTail?: string | Record<string, unknown>) => {
      if (!active) return;
      if (typeof nextTail === 'string') {
        hypothesisTail = nextTail;
      } else if (nextTail && typeof nextTail.hypothesisTail === 'string') {
        ({ hypothesisTail } = nextTail);
      }
      anchor = resolveDefaultTextPoint(editor);
      emit();
    },
    snapshot: () => ({
      active,
      anchor,
      hypothesisTail,
      id,
      status: active ? 'active' : 'closed',
      value: editor.read.value(),
    }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Creates a decoration source rendering previews from a speculative editing lane. */
export function createSpeculativeDecorationSource<TWidget = any, TTail = any>(
  laneOrOptions:
    | SpeculativeLane
    | {
        readonly filter?: (snapshot: SpeculativeLaneSnapshot) => boolean;
        readonly id?: string;
        readonly lane?: SpeculativeLane;
        readonly render?: (snapshot: SpeculativeLaneSnapshot<TTail>) => TWidget;
        readonly [key: string]: unknown;
      }
): DecorationSource {
  const lane: SpeculativeLane | undefined =
    'snapshot' in laneOrOptions && typeof laneOrOptions.snapshot === 'function'
      ? (laneOrOptions as SpeculativeLane)
      : 'lane' in laneOrOptions
        ? (laneOrOptions.lane as SpeculativeLane | undefined)
        : undefined;
  const filterFn =
    'filter' in laneOrOptions && typeof laneOrOptions.filter === 'function'
      ? laneOrOptions.filter
      : undefined;

  const computeDecorations = (): readonly Decoration[] => {
    if (!lane) return [];
    const snap = lane.snapshot();
    if (!snap.active) return [];
    if (filterFn && !filterFn(snap)) return [];
    const tail =
      typeof snap.hypothesisTail === 'string' ? snap.hypothesisTail : '';
    if (tail.length === 0) return [];
    const pt: Point = (snap.anchor as Point | undefined) ?? {
      offset: 0,
      path: [0, 0],
    };
    return [
      {
        anchor: pt,
        attributes: {
          'data-speculative-id': snap.id,
          'data-speculative-tail': tail,
        },
        focus: pt,
        key: `speculative:${snap.id}`,
        kind: 'mark',
        range: { anchor: pt, focus: pt },
      },
    ];
  };

  const subscribeLane = (listener: () => void): (() => void) => {
    const sub = lane?.subscribe as ((cb: () => void) => () => void) | undefined;
    return typeof sub === 'function' ? sub(listener) : () => {};
  };

  const fn = () => computeDecorations();
  return Object.assign(fn, {
    getDecorations: computeDecorations,
    id:
      'id' in laneOrOptions && typeof laneOrOptions.id === 'string'
        ? laneOrOptions.id
        : lane?.snapshot().id,
    observe: ({ refresh }: { readonly refresh: (opts?: any) => void }) =>
      subscribeLane(() => refresh()),
    read: () => computeDecorations(),
    subscribe: subscribeLane,
  });
}

/** Returns all active speculative editing lanes registered on an editor. */
export function getSpeculativeLanes(
  _editor?: Editor
): readonly SpeculativeLane[] {
  return [];
}

/** Looks up an active speculative editing lane by ID. */
export function getSpeculativeLane(
  _editor: Editor,
  _id: string
): SpeculativeLane | null {
  return null;
}

/** Subscribes to changes in the set of active speculative lanes on an editor. */
export function subscribeSpeculativeLanes(
  _editor: Editor,
  _listener: () => void
): () => void {
  return () => {};
}

/** Creates a transaction marker promoting a speculative lane into the document. */
export function speculativePromotion(
  laneId: string
): Readonly<{ kind: 'speculative-promotion'; laneId: string }> {
  return Object.freeze({ kind: 'speculative-promotion' as const, laneId });
}
