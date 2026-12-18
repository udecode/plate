'use client';

import { ThemeProvider as NextThemesProvider, useTheme } from 'next-themes';
import * as React from 'react';

import { isEditableEventTarget } from '@/lib/is-editable-target';

function ThemeShortcut() {
  const { resolvedTheme, setTheme } = useTheme();

  React.useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (
        typeof event.key !== 'string' ||
        event.key.toLowerCase() !== 'd' ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return;
      }

      if (isEditableEventTarget(event)) {
        return;
      }

      event.preventDefault();
      setTheme(resolvedTheme === 'dark' ? 'light' : 'dark');
    };

    document.addEventListener('keydown', down);

    return () => {
      document.removeEventListener('keydown', down);
    };
  }, [resolvedTheme, setTheme]);

  return null;
}

export function ThemeProvider({
  children,
  ...props
}: React.ComponentProps<typeof NextThemesProvider>) {
  React.useEffect(() => {
    // Sync initial theme to cookie
    const theme = localStorage.getItem('theme') || 'system';
    // oxlint-disable-next-line unicorn/no-document-cookie -- [P0 compatibility] Theme bootstrap needs a synchronous cross-browser cookie write.
    document.cookie = `theme=${theme};path=/;max-age=31536000`;
  }, []);

  return (
    <NextThemesProvider {...props}>
      <ThemeShortcut />
      {children}
    </NextThemesProvider>
  );
}
