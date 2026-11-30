import { Suspense, type ReactNode } from 'react';

import { DesignerRouteSync } from '@/components/shell-layout-frame';

export function PliteShell({ children }: { children: ReactNode }) {
  return (
    <div
      className="min-h-svh bg-background data-[designer-route=true]:flex data-[designer-route=true]:h-svh data-[designer-route=true]:flex-col data-[designer-route=true]:overflow-hidden"
      data-editor-mode="true"
      data-slot="plite-layout"
    >
      <Suspense fallback={null}>
        <DesignerRouteSync targetSlot="plite-layout" />
      </Suspense>
      {children}
    </div>
  );
}
