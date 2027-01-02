import { Suspense, type CSSProperties } from 'react';

import { DocsNav } from '@/components/docs-nav';
import { SiteHeader } from '@/components/site-header';
import { SidebarProvider } from '@/components/ui/sidebar';
import { getDocsNavSidebar } from '@/lib/docs-page-tree';

const isEditorShellMode = process.env.PLATE_WWW_PLITE === '1';

export default function DocsLayout({ children }: ({
  children: React.ReactNode;
})) {
  const sidebar = getDocsNavSidebar();

  return (
    <>
      {isEditorShellMode && (
        <Suspense fallback={null}>
          <SiteHeader />
        </Suspense>
      )}
      <div className="container-wrapper flex flex-1 flex-col px-0">
        <SidebarProvider
          className="min-h-min flex-1 items-start px-0 lg:grid lg:grid-cols-[var(--sidebar-width)_minmax(0,1fr)]"
          style={
            {
              '--sidebar-width': 'calc(var(--spacing) * 60)',
            } as CSSProperties
          }
        >
          <Suspense
            fallback={
              <div
                aria-hidden
                className="hidden w-(--sidebar-width) shrink-0 lg:block"
              />
            }
          >
            <DocsNav sidebar={sidebar} />
          </Suspense>

          <div className="h-full w-full min-w-0 lg:col-start-2">{children}</div>
        </SidebarProvider>
      </div>
    </>
  );
}
