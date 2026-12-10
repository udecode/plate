import { ArrowUpRight } from 'lucide-react';
import LinkPrimitive from 'next/link';
import * as React from 'react';

import { Icons } from '@/components/icons';
import { cn } from '@/lib/utils';

export function Link({
  className,
  showArrow,
  ...props
}: React.ComponentProps<typeof LinkPrimitive> & {
  showArrow?: boolean;
}) {
  const isExternal =
    typeof props.href === 'string' && props.href.startsWith('http');

  const isSection = props['aria-label'] === 'Link to section';

  return (
    <LinkPrimitive
      className={cn(
        'relative font-medium text-foreground',
        isSection ? 'inline-block h-5' : 'inline',
        !isExternal && 'underline underline-offset-4',
        isExternal && 'no-underline underline-offset-4 hover:underline',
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

      {props.children}
      {(isExternal || showArrow) && (
        <span className="inline-flex align-text-bottom whitespace-nowrap group-data-[empty=true]/subheading:hidden">
          <ArrowUpRight className="size-[14px]" />
        </span>
      )}
    </LinkPrimitive>
  );
}
