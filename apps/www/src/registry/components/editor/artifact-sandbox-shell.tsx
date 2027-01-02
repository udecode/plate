import { cn } from 'cn';
import { FileCodeIcon, LockIcon } from 'lucide-react';
import { compileMcpUiCsp, type McpUiResourceCsp } from 'platejs/labs/mcp-apps';

import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

export type ArtifactSandboxPaneStaticProps = Readonly<{
  className?: string;
  csp?: McpUiResourceCsp;
  html: string;
  resourceUri?: string;
  title: string;
}>;

const HTML_TOKEN =
  /(<!--.*?-->|<\/?[a-zA-Z][\w-]*|\/?>|[\w:-]+(?==)|"[^"]*"|'[^']*')/g;

const tokenClassName = (token: string) => {
  if (token.startsWith('<!--')) return 'text-muted-foreground italic';
  if (token.startsWith('<') || token.endsWith('>')) {
    return 'text-sky-700 dark:text-sky-300';
  }
  if (token.startsWith('"') || token.startsWith("'")) {
    return 'text-emerald-700 dark:text-emerald-300';
  }

  return 'text-violet-700 dark:text-violet-300';
};

const summarizeDirective = (values: readonly string[] | undefined) =>
  values && values.length > 0 ? values.join(' ') : "'none'";

const leadingIndentCh = (text: string) => {
  const match = /^[ \t]+/.exec(text);

  return match ? Math.min(24, match[0].replaceAll('\t', '  ').length) : 0;
};

/** Read-only, line-numbered HTML source with light tag and attribute coloring. */
export function ArtifactSandboxSource({
  className,
  html,
}: {
  className?: string;
  html: string;
}) {
  const lines = html.split('\n').map((text, index) => ({
    indentCh: leadingIndentCh(text),
    number: index + 1,
    parts: text.split(HTML_TOKEN).map((part, partIndex) => ({
      isToken: partIndex % 2 === 1,
      offset: partIndex,
      text: part,
    })),
  }));

  return (
    <pre
      className={cn(
        'overflow-auto p-4 font-mono text-[12px] leading-5 text-foreground [font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none]',
        className
      )}
      data-slot="artifact-sandbox-source"
    >
      <code className='table w-full table-fixed [font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none]'>
        {lines.map((line) => (
          <span key={line.number} className="table-row">
            <span className="table-cell w-10 pr-4 text-right align-top text-muted-foreground/60 select-none">
              {line.number}
            </span>
            <span
              className="table-cell whitespace-pre-wrap"
              style={{
                paddingInlineStart: `${line.indentCh + 2}ch`,
                textIndent: `-${line.indentCh + 2}ch`,
              }}
            >
              {line.parts.map((part) =>
                part.text ? (
                  <span
                    key={part.offset}
                    className={
                      part.isToken ? tokenClassName(part.text) : undefined
                    }
                  >
                    {part.text}
                  </span>
                ) : null
              )}
            </span>
          </span>
        ))}
      </code>
    </pre>
  );
}

/**
 * Server-safe card for a sandboxed HTML artifact: title, resource URI, the
 * compiled CSP summary and the HTML source. It never executes the artifact.
 */
export function ArtifactSandboxPaneStatic({
  className,
  csp,
  html,
  resourceUri,
  title,
}: ArtifactSandboxPaneStaticProps) {
  const compiled = compileMcpUiCsp(csp);

  return (
    <section
      aria-label={title}
      className={cn(
        'flex flex-col overflow-hidden rounded-xl border bg-background',
        className
      )}
      data-slot="artifact-sandbox-static"
    >
      <header className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
        <FileCodeIcon className="size-4 text-muted-foreground" />
        <h3 className="min-w-0 flex-1 truncate text-sm font-medium">{title}</h3>
        {resourceUri ? (
          <MiddleTruncate
            className="rounded-md border bg-muted/50 px-1.5 py-0.5 font-mono text-[11px] whitespace-nowrap text-muted-foreground"
            data-slot="artifact-sandbox-resource-uri"
          >
            {resourceUri}
          </MiddleTruncate>
        ) : null}
        <span
          className="inline-flex items-center gap-1 rounded-full border border-emerald-600/20 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
          data-slot="csp-shield"
          data-state={compiled.blocked ? 'blocked' : 'clear'}
        >
          <LockIcon className="size-3" />
          connect-src {summarizeDirective(compiled.directives['connect-src'])}
          <span className="text-emerald-700/60 dark:text-emerald-300/60">
            · frame-src {summarizeDirective(compiled.directives['frame-src'])}
          </span>
        </span>
      </header>
      <ArtifactSandboxSource className="max-h-[420px]" html={html} />
    </section>
  );
}
