'use client';

import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { useTheme } from 'next-themes';
import { usePathname } from 'next/navigation';
import { Toaster as Sonner, type ToasterProps } from 'sonner';

const HOME_TOAST_OFFSET = {
  top: 'calc(var(--header-height, 4rem) + 0.75rem)',
} as const;

const HOME_MOBILE_TOAST_OFFSET = {
  top: 'calc(var(--header-height, 3.5rem) + 0.5rem)',
} as const;

const Toaster = ({
  mobileOffset,
  offset,
  position,
  ...props
}: ToasterProps) => {
  const { theme = 'system' } = useTheme();
  const pathname = usePathname();
  const isHome = pathname === '/' || pathname === '/cn';

  return (
    <Sonner
      theme={theme as ToasterProps['theme']}
      className="toaster group print:hidden!"
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      mobileOffset={
        mobileOffset ?? (isHome ? HOME_MOBILE_TOAST_OFFSET : undefined)
      }
      offset={offset ?? (isHome ? HOME_TOAST_OFFSET : undefined)}
      position={position ?? (isHome ? 'top-center' : 'bottom-right')}
      style={
        {
          '--normal-bg': 'var(--popover)',
          '--normal-text': 'var(--popover-foreground)',
          '--normal-border': 'var(--border)',
          '--border-radius': 'var(--radius)',
        } as React.CSSProperties
      }
      {...props}
    />
  );
};

export { Toaster };
