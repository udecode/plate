import { cn } from 'cn';

import 'katex/dist/katex.min.css';
import katex from 'katex';
import { BaseEquationPlugin, BaseInlineEquationPlugin } from 'platejs/math';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

export function EquationElementStatic(
  props: EditorElementProps<typeof BaseEquationPlugin>
) {
  const { element } = props;

  const html = katex.renderToString(element.latex, {
    displayMode: true,
    errorColor: '#cc0000',
    fleqn: false,
    leqno: false,
    macros: { '\\f': '#1f(#2)' },
    output: 'htmlAndMathml',
    strict: 'warn',
    throwOnError: false,
    trust: false,
  });

  return (
    <EditorElement
      className="my-1"
      {...props}
      attributes={{
        ...props.attributes,
        'data-editor-html-equation': 'block',
        'data-editor-html-equation-latex': element.latex,
      }}
    >
      <div
        className={cn(
          'group flex select-none items-center justify-center rounded-sm hover:bg-editor-primary/10 data-[selected=true]:bg-editor-primary/10',
          element.latex.length === 0 ? 'bg-muted p-3 pe-9' : 'px-2 py-1'
        )}
      >
        {element.latex.length > 0 ? (
          <span
            dir="ltr"
            // oxlint-disable-next-line react/no-danger -- [P0 behavior-boundary] KaTeX generates this HTML with trust disabled from the adjacent equation source.
            dangerouslySetInnerHTML={{
              __html: html,
            }}
          />
        ) : (
          <div className="flex h-7 w-full items-center gap-2 text-sm whitespace-nowrap text-muted-foreground">
            <svg
              aria-hidden="true"
              className="size-6 text-muted-foreground/80"
              fill="none"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              viewBox="0 0 24 24"
            >
              <path d="M3 12h3.28a1 1 0 0 1 .948.684l2.298 7.934a.5.5 0 0 0 .96-.044L13.82 4.771A1 1 0 0 1 14.792 4H21" />
            </svg>
            <div>Add a Tex equation</div>
          </div>
        )}
      </div>
      {props.children}
    </EditorElement>
  );
}

export function InlineEquationElementStatic(
  props: EditorElementProps<typeof BaseInlineEquationPlugin>
) {
  const html = katex.renderToString(props.element.latex, {
    displayMode: false,
    errorColor: '#cc0000',
    fleqn: false,
    leqno: false,
    macros: { '\\f': '#1f(#2)' },
    output: 'htmlAndMathml',
    strict: 'warn',
    throwOnError: false,
    trust: false,
  });

  return (
    <EditorElement
      {...props}
      as="span"
      attributes={{
        ...props.attributes,
        'data-editor-html-equation': '',
        'data-editor-html-equation-latex': props.element.latex,
      }}
      className="inline-block rounded-sm select-none"
    >
      <span
        className={cn(
          'relative inline-block after:-top-0.5 after:-start-1 after:absolute after:inset-0 after:z-1 after:h-[calc(100%)+4px] after:w-[calc(100%+8px)] after:rounded-sm after:content-[""]',
          'h-6',
          props.element.latex.length === 0 &&
            'text-muted-foreground after:bg-muted-foreground/10'
        )}
      >
        <span
          className={cn(
            props.element.latex.length === 0 && 'hidden',
            'font-mono leading-none'
          )}
          dir="ltr"
          // oxlint-disable-next-line react/no-danger -- [P0 behavior-boundary] KaTeX generates this HTML with trust disabled from the adjacent equation source.
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </span>
      {props.children}
    </EditorElement>
  );
}

export const BaseMathKit = [
  BaseInlineEquationPlugin.configure({
    component: InlineEquationElementStatic,
  }),
  BaseEquationPlugin.configure({
    component: EquationElementStatic,
  }),
] as const;
