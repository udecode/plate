'use client';

import { cn } from 'cn';
import {
  BaseParagraphPlugin,
  isElementNode,
  isTextNode,
  nodeText,
  childrenGet,
  getEditableElement,
  rootGet,
  rootsGet,
  pluginElementType,
  hasPlugin,
} from 'platejs';
import { AuthoredPlugin, authoredGroups } from 'platejs/authored';
import { type Editor, useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';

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
  if (editor.state.readOnly) return false;
  if (hasPlugin(editor, AuthoredPlugin) && authoredGroups(editor).length > 0) {
    return false;
  }

  const children =
    root && root !== 'main'
      ? rootsGet(editor).some((entry) => entry.root === root)
        ? rootGet(editor, root)
        : null
      : childrenGet(editor);

  if (children?.length !== 1) return false;

  const [block] = children;

  return (
    isElementNode(block) &&
    block.type === pluginElementType(editor, BaseParagraphPlugin) &&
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
  const blank = useEditorSelector(
    (current) => isBlankDocumentEditor(current, root),
    { dependsOn: ['document', 'readOnly', 'authored'] }
  );
  const [typing, setTyping] = React.useState(false);

  React.useEffect(() => {
    const ownerDocument =
      getEditableElement(editor, root)?.ownerDocument ?? document;
    const ownerView = ownerDocument.defaultView;
    const insideEditable = (event: Event) =>
      event.target instanceof Node &&
      Boolean(getEditableElement(editor, root)?.contains(event.target));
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
    const unsubscribe = editor.subscribeCommit((commit) => {
      if (commit.changed.hasAny('document')) {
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

  return blank && !typing;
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
