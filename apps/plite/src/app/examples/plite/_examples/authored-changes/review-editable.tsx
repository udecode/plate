'use client';

import type { AuthoredMark } from 'platejs/authored';
import type { createCodeMirrorAdapter } from 'platejs/code-block/codemirror';
import type { DOMSpec } from 'platejs/dom';
import {
  EditorContent,
  type RenderElementProps,
  type RenderVoidProps,
  registryWidgetAdapter,
  useElementSelected,
} from 'platejs/react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { cn } from '@/lib/utils';

import { textareaAdapter } from '../external-text';

type CodeMirrorAdapter = ReturnType<typeof createCodeMirrorAdapter>;

let resolvedCodeMirrorAdapter: CodeMirrorAdapter | null = null;
let pendingCodeMirrorAdapter: Promise<CodeMirrorAdapter> | null = null;

const loadCodeMirrorAdapter = () => {
  if (resolvedCodeMirrorAdapter) {
    return Promise.resolve(resolvedCodeMirrorAdapter);
  }
  pendingCodeMirrorAdapter ??= Promise.all([
    import('@codemirror/commands'),
    import('@codemirror/view'),
    import('platejs/code-block/codemirror'),
  ]).then(([{ standardKeymap }, { keymap }, { createCodeMirrorAdapter }]) => {
    resolvedCodeMirrorAdapter = createCodeMirrorAdapter({
      extensions: keymap.of(standardKeymap),
    });
    return resolvedCodeMirrorAdapter;
  });
  return pendingCodeMirrorAdapter;
};

const kindsOf = (node: object) =>
  new Set(
    ((node as { authored?: readonly AuthoredMark[] }).authored ?? []).map(
      (mark) => mark.kind
    )
  );

const ReviewVoid = ({ attributes, element }: RenderVoidProps) => {
  const selected = useElementSelected();
  const kinds = kindsOf(element);
  const marks = cn(
    kinds.has('insert') && 'bg-emerald-100 text-emerald-800 underline',
    kinds.has('delete') && 'bg-red-50 text-red-700 line-through'
  );
  return element.type === 'mention' ? (
    <span {...attributes}>
      <span
        className={cn(
          'rounded bg-blue-100 px-1 text-gray-900',
          marks,
          'data-[selected=true]:bg-blue-300'
        )}
        data-authored-atomic="mention"
        data-selected={selected}
      >
        @{String(element.label)}
      </span>
    </span>
  ) : (
    <div {...attributes}>
      <div
        className={cn(
          'my-2 rounded border bg-gray-100 p-3 text-gray-900',
          marks,
          'data-[selected=true]:bg-blue-300'
        )}
        data-authored-atomic="media"
        data-selected={selected}
      >
        {String(element.label)}
      </div>
    </div>
  );
};

const splitJoinMark = (element: object) => {
  const kinds = kindsOf(element);
  return cn(
    (kinds.has('split') || kinds.has('join')) &&
      "relative before:absolute before:-left-4 before:content-['¶']",
    kinds.has('split') &&
      'before:text-emerald-700 dark:before:text-emerald-300',
    kinds.has('join') &&
      'before:text-red-700 before:line-through dark:before:text-red-300'
  );
};

const reviewDOM: DOMSpec = {
  leaf: (marks) => {
    const kinds = kindsOf(marks);
    return {
      className: cn(
        kinds.has('insert') &&
          'bg-emerald-100 text-emerald-800 underline dark:bg-emerald-950 dark:text-emerald-200',
        kinds.has('delete') &&
          'bg-red-50 text-red-700 line-through dark:bg-red-950 dark:text-red-300',
        kinds.has('format') &&
          'bg-amber-100 text-gray-900 dark:bg-amber-950 dark:text-amber-100'
      ),
    };
  },
  element: (element) => {
    if (element.type === 'link') {
      return {
        tag: 'a',
        className: 'text-blue-600 underline',
        attrs: { href: String(element.url) },
      };
    }
    if (element.type === 'quote') {
      return {
        tag: 'blockquote',
        className: cn('my-2 border-l-2 pl-3', splitJoinMark(element)),
      };
    }
    if (element.type === 'table') {
      return {
        tag: 'table',
        className: 'w-full border-collapse',
      };
    }
    if (element.type === 'table-row') {
      return { tag: 'tr' };
    }
    if (element.type === 'table-cell') {
      return {
        tag: 'td',
        className: 'border p-2 align-top',
      };
    }
    return element.type === 'paragraph'
      ? { tag: 'div', className: splitJoinMark(element) }
      : null;
  },
};

export const ReviewEditable = ({
  external,
  label,
}: {
  external?: 'codemirror' | 'textarea';
  label: string;
}) => {
  const [cmAdapter, setCmAdapter] = useState<CodeMirrorAdapter | null>(() =>
    external === 'codemirror' ? resolvedCodeMirrorAdapter : null
  );

  useEffect(() => {
    if (external !== 'codemirror' || cmAdapter) return undefined;
    let active = true;
    void loadCodeMirrorAdapter().then((adapter) => {
      if (active) setCmAdapter(adapter);
    });
    return () => {
      active = false;
    };
  }, [cmAdapter, external]);

  const Code = useCallback(
    ({ attributes, element, slots }: RenderElementProps) => (
      <div {...attributes} className={splitJoinMark(element)}>
        {external
          ? external === 'codemirror'
            ? cmAdapter
              ? slots.externalText({
                  adapter: cmAdapter,
                  ariaLabel: `${label} code`,
                  config: {},
                })
              : null
            : slots.externalText({
                adapter: textareaAdapter,
                ariaLabel: `${label} text`,
              })
          : slots.children()}
      </div>
    ),
    [cmAdapter, external, label]
  );

  const stages = useMemo(
    () => [
      registryWidgetAdapter({
        components: {
          code: Code,
          media: ReviewVoid,
          mention: ReviewVoid,
        },
      }),
    ],
    [Code]
  );

  return (
    <EditorContent
      aria-label={label}
      className="min-h-44 rounded-lg border p-4 outline-none focus:ring-2 focus:ring-blue-500/30"
      domSpec={reviewDOM}
      stages={stages}
    />
  );
};
