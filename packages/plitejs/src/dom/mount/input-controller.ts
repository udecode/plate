import type {
  AnyEditor,
  Descendant,
  Element,
  Path,
  Selection,
  Text,
} from '../../interfaces';
import { SelectionApi } from '../../interfaces/selection';
import {
  getEditorKernel,
  TX_HAS_CORRECTIONS,
  TX_HAS_GUARDS,
} from '../../kernel/editor-kernel';
import { getSelection } from '../utils/dom';
import { usesAppleDOMHotkeys } from '../utils/environment';
import type { MountEditorOptions, MountedViewController } from './types';

const ZWS = '\uFEFF';

interface HistoryLikeApi {
  redo?: () => unknown;
  undo?: () => unknown;
}

interface PendingNativeInsert {
  readonly expectedAfter: string;
  readonly offset: number;
  readonly parentChildCount: number;
  readonly path: Path;
  readonly tags?: readonly string[];
  readonly text: string;
  readonly textNode: globalThis.Text;
}

const isEl = (n: unknown): n is Element =>
  typeof n === 'object' && n !== null && Array.isArray((n as Element).children);

const isTx = (n: unknown): n is Text =>
  typeof n === 'object' && n !== null && typeof (n as Text).text === 'string';

const getModelLeafAt = (
  children: readonly Descendant[],
  path: Path
): Text | null => {
  let cur: Descendant | undefined = children[path[0]];

  for (let i = 1; i < path.length; i += 1) {
    if (!cur || !isEl(cur)) return null;
    cur = cur.children[path[i]];
  }

  return cur && isTx(cur) ? cur : null;
};

const SKIPPED_HTML_TAGS = new Set([
  'head',
  'iframe',
  'meta',
  'noscript',
  'object',
  'script',
  'style',
  'template',
  'title',
]);

const BLOCK_HTML_TAG_MAP: Readonly<Record<string, string>> = {
  blockquote: 'blockquote',
  div: 'paragraph',
  h1: 'heading-one',
  h2: 'heading-two',
  h3: 'heading-three',
  h4: 'heading-four',
  h5: 'heading-five',
  h6: 'heading-six',
  li: 'list-item',
  p: 'paragraph',
  pre: 'code-block',
  tr: 'paragraph',
};

const CONTAINER_HTML_TAGS = new Set([
  'article',
  'aside',
  'body',
  'footer',
  'header',
  'main',
  'nav',
  'ol',
  'section',
  'table',
  'tbody',
  'tfoot',
  'thead',
  'ul',
]);

const INLINE_MARK_TAGS: Readonly<Record<string, string>> = {
  b: 'bold',
  code: 'code',
  del: 'strikethrough',
  em: 'italic',
  i: 'italic',
  s: 'strikethrough',
  strike: 'strikethrough',
  strong: 'bold',
  u: 'underline',
};

