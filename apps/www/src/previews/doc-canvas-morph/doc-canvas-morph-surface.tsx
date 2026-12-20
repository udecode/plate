'use client';

import { cn } from 'cn';
import { ShieldCheckIcon } from 'lucide-react';

import { LiveBlockSurface } from '@/registry/components/editor/live-block';
import type { LiveBlockSpec } from '@/registry/components/editor/live-block-schema';

import type {
  A2UiBlockedComponent,
  AgUiLaunchState,
  JsonPatchOperation,
} from './doc-canvas-morph-protocol';

/** The streamed A2UI surface, rendered by the shared LiveBlock surface engine. */
export function DocCanvasMorphSurfacePanel({
  blocked,
  live,
  onDelta,
  spec,
  state,
}: {
  blocked: readonly A2UiBlockedComponent[];
  live: boolean;
  onDelta: (delta: readonly JsonPatchOperation[]) => void;
  spec: LiveBlockSpec | null;
  state: AgUiLaunchState;
}) {
  return (
    <aside
      aria-label="A2UI surface"
      className="flex max-h-[46%] shrink-0 flex-col border-t bg-background motion-safe:animate-[morph-panel-up_240ms_cubic-bezier(0.32,0.72,0,1)] md:max-h-none md:w-76 md:border-t-0 md:border-l md:motion-safe:animate-[morph-panel-in_240ms_cubic-bezier(0.32,0.72,0,1)]"
      data-slot="morph-surface-panel"
    >
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b px-3">
        <span className="truncate text-sm font-semibold tracking-tight">
          {spec?.title ?? 'Launch quote'}
        </span>
        <span
          aria-live="polite"
          className={cn(
            'inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium',
            live
              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
          )}
        >
          <span
            className={cn(
              'size-1.5 rounded-full',
              live ? 'bg-emerald-500' : 'bg-amber-500 motion-safe:animate-pulse'
            )}
          />
          {live ? 'A2UI v1.0 · Live' : 'Streaming AG-UI 1.0…'}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
        {spec ? (
          <LiveBlockSurface onPatches={onDelta} spec={spec} state={state} />
        ) : (
          <div className="flex flex-col gap-2">
            <div className="h-4 w-40 rounded bg-muted motion-safe:animate-pulse" />
            <div className="h-7 w-full rounded-full bg-muted motion-safe:animate-pulse" />
            <div className="h-16 w-full rounded-lg bg-muted motion-safe:animate-pulse" />
          </div>
        )}
        {blocked.length > 0 && (
          <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
            <ShieldCheckIcon className="size-3.5 text-emerald-600" />
            {blocked.length} component{blocked.length === 1 ? '' : 's'} held
            back by policy.agentWire
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center justify-between gap-2 border-t px-3 py-2">
        <span className="text-xs text-muted-foreground">
          Every click emits an AG-UI STATE_DELTA patch
        </span>
      </div>
    </aside>
  );
}
