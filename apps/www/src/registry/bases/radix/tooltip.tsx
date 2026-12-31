'use client';

import { cn } from 'cn';
import * as React from 'react';

import {
  Tooltip,
  TooltipContent as ShadcnTooltipContent,
  TooltipProvider,
  TooltipTrigger as ShadcnTooltipTrigger,
} from '@/registry/bases/radix/ui/tooltip';
import { renderElement, type RenderProp } from '@/registry/lib/render-element';

export function TooltipTrigger({
  children,
  render,
  ...props
}: Omit<React.ComponentProps<typeof ShadcnTooltipTrigger>, 'asChild'> & {
  render?: RenderProp<React.ComponentProps<'button'>>;
}) {
  return (
    <ShadcnTooltipTrigger {...props} {...renderElement(render, children)} />
  );
}

export function TooltipContent({
  className,
  ...props
}: React.ComponentProps<typeof ShadcnTooltipContent>) {
  return (
    <ShadcnTooltipContent
      className={cn(
        'pointer-events-none data-[state=closed]:invisible data-[state=closed]:animate-none!',
        className
      )}
      {...props}
    />
  );
}

export { Tooltip, TooltipProvider };
