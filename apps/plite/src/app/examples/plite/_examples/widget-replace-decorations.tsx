'use client';

import { ElementApi, TextApi } from 'plitejs';
import { history } from 'plitejs/history';
import {
  EditorContent,
  EditorRoot,
  type ReactDecoration,
  type ReactDecorationSource,
  useCreateEditor,
} from 'plitejs/react';
import React, { useMemo, useRef, useState } from 'react';

const paragraph = (text: string) => ({
  children: [{ text }],
  type: 'paragraph',
});

const WidgetReplaceDecorationsExample = () => {
  const editor = useCreateEditor({
    initialValue: [
      paragraph('ab**cd**ef'),
      paragraph('hidden-one'),
      paragraph('hidden-two'),
      paragraph('tail'),
    ],
    plugins: [history()],
  });
  const [widgetClicks, setWidgetClicks] = useState(0);
  const refreshRef = useRef<(() => void) | null>(null);
  const imeWidgetEnabledRef = useRef(false);

  const decorations = useMemo<readonly ReactDecorationSource[]>(
    () => [
      {
        id: 'widget-replace-demo',
        observe: ({ refresh }) => {
          refreshRef.current = () => {
            refresh({ nodeKeys: 'all' });
          };

          return () => {
            refreshRef.current = null;
          };
        },
        read: ({ entry: [node, path] }) => {
          if (ElementApi.isElement(node) && path.length === 1) {
            if (path[0] === 0) {
              return [
                {
                  at: path,
                  block: true,
                  key: 'top-banner',
                  kind: 'widget',
                  render: () => (
                    <div data-testid="block-banner">Block Banner</div>
                  ),
                  side: -1,
                },
              ];
            }
            if (path[0] === 1 && editor.read.children().length >= 4) {
              return [
                {
                  block: true,
                  from: [1],
                  key: 'fold-middle',
                  kind: 'replace',
                  render: () => (
                    <div data-testid="fold-pill">2 blocks folded</div>
                  ),
                  to: [2],
                },
              ];
            }
          }

          if (TextApi.isText(node) && path[0] === 0 && path[1] === 0) {
            const out: ReactDecoration[] = [
              {
                at: { offset: node.text.length, path },
                key: 'inline-btn',
                kind: 'widget',
                render: () => (
                  <button
                    data-testid="inline-widget-btn"
                    onClick={() => {
                      setWidgetClicks((c) => c + 1);
                    }}
                    type="button"
                  >
                    Click
                  </button>
                ),
                side: 1,
                value: 'inline-btn',
              },
            ];
            const open = node.text.indexOf('**');
            const close = open !== -1 ? node.text.indexOf('**', open + 2) : -1;

            if (open !== -1) {
              out.push({
                key: 'replace-open',
                kind: 'replace',
                range: {
                  anchor: { offset: open, path },
                  focus: { offset: open + 2, path },
                },
                render: () => <span data-testid="chip-open">[OPEN]</span>,
              });
            }
            if (close >= 0) {
              out.push({
                key: 'replace-close',
                kind: 'replace',
                range: {
                  anchor: { offset: close, path },
                  focus: { offset: close + 2, path },
                },
              });
            }

            return out;
          }

          if (
            TextApi.isText(node) &&
            imeWidgetEnabledRef.current &&
            path[0] === editor.read.children().length - 1 &&
            path[1] === 0
          ) {
            return [
              {
                at: { offset: 0, path },
                key: 'ime-toggle-widget',
                kind: 'widget',
                render: () => <span data-testid="ime-widget">IME-W</span>,
                side: -1,
              },
            ];
          }

          return [];
        },
      },
    ],
    [editor]
  );

  return (
    <EditorRoot decorations={decorations} editor={editor}>
      <div className="mb-2 flex items-center gap-2">
        <span data-testid="widget-clicks">{widgetClicks}</span>
        <button
          data-testid="toggle-ime-widget"
          onClick={() => {
            imeWidgetEnabledRef.current = true;
            refreshRef.current?.();
          }}
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          type="button"
        >
          Activate IME widget
        </button>
      </div>
      <EditorContent
        aria-label="Widget replace decorations editor"
        className="rounded border p-3 outline-none"
      />
    </EditorRoot>
  );
};

export default WidgetReplaceDecorationsExample;
