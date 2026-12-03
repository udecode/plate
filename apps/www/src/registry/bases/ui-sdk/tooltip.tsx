'use client';

import * as React from 'react';

import {
  Tooltip as ShadcnTooltip,
  TooltipContent as ShadcnTooltipContent,
  TooltipTrigger as ShadcnTooltipTrigger,
} from '@/registry/bases/ui-sdk/ui/tooltip';

export { ShadcnTooltip as Tooltip, ShadcnTooltipTrigger as TooltipTrigger };

export function TooltipProvider({ children }: { children?: React.ReactNode }) {
  return children;
}

const noopSubscribe = () => () => {};
const getBody = () => document.body;
const getServerBody = () => null;

export function TooltipContent({
  container,
  ...props
}: React.ComponentProps<typeof ShadcnTooltipContent>) {
  const body = React.useSyncExternalStore(
    noopSubscribe,
    getBody,
    getServerBody
  );

  return <ShadcnTooltipContent container={container ?? body} {...props} />;
}
