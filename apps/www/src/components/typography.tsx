import * as React from 'react';

import { CodeBlockCommand } from '@/components/code-block-command';
import { CodeCollapsiblePre } from '@/components/code-block-wrapper';
import type { Event } from '@/lib/events';
import { getNpmCommands } from '@/lib/npm-command';
import { cn } from '@/lib/utils';
import type { NpmCommands } from '@/types/unist';

import { Code } from './code';
import { CopyButton } from './copy-button';
import { MdxTableScroll } from './mdx-table-scroll';

export const H1 = ({
  children,
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) => (
  <h1
    className={cn(
      'group mt-2 scroll-m-20 font-bold font-heading text-4xl text-balance',
      className
    )}
    {...props}
  >
    {children}
  </h1>
);

export const H2 = ({
  children,
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) => (
  <h2
    className={cn(
      'group mt-12 flex scroll-m-20 items-center font-heading font-semibold text-xl tracking-tight text-balance after:ml-3 after:h-px after:flex-1 after:bg-border/70 first:mt-0 sm:text-2xl',
      className
    )}
    {...props}
  >
    <span className="min-w-0">{children}</span>
  </h2>
);

export const H3 = ({
  children,
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) => (
  <h3
    className={cn(
      'group mt-8 scroll-m-20 font-heading font-semibold text-xl tracking-tight text-balance',
      className
    )}
    {...props}
  >
    {children}
  </h3>
);

export const H4 = ({
  children,
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) => (
  <h4
    className={cn(
      'group mt-8 scroll-m-20 font-heading font-semibold text-lg tracking-tight text-balance',
      className
    )}
    {...props}
  >
    {children}
  </h4>
);

export const H5 = ({
  children,
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) => (
  <h5
    className={cn(
      'group mt-8 scroll-m-20 font-semibold text-lg tracking-tight',
      className
    )}
    {...props}
  >
    {children}
  </h5>
);

export const H6 = ({
  children,
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) => (
  <h6
    className={cn(
      'group mt-8 scroll-m-20 font-semibold text-base tracking-tight',
      className
    )}
    {...props}
  >
    {children}
  </h6>
);

export const P = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>) => (
  <p
    className={cn(
      'max-w-[75ch] not-first:mt-6 leading-7 text-pretty [&_code]:text-sm',
      className
    )}
    {...props}
  />
);

export const UL = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLUListElement>) => (
  <ul
    className={cn(
      'group not-prose !ml-6 first:!mt-0 my-4 max-w-[75ch] list-disc group-data-list:my-2',
      className
    )}
    data-list
    {...props}
  />
);

export const OL = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLOListElement>) => (
  <ol
    className={cn(
      'group first:!mt-0 my-4 ml-6 max-w-[75ch] list-decimal group-data-list:my-2',
      className
    )}
    data-list
    {...props}
  />
);

export const LI = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLElement>) => (
  <li className={cn('mt-2 mb-0 leading-7 *:[ul]:my-0', className)} {...props} />
);

export const Blockquote = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLElement>) => (
  <blockquote
    className={cn(
      'mt-6 max-w-[75ch] border-l-2 pl-6 text-pretty italic',
      className
    )}
    {...props}
  />
);

export const Image = ({
  alt,
  className,
  ...props
}: React.ImgHTMLAttributes<HTMLImageElement>) => (
  // oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] MDX supplies arbitrary native image attributes and runtime sources that this generic renderer must forward unchanged.
  <img className={cn('rounded-md', className)} alt={alt} {...props} />
);

export const HR = ({ ...props }: React.HTMLAttributes<HTMLHRElement>) => (
  <hr className="my-4 md:my-8" {...props} />
);

export const Table = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLTableElement>) => (
  <MdxTableScroll>
    <table
      className={cn(
        'relative w-full border-collapse border-none text-sm',
        className
      )}
      {...props}
    />
  </MdxTableScroll>
);

export const TR = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLTableRowElement>) => (
  <tr
    className={cn(
      'border-b transition-colors hover:bg-muted/50 data-[state=selected]:bg-muted',
      className
    )}
    {...props}
  />
);

export const TH = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLTableCellElement>) => (
  <th
    className={cn(
      'px-3 py-2 text-left font-semibold whitespace-nowrap [&[align=center]]:text-center [&[align=right]]:text-right',
      className
    )}
    {...props}
  />
);

