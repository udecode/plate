import {
  type CompiledSchema,
  type Editor,
  getNodeAtDoc,
  isTextNode,
  type Point,
  type TextNode,
} from '../../core';
import { sameTextLeafMarks } from '../input-helpers';
import type { InputHandlers } from './handler-types';

export const isNonInclusiveMarkRich = (
  editor: Editor,
  markKey: string
): boolean => {
  const schema = editor.kit.schema as CompiledSchema & {
    readonly property?: (
      arg: string | { readonly key: string; readonly placement?: string }
    ) => { readonly lifecycle?: { readonly inclusive?: boolean } } | undefined;
  };
  if (
    schema.property?.({ key: markKey, placement: 'text' })?.lifecycle
      ?.inclusive === false
  ) {
    return true;
  }
  if (schema.property?.(markKey)?.lifecycle?.inclusive === false) return true;
  for (const entry of editor.kit.pluginsOrdered) {
    const spec = entry.handle.spec as unknown as Record<string, unknown>;
    const markSpec = (
      spec.schema as
        | {
            readonly mark?: {
              readonly inclusive?: boolean;
              readonly key?: string;
              readonly lifecycle?: { readonly inclusive?: boolean };
            };
          }
        | undefined
    )?.mark;
    if (!markSpec) continue;
    const mKey = markSpec.key ?? entry.handle.key;
    if (
      mKey === markKey &&
      (markSpec.inclusive === false || markSpec.lifecycle?.inclusive === false)
    ) {
      return true;
    }
  }
  return false;
};

export const getStrippedMarksAtLeafEnd: InputHandlers['getStrippedMarksAtLeafEnd'] =
  (editor, leaf) => {
    let hadNonInclusive = false;
    const keptMarks: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(leaf)) {
      if (k === 'text' || v === undefined || v === false) continue;
      if (isNonInclusiveMarkRich(editor, k)) hadNonInclusive = true;
      else keptMarks[k] = v;
    }
    return { hadNonInclusive, keptMarks };
  };

export const insertNonInclusiveLeafEndSplit: InputHandlers['insertNonInclusiveLeafEndSplit'] =
  (tx, editor, pt, text, root, commitCollapsedSelection) => {
    const leaf = getNodeAtDoc(tx.getValue(), pt.path, root);
    if (
      !leaf ||
      !isTextNode(leaf) ||
      leaf.text.length === 0 ||
      pt.offset !== leaf.text.length
    ) {
      return null;
    }
    const { hadNonInclusive, keptMarks } = getStrippedMarksAtLeafEnd(
      editor,
      leaf
    );
    if (!hadNonInclusive) return null;
    const parentPath = pt.path.slice(0, -1);
    const leafIdx = pt.path.at(-1) ?? 0;
    const nextLeafPath = [...parentPath, leafIdx + 1];
    const nextSib = getNodeAtDoc(tx.getValue(), nextLeafPath, root);
    const probeLeaf = { ...keptMarks, text: '' } as unknown as TextNode;
    if (
      nextSib &&
      isTextNode(nextSib) &&
      sameTextLeafMarks(nextSib, probeLeaf)
    ) {
      tx.insertText(nextLeafPath, 0, text, root);
    } else {
      tx.insertNodes(parentPath, leafIdx + 1, [{ ...keptMarks, text }], root);
    }
    const caretAfter: Point = { offset: text.length, path: nextLeafPath };
    commitCollapsedSelection(tx, caretAfter);
    return caretAfter;
  };
