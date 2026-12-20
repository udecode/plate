'use client';

import { Provider as JotaiProvider } from 'jotai';

import { TooltipProvider } from '@/components/ui/tooltip';

import { ThemeProvider } from './theme-provider';

export function Providers({ children }: { children: React.ReactNode }) {
  let content = children;
  if (
    process.env.NODE_ENV !== 'production' ||
    process.env.NEXT_PUBLIC_PLATE_BROWSER_HANDLE === '1'
  ) {
    const { BrowserInspector } =
      // oxlint-disable-next-line node/global-require, unicorn/prefer-module -- Keep editor modules out of the production app shell.
      require('./browser-inspector') as typeof import('./browser-inspector');
    content = <BrowserInspector>{children}</BrowserInspector>;
  }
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
        <TooltipProvider delayDuration={0}>{content}</TooltipProvider>
      </ThemeProvider>
    </JotaiProvider>
  );
}
