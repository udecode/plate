import { NodeApi, type Range, RangeApi } from '../..';
import { getCurrentMarks, getTypedMarks } from '../../core/draft-selection';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { hasNonWritableAt } from '../../core/non-writable';
import type { DOMText } from '../../dom';
import {
  IS_NODE_MAP_DIRTY,
  isDOMTextFlowSegmentSynchronized,
  resolveDOMTextFlowEntry,
  resolveDOMTextFlowRecordText,
} from '../../dom/internal';
import { hasNonInclusiveEndMarks } from '../../transforms-text/insert-text';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { getInputEventData } from './dom-input-event';
import {
  string as editorString,
  above as editorAbove,
  getNodeKey as editorGetNodeKey,
  isBlock as editorIsBlock,
} from './runtime-editor-api';

const NATIVE_CHAR_RE = /^[ -~]$/;

const getCaretTextBlocker = (editor: ReactRuntimeEditor, selection: Range) => {
  const owner = getEditorRuntimeOwner(editor);

  if (getCurrentMarks(owner) !== null || getTypedMarks(owner) !== null) {
    return 'active-marks';
  }

  return editor.read((state) => {
    const node = state.nodes.get(selection.anchor.path)?.[0];

    if (!node || !NodeApi.isText(node)) return 'marked-caret-text';
    if (
      selection.anchor.offset === node.text.length &&
      node.text.length > 0 &&
      hasNonInclusiveEndMarks(owner, selection.anchor)
    ) {
      return 'marked-caret-text';
    }

    return null;
  });
};

const canUseNativeTextHost = (textHost: Element | null | undefined) =>
  textHost?.getAttribute('data-editor-dom-sync') === 'true' &&
  textHost.getAttribute('data-editor-dom-sync-reason') !== 'decoration';

