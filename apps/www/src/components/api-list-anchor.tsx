'use client';

import * as React from 'react';

import { cn } from '@/lib/utils';

import { Icons } from './icons';

/** The enclosing `<API>` name and list type, which together build row anchors. */
export const APIContext = React.createContext<{
  listType?: string;
  name?: string;
}>({});

export function APIAnchor({
  className,
  id,
}: {
  className: string;
  id: string;
}) {
  return (
    <a
      className="opacity-0 hover:opacity-100 [@media(hover:hover)]:[.group:hover_&]:opacity-100"
      href={`#${id}`}
      onClick={(event) => {
        event.stopPropagation();
      }}
    >
      <div className={cn('absolute -left-5 pr-1 leading-none', className)}>
        <Icons.pragma className="size-4 text-muted-foreground" />
      </div>
    </a>
  );
}
