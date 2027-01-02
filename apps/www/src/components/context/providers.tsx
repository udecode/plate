'use client';

import { Provider as JotaiProvider } from 'jotai';

import { TooltipProvider } from '@/components/ui/tooltip';

import { ThemeProvider } from './theme-provider';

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
