import {
  PathApi,
  type Point,
  type Range,
  type NodeKey,
  type Path,
} from '../..';
import { getEditorRuntimeRoot } from '../../core/editor-runtime';
import { isDOMElement, isDOMText } from '../../dom';
import {
  getPliteStringLength,
  getPliteTextHostBounds,
  getPliteTextHostStrings,
  readEditableDOMSelectionEndpoints,
  resolveDOMTextFlowEntry,
  resolveDOMTextFlowOffset,
} from '../../dom/internal';
import { getPliteNodePathFromDOMElement } from '../hooks/use-plite-node-ref';
import { MAIN_ROOT_KEY } from '../root-key';
import {
  type Editor,
  getPathByNodeKey as editorGetPathByNodeKey,
  range as editorRange,
} from './runtime-editor-api';
import { readRuntimeText } from './runtime-live-state';

export const withViewPointRoot = (editor: Editor, point: Point): Point => {
  const root = getEditorRuntimeRoot(editor);

  return root !== MAIN_ROOT_KEY && point.root === undefined
    ? { ...point, root }
    : point;
};

export const withViewRangeRoot = (editor: Editor, range: Range): Range => {
  const anchor = withViewPointRoot(editor, range.anchor);
  const focus = withViewPointRoot(editor, range.focus);

  return anchor === range.anchor && focus === range.focus
    ? range
    : { ...range, anchor, focus };
};

const resolvePliteTextPointFromDOMPoint = (
  editor: Editor,
  anchorNode: globalThis.Node | null,
  anchorOffset: number,
  {
    requireCurrentRuntimeBinding = false,
  }: { requireCurrentRuntimeBinding?: boolean } = {}
): Point | null => {
  if (anchorNode) {
    const flowEntry = resolveDOMTextFlowEntry(anchorNode, anchorOffset);

    if (flowEntry) {
      const path = [...flowEntry.path] as Path;
      const editorNode = readRuntimeText(editor, path);

      if (!editorNode) return null;
      if (requireCurrentRuntimeBinding) {
        const currentPath = editorGetPathByNodeKey(
          editor,
          flowEntry.nodeKey as NodeKey
        );

        if (!currentPath || !PathApi.equals(currentPath, path)) return null;
      }

      return withViewPointRoot(editor, {
        path,
        offset: Math.max(0, Math.min(editorNode.text.length, flowEntry.offset)),
      });
    }
  }
  const anchorElement = isDOMText(anchorNode)
    ? anchorNode.parentElement
    : isDOMElement(anchorNode)
      ? anchorNode
      : null;
  const textHost = anchorElement?.closest('[data-editor-node="text"]');
  const stringHost = anchorElement?.closest(
    '[data-editor-string], [data-editor-zero-width]'
  );

  if (!anchorNode || !textHost || !stringHost) {
    return null;
  }

  const path = getPliteNodePathFromDOMElement(textHost);
  const editorNode = path ? readRuntimeText(editor, path) : null;

  if (!path || !editorNode) return null;

  if (requireCurrentRuntimeBinding) {
    const nodeKey = textHost.getAttribute(
      'data-editor-node-key'
    ) as NodeKey | null;
    const currentPath = nodeKey
      ? editorGetPathByNodeKey(editor, nodeKey)
      : null;

    if (!currentPath || !PathApi.equals(currentPath, path)) {
      return null;
    }
  }

  const textFlowOffset = resolveDOMTextFlowOffset(
    textHost as HTMLElement,
    anchorNode,
    anchorOffset
  );

  if (textFlowOffset != null) {
    return withViewPointRoot(editor, {
      path,
      offset: Math.max(0, Math.min(editorNode.text.length, textFlowOffset)),
    });
  }

  if (!isDOMText(anchorNode)) {
    return null;
  }

  const strings = getPliteTextHostStrings(textHost);
  let offset = getPliteTextHostBounds(textHost).start;

  for (const string of strings) {
    if (string === stringHost) {
      const nextOffset = Math.max(
        0,
        Math.min(editorNode.text.length, offset + anchorOffset)
      );

      return withViewPointRoot(editor, { path, offset: nextOffset });
    }

    offset += getPliteStringLength(string);
  }

  return null;
};

export const resolvePliteCollapsedRangeFromDOMSelection = (
  editor: Editor,
  domSelection: globalThis.Selection,
  scope?: Document | Element | ShadowRoot | null
): Range | null => {
  const { anchorNode, anchorOffset, isCollapsed } =
    readEditableDOMSelectionEndpoints(scope, domSelection);

  if (!isCollapsed) {
    return null;
  }

  const anchor = resolvePliteTextPointFromDOMPoint(
    editor,
    anchorNode,
    anchorOffset
  );

  return anchor ? { anchor, focus: anchor } : null;
};

export const resolvePliteRangeFromDOMTextRange = (
  editor: Editor,
  domRange: StaticRange,
  {
    requireCurrentRuntimeBinding = false,
  }: { requireCurrentRuntimeBinding?: boolean } = {}
): Range | null => {
  const anchor = resolvePliteTextPointFromDOMPoint(
    editor,
    domRange.startContainer,
    domRange.startOffset,
    { requireCurrentRuntimeBinding }
  );
  const focus = resolvePliteTextPointFromDOMPoint(
    editor,
    domRange.endContainer,
    domRange.endOffset,
    { requireCurrentRuntimeBinding }
  );

  return anchor && focus ? { anchor, focus } : null;
};

export const resolvePliteRangeFromDOMSelection = (
  editor: Editor,
  domSelection: globalThis.Selection,
  editorElement: HTMLElement
): Range | null => {
  const { anchorNode, anchorOffset, focusNode, focusOffset, isCollapsed } =
    readEditableDOMSelectionEndpoints(editorElement, domSelection);

  if (isCollapsed) {
    return resolvePliteCollapsedRangeFromDOMSelection(
      editor,
      domSelection,
      editorElement
    );
  }

  if (anchorNode === editorElement && focusNode === editorElement) {
    const start = Math.min(anchorOffset, focusOffset);
    const end = Math.max(anchorOffset, focusOffset);

    if (start === 0 && end >= editorElement.childNodes.length) {
      return withViewRangeRoot(editor, editorRange(editor, []));
    }
  }

  const selectedText = domSelection.toString().replace(/\uFEFF/g, '');
  const editorText = editorElement.textContent?.replace(/\uFEFF/g, '') ?? '';

  if (selectedText && selectedText === editorText) {
    return withViewRangeRoot(editor, editorRange(editor, []));
  }

  return null;
};
