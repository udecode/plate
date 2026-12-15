import { authoredDocumentCapabilityPoint } from '../core/authored-document-capability';
import { dispatchCommand } from '../core/command-dispatch';
import { withEditorUpdateRootScope } from '../core/draft-selection';
import { editorCommands } from '../core/editor-commands';
import {
  getEditorRuntimeOwner,
  getEditorSchema,
  getRuntimeActiveTransaction as getActiveEditorTransaction,
} from '../core/editor-runtime';
import {
  getChildren as editorGetChildren,
  getSelection as editorGetSelection,
  isBlock as editorIsBlock,
  isEmpty as editorIsEmpty,
  isStart as editorIsStart,
  isVoid as editorIsVoid,
  leaf as editorLeaf,
} from '../core/editor-static-api';
import { getActiveUpdateRoot } from '../core/owner-store';
import { getPluginContributions } from '../core/plugin-registry';
import { getEditorStateView } from '../core/state-view';
import { runEditorTransaction } from '../core/transaction-runner';
import { applyBuiltDocumentChange } from '../core/transaction-step';
import { textPropertiesEqual } from '../core/value-codec';
import {
  canApplyRawWholeBlockLanding,
  readRangeLanding,
  writeWholeBlockLanding,
} from '../core/whole-block-landing';
import type { EditorStaticApi } from '../interfaces/editor';
import { NodeApi } from '../interfaces/node';
import { PathApi } from '../interfaces/path';
import { RangeApi } from '../interfaces/range';
import { SelectionApi } from '../interfaces/selection';
import { dividesTextCell, splitNodes } from '../transforms-node/split-nodes';
import { select } from '../transforms-selection/select';
import { deleteText } from '../transforms-text/delete-text';
import { withoutTypedMarks } from '../transforms-text/insert-text';
import { above } from './above';
import {
  breakAtSelectedBlockVoid,
  prepareBreakTarget,
} from './block-void-break';
import { startEmptyRoot } from './insert-default-child';

const getNextSoftBreakRange = (
  editor: Parameters<EditorStaticApi['insertBreak']>[0]
) => {
  const selection = editorGetSelection(editor);

  if (
    !selection ||
    !RangeApi.isRange(selection) ||
    !RangeApi.isCollapsed(selection)
  ) {
    return null;
  }

  const point = selection.anchor;
  const [leaf] = editorLeaf(editor, point);

  if (leaf.text[point.offset] !== '\n') {
    return null;
  }

  return {
    anchor: point,
    focus: { ...point, offset: point.offset + 1 },
  };
};

const tryInsertBreakAtBlockStart = (
  editor: Parameters<EditorStaticApi['insertBreak']>[0]
): boolean => {
  if (
    getPluginContributions(
      getEditorRuntimeOwner(editor),
      authoredDocumentCapabilityPoint
    ).length > 0
  ) {
    return false;
  }

  const selection = editorGetSelection(editor);

  if (
    !selection ||
    !RangeApi.isRange(selection) ||
    !RangeApi.isCollapsed(selection)
  ) {
    return false;
  }

  const blockEntry = above(editor, {
    at: selection.anchor,
    match: (node) => NodeApi.isElement(node) && editorIsBlock(editor, node),
    mode: 'lowest',
  });

  if (!blockEntry) return false;

  const [block, blockPath] = blockEntry;

  if (!NodeApi.isElement(block)) return false;

  const schema = getEditorSchema(editor);

  if (
    blockPath.length === 0 ||
    editorIsVoid(editor, block) ||
    schema.isObject(block) ||
    editorIsEmpty(editor, block) ||
    !editorIsStart(editor, selection.anchor, blockPath)
  ) {
    return false;
  }

  const root = getActiveUpdateRoot(editor) ?? 'main';
  const shifted = schema.placeElementAt(block, {
    at: PathApi.next(blockPath),
    root,
  });

  if (!shifted || shifted.type !== block.type) {
    return false;
  }

  const [anchorLeaf] = editorLeaf(editor, selection.anchor);
  const preservedTextProps = schema.textPropertiesForSplitAt(
    anchorLeaf,
    selection.anchor.path,
    root
  );
  const emptyText = { ...preservedTextProps, text: '' };
  const { id: _id, ...splitProps } = schema.elementPropertiesForSplitAt(
    block,
    blockPath,
    root
  ) as Record<string, unknown>;
  const placedAbove = schema.placeElementAt(
    {
      ...splitProps,
      children: [emptyText],
      type: block.type,
    },
    { at: blockPath, root }
  );

  if (
    !placedAbove ||
    !schema.canPlaceAtPath(blockPath, [placedAbove], { root }) ||
    !schema.canPlaceAtPath(PathApi.next(blockPath), [block], { root })
  ) {
    return false;
  }

  const { id: _placedId, ...aboveProps } = NodeApi.extractProps(
    placedAbove
  ) as Record<string, unknown>;
  const aboveBlock = {
    ...aboveProps,
    children: [emptyText],
    type: placedAbove.type,
  };
  const nextAnchorPath = [
    ...PathApi.next(blockPath),
    ...selection.anchor.path.slice(blockPath.length),
  ];

  applyBuiltDocumentChange(editor, (builder, activeRoot) =>
    builder.insertNode(activeRoot, blockPath, aboveBlock)
  );
  const nextAnchor =
    selection.anchor.root !== undefined
      ? {
          offset: selection.anchor.offset,
          path: nextAnchorPath,
          root: selection.anchor.root,
        }
      : { offset: selection.anchor.offset, path: nextAnchorPath };
  select(editor, {
    anchor: nextAnchor,
    focus: nextAnchor,
  });

  return true;
};

