import type * as React from 'react';

import { cn } from '@/lib/utils';

export function PlateProIcon({
  className,
  ...props
}: React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      aria-hidden="true"
      className={cn('size-4 shrink-0', className)}
      data-slot="plate-pro-icon"
      fill="none"
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      <path
        d="M5 12h14"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth={2}
      />
      <circle cx={12} cy={12} fill="currentColor" r={2.65} />
    </svg>
  );
}