function getNodeTextLength(node: React.ReactNode): number {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node).length;
  }
  if (Array.isArray(node)) {
    return node.reduce((total, child) => total + getNodeTextLength(child), 0);
  }
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return getNodeTextLength(node.props.children);
  }

  return 0;
}

function isSingleCodeCell(children: React.ReactNode): boolean {
  const nodes = React.Children.toArray(children).filter(
    (child) => typeof child !== 'string' || child.trim().length > 0
  );

  if (nodes.length !== 1) return false;

  const [only] = nodes;

  return (
    React.isValidElement(only) && (only.type === Code || only.type === 'code')
  );
}

function insertCjkPunctuationBreaks(node: React.ReactNode): React.ReactNode {
  if (typeof node === 'string') {
    if (!/[、，；]/u.test(node)) return node;

    const parts = node.split(/([、，；])/u);
    const out: React.ReactNode[] = [];
    let cursor = 0;

    for (const part of parts) {
      if (!part) continue;
      out.push(part);
      if (part === '、' || part === '，' || part === '；') {
        out.push(<wbr key={`${part}-${cursor}`} />);
      }
      cursor += part.length;
    }

    return out;
  }
  if (Array.isArray(node)) {
    return React.Children.map(node, insertCjkPunctuationBreaks);
  }

  return node;
}

export const TD = ({
  children,
  className,
  ...props
}: React.HTMLAttributes<HTMLTableCellElement>) => {
  const isCodeCell = isSingleCodeCell(children);
  const textLength = getNodeTextLength(children);
  const isShortScalarCell = !isCodeCell && textLength > 0 && textLength <= 16;
  const isLongCodeCell = isCodeCell && textLength >= 18;
  const isLongFirstCell = !isShortScalarCell && textLength > 28;
  const isProseCell = !isCodeCell && textLength > 48;

  return (
    <td
      className={cn(
        'px-3 py-2.5 align-top text-left break-words last:min-w-[8rem] [&[align=center]]:text-center [&[align=right]]:text-right [&_a[data-external]]:whitespace-nowrap last:[&_a]:whitespace-nowrap [&_code]:text-[0.8125rem] [&_code]:break-normal [&_code]:[overflow-wrap:break-word] max-sm:[&_code]:whitespace-normal sm:[&_code[data-short-code]]:whitespace-nowrap',
        isShortScalarCell && 'sm:whitespace-nowrap',
        isCodeCell && 'max-sm:max-w-[10rem]',
        isLongCodeCell && 'max-sm:min-w-[9.5rem]',
        isLongFirstCell && 'sm:first:max-w-[20rem]',
        isProseCell && 'min-w-[14rem] sm:min-w-[16rem]',
        className
      )}
      {...props}
    >
      {insertCjkPunctuationBreaks(children)}
    </td>
  );
};

