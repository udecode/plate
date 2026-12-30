import {
  type DecorationEntry,
  type Editor,
  ends,
  hasEdits,
  isElementNode,
  isTextNode,
  type NodeJSON,
  point,
  rangeOf,
  selectionOf,
  span,
  type TextNode,
} from '../../core';
import { getEditableElement } from '../../dom';
import {
  findBlockById,
  type InkPath,
  pathCompare,
  pathEquals,
  pathIsDescendant,
  schemaIsInline,
  schemaIsVoid,
} from '../lib/inkRecords.internal';
import {
  type InkStrokeTextBinding,
  readStrokeTextBindings,
  sameStrokeTextBinding,
} from '../lib/inkStrokeText.internal';
import { subscribeInkViewState } from './inkLayerHost.internal';
import {
  getStrokeRuntime,
  isViewBlurred,
  setViewBlurred,
  subscribeStrokeRuntime,
} from './inkStrokePlayback.internal';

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

type Decoration =
  ReturnType<DecorationEntry['decorate']> extends Iterable<infer D> ? D : never;

type NonVoidTextLeaf = Readonly<{
  end: number;
  node: TextNode;
  path: InkPath;
  start: number;
}>;

const collectNonVoidTextLeaves = (
  schema: Editor['state']['schema'],
  block: NodeJSON,
  blockPath: InkPath
): readonly NonVoidTextLeaf[] => {
  const leaves: NonVoidTextLeaf[] = [];
  let offset = 0;

  const walk = (node: NodeJSON, path: InkPath) => {
    if (isTextNode(node)) {
      const start = offset;
      const end = start + node.text.length;

      leaves.push({ end, node, path, start });
      offset = end;

      return;
    }
    if (!isElementNode(node)) return;
    if (schemaIsInline(schema, node) && schemaIsVoid(schema, node)) return;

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

const isBlockTargetedBySelection = (
  editor: Editor,
  blockPath: InkPath
): boolean => {
  if (isViewBlurred(editor)) return false;

  const range = rangeOf(selectionOf(editor));

  if (!range) return false;

  const { from, root, to } = ends(range);
  const start = editor.doc.path(point(from, root));
  const end = editor.doc.path(point(to, root, from === to ? 1 : -1));

  if (!start || !end) return false;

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

/** Build the `decorationFacet` entry installed on `InkPlugin` for stroke-backed editable text. */
export const createInkStrokeTextDecoration = (): DecorationEntry => ({
  decorate: ({ editor, readOnly, state }): readonly Decoration[] => {
    const bindings = readStrokeTextBindings(editor);

    if (bindings.length === 0) return [];

    const out: Decoration[] = [];

    for (const binding of bindings) {
      if (binding.mode !== 'stroke' || binding.textModified) continue;
      const entry = findBlockById(editor, binding.blockId);

      if (!entry) continue;
      if (!readOnly && isBlockTargetedBySelection(editor, entry.path)) continue;

      const leaves = collectNonVoidTextLeaves(
        state.schema,
        entry.node,
        entry.path
      );
      const nonEmpty = leaves.filter((leaf) => leaf.node.text.length > 0);
      const first = nonEmpty[0];
      const last = nonEmpty.at(-1);

      if (!first || !last) continue;

      const startPt = state.doc.point(first.path, 0, entry.root);
      const endPt = state.doc.point(
        last.path,
        last.node.text.length,
        entry.root,
        -1
      );

      if (!startPt || !endPt) continue;

      out.push({
        atomic: true,
        block: false,
        key: `ink-stroke-text:${binding.blockId}`,
        kind: 'replace',
        range: span(startPt.pos, endPt.pos, entry.root),
      });
    }

    return out;
  },
  observe: ({ editor, refresh }) => {
    const readSelectedBoundBlocks = (): Set<string> => {
      const bindings = readStrokeTextBindings(editor);

      if (bindings.length === 0 || editor.readOnly) {
        return new Set();
      }

      const selected = new Set<string>();

      for (const binding of bindings) {
        const entry = findBlockById(editor, binding.blockId);

        if (entry && isBlockTargetedBySelection(editor, entry.path)) {
          selected.add(binding.blockId);
        }
      }

      return selected;
    };

    const snapshotBindings = (): Map<string, InkStrokeTextBinding> =>
      new Map(
        readStrokeTextBindings(editor).map(
          (binding) => [binding.blockId, binding] as const
        )
      );

    let lastBindings = snapshotBindings();
    let lastSelected = readSelectedBoundBlocks();
    let lastReadOnly = editor.readOnly;

    const syncDiff = () => {
      const nextBindings = snapshotBindings();
      const nextReadOnly = editor.readOnly;

      if (lastBindings.size === 0 && nextBindings.size === 0) {
        lastReadOnly = nextReadOnly;
        return;
      }

      const nextSelected = readSelectedBoundBlocks();
      let dirty = nextReadOnly !== lastReadOnly;

      if (!dirty) {
        for (const [blockId, binding] of nextBindings) {
          const prev = lastBindings.get(blockId) ?? null;

          if (
            !sameStrokeTextBinding(prev, binding) ||
            lastSelected.has(blockId) !== nextSelected.has(blockId)
          ) {
            dirty = true;
            break;
          }
        }
      }
      if (!dirty) {
        for (const blockId of lastBindings.keys()) {
          if (!nextBindings.has(blockId)) {
            dirty = true;
            break;
          }
        }
      }

      lastBindings = nextBindings;
      lastSelected = nextSelected;
      lastReadOnly = nextReadOnly;

      if (dirty) refresh();
    };

    const stopCommit = editor.subscribe((receipt) => {
      if (lastBindings.size === 0 && !hasEdits(receipt)) return;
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
  pluginKey: 'ink',
});
