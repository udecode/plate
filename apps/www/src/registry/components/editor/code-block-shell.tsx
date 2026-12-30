'use no memo';

import { cn } from 'cn';
import {
  CodeBlockPlugin,
  CodeHighlightPlugin,
  isElementNode,
  type NodeJSON,
} from 'platejs';
import {
  renderMermaidFlowchartSvg,
  svgToSafeDataUrl,
} from 'platejs/labs/explainer';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import type * as React from 'react';

import {
  codeSyntaxClassName,
  extractCodeFenceTitle,
  getCodeBlockLanguageLabel,
} from '@/registry/components/editor/code-block-languages';
import { createCodeBlockLowlight } from '@/registry/components/editor/code-block-lowlight';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

type CodeBlockStaticProps = EditorElementProps;

export function CodeBlockElementStatic({
  lineWrap = false,
  showLanguageLabel = true,
  ...props
}: CodeBlockStaticProps & {
  lineWrap?: boolean;
  showLanguageLabel?: boolean;
}) {
  const language =
    typeof props.element.language === 'string'
      ? props.element.language
      : undefined;
  const meta =
    typeof props.element.meta === 'string' ? props.element.meta : undefined;
  const languageLabel = showLanguageLabel
    ? getCodeBlockLanguageLabel(language)
    : undefined;
  const title = extractCodeFenceTitle(meta);

  return (
    <EditorElement
      className={`py-1 ${codeSyntaxClassName}`}
      {...props}
      dir="ltr"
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
  CodeBlockPlugin.configure({
    component: CodeBlockElementStatic,
  }),
  CodeHighlightPlugin.configure({
    initialState: { lowlight },
  }),
];

const pictureOf = (
  language: string,
  source: string
): Readonly<{
  step: Readonly<{ caption: string; title: string }> | null;
  url: string;
}> | null => {
  if (language === 'svg') {
    const svg = svgToSafeDataUrl(source);

    return svg.ok ? { step: null, url: svg.url } : null;
  }
  if (language !== 'mermaid' && language !== 'mmd') return null;

  const rendered = renderMermaidFlowchartSvg(source);

  return rendered.ok
    ? { step: rendered.activeStepInfo, url: rendered.url }
    : null;
};

/**
 * Static code block that draws Mermaid flowcharts and SVG fences as a picture
 * above the source. The picture is sanitized SVG in a `data:` URL `<img>`, so
 * static HTML carries no inline SVG markup and no script.
 */
export function CodeBlockDiagramStatic({
  Element = CodeBlockElementStatic,
  ...props
}: CodeBlockStaticProps & {
  Element?: React.ComponentType<CodeBlockStaticProps>;
}) {
  const language = (
    typeof props.element.language === 'string' ? props.element.language : ''
  )
    .trim()
    .toLowerCase();
  const source = nodeText(props.element);
  const picture = source.trim() ? pictureOf(language, source) : null;

  if (!picture) return <Element {...props} />;

  const { step } = picture;

  return (
    <>
      <figure
        className="my-2 flex flex-col items-center gap-2"
        data-slot="code-block-diagram"
      >
        {/* oxlint-disable-next-line nextjs/no-img-element -- Sanitized SVG travels only as a data: URL in <img>, never inline markup. */}
        <img
          alt={language === 'svg' ? 'SVG diagram' : 'Mermaid diagram'}
          className="max-h-96 max-w-full rounded-sm bg-white p-4 ring-1 ring-border/60 dark:bg-zinc-100"
          src={picture.url}
        />
        {step ? (
          <figcaption className="text-sm text-muted-foreground">
            {step.title}. {step.caption}
          </figcaption>
        ) : null}
      </figure>
      <Element {...props} />
    </>
  );
}

/** Wrap a static code block so diagram fences render their picture. */
export function withDiagramsStatic(
  Element: React.ComponentType<CodeBlockStaticProps> = CodeBlockElementStatic
) {
  return function DiagramCodeBlockElementStatic(props: CodeBlockStaticProps) {
    return <CodeBlockDiagramStatic {...props} Element={Element} />;
  };
}