const parsePastedHtmlBlocks = (
  html: string,
  doc: Document
): Element[] | null => {
  if (!html || typeof DOMParser === 'undefined') return null;
  let parsed: Document;

  try {
    const Parser = doc.defaultView?.DOMParser ?? DOMParser;

    parsed = new Parser().parseFromString(html, 'text/html');
  } catch {
    return null;
  }
  const { body } = parsed;

  if (!body) return null;

  const blocks: Element[] = [];
  const collectLeaves = (
    node: globalThis.Node,
    marks: Record<string, boolean>,
    out: Text[]
  ): void => {
    if (node.nodeType === 3) {
      const text = node.nodeValue ?? '';

      if (text.length > 0) {
        const hasMarks = Object.keys(marks).length > 0;

        out.push(hasMarks ? { ...marks, text } : { text });
      }

      return;
    }
    if (node.nodeType !== 1) return;
    const tag = (node as globalThis.Element).tagName.toLowerCase();

    if (SKIPPED_HTML_TAGS.has(tag)) return;
    if (tag === 'br') {
      out.push({ text: '\n' });

      return;
    }
    const mark = INLINE_MARK_TAGS[tag];
    const nextMarks = mark ? { ...marks, [mark]: true } : marks;
    for (const child of node.childNodes) {
      collectLeaves(child, nextMarks, out);
    }
  };

  let pendingInline: Text[] = [];
  const flushInline = (): void => {
    if (pendingInline.length === 0) return;
    const nonWs = pendingInline.some((t) => t.text.trim().length > 0);

    if (nonWs) {
      blocks.push({ children: pendingInline, type: 'paragraph' });
    }
    pendingInline = [];
  };

  const walk = (parent: globalThis.Node): void => {
    for (const child of parent.childNodes) {
      if (child.nodeType === 3) {
        const text = child.nodeValue ?? '';

        if (text.trim().length > 0) {
          pendingInline.push({ text });
        }
        continue;
      }
      if (child.nodeType !== 1) continue;
      const el = child as globalThis.Element;
      const tag = el.tagName.toLowerCase();

      if (SKIPPED_HTML_TAGS.has(tag)) continue;
      if (CONTAINER_HTML_TAGS.has(tag)) {
        flushInline();
        walk(el);
        continue;
      }
      const blockType = BLOCK_HTML_TAG_MAP[tag];

      if (blockType) {
        flushInline();
        if (tag === 'div') {
          let hasBlockChild = false;

          for (const childEl of el.children) {
            const cTag = childEl.tagName.toLowerCase();

            if (BLOCK_HTML_TAG_MAP[cTag] || CONTAINER_HTML_TAGS.has(cTag)) {
              hasBlockChild = true;
              break;
            }
          }
          if (hasBlockChild) {
            walk(el);
            continue;
          }
        }
        const leaves: Text[] = [];

        collectLeaves(el, {}, leaves);
        blocks.push({
          children: leaves.length > 0 ? leaves : [{ text: '' }],
          type: blockType,
        });
        continue;
      }
      collectLeaves(el, {}, pendingInline);
    }
  };

  walk(body);
  flushInline();

  return blocks.length > 0 ? blocks : null;
};

const insertPastedBlocks = (
  editor: AnyEditor,
  blocks: readonly Element[]
): void => {
  if (blocks.length === 0) return;
  editor.update.with({ tags: ['paste'] })((tx: any) => {
    const sel = tx.selection();

    if (
      sel &&
      'anchor' in sel &&
      'focus' in sel &&
      (sel.anchor.offset !== sel.focus.offset ||
        sel.anchor.path.length !== sel.focus.path.length ||
        sel.anchor.path.some((v: number, i: number) => v !== sel.focus.path[i]))
    ) {
      tx.text.delete();
    }
    const curSel = tx.selection();
    const blockIdx =
      curSel && 'anchor' in curSel && typeof curSel.anchor.path[0] === 'number'
        ? curSel.anchor.path[0]
        : tx.value().children.length - 1;
    const insertAt = Math.max(0, blockIdx + 1);

    tx.nodes.insert(blocks, {
      at: [insertAt],
    });
    const lastIdx = insertAt + blocks.length - 1;
    const lastBlock = blocks.at(-1);
    const lastLeafIdx = lastBlock
      ? Math.max(0, lastBlock.children.length - 1)
      : 0;
    const lastLeaf = lastBlock?.children[lastLeafIdx] as Text | undefined;
    const lastOffset =
      lastLeaf && 'text' in lastLeaf ? lastLeaf.text.length : 0;

    tx.selection.set({
      anchor: { offset: lastOffset, path: [lastIdx, lastLeafIdx] },
      focus: { offset: lastOffset, path: [lastIdx, lastLeafIdx] },
    });
  });
};

const getHistoryApi = (editor: AnyEditor): HistoryLikeApi | null => {
  const api = (editor.api as Record<string, unknown> | undefined)?.history;

  return api && typeof api === 'object' ? api : null;
};

