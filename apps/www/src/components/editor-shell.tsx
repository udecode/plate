import { Suspense, type ReactNode } from 'react';

import { DesignerRouteSync } from '@/components/shell-layout-frame';

export function EditorShell({ children }: { children: ReactNode }) {
  return (
    <div
      className="min-h-svh bg-background data-[designer-route=true]:flex data-[designer-route=true]:h-svh data-[designer-route=true]:flex-col data-[designer-route=true]:overflow-hidden"
      data-editor-mode="true"
      data-slot="editor-layout"
    >
      <Suspense fallback={null}>
        <DesignerRouteSync targetSlot="editor-layout" />
      </Suspense>
      {children}
    </div>
  );
}
