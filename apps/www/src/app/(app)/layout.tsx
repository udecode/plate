import type { ReactNode } from 'react';

export default async function AppLayout({ children }: { children: ReactNode }) {
  if (process.env.PLATE_WWW_PLITE === '1') {
    const { EditorShell } = await import('@/components/editor-shell');

    return <EditorShell>{children}</EditorShell>;
  }

  const { AppShell } = await import('@/components/app-shell');

  return <AppShell>{children}</AppShell>;
}
