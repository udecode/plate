'use client';

import { Provider as JotaiProvider } from 'jotai';

import { TooltipProvider } from '@/components/ui/tooltip';

import { ThemeProvider } from './theme-provider';

// platejs.org production builds drop the page handle; development servers and
// test builds made with NEXT_PUBLIC_PLATE_BROWSER_HANDLE=1 expose it.
if (
  process.env.NODE_ENV !== 'production' ||
  process.env.NEXT_PUBLIC_PLATE_BROWSER_HANDLE === '1'
) {
  // oxlint-disable-next-line node/global-require, unicorn/prefer-module -- synchronous dev/test bootstrap that webpack eliminates in production so non-editor pages never bundle platejs/react.
  const { installBrowserHandle } = require('platejs/react') as {
    installBrowserHandle: () => void;
  };
  installBrowserHandle();
}

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <JotaiProvider>
      <ThemeProvider
        attribute="class"
        defaultTheme={
          process.env.NEXT_PUBLIC_PLATE_WWW_NO_SYSTEM_THEME === '1'
            ? 'light'
            : 'system'
        }
        disableTransitionOnChange
        enableColorScheme
        enableSystem={process.env.NEXT_PUBLIC_PLATE_WWW_NO_SYSTEM_THEME !== '1'}
      >
        <TooltipProvider delayDuration={0}>{children}</TooltipProvider>
      </ThemeProvider>
    </JotaiProvider>
  );
}
