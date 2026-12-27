import React from 'react';

import { cn } from '@/lib/utils';

export function Code({
  __html__,
  children,
  className,
  ...props
}: React.HTMLAttributes<HTMLElement> & {
  __html__?: string;
}) {
  const isShortCode =
    __html__ === undefined &&
    typeof children === 'string' &&
    children.length <= 28 &&
    !children.includes('\n');

  return (
    <code
      className={cn(
        'relative rounded-sm border border-border/60 bg-muted/80 px-[0.22rem] py-[0.1rem] font-mono text-[max(87.5%,.875rem)] break-words [overflow-wrap:anywhere]',
        // Chromium skips `text-wrap: pretty` in any paragraph that holds a cloned box.
        isShortCode ? 'whitespace-nowrap' : '[box-decoration-break:clone]',
        className
      )}
      data-short-code={isShortCode ? '' : undefined}
      {...props}
      {...(__html__ !== undefined
        ? { dangerouslySetInnerHTML: { __html: __html__ } }
        : { children })}
    />
  );
}
