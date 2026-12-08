'use client';

import { cn } from 'cn';
import { BaseParagraphPlugin, ElementApi, NodeApi } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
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
  if (editor.read.view.isReadOnly()) return false;

  const authored = editor.plugin(AuthoredPlugin);

  if (authored.installed && authored.read.groups().length > 0) return false;

  const children =
    root && root !== 'main'
      ? editor.read.roots().some((entry) => entry.root === root)
        ? editor.read.root(root)
        : null
      : editor.read.children();

  if (children?.length !== 1) return false;

  const [block] = children;

  return (
    ElementApi.isElement(block) &&
    block.type === editor.plugin(BaseParagraphPlugin).schema.type &&
    block.listType === undefined &&
    block.children.every((child) => NodeApi.isText(child)) &&
    NodeApi.string(block).length === 0
  );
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
  const blank = useEditorSelector(
    (current) => isBlankDocumentEditor(current, root),
    { dependsOn: ['document', 'readOnly', 'authored'] }
  );
  const [typing, setTyping] = React.useState(false);

  React.useEffect(() => {
    const ownerDocument =
      editor.api.dom.editable(root)?.ownerDocument ?? document;
    const insideEditable = (event: Event) =>
      event.target instanceof Node &&
      Boolean(editor.api.dom.editable(root)?.contains(event.target));
    const onBeforeInput = (event: Event) => {
      if (
        event instanceof InputEvent &&
        event.inputType.startsWith('insert') &&
        insideEditable(event)
      ) {
        setTyping(true);
      }
    };
    const onCompositionStart = (event: Event) => {
      if (insideEditable(event)) setTyping(true);
    };
    const unsubscribe = editor.subscribeCommit((commit) => {
      if (commit.changed.hasAny('document')) setTyping(false);
    });

    ownerDocument.addEventListener('beforeinput', onBeforeInput, true);
    ownerDocument.addEventListener(
      'compositionstart',
      onCompositionStart,
      true
    );

    return () => {
      unsubscribe();
      ownerDocument.removeEventListener('beforeinput', onBeforeInput, true);
      ownerDocument.removeEventListener(
        'compositionstart',
        onCompositionStart,
        true
      );
    };
  }, [editor, root]);

  if (!blank || typing || items.length === 0) return null;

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
          className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-border/80 bg-background/95 px-3 py-1.5 text-xs font-medium text-foreground shadow-2xs backdrop-blur-xs transition-colors outline-none hover:border-foreground/20 hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring/50 dark:bg-card/95 pointer-coarse:min-h-9 [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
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
