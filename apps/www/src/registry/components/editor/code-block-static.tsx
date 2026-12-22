import { cn } from 'cn';
import { BaseCodeBlockPlugin, BaseCodeHighlightPlugin } from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

import {
  codeSyntaxClassName,
  extractCodeFenceTitle,
  getCodeBlockLanguageLabel,
} from '@/registry/components/editor/code-block-languages';
import { createCodeBlockLowlight } from '@/registry/components/editor/code-block-lowlight';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

export function CodeBlockElementStatic({
  lineWrap = false,
  showLanguageLabel = true,
  ...props
}: EditorElementProps<typeof BaseCodeBlockPlugin> & {
  lineWrap?: boolean;
  showLanguageLabel?: boolean;
}) {
  const languageLabel = showLanguageLabel
    ? getCodeBlockLanguageLabel(props.element.language)
    : undefined;
  const title = extractCodeFenceTitle(props.element.meta);

  return (
    <EditorElement
      className={`py-1 ${codeSyntaxClassName}`}
      {...props}
      attributes={{ ...props.attributes, dir: 'ltr' }}
    >
      <div className="relative rounded-md bg-muted/50">
        {(title || languageLabel) && (
          <div
            className="flex min-h-9 items-center justify-between gap-2 border-b border-border/60 px-4 py-1.5 select-none"
            contentEditable={false}
            data-slot="code-block-header"
          >
            {title && (
              <MiddleTruncate className="font-mono text-xs text-muted-foreground">
                {title}
              </MiddleTruncate>
            )}
            {languageLabel && (
              <span className="ms-auto flex h-6 shrink-0 items-center px-2 text-xs text-muted-foreground">
                {languageLabel}
              </span>
            )}
          </div>
        )}

        <pre
          className={cn(
            'p-4 font-mono text-sm leading-[normal] [font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none] [tab-size:2] print:break-inside-avoid',
            lineWrap ? 'whitespace-pre-wrap wrap-break-word' : 'overflow-x-auto'
          )}
        >
          <code className='[font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none]'>
            {props.children}
          </code>
        </pre>
      </div>
    </EditorElement>
  );
}

const lowlight = createCodeBlockLowlight();

export const BaseCodeBlockKit = [
  BaseCodeBlockPlugin.configure({
    component: CodeBlockElementStatic,
  }),
  BaseCodeHighlightPlugin.configure({
    initialState: { lowlight },
  }),
];
