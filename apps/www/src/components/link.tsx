import { ArrowUpRight } from 'lucide-react';
import LinkPrimitive from 'next/link';
import * as React from 'react';

import { Icons } from '@/components/icons';
import { cn } from '@/lib/utils';

const TRAILING_WORD_REGEX = /^([\s\S]*?)(\S+\s*)$/;

function renderChildrenWithArrow(
  children: React.ReactNode,
  arrow: React.ReactNode
): React.ReactNode {
  if (typeof children === 'string') {
    const match = TRAILING_WORD_REGEX.exec(children);

    if (match) {
      return (
        <>
          {match[1]}
          <span className="whitespace-nowrap">
            {match[2]}
            {arrow}
          </span>
        </>
      );
    }
  }

  return (
    <>
      {children}
      {arrow}
    </>
  );
}

export function Link({
  children,
  className,
  showArrow,
  ...props
}: React.ComponentProps<typeof LinkPrimitive> & {
  showArrow?: boolean;
}) {
  const isExternal =
    typeof props.href === 'string' && props.href.startsWith('http');

  const isSection = props['aria-label'] === 'Link to section';
  const hasArrow = isExternal || showArrow;
  const arrow = hasArrow ? (
    <span className="inline-flex align-text-bottom whitespace-nowrap group-data-[empty=true]/subheading:hidden">
      <ArrowUpRight aria-hidden className="size-[14px]" />
    </span>
  ) : null;

  return (
    <LinkPrimitive
      className={cn(
        'relative font-medium text-foreground [strong_&]:[font-weight:inherit]',
        isSection
          ? 'hidden h-5 sm:inline-block'
          : 'inline underline underline-offset-4',
        className
      )}
      data-external={isExternal || undefined}
      data-slot="mdx-link"
      target={isExternal ? '_blank' : undefined}
      {...props}
    >
      {isSection && (
        <div className="absolute top-1.5 -left-5 leading-none opacity-0 hover:opacity-100 [@media(hover:hover)]:[.group:hover_&]:opacity-100">
          <Icons.pragma className="size-4 text-muted-foreground" />
        </div>
      )}

      {arrow ? renderChildrenWithArrow(children, arrow) : children}
    </LinkPrimitive>
  );
}