export const applyInsertBreak: EditorStaticApi['insertBreak'] = (editor) => {
  const selection = editorGetSelection(editor);

  if (!selection && editorGetChildren(editor).length === 0) {
    startEmptyRoot(editor);
    return;
  }

  // Node selections may be disjoint, so they have no truthful break target.
  if (selection && !RangeApi.isRange(selection)) return;

  const { landed, refused, root } = prepareBreakTarget(
    editor,
    selection,
    (candidate) => dividesTextCell(editor, candidate)
  );

  if (refused) {
    return;
  }

  withEditorUpdateRootScope(editor, root, () => {
    const softBreakRange = getNextSoftBreakRange(editor);

    if (softBreakRange) {
      deleteText(editor, { at: softBreakRange, hanging: true });
    }

    if (selection && breakAtSelectedBlockVoid(editor)) {
      return;
    }

    // Canonical form drops formatting from the new line's empty text, so the
    // caret carries the formatting typing continues with.
    runEditorTransaction(editor, (tx) => {
      if (landed && RangeApi.isExpanded(landed)) {
        const activeTx = getActiveEditorTransaction(editor);
        const state = activeTx ? getEditorStateView(editor) : null;
        const over =
          activeTx && state ? readRangeLanding(state, landed, root) : null;

        if (
          activeTx &&
          state &&
          over &&
          canApplyRawWholeBlockLanding(
            editor,
            state,
            landed,
            over.landing.blocks,
            over.root
          )
        ) {
          writeWholeBlockLanding(activeTx, over.landing, {
            at: landed,
            direction: 'backward',
          });
        }
      }

      const marks = withoutTypedMarks(
        editor,
        tx.marks ?? tx.getSelectionMarks()
      );

      if (tryInsertBreakAtBlockStart(editor)) return;

      splitNodes(editor, { always: true });

      const caret = tx.getModelSelection();

      if (
        !marks ||
        !SelectionApi.isText(caret) ||
        !RangeApi.isCollapsed(caret)
      ) {
        return;
      }

      const { path } = caret.anchor;
      const text = NodeApi.get(editor, path);

      if (!NodeApi.isText(text) || text.text !== '') return;

      const schema = getEditorSchema(editor);
      const caretRoot =
        caret.anchor.root ?? getActiveUpdateRoot(editor) ?? root;
      const preserved = schema.textPropertiesForSplitAt(
        { ...marks, text: '' },
        path,
        caretRoot
      );
      const caretMarks = Object.keys(preserved).reduce(
        (properties, key) =>
          schema.canonicalizeTextPropertiesAt(properties, path, caretRoot, key),
        { ...NodeApi.extractProps(text), ...preserved }
      );

      if (!textPropertiesEqual(text, { ...caretMarks, text: '' })) {
        tx.setMarks(caretMarks);
      }
    });
  });
};

export const insertBreak: EditorStaticApi['insertBreak'] = (editor) => {
  dispatchCommand(editor, editorCommands.insertBreak);
};
