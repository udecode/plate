'use client';

import { cn } from 'cn';
import {
  hasEdits,
  hasPlugin,
  isElementNode,
  isTextNode,
  type NodeJSON,
  ParagraphPlugin,
  pluginElementType,
  valueOf,
} from 'platejs';
import { AuthoredPlugin, authoredChanges } from 'platejs/authored';
import { getEditableElement } from 'platejs/dom';
import {
  type Editor,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

export type DocumentStarterItem = Readonly<{
  icon?: React.ReactNode;
  id: string;
  label: string;
  onSelect: (editor: Editor) => void;
}>;

/**
 * Whether the editor shows an untouched document: one empty plain paragraph,
 * editable, with no pending suggestions. `root` reads a named document root
 * instead of the primary one.
 */
export function isBlankDocumentEditor(editor: Editor, root?: string): boolean {
  if (editor.readOnly) return false;
  if (hasPlugin(editor, AuthoredPlugin) && authoredChanges(editor).length > 0) {
    return false;
  }

  const children =
    root && root !== 'main'
      ? editor.doc.roots().includes(root)
        ? (valueOf(editor).roots?.[root] ?? null)
        : null
      : valueOf(editor).children;

  if (children?.length !== 1) return false;

  const [block] = children;

  return (
    isElementNode(block) &&
    block.type === pluginElementType(editor, ParagraphPlugin) &&
    block.listType === undefined &&
    block.children.every((child) => isTextNode(child)) &&
    nodeText(block).length === 0
  );
}

export const DOCUMENT_STARTER_PILL_CLASS_NAME =
  'inline-flex min-h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-border/80 bg-background/95 px-3 py-1.5 text-xs font-medium text-foreground shadow-2xs backdrop-blur-xs transition-colors outline-none hover:border-foreground/20 hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring/50 dark:bg-card/95 pointer-coarse:min-h-9 [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground';

/**
 * Tracks whether blank-document starters should stay visible, hiding on the
 * first typed character before commit and recovering if `beforeinput` was
 * prevented or an IME composition was cancelled without editing the document.
 */
export function useBlankDocumentStarters(root?: string): boolean {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const blank = useEditorSelector(
    (current) => isBlankDocumentEditor(current, root),
    {}
  );
  const [typing, setTyping] = React.useState(false);

  React.useEffect(() => {
    const viewChoice = root ? { root } : undefined;
    const ownerDocument =
      getEditableElement(editor, viewChoice)?.ownerDocument ?? document;
    const ownerView = ownerDocument.defaultView;
    const insideEditable = (event: Event) =>
      event.target instanceof Node &&
      Boolean(getEditableElement(editor, viewChoice)?.contains(event.target));
    let composing = false;
    let resetHandle: number | null = null;

    const cancelPendingReset = () => {
      if (resetHandle === null) return;
      if (ownerView?.cancelAnimationFrame) {
        ownerView.cancelAnimationFrame(resetHandle);
      } else {
        clearTimeout(resetHandle);
      }
      resetHandle = null;
    };

    const scheduleTypingReset = () => {
      cancelPendingReset();
      const reset = () => {
        resetHandle = null;
        if (!composing) setTyping(false);
      };
      resetHandle = ownerView?.requestAnimationFrame
        ? ownerView.requestAnimationFrame(reset)
        : Number(setTimeout(reset, 0));
    };

    const onBeforeInput = (event: Event) => {
      if (
        event instanceof InputEvent &&
        event.inputType.startsWith('insert') &&
        insideEditable(event)
      ) {
        setTyping(true);
        if (!composing) scheduleTypingReset();
      }
    };
    const onCompositionStart = (event: Event) => {
      if (insideEditable(event)) {
        composing = true;
        cancelPendingReset();
        setTyping(true);
      }
    };
    const onCompositionEnd = (event: Event) => {
      if (insideEditable(event) || composing) {
        composing = false;
        scheduleTypingReset();
      }
    };
    const onFocusOut = (event: Event) => {
      if (insideEditable(event)) {
        composing = false;
        cancelPendingReset();
        setTyping(false);
      }
    };
    const unsubscribe = editor.subscribe((commit) => {
      if (hasEdits(commit)) {
        cancelPendingReset();
        setTyping(false);
      }
    });

    ownerDocument.addEventListener('beforeinput', onBeforeInput, true);
    ownerDocument.addEventListener(
      'compositionstart',
      onCompositionStart,
      true
    );
    ownerDocument.addEventListener('compositionend', onCompositionEnd, true);
    ownerDocument.addEventListener('focusout', onFocusOut, true);

    return () => {
      unsubscribe();
      cancelPendingReset();
      ownerDocument.removeEventListener('beforeinput', onBeforeInput, true);
      ownerDocument.removeEventListener(
        'compositionstart',
        onCompositionStart,
        true
      );
      ownerDocument.removeEventListener(
        'compositionend',
        onCompositionEnd,
        true
      );
      ownerDocument.removeEventListener('focusout', onFocusOut, true);
    };
  }, [editor, root]);

  return !readOnly && blank && !typing;
}

/**
 * Starter chips for a blank document. They hide on the first typed character,
 * before the edit commits, and come back when the document is blank again.
 */
export function DocumentStarterPills({
  className,
  items,
  root,
}: {
  className?: string;
  items: readonly DocumentStarterItem[];
  root?: string;
}) {
  const editor = useEditor();
  const visible = useBlankDocumentStarters(root);

  if (!visible || items.length === 0) return null;

  return (
    <div
      aria-label="Document starters"
      className={cn(
        'pointer-events-auto flex flex-wrap justify-center gap-2 print:hidden',
        className
      )}
      data-slot="document-starter-pills"
      role="group"
    >
      {items.map((item) => (
        <button
          className={DOCUMENT_STARTER_PILL_CLASS_NAME}
          data-slot="document-starter-pill"
          key={item.id}
          onClick={() => item.onSelect(editor)}
          // Keeps the caret in the editor until the starter decides where focus goes.
          onMouseDown={(event) => event.preventDefault()}
          type="button"
        >
          {item.icon}
          {item.label}
        </button>
      ))}
    </div>
  );
}
