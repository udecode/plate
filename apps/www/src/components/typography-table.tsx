import * as React from 'react';

import { cn } from '@/lib/utils';

import { Code } from './code';
import { MdxTableScroll } from './mdx-table-scroll';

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
        'px-3 py-2.5 align-top text-left text-pretty break-words last:min-w-[8rem] [&[align=center]]:text-center [&[align=right]]:text-right [&_a[data-external]]:whitespace-nowrap last:[&_a]:whitespace-nowrap [&_code]:text-[0.8125rem] [&_code]:break-normal [&_code]:[overflow-wrap:break-word] max-sm:[&_code]:whitespace-normal max-sm:[&_code]:[box-decoration-break:clone] sm:[&_code[data-short-code]]:whitespace-nowrap',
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
