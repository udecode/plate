import type { Root } from 'mdast';
import type { ReactElement } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

import * as Typography from '@/components/typography';
import { cn } from '@/lib/utils';

const inlineLinkClassName =
  'rounded-sm underline decoration-foreground/25 underline-offset-4 transition-colors outline-none hover:text-foreground hover:decoration-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50';

/** For standalone metadata links, which stay quiet until hover. */
export const releaseLinkClassName =
  'extend-touch-target rounded-sm underline-offset-4 outline-none transition-colors hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50';

const languageClassNamePattern = /language-(\w+)/;
const trailingNewlinePattern = /\n$/;
const inlineCodeClassName =
  'rounded-sm bg-muted box-decoration-clone px-1 py-0.5 font-mono text-[0.8125em] text-foreground [overflow-wrap:anywhere]';

/**
 * Generated notes name each package in a paragraph that holds one code span.
 * Those become h3 sections, and the change kinds inside them become h4.
 */
function remarkPackageHeadings() {
  return (tree: Root) => {
    for (const node of tree.children) {
      if (node.type === 'heading' && node.depth === 3) node.depth = 4;
      if (
        node.type === 'paragraph' &&
        node.children.length === 1 &&
        node.children[0].type === 'inlineCode'
      ) {
        node.data = { ...node.data, hName: 'h3' };
        node.children = [{ type: 'text', value: node.children[0].value }];
      }
    }
  };
}

export function ReleaseMarkdown({ content }: { content: string }) {
  return (
    <ReactMarkdown
      components={{
        a: ({ children, className, href, ...props }) => {
          const isCommitLink =
            typeof href === 'string' && href.includes('/commit/');

          return (
            <a
              className={cn(
                inlineLinkClassName,
                isCommitLink ? 'text-muted-foreground' : 'text-foreground',
                '[overflow-wrap:anywhere] [&>code]:bg-transparent [&>code]:p-0 [&>code]:text-inherit',
                className
              )}
              href={href}
              rel="noreferrer"
              target="_blank"
              {...props}
            >
              {children}
            </a>
          );
        },
        blockquote: ({ className, ...props }) => (
          <blockquote
            className={cn(
              '[&>p:first-child>code]:!text-xs my-5 border-border border-l-2 py-0.5 pl-4 text-muted-foreground text-sm [&>p:first-child>code]:bg-muted/80 [&>p:first-child>code]:text-foreground [&>p:first-child]:mt-0',
              className
            )}
            {...props}
          />
        ),
        code: ({ className, children, ...props }) => {
          if (className?.includes('language-')) {
            return (
              <code className={className} {...props}>
                {children}
              </code>
            );
          }

          return (
            <code className={cn(inlineCodeClassName, className)} {...props}>
              {children}
            </code>
          );
        },
        h2: ({ children, className, ...props }) => (
          <h2
            className={cn(
              'mt-6 mb-3 font-semibold text-base text-foreground first:mt-0',
              className
            )}
            {...props}
          >
            {children}
          </h2>
        ),
        h3: ({ children, className, ...props }) => (
          <h3
            className={cn(
              'mt-6 mb-2 font-mono font-semibold text-foreground text-sm leading-6 [overflow-wrap:anywhere] first:mt-0',
              className
            )}
            {...props}
          >
            {children}
          </h3>
        ),
        h4: ({ children, className, ...props }) => (
          <h4
            className={cn(
              'mt-3 mb-1.5 font-semibold text-[13px] text-foreground leading-5',
              className
            )}
            {...props}
          >
            {children}
          </h4>
        ),
        li: ({ className, ...props }) => (
          <li
            className={cn('text-foreground text-sm leading-6', className)}
            {...props}
          />
        ),
        ol: ({ className, ...props }) => (
          <ol
            className={cn(
              'my-3 ml-5 list-decimal space-y-1.5 last:mb-0',
              className
            )}
            {...props}
          />
        ),
        p: ({ className, ...props }) => (
          <p
            className={cn(
              'my-3 text-foreground text-sm leading-6 first:mt-0 last:mb-0',
              className
            )}
            {...props}
          />
        ),
        pre: ({ children }) => {
          const codeElement = children as ReactElement<{
            children?: string;
            className?: string;
          }>;
          const className = codeElement.props.className ?? '';
          const language =
            languageClassNamePattern.exec(className)?.[1] ?? 'text';
          const value =
            typeof codeElement.props.children === 'string'
              ? codeElement.props.children.replace(trailingNewlinePattern, '')
              : '';
          const showLineNumbers = value.includes('\n');
          const lines = value.split('\n');

          return (
            <Typography.Pre
              __rawString__={value}
              __showLineNumbers__={showLineNumbers}
              className="my-4"
              data-language={language}
            >
              <code
                className={`language-${language}`}
                {...(showLineNumbers ? { 'data-line-numbers': '' } : {})}
              >
                {lines.map((line, index) => (
                  <span data-line="" key={`${index}:${line}`}>
                    {line || ' '}
                    {index < lines.length - 1 ? '\n' : null}
                  </span>
                ))}
              </code>
            </Typography.Pre>
          );
        },
        strong: ({ className, ...props }) => (
          <strong
            className={cn('font-medium text-foreground/90', className)}
            {...props}
          />
        ),
        table: ({ className, ...props }) => (
          <div className="my-4 overflow-x-auto">
            <table
              className={cn('w-full border-collapse text-sm', className)}
              {...props}
            />
          </div>
        ),
        td: ({ className, ...props }) => (
          <td
            className={cn('border px-3 py-2 align-top', className)}
            {...props}
          />
        ),
        th: ({ className, ...props }) => (
          <th
            className={cn(
              'border px-3 py-2 text-left font-medium text-muted-foreground',
              className
            )}
            {...props}
          />
        ),
        ul: ({ className, ...props }) => (
          <ul
            className={cn(
              'my-3 ml-5 list-disc space-y-1.5 marker:text-muted-foreground/50 last:mb-0',
              className
            )}
            {...props}
          />
        ),
      }}
      remarkPlugins={[remarkGfm, remarkPackageHeadings]}
    >
      {content}
    </ReactMarkdown>
  );
}

export function InlineMarkdown({ content }: { content: string }) {
  return (
    <ReactMarkdown
      allowedElements={['a', 'code', 'em', 'strong']}
      components={{
        // A summary can name link syntax, such as `[label](mention:ref)`, so a
        // link renders as its source text.
        a: ({ children, node }) =>
          node?.position
            ? content.slice(
                node.position.start.offset,
                node.position.end.offset
              )
            : children,
        code: ({ children }) => (
          <code className={inlineCodeClassName}>{children}</code>
        ),
      }}
      unwrapDisallowed
    >
      {content}
    </ReactMarkdown>
  );
}