export const Pre = ({
  __bunCommand__,
  __event__,
  __npmCommand__,
  __pnpmCommand__,
  __rawString__,
  __showLineNumbers__,
  __src__,
  __withMeta__,
  __yarnCommand__,
  className,
  ...props
}: {
  __event__?: Event['name'];
  __rawString__?: string;
  __showLineNumbers__?: boolean;
  __src__?: string;
  __withMeta__?: boolean;
} & NpmCommands &
  React.HTMLAttributes<HTMLPreElement>) => {
  const rawCommands = getNpmCommands(__rawString__);
  const npmCommands = {
    __bunCommand__: __bunCommand__ ?? rawCommands?.__bunCommand__,
    __npmCommand__: __npmCommand__ ?? rawCommands?.__npmCommand__,
    __pnpmCommand__: __pnpmCommand__ ?? rawCommands?.__pnpmCommand__,
    __yarnCommand__: __yarnCommand__ ?? rawCommands?.__yarnCommand__,
  };
  const isNpmCommand =
    npmCommands.__npmCommand__ &&
    npmCommands.__pnpmCommand__ &&
    npmCommands.__yarnCommand__ &&
    npmCommands.__bunCommand__;

  if (isNpmCommand) {
    const dataProps = props as React.HTMLAttributes<HTMLPreElement> & {
      'data-language'?: string;
      'data-theme'?: string;
    };

    return (
      <CodeBlockCommand
        className={className}
        data-language={dataProps['data-language']}
        data-theme={dataProps['data-theme']}
        __bunCommand__={npmCommands.__bunCommand__}
        __npmCommand__={npmCommands.__npmCommand__}
        __pnpmCommand__={npmCommands.__pnpmCommand__}
        __yarnCommand__={npmCommands.__yarnCommand__}
      />
    );
  }

  const showLineNumbers =
    __showLineNumbers__ ?? Boolean(__rawString__?.trimEnd().includes('\n'));
  const children = showLineNumbers
    ? React.Children.map(props.children, (child) => {
        if (!React.isValidElement(child) || child.type !== 'code') {
          return child;
        }

        return React.cloneElement(
          child as React.ReactElement<React.HTMLAttributes<HTMLElement>>,
          { 'data-line-numbers': '' } as React.HTMLAttributes<HTMLElement> &
            Record<'data-line-numbers', string>
        );
      })
    : props.children;

  const Comp = 'data-collapsible' in props ? CodeCollapsiblePre : 'pre';

  return (
    <Comp
      className={cn(
        'w-full min-w-0 max-w-full overflow-x-auto bg-code py-4 leading-5 text-code-foreground *:[code]:border-0 *:[code]:bg-inherit *:[code]:p-0',
        __rawString__ ? 'pr-12 pl-4' : 'px-4',
        'has-[[data-highlighted-line]]:px-0 has-[[data-line-numbers]_[data-line]]:px-0',
        'data-prompt' in props && 'pr-10 pl-3',
        __withMeta__ ? 'mb-0 rounded-none' : 'relative mt-6 mb-4 rounded-lg',
        className
      )}
      {...props}
    >
      {children}

      {__rawString__ && (
        <CopyButton
          data-slot="copy-button"
          variant="ghost"
          className={cn(
            'absolute top-3 right-2 size-7 bg-code text-code-foreground/70 hover:bg-muted hover:text-code-foreground focus-visible:text-code-foreground',
            !__withMeta__ &&
              'shadow-[-10px_0_8px_2px_var(--color-code),10px_0_0_2px_var(--color-code)]'
          )}
          value={__rawString__}
          event={__event__}
          src={__src__}
        />
      )}
    </Comp>
  );
};

export const Step = ({
  children,
  className,
  ...props
}: React.ComponentProps<'h3'>) => (
  <h3
    className={cn(
      'mt-8 scroll-m-20 font-heading font-semibold text-xl tracking-tight text-balance',
      'before:-indent-px mt-8 mb-4 font-semibold text-base [counter-increment:step] before:absolute before:mt-[-4px] before:ml-[-50px] before:inline-flex before:h-9 before:w-9 before:items-center before:justify-center before:rounded-full before:border-4 before:border-background before:bg-muted before:text-center before:font-medium before:font-mono before:text-base before:tabular-nums first-child:mt-0 before:[content:counter(step)]',
      className
    )}
    {...props}
  >
    {children}
  </h3>
);

export const Steps = ({ ...props }) => (
  <div
    className={cn(
      'mb-12 ml-4 border-l pl-8 [counter-reset:step]',
      '*:[h3,h4]:[counter-increment:step]',
      '*:[h3,h4]:first-child:mt-0',
      '*:[h3,h4]:mt-8',
      '*:[h3,h4]:mb-4',
      '*:[h3,h4]:text-base',
      '*:[h3,h4]:font-semibold',
      '*:[h3,h4]:before:absolute',
      '*:[h3,h4]:before:inline-flex',
      '*:[h3,h4]:before:h-9',
      '*:[h3,h4]:before:w-9',
      '*:[h3,h4]:before:items-center',
      '*:[h3,h4]:before:justify-center',
      '*:[h3,h4]:before:rounded-full',
      '*:[h3,h4]:before:border-4',
      '*:[h3,h4]:before:border-background',
      '*:[h3,h4]:before:bg-muted',
      '*:[h3,h4]:before:text-center',
      '*:[h3,h4]:before:-indent-px',
      '*:[h3,h4]:before:font-mono',
      '*:[h3,h4]:before:text-base',
      '*:[h3,h4]:before:font-medium',
      '*:[h3,h4]:before:tabular-nums',
      '*:[h3,h4]:before:mt-[-4px]',
      '*:[h3,h4]:before:ml-[-50px]',
      '*:[h3,h4]:before:[content:counter(step)]'
    )}
    {...props}
  />
);
