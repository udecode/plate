import { Suspense, type ReactNode } from 'react';

import { DesignerRouteSync } from '@/components/shell-layout-frame';
import { SiteFooter } from '@/components/site-footer';
import { SiteHeader } from '@/components/site-header';

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div
      data-slot="layout"
      className="group/layout relative z-10 flex min-h-svh flex-col bg-background data-[designer-route=true]:h-svh data-[designer-route=true]:overflow-hidden"
    >
      <Suspense fallback={null}>
        <DesignerRouteSync targetSlot="layout" />
      </Suspense>
      <Suspense
        fallback={
          <header
            aria-hidden="true"
            className="sticky top-0 z-50 h-(--header-height) w-full bg-background"
          />
        }
      >
        <SiteHeader />
      </Suspense>
      <main className="flex min-h-0 flex-1 flex-col">{children}</main>
      <Suspense fallback={null}>
        <SiteFooter />
      </Suspense>
    </div>
  );
}