export const getNativeSingleCharacterInputDecision = ({
  allowDirtyDOMText = false,
  editor,
  eventData,
  hasAppDOMInputPolicy,
  isCommandNativeEquivalent,
  selection,
}: {
  allowDirtyDOMText?: boolean;
  editor: ReactRuntimeEditor;
  eventData: string | null;
  hasAppDOMInputPolicy: boolean;
  isCommandNativeEquivalent: () => boolean;
  selection: Range | null;
}) => {
  const blocked = (blocker: string) => ({ blocker, native: false }) as const;

  if (!selection) return blocked('missing-selection');
  if (!RangeApi.isCollapsed(selection)) return blocked('expanded-selection');
  if (hasNonWritableAt(editor, selection)) return blocked('non-writable');
  if (!eventData || eventData.length !== 1) return blocked('non-character');
  // Native character insertion is limited to printable ASCII. Long-press
  // character pickers such as hold-a-then-4 for `ä` can otherwise duplicate
  // inserts.
  if (!NATIVE_CHAR_RE.test(eventData)) return blocked('non-ascii');
  if (hasAppDOMInputPolicy) return blocked('app-dom-input-policy');
  // Chrome has issues correctly editing the start of nodes: https://bugs.chromium.org/p/chromium/issues/detail?id=1249405
  // When there is an inline element, e.g. a link, and you select
  // right after it (the start of the next node).
  if (selection.anchor.offset === 0) return blocked('text-start');

  const caretTextBlocker = getCaretTextBlocker(editor, selection);

  if (caretTextBlocker) return blocked(caretTextBlocker);

  // Chrome also has issues correctly editing the end of anchor elements: https://bugs.chromium.org/p/chromium/issues/detail?id=1259100
  // Therefore we don't allow native events to insert text at the end of anchor nodes.
  const { anchor } = selection;

  const domPoint = ReactEditor.resolveRawDOMPoint(editor, anchor);

  if (!domPoint) {
    return blocked('missing-dom-point');
  }

  const [node, offset] = domPoint;
  const textHost = node.parentElement?.closest('[data-editor-node="text"]');

  if (!textHost || !canUseNativeTextHost(textHost)) {
    return blocked(
      textHost?.getAttribute('data-editor-dom-sync-reason') ??
        'unsynced-text-host'
    );
  }

  if (IS_NODE_MAP_DIRTY.get(editor)) {
    const textFlowEntry = resolveDOMTextFlowEntry(node, offset);
    const textHostKey = textFlowEntry
      ? textFlowEntry.nodeKey
      : textHost.getAttribute('data-editor-node-key');
    const anchorKey = editorGetNodeKey(editor, anchor.path);

    if (!anchorKey || textHostKey !== anchorKey) {
      return blocked('dirty-text-path');
    }

    const modelText = editorString(editor, anchor.path);
    const flowText = textFlowEntry
      ? resolveDOMTextFlowRecordText(textFlowEntry.host, textFlowEntry.nodeKey)
      : textHost.textContent?.replace(/\uFEFF/g, '');

    if (
      !allowDirtyDOMText &&
      (flowText !== modelText ||
        (textFlowEntry && !isDOMTextFlowSegmentSynchronized(node)))
    ) {
      return blocked('dirty-dom-text');
    }
  }

  const anchorNode = node.parentElement?.closest('a');
  const window = node.ownerDocument?.defaultView;
  const nodeFilter = (
    window as (Window & { NodeFilter: typeof NodeFilter }) | null | undefined
  )?.NodeFilter;

  if (
    anchorNode &&
    window &&
    nodeFilter &&
    ReactEditor.hasDOMNode(editor, anchorNode)
  ) {
    // Find the last text node inside the anchor.
    const lastText = window.document
      .createTreeWalker(anchorNode, nodeFilter.SHOW_TEXT)
      .lastChild() as DOMText | null;

    if (lastText === node && lastText.textContent?.length === offset) {
      return blocked('anchor-end');
    }
  }

  // Chrome has issues with the presence of tab characters inside elements with whiteSpace = 'pre'
  // causing abnormal insert behavior: https://bugs.chromium.org/p/chromium/issues/detail?id=1219139
  if (
    node.parentElement &&
    window?.getComputedStyle(node.parentElement)?.whiteSpace === 'pre'
  ) {
    const block = editorAbove(editor, {
      at: anchor.path,
      match: (n) => NodeApi.isElement(n) && editorIsBlock(editor, n),
    });

    if (block && NodeApi.string(block[0]).includes('\t')) {
      return blocked('pre-tab');
    }
  }

  return isCommandNativeEquivalent()
    ? ({ blocker: null, native: true } as const)
    : blocked('material-command');
};

export const getNativeBeforeInputDecision = ({
  allowDirtyDOMText = false,
  editor,
  event,
  hasAppDOMInputPolicy,
  isCommandNativeEquivalent,
  selection,
}: {
  allowDirtyDOMText?: boolean;
  editor: ReactRuntimeEditor;
  event: InputEvent;
  hasAppDOMInputPolicy: boolean;
  isCommandNativeEquivalent: () => boolean;
  selection: Range | null;
}) => {
  const { inputType } = event;
  const data = getInputEventData(event) ?? undefined;
  const isCompositionChange =
    inputType === 'insertCompositionText' ||
    inputType === 'deleteCompositionText';

  // COMPAT: use composition change events as a hint to where we should insert
  // composition text if we aren't composing to work around https://github.com/ianstormtaylor/slate/issues/5038
  const shouldAbortForCompositionChange =
    isCompositionChange && ReactEditor.isComposing(editor);

  const singleCharacterDecision =
    event.isTrusted && inputType === 'insertText'
      ? getNativeSingleCharacterInputDecision({
          allowDirtyDOMText,
          editor,
          eventData: event.data,
          hasAppDOMInputPolicy,
          isCommandNativeEquivalent,
          selection,
        })
      : null;

  return {
    data,
    inputType,
    isCompositionChange,
    native: singleCharacterDecision?.native ?? false,
    nativeBlocker:
      inputType === 'insertText' && !singleCharacterDecision?.native
        ? (singleCharacterDecision?.blocker ?? 'untrusted-or-non-text-input')
        : null,
    shouldAbortForCompositionChange,
  };
};
