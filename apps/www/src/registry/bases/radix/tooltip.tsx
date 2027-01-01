'use client';

import { cn } from 'cn';
import * as React from 'react';

import {
  Tooltip as ShadcnTooltip,
  TooltipContent as ShadcnTooltipContent,
  TooltipProvider as ShadcnTooltipProvider,
  TooltipTrigger as ShadcnTooltipTrigger,
} from '@/registry/bases/radix/ui/tooltip';
import { renderElement, type RenderProp } from '@/registry/lib/render-element';

const HasTooltipProviderContext = React.createContext(false);

export function TooltipProvider(
  props: React.ComponentProps<typeof ShadcnTooltipProvider>
) {
  return (
    <HasTooltipProviderContext.Provider value={true}>
      <ShadcnTooltipProvider {...props} />
    </HasTooltipProviderContext.Provider>
  );
}

export function Tooltip(props: React.ComponentProps<typeof ShadcnTooltip>) {
  const hasProvider = React.useContext(HasTooltipProviderContext);

  if (hasProvider) {
    return <ShadcnTooltip {...props} />;
  }

  return (
    <TooltipProvider>
      <ShadcnTooltip {...props} />
    </TooltipProvider>
  );
}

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