export const attachMountInputController = (
  view: MountedViewController,
  options: MountEditorOptions,
  getSyncGuard: () => boolean
): (() => void) => {
  const { editable, editor } = view;
  const doc = editable.ownerDocument;
  const kernel = getEditorKernel(editor);
  let isComposing = false;
  let compositionStartSel: Selection = null;
  let pendingNativeInsert: PendingNativeInsert | null = null;

  const ensureModelSelectionMatchesDOM = (): void => {
    if (view.matchesLastSyncedDOMSelection()) return;
    const domSel = view.readDOMSelection();

    if (!domSel) return;
    const modelSel = editor.read.selection.value();

    if (!SelectionApi.equals(domSel, modelSel)) {
      editor.update.selection.set(domSel);
    }
  };

  const tryArmNativeInsertText = (
    event: Event,
    text: string,
    tags?: readonly string[]
  ): boolean => {
    // Only trusted browser input executes Blink's native editing default action.
    if (!event.isTrusted) return false;
    if (
      text.length === 0 ||
      text.length > 65_536 ||
      text.includes('\n') ||
      text.includes('\r')
    ) {
      return false;
    }
    if (!kernel) return false;
    if (
      kernel.storedMarks !== null ||
      kernel.maxLength !== undefined ||
      (kernel.hookMask & (TX_HAS_CORRECTIONS | TX_HAS_GUARDS)) !== 0
    ) {
      return false;
    }
    const root = editable.getRootNode?.();
    const docOrShadow =
      root && (root.nodeType === 9 || root.nodeType === 11)
        ? (root as Document | ShadowRoot)
        : doc;
    const domSel = getSelection(docOrShadow);

    if (
      !domSel ||
      !domSel.isCollapsed ||
      !domSel.anchorNode ||
      domSel.anchorNode.nodeType !== 3 ||
      !editable.contains(domSel.anchorNode)
    ) {
      return false;
    }
    const tn = domSel.anchorNode as globalThis.Text;
    const parentEl = tn.parentElement;

    if (!parentEl || parentEl.hasAttribute('data-editor-decoration')) {
      return false;
    }
    const beforeData = tn.data;

    if (beforeData.length === 0 || beforeData === ZWS) return false;

    const pt = view.toEditorPoint(tn, domSel.anchorOffset);

    if (!pt || pt.path.length < 2) return false;
    const modelLeaf = getModelLeafAt(editor.read.value().children, pt.path);

    if (!modelLeaf || modelLeaf.text !== beforeData) return false;

    const modelSel = editor.read.selection.value();
    const targetSel = SelectionApi.text({ anchor: pt, focus: pt });

    if (!SelectionApi.equals(modelSel, targetSel)) {
      editor.update.selection.set(targetSel);
    }

    pendingNativeInsert = {
      expectedAfter:
        beforeData.slice(0, pt.offset) + text + beforeData.slice(pt.offset),
      offset: pt.offset,
      parentChildCount: parentEl.childNodes.length,
      path: pt.path,
      tags,
      text,
      textNode: tn,
    };

    return true;
  };

  const flushPendingNativeInsert = (): void => {
    const pending = pendingNativeInsert;

    if (!pending) return;
    pendingNativeInsert = null;

    const {
      expectedAfter,
      offset,
      parentChildCount,
      path,
      tags,
      text,
      textNode,
    } = pending;

    if (
      textNode.isConnected &&
      textNode.data === expectedAfter &&
      (textNode.parentNode?.childNodes.length ?? 0) === parentChildCount
    ) {
      if (tags && tags.length > 0) {
        editor.update.with({ tags }).text.insert(text);
      } else {
        editor.update.text.insert(text);
      }

      return;
    }

    // Autocorrect / OS text replacement mutated the Text node differently than expected:
    // reconcile model and DOM strictly in the same turn so they never diverge.
    const modelLeaf = getModelLeafAt(editor.read.value().children, path);

    if (!modelLeaf) {
      view.slotView.mountAll(editor.read.value().children);
      view.syncDOMSelection(editor.read.selection.value(), true);

      return;
    }
    if (
      textNode.isConnected &&
      (textNode.parentNode?.childNodes.length ?? 0) === parentChildCount
    ) {
      const actualData = textNode.data;
      const oldText = modelLeaf.text;

      // Compute minimal single splice from oldText -> actualData.
      let prefix = 0;
      const minLen = Math.min(oldText.length, actualData.length);

      while (
        prefix < minLen &&
        oldText.charCodeAt(prefix) === actualData.charCodeAt(prefix)
      ) {
        prefix += 1;
      }
      let oldEnd = oldText.length;
      let newEnd = actualData.length;

      while (
        oldEnd > prefix &&
        newEnd > prefix &&
        oldText.charCodeAt(oldEnd - 1) === actualData.charCodeAt(newEnd - 1)
      ) {
        oldEnd -= 1;
        newEnd -= 1;
      }
      const inserted = actualData.slice(prefix, newEnd);

      editor.update((tx) => {
        tx.selection.set({
          anchor: { offset: prefix, path },
          focus: { offset: oldEnd, path },
        });
        if (inserted.length > 0) {
          tx.text.insert(inserted);
        } else if (oldEnd > prefix) {
          tx.text.delete();
        }
      });

      return;
    }

    // Fallback if Blink replaced, detached, or wrapped the Text node with sibling DOM.
    const blockIdx = path[0];
    const { children } = editor.read.value();

    if (typeof blockIdx === 'number' && blockIdx < children.length) {
      view.slotView.patchBlock(blockIdx, children[blockIdx]);
    }
    editor.update.selection.set({
      anchor: { offset, path },
      focus: { offset, path },
    });
    if (tags && tags.length > 0) {
      editor.update.with({ tags }).text.insert(text);
    } else {
      editor.update.text.insert(text);
    }
    const nextChildren = editor.read.value().children;

    if (typeof blockIdx === 'number' && blockIdx < nextChildren.length) {
      view.slotView.patchBlock(blockIdx, nextChildren[blockIdx]);
      view.syncDOMSelection(editor.read.selection.value(), true);
    }
  };

  const handleBeforeInput = (event: InputEvent): void => {
    if (
      event.inputType !== 'insertFromPaste' ||
      !pendingNativeInsert?.tags?.includes('paste')
    ) {
      pendingNativeInsert = null;
    }
    options.onBeforeInput?.(event);
    if (event.defaultPrevented || options.readOnly) {
      pendingNativeInsert = null;

      return;
    }
    if (isComposing || event.isComposing) {
      pendingNativeInsert = null;

      return;
    }

    const { inputType } = event;

    switch (inputType) {
      case 'insertText': {
        const text =
          event.data ?? event.dataTransfer?.getData('text/plain') ?? '';

        if (tryArmNativeInsertText(event, text)) {
          // Let Blink execute native C++ text insertion and caret advance without
          // calling setBaseAndExtent() on the dirty layout tree; model commits on `input`.
          return;
        }
        // native-override: route controlled text insertion through the editor model when native fast lane does not apply
        event.preventDefault();
        if (text.length === 0) return;
        ensureModelSelectionMatchesDOM();
        editor.update.text.insert(text);

        return;
      }
      case 'insertReplacementText': {
        const text =
          event.data ?? event.dataTransfer?.getData('text/plain') ?? '';

        // native-override: route spellcheck/IME replacement text through the editor model
        event.preventDefault();
        if (text.length === 0) return;
        ensureModelSelectionMatchesDOM();
        editor.update.text.insert(text);

        return;
      }
      case 'insertParagraph': {
        // native-override: split blocks through the editor model to preserve schema and keys
        event.preventDefault();
        ensureModelSelectionMatchesDOM();
        editor.update.break.insert();

        return;
      }
      case 'insertLineBreak': {
        // native-override: insert soft line break through the editor model
        event.preventDefault();
        ensureModelSelectionMatchesDOM();
        editor.update.break.insertSoft();

        return;
      }
      case 'deleteContentBackward': {
        // native-override: apply backward deletion through the editor model
        event.preventDefault();
        ensureModelSelectionMatchesDOM();
        editor.update.text.deleteBackward();

        return;
      }
      case 'deleteContentForward': {
        // native-override: apply forward deletion through the editor model
        event.preventDefault();
        ensureModelSelectionMatchesDOM();
        editor.update.text.deleteForward();

        return;
      }
      case 'deleteWordBackward': {
        // native-override: apply word backward deletion through the editor model
        event.preventDefault();
        ensureModelSelectionMatchesDOM();
        editor.update.text.deleteBackward({ unit: 'word' });

        return;
      }
      case 'deleteWordForward': {
        // native-override: apply word forward deletion through the editor model
        event.preventDefault();
        ensureModelSelectionMatchesDOM();
        editor.update.text.deleteForward({ unit: 'word' });

        return;
      }
      case 'deleteSoftLineBackward':
      case 'deleteHardLineBackward': {
        // native-override: apply line backward deletion through the editor model
        event.preventDefault();
        ensureModelSelectionMatchesDOM();
        editor.update.text.deleteBackward({ unit: 'line' });

        return;
      }
      case 'deleteSoftLineForward':
      case 'deleteHardLineForward': {
        // native-override: apply line forward deletion through the editor model
        event.preventDefault();
        ensureModelSelectionMatchesDOM();
        editor.update.text.deleteForward({ unit: 'line' });

        return;
      }
      case 'deleteByCut': {
        // native-override: delete cut range through the editor model
        event.preventDefault();
        ensureModelSelectionMatchesDOM();
        editor.update.text.delete();

        return;
      }
      case 'insertFromPaste': {
        if (pendingNativeInsert?.tags?.includes('paste')) {
          return;
        }
        const html = event.dataTransfer?.getData('text/html') ?? '';
        const plain = event.dataTransfer?.getData('text/plain') ?? '';

        if (
          html.length === 0 &&
          tryArmNativeInsertText(event, plain, ['paste'])
        ) {
          return;
        }
        // native-override: parse and insert pasted HTML or multiline text through the editor model
        event.preventDefault();
        ensureModelSelectionMatchesDOM();
        if (html.length > 0) {
          const blocks = parsePastedHtmlBlocks(html, doc);

          if (blocks && blocks.length > 1) {
            insertPastedBlocks(editor, blocks);

            return;
          }
        }
        if (plain.length === 0) return;
        editor.update.with({ tags: ['paste'] }).text.insert(plain);

        return;
      }
      case 'historyUndo': {
        // native-override: route undo input event to the editor history plugin
        event.preventDefault();
        getHistoryApi(editor)?.undo?.();

        return;
      }
      case 'historyRedo': {
        // native-override: route redo input event to the editor history plugin
        event.preventDefault();
        getHistoryApi(editor)?.redo?.();

        return;
      }
      case 'formatBold': {
        // native-override: toggle bold mark through the editor model
        event.preventDefault();
        editor.update.marks.toggle('bold');

        return;
      }
      case 'formatItalic': {
        // native-override: toggle italic mark through the editor model
        event.preventDefault();
        editor.update.marks.toggle('italic');

        return;
      }
      case 'formatUnderline': {
        // native-override: toggle underline mark through the editor model
        event.preventDefault();
        editor.update.marks.toggle('underline');

        return;
      }
      default: {
        if (inputType.startsWith('insert') || inputType.startsWith('delete')) {
          // native-override: prevent unmanaged native DOM mutations from desyncing the editor model
          event.preventDefault();
        }
      }
    }
  };

  const handleInput = (): void => {
    if (isComposing) return;
    if (pendingNativeInsert) {
      flushPendingNativeInsert();
    }
  };

  const handleKeyDown = (event: KeyboardEvent): void => {
    options.onKeyDown?.(event);
    if (event.defaultPrevented || options.readOnly) return;
    if (isComposing || event.isComposing || typeof event.key !== 'string') {
      return;
    }

    const isApple = usesAppleDOMHotkeys(doc.defaultView ?? undefined);
    const mod = isApple ? event.metaKey : event.ctrlKey;
    const key = event.key.toLowerCase();

    if (mod && !event.altKey) {
      if (key === 'z') {
        // native-override: dispatch undo/redo shortcut to the editor history plugin
        event.preventDefault();
        const hist = getHistoryApi(editor);

        if (event.shiftKey) {
          hist?.redo?.();
        } else {
          hist?.undo?.();
        }

        return;
      }
      if (!isApple && key === 'y' && !event.shiftKey) {
        // native-override: dispatch Windows/Linux redo shortcut to the editor history plugin
        event.preventDefault();
        getHistoryApi(editor)?.redo?.();
      }
    }
  };

  const handlePaste = (event: ClipboardEvent): void => {
    if (event.defaultPrevented || options.readOnly) return;
    const html = event.clipboardData?.getData('text/html') ?? '';
    const plain = event.clipboardData?.getData('text/plain') ?? '';

    if (html.length === 0 && tryArmNativeInsertText(event, plain, ['paste'])) {
      return;
    }

    // native-override: parse and insert pasted HTML or multiline text through the editor model
    event.preventDefault();
    ensureModelSelectionMatchesDOM();
    if (html.length > 0) {
      const blocks = parsePastedHtmlBlocks(html, doc);

      if (blocks && blocks.length > 1) {
        insertPastedBlocks(editor, blocks);

        return;
      }
    }
    if (plain.length === 0) return;
    editor.update.with({ tags: ['paste'] }).text.insert(plain);
  };

  const handleCopy = (event: ClipboardEvent): void => {
    if (event.defaultPrevented) return;
    const sel = editor.read.selection.value();

    if (!sel || !SelectionApi.isText(sel)) return;
    const text = editor.read.text.string(sel);

    if (event.clipboardData) {
      // native-override: write canonical model plain text into clipboardData on copy
      event.preventDefault();
      event.clipboardData.setData('text/plain', text);
    }
  };

  const handleCut = (event: ClipboardEvent): void => {
    if (event.defaultPrevented || options.readOnly) return;
    handleCopy(event);
    ensureModelSelectionMatchesDOM();
    editor.update.text.delete();
  };

  const handleCompositionStart = (): void => {
    pendingNativeInsert = null;
    isComposing = true;
    compositionStartSel =
      view.readDOMSelection() ?? editor.read.selection.value();
    if (
      view.slotView.isVirtualized &&
      compositionStartSel &&
      SelectionApi.isText(compositionStartSel)
    ) {
      const idx = compositionStartSel.anchor.path[0];

      if (typeof idx === 'number') {
        view.slotView.pinBlock?.(idx, 'composition');
      }
    }
  };

  const handleCompositionEnd = (event: CompositionEvent): void => {
    isComposing = false;
    const data = event.data ?? '';

    if (compositionStartSel) {
      editor.update.selection.set(compositionStartSel);
    }
    compositionStartSel = null;
    if (view.slotView.isVirtualized) {
      view.slotView.clearPins?.('composition');
    }
    if (data.length > 0) {
      editor.update.text.insert(data);
    } else {
      view.syncDOMSelection(editor.read.selection.value(), true);
    }
  };

  const handleSelectionChange = (): void => {
    if (isComposing || pendingNativeInsert || getSyncGuard()) return;
    if (doc.activeElement !== editable) return;
    if (view.matchesLastSyncedDOMSelection()) return;
    const domSel = view.readDOMSelection();

    if (!domSel) return;
    const modelSel = editor.read.selection.value();

    if (!SelectionApi.equals(domSel, modelSel)) {
      editor.update.selection.set(domSel);
    }
  };

  const handleFocus = (event: FocusEvent): void => {
    if (!getSyncGuard()) {
      const modelSel = editor.read.selection.value();
      const domSel = view.readDOMSelection();

      if (modelSel && !domSel) {
        view.syncDOMSelection(modelSel, true);
      } else if (domSel && !SelectionApi.equals(domSel, modelSel)) {
        editor.update.selection.set(domSel);
      }
    }
    options.onFocus?.(event);
  };

  const handleBlur = (event: FocusEvent): void => {
    pendingNativeInsert = null;
    options.onBlur?.(event);
  };

  editable.addEventListener('beforeinput', handleBeforeInput as EventListener);
  editable.addEventListener('input', handleInput as EventListener);
  editable.addEventListener('keydown', handleKeyDown as EventListener);
  editable.addEventListener('paste', handlePaste as EventListener);
  editable.addEventListener('copy', handleCopy as EventListener);
  editable.addEventListener('cut', handleCut as EventListener);
  editable.addEventListener('compositionstart', handleCompositionStart);
  editable.addEventListener(
    'compositionend',
    handleCompositionEnd as EventListener
  );
  editable.addEventListener('focus', handleFocus as EventListener);
  editable.addEventListener('blur', handleBlur as EventListener);
  doc.addEventListener('selectionchange', handleSelectionChange);

  return () => {
    pendingNativeInsert = null;
    if (view.slotView.isVirtualized) {
      view.slotView.clearPins?.('composition');
    }
    editable.removeEventListener(
      'beforeinput',
      handleBeforeInput as EventListener
    );
    editable.removeEventListener('input', handleInput as EventListener);
    editable.removeEventListener('keydown', handleKeyDown as EventListener);
    editable.removeEventListener('paste', handlePaste as EventListener);
    editable.removeEventListener('copy', handleCopy as EventListener);
    editable.removeEventListener('cut', handleCut as EventListener);
    editable.removeEventListener('compositionstart', handleCompositionStart);
    editable.removeEventListener(
      'compositionend',
      handleCompositionEnd as EventListener
    );
    editable.removeEventListener('focus', handleFocus as EventListener);
    editable.removeEventListener('blur', handleBlur as EventListener);
    doc.removeEventListener('selectionchange', handleSelectionChange);
  };
};
