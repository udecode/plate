import { Suspense, type CSSProperties } from 'react';

import { DocsNav } from '@/components/docs-nav';
import { SidebarProvider } from '@/components/ui/sidebar';
import { getDocsNavSidebar } from '@/lib/docs-page-tree';

// Reuse the same layout as (app)/docs
export default function CNDocsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // CN docs fall back to English MDX; DocsNav localizes labels and hrefs.
  const sidebar = getDocsNavSidebar();

  return (
    <div className="container-wrapper flex flex-1 flex-col px-0">
      <SidebarProvider
        className="min-h-min flex-1 items-start px-0 [--top-spacing:0] lg:grid lg:grid-cols-[var(--sidebar-width)_minmax(0,1fr)] lg:[--top-spacing:calc(var(--spacing)*4)]"
        style={
          {
            '--sidebar-width': 'calc(var(--spacing) * 60)',
          } as CSSProperties
        }
      >
        <Suspense fallback={null}>
          <DocsNav sidebar={sidebar} />
        </Suspense>

        <div className="h-full w-full min-w-0 lg:col-start-2">{children}</div>
      </SidebarProvider>
    </div>
  );
}
