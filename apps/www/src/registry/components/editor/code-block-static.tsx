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
  const languageLabel = getCodeBlockLanguageLabel(props.element.language);
  const title = extractCodeFenceTitle(props.element.meta);

  return (
    <EditorElement
      className={`py-1 ${codeSyntaxClassName}`}
      {...props}
      attributes={{ ...props.attributes, dir: 'ltr' }}
    >
      <div className="relative rounded-md bg-muted/50">
        {title ? (
          <div
            className="flex items-center justify-between gap-2 border-b border-border/60 px-4 py-1.5 select-none"
            contentEditable={false}
            data-slot="code-block-header"
          >
            <MiddleTruncate className="font-mono text-xs text-muted-foreground">
              {title}
            </MiddleTruncate>
            {showLanguageLabel && languageLabel && (
              <span className="shrink-0 px-2 text-xs text-muted-foreground">
                {languageLabel}
              </span>
            )}
          </div>
        ) : (
          showLanguageLabel &&
          languageLabel && (
            <div
              className="absolute end-2 top-1.5 z-10 flex h-6 items-center px-2 text-xs text-muted-foreground select-none"
              contentEditable={false}
            >
              {languageLabel}
            </div>
          )
        )}

        <pre
          className={cn(
            'font-mono text-sm leading-[normal] [font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none] [tab-size:2] print:break-inside-avoid',
            title || !(showLanguageLabel && languageLabel)
              ? 'p-4'
              : 'px-4 pt-9 pb-4',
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
