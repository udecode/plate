import { cn } from 'cn';
import { BaseCodeBlockPlugin, BaseCodeHighlightPlugin } from 'platejs';
import { EditorElement, type EditorElementProps } from 'platejs/static';

import {
  codeSyntaxClassName,
  getCodeBlockLanguageLabel,
  getCodeBlockTitle,
} from '@/components/editor/code-block-languages';
import { createCodeBlockLowlight } from '@/components/editor/code-block-lowlight';
import { MiddleTruncate } from '@/components/editor/middle-truncate';

export function CodeBlockElementStatic({
  lineWrap = false,
  showLanguageLabel = true,
  ...props
}: EditorElementProps<typeof BaseCodeBlockPlugin> & {
  lineWrap?: boolean;
  showLanguageLabel?: boolean;
}) {
  const languageLabel = getCodeBlockLanguageLabel(props.element.language);
  const title = getCodeBlockTitle(props.element.meta);

  return (
    <EditorElement
      className={`py-1 ${codeSyntaxClassName}`}
      {...props}
      attributes={{ ...props.attributes, dir: 'ltr' }}
    >
      <div className="relative rounded-md bg-muted/50">
        {title ? (
          <div
            className="flex select-none items-center justify-between gap-2 border-border/60 border-b px-4 py-1.5"
            contentEditable={false}
            data-slot="code-block-header"
          >
            <MiddleTruncate className="font-mono text-muted-foreground text-xs">
              {title}
            </MiddleTruncate>
            {showLanguageLabel && languageLabel && (
              <span className="shrink-0 px-2 text-muted-foreground text-xs">
                {languageLabel}
              </span>
            )}
          </div>
        ) : (
          showLanguageLabel &&
          languageLabel && (
            <div
              className="absolute end-1 top-1 z-10 flex h-6 select-none items-center px-2 text-muted-foreground text-xs"
              contentEditable={false}
            >
              {languageLabel}
            </div>
          )
        )}

        <pre
          className={cn(
            'font-mono text-sm leading-[normal] [tab-size:2] print:break-inside-avoid',
            title ? 'p-4' : 'p-8 pe-4',
            lineWrap ? 'wrap-break-word whitespace-pre-wrap' : 'overflow-x-auto'
          )}
        >
          <code>{props.children}</code>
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
