'use client';

import { cn } from 'cn';
import * as React from 'react';

import {
  Tooltip,
  TooltipContent as ShadcnTooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/registry/bases/base/ui/tooltip';

export function TooltipContent({
  className,
  ...props
}: React.ComponentProps<typeof ShadcnTooltipContent>) {
  return (
    <ShadcnTooltipContent
      className={cn(
        'pointer-events-none data-closed:invisible data-closed:animate-none! data-instant:animate-none!',
        className
      )}
      {...props}
    />
  );
}

export { Tooltip, TooltipProvider, TooltipTrigger };
