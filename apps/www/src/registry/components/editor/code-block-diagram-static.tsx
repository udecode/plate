import { type BaseCodeBlockPlugin, NodeApi } from 'platejs';
import type { EditorElementProps } from 'platejs/static';
import * as React from 'react';

import { CodeBlockElementStatic } from '@/registry/components/editor/code-block-static';
import {
  renderMermaidFlowchartSvg,
  svgToSafeDataUrl,
} from '@/registry/components/editor/live-explainer-engine';

type CodeBlockStaticProps = EditorElementProps<typeof BaseCodeBlockPlugin>;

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
  const language = (props.element.language ?? '').trim().toLowerCase();
  const source = NodeApi.string(props.element);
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
