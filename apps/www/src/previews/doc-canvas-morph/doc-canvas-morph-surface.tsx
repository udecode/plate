'use client';

import { cn } from 'cn';
import { MinusIcon, PlusIcon, ShieldCheckIcon } from 'lucide-react';
import { LIVE_BLOCK_COMPUTED_FUNCTIONS } from 'platejs/explainer';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import type { LiveBlockSpec } from '@/registry/components/editor/live-block-schema';

import type {
  A2UiBlockedComponent,
  AgUiLaunchState,
  JsonPatchOperation,
} from './doc-canvas-morph-protocol';

type SpecElement = LiveBlockSpec['elements'][string];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toText = (value: unknown) =>
  typeof value === 'string' ||
  typeof value === 'number' ||
  typeof value === 'boolean'
    ? String(value)
    : '';

const readPointer = (state: unknown, path: string) =>
  path
    .slice(1)
    .split('/')
    .reduce<unknown>(
      (current, key) => (isRecord(current) ? current[key] : undefined),
      state
    );

const matches = (condition: unknown, state: AgUiLaunchState) => {
  if (!isRecord(condition) || typeof condition.$state !== 'string') {
    return false;
  }

  const value = readPointer(state, condition.$state);

  return 'eq' in condition ? value === condition.eq : Boolean(value);
};

/** Resolve a compiled prop the way json-render does: state reads, templates, conditions and allowlisted calls. */
const resolve = (value: unknown, state: AgUiLaunchState): unknown => {
  if (!isRecord(value)) return value;
  if (typeof value.$state === 'string') return readPointer(state, value.$state);
  if (typeof value.$bindState === 'string') {
    return readPointer(state, value.$bindState);
  }
  if (typeof value.$template === 'string') {
    return value.$template.replaceAll(/\$\{([^}]+)\}/gu, (_, path: string) =>
      toText(readPointer(state, path))
    );
  }
  if ('$cond' in value) {
    return resolve(
      matches(value.$cond, state) ? value.$then : value.$else,
      state
    );
  }
  if (typeof value.$computed === 'string') {
    const fn = LIVE_BLOCK_COMPUTED_FUNCTIONS[value.$computed];
    const args: Record<string, unknown> = {};

    for (const [key, arg] of Object.entries(
      isRecord(value.args) ? value.args : {}
    )) {
      args[key] = resolve(arg, state);
    }

    return fn ? fn(args) : undefined;
  }

  return value;
};

const pressDelta = (
  element: SpecElement,
  state: AgUiLaunchState
): JsonPatchOperation[] | null => {
  const press = isRecord(element.on) ? element.on.press : undefined;

  if (!isRecord(press) || !isRecord(press.params)) return null;

  const { params } = press;
  const path = typeof params.statePath === 'string' ? params.statePath : null;

  if (!path) return null;
  if (press.action === 'setState') {
    return readPointer(state, path) === params.value
      ? null
      : [{ op: 'replace', path, value: params.value }];
  }
  if (press.action === 'stepState') {
    const current = Number(readPointer(state, path));
    const next = Math.min(
      Number(params.max ?? Number.POSITIVE_INFINITY),
      Math.max(
        Number(params.min ?? Number.NEGATIVE_INFINITY),
        current + Number(params.delta)
      )
    );

    return next === current ? null : [{ op: 'replace', path, value: next }];
  }

  return null;
};

const GAP: Readonly<Record<string, string>> = {
  lg: 'gap-4',
  md: 'gap-3',
  sm: 'gap-2',
  xs: 'gap-1',
};

function SpecNode({
  id,
  onDelta,
  spec,
  state,
}: {
  id: string;
  onDelta: (delta: readonly JsonPatchOperation[]) => void;
  spec: LiveBlockSpec;
  state: AgUiLaunchState;
}) {
  const element = spec.elements[id];

  if (!element) return null;

  const props = Object.fromEntries(
    Object.entries(element.props ?? {}).map(([key, value]) => [
      key,
      resolve(value, state),
    ])
  );
  const children = (element.children ?? []).map((child) => (
    <SpecNode
      key={child}
      id={child}
      spec={spec}
      state={state}
      onDelta={onDelta}
    />
  ));
  const text = (key: string) => toText(props[key]);

  switch (element.type) {
    case 'Badge': {
      return (
        <Badge className="w-fit" variant="secondary">
          {text('label')}
        </Badge>
      );
    }
    case 'Button': {
      const delta = pressDelta(element, state);
      const icon =
        props.label === '+' ? PlusIcon : props.label === '-' ? MinusIcon : null;

      return (
        <Button
          aria-label={
            icon
              ? props.label === '+'
                ? 'Add a seat'
                : 'Remove a seat'
              : undefined
          }
          aria-pressed={
            typeof props.active === 'boolean' ? props.active : undefined
          }
          className={cn(
            'shadow-none transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]',
            icon ? 'size-7 rounded-full p-0' : 'h-7 rounded-full px-3 text-xs'
          )}
          disabled={!delta}
          size="sm"
          type="button"
          variant={props.variant === 'default' ? 'default' : 'outline'}
          onClick={() => delta && onDelta(delta)}
        >
          {icon
            ? React.createElement(icon, { className: 'size-3.5' })
            : text('label')}
        </Button>
      );
    }
    case 'Card': {
      return (
        <div className="flex flex-col gap-3 rounded-lg border p-3">
          {children}
        </div>
      );
    }
    case 'Grid': {
      return (
        <div className={cn('grid grid-cols-2', GAP[text('gap')] ?? 'gap-2')}>
          {children}
        </div>
      );
    }
    case 'Heading': {
      return (
        <h4 className="text-sm font-semibold tracking-tight">{text('text')}</h4>
      );
    }
    case 'Metric': {
      return (
        <div className="rounded-lg border bg-muted/40 px-3 py-2">
          <div className="text-xs font-medium text-muted-foreground">
            {text('label')}
          </div>
          <div className="text-lg font-semibold tabular-nums">
            {text('value')}
          </div>
          <div className="text-xs text-muted-foreground">{text('caption')}</div>
        </div>
      );
    }
    case 'Separator': {
      return <Separator />;
    }
    case 'Stack': {
      return (
        <div
          className={cn(
            'flex',
            props.direction === 'horizontal' ? 'flex-row' : 'flex-col',
            props.wrap === true && 'flex-wrap',
            props.align === 'center' && 'items-center',
            GAP[text('gap')] ?? 'gap-2'
          )}
        >
          {children}
        </div>
      );
    }
    case 'Switch': {
      const path = isRecord(element.props?.checked)
        ? element.props.checked.$bindState
        : null;
      const checked = props.checked === true;

      return (
        <label className="flex items-center justify-between gap-3 text-sm">
          {text('label')}
          <Switch
            checked={checked}
            disabled={typeof path !== 'string'}
            onCheckedChange={(next) =>
              typeof path === 'string' &&
              onDelta([{ op: 'replace', path, value: next }])
            }
          />
        </label>
      );
    }
    case 'Text': {
      return (
        <p
          className={cn(
            'text-sm tabular-nums',
            props.tone === 'muted' && 'text-muted-foreground',
            props.tone === 'strong' && 'min-w-16 text-center font-semibold'
          )}
        >
          {text('content')}
        </p>
      );
    }
    default: {
      return null;
    }
  }
}

/** The streamed A2UI surface, rendered from the compiled live block spec. */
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
          <SpecNode
            id={spec.root}
            spec={spec}
            state={state}
            onDelta={onDelta}
          />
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
