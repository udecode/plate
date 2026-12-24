'use client';

import type { ElementNode } from 'platejs';
import { childrenGet, nodesInsert, selectionSet } from 'platejs';
import { history } from 'platejs/history';
import {
  registryWidgetAdapter,
  EditorContent,
  EditorRoot,
  type RenderElementProps,
  useCreateEditor,
} from 'platejs/react';
import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { paragraphDOM } from './rich-text-dom';

const LatePortal = ({ children }: { children: React.ReactNode }) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const timeout = setTimeout(() => {
      setTarget(hostRef.current);
    }, 0);

    return () => {
      clearTimeout(timeout);
    };
  }, []);

  return (
    <div data-late-portal="true" ref={hostRef}>
      {target ? createPortal(children, target) : null}
    </div>
  );
};

const PortalBlock = ({ attributes, children }: RenderElementProps) => (
  <div {...attributes} className="rounded border border-dashed p-2">
    <LatePortal>{children}</LatePortal>
  </div>
);

const Shell = ({ attributes }: RenderElementProps) => (
  <div {...attributes} className="rounded border p-2" contentEditable={false}>
    Shell without its children
  </div>
);

const paragraph = (text: string): ElementNode => ({
  type: 'paragraph',
  children: [{ text }],
});

const RenderContractExample = () => {
  const editor = useCreateEditor({
    plugins: [history()],
    initialValue: [paragraph('Intro')],
  });
  const insertAndSelect = (type: 'late-portal' | 'shell', text: string) => {
    const at = [childrenGet(editor).length];

    editor.update((tx) => {
      nodesInsert(tx, { type, children: [paragraph(text)] }, { at });
      selectionSet(tx, { offset: 1, path: [...at, 0, 0] });
    });
  };

  return (
    <EditorRoot editor={editor}>
      <div className="mb-2 flex gap-2">
        <button
          onClick={() => {
            insertAndSelect('late-portal', 'Portaled child');
          }}
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          type="button"
        >
          Insert late portal
        </button>
        <button
          onClick={() => {
            insertAndSelect('shell', 'Omitted child');
          }}
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          type="button"
        >
          Insert omitted child
        </button>
      </div>
      <EditorContent
        aria-label="Render contract editor"
        className="rounded border p-3 outline-none"
        domSpec={paragraphDOM}
        stages={[
          registryWidgetAdapter({
            components: { 'late-portal': PortalBlock, shell: Shell },
          }),
        ]}
      />
    </EditorRoot>
  );
};

export default RenderContractExample;
