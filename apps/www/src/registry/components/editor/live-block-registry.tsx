'use client';

import { getByPath, type StateModel } from '@json-render/core';
import {
  type ComponentRegistry,
  defineRegistry,
  useBoundProp,
} from '@json-render/react';
import { MinusIcon, PlusIcon } from 'lucide-react';
import {
  isSafeLiveBlockUrl,
  MAX_LIVE_BLOCK_REPEAT_ITEMS,
  sanitizeStatePath,
  setLiveBlockStateByPath,
} from 'platejs/labs/explainer';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';

import { liveBlockCatalog } from './live-block-schema';
import {
  ALIGN_CLASSES,
  allowRemoteMediaUrl,
  BUTTON_SIZES,
  formatCell,
  GAP_CLASSES,
  GRID_COL_CLASSES,
  JUSTIFY_CLASSES,
  STATUS_BADGE_READONLY_CLASSES,
  STATUS_PILL_CLASSES,
} from './live-block-shared';
import { LiveBlockRuntimeContext } from './live-block-store';
import {
  LiveBlockChart,
  LiveBlockDiagram,
  LiveBlockFormula,
  LiveBlockSlider,
} from './live-block-widgets';

export const ignoreNavigation = () => {};

const setAt =
  (path: string, value: unknown) =>
  (prev: StateModel): StateModel =>
    setLiveBlockStateByPath(prev, path, value);

export const liveBlockDefinition = defineRegistry(liveBlockCatalog, {
  // json-render runs setState, pushState and removeState itself through the
  // store; these mirror them for `executeAction` callers.
  actions: {
    cycleState: (params, setState, state) => {
      const path = sanitizeStatePath(params?.statePath);
      const values = params?.values ?? [];

      if (path && values.length > 0) {
        const current = getByPath(state, path);
        const index = values.findIndex((value) => Object.is(value, current));

        setState(setAt(path, values[(index + 1) % values.length]));
      }

      return Promise.resolve();
    },
    pushState: (params, setState, state) => {
      const path = sanitizeStatePath(params?.statePath);

      if (path) {
        const items = getByPath(state, path);

        setState(
          setAt(path, [...(Array.isArray(items) ? items : []), params?.value])
        );
      }

      return Promise.resolve();
    },
    removeState: (params, setState, state) => {
      const path = sanitizeStatePath(params?.statePath);
      const items = path ? getByPath(state, path) : undefined;

      if (path && Array.isArray(items)) {
        setState(
          setAt(
            path,
            items.filter((_, index) => index !== params?.index)
          )
        );
      }

      return Promise.resolve();
    },
    setState: (params, setState) => {
      const path = sanitizeStatePath(params?.statePath);

      if (path) setState(setAt(path, params?.value));

      return Promise.resolve();
    },
    stepState: (params, setState, state) => {
      const path = sanitizeStatePath(params?.statePath);

      if (path && params) {
        const current = Number(getByPath(state, path));
        const next = (Number.isFinite(current) ? current : 0) + params.delta;

        setState(
          setAt(
            path,
            Math.min(
              params.max ?? Number.POSITIVE_INFINITY,
              Math.max(params.min ?? Number.NEGATIVE_INFINITY, next)
            )
          )
        );
      }

      return Promise.resolve();
    },
  },
  components: {
    Badge: ({ props }) => (
      <Badge variant={props.variant ?? 'secondary'}>{props.label}</Badge>
    ),
    Button: ({ emit, props }) => {
      const { inDiffView, inert } = React.useContext(LiveBlockRuntimeContext);
      const isMinus = props.label === '-';
      const isPlus = props.label === '+';
      const isStepIcon = isMinus || isPlus;
      const statusPillClass =
        typeof props.label === 'string'
          ? STATUS_PILL_CLASSES[props.label]
          : undefined;
      const statusBadgeClass =
        typeof props.label === 'string'
          ? STATUS_BADGE_READONLY_CLASSES[props.label]
          : undefined;
      const isSelectTier =
        typeof props.label === 'string' && props.label.startsWith('Select ');
      const isTierAction = isSelectTier || props.label === 'Selected';
      const sizeKey = props.size ?? 'sm';

      if (inDiffView) {
        if (isStepIcon || isTierAction) return null;
        if (statusBadgeClass) {
          return (
            <span
              className={cn(
                'inline-flex h-7 shrink-0 items-center justify-center rounded-full px-2.5 text-xs font-medium',
                statusBadgeClass
              )}
              data-slot="live-block-status-badge"
            >
              {props.label}
            </span>
          );
        }
        if (props.active) {
          return (
            <span
              className="mt-auto inline-flex h-8 w-full items-center justify-center rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:mt-0 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:w-auto @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:min-w-[84px] @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:px-3"
              data-slot="live-block-active-badge"
              data-state="active"
            >
              {props.label}
            </span>
          );
        }
        return (
          <span
            className="inline-flex h-7 shrink-0 items-center justify-center rounded-md border border-border bg-muted/60 px-2.5 text-xs font-medium text-foreground"
            data-slot="live-block-readonly-badge"
          >
            {props.label}
          </span>
        );
      }

      return (
        <Button
          aria-label={isStepIcon || isSelectTier ? props.label : undefined}
          aria-pressed={props.active}
          className={cn(
            'extend-touch-target shadow-none',
            isStepIcon
              ? 'size-9 p-0 md:size-7'
              : statusPillClass
                ? cn(
                    'h-9 rounded-full px-3 text-xs md:h-7 md:px-2.5',
                    statusPillClass
                  )
                : sizeKey === 'icon'
                  ? 'size-9 p-0 md:size-7'
                  : sizeKey === 'lg'
                    ? 'h-10 md:h-9'
                    : 'h-9 md:h-8'
          )}
          disabled={inert || props.disabled}
          size={isStepIcon ? 'icon-sm' : BUTTON_SIZES[sizeKey]}
          type="button"
          variant={
            statusPillClass
              ? 'ghost'
              : (props.variant ?? (props.active ? 'default' : 'outline'))
          }
          onClick={() => emit('press')}
        >
          {isMinus ? (
            <MinusIcon className="size-3.5 md:size-3" />
          ) : isPlus ? (
            <PlusIcon className="size-3.5 md:size-3" />
          ) : isSelectTier ? (
            <>
              <span className="@max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:hidden">
                {props.label}
              </span>
              <span className="hidden @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:inline">
                Select
              </span>
            </>
          ) : (
            props.label
          )}
        </Button>
      );
    },
    Card: ({ children, props }) => {
      const { inDiffView } = React.useContext(LiveBlockRuntimeContext);
      const hasHeader = Boolean(props.title || props.description);
      const showSelectedBadge = inDiffView && Boolean(props.active);

      return (
        <Card
          className={cn(
            'flex h-full flex-col gap-2 py-3.5 shadow-xs transition-colors',
            hasHeader &&
              '@max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:h-auto @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:flex-row @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:items-center @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:justify-between @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:gap-2 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:px-3 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:py-2.5 @max-[300px]/live-block:group-data-[compact-cards=true]/tier-grid:flex-col @max-[300px]/live-block:group-data-[compact-cards=true]/tier-grid:items-stretch @[480px]/live-block:group-data-[compact-cards=true]/tier-grid:row-span-2 @[480px]/live-block:group-data-[compact-cards=true]/tier-grid:grid @[480px]/live-block:group-data-[compact-cards=true]/tier-grid:grid-rows-subgrid @[480px]/live-block:group-data-[compact-cards=true]/tier-grid:gap-y-2',
            props.active && 'border-primary ring-1 ring-primary/30',
            props.highlighted && !props.active && 'border-foreground/30'
          )}
          data-state={props.active ? 'active' : 'idle'}
        >
          {hasHeader ? (
            <CardHeader className="gap-0.5 px-3.5 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:min-w-0 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:flex-1 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:grid-cols-[minmax(0,1fr)] @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:overflow-hidden @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:p-0 @max-[300px]/live-block:group-data-[compact-cards=true]/tier-grid:flex-none">
              {props.title ? (
                <div className="flex h-5 items-center justify-between gap-2">
                  <CardTitle className="text-sm leading-5 font-medium text-foreground @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:truncate">
                    {props.title}
                  </CardTitle>
                  {showSelectedBadge ? (
                    <span
                      className="inline-flex h-4 shrink-0 items-center rounded-full bg-primary/10 px-1.5 text-[11px] leading-none font-medium text-primary"
                      data-slot="live-block-active-badge"
                      data-state="active"
                    >
                      Selected
                    </span>
                  ) : null}
                </div>
              ) : null}
              {props.description ? (
                <CardDescription className="text-xs @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:truncate">
                  {props.description}
                </CardDescription>
              ) : null}
            </CardHeader>
          ) : null}
          <CardContent
            className={cn(
              'flex flex-1 flex-col gap-2 px-3.5 [&>button:last-child]:mt-auto [&>button:last-child]:w-full',
              hasHeader &&
                '@max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:flex-none @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:flex-row @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:items-center @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:gap-2.5 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:p-0 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:[&>button:last-child]:mt-0 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:[&>button:last-child]:w-auto @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:[&>button:last-child]:min-w-[84px] @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:[&>button:last-child]:px-3 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:[&>p[data-bullet=true]]:hidden @max-[300px]/live-block:group-data-[compact-cards=true]/tier-grid:w-full @max-[300px]/live-block:group-data-[compact-cards=true]/tier-grid:justify-between'
            )}
          >
            {children}
          </CardContent>
        </Card>
      );
    },
    CardContent: ({ children }) => (
      <div className="flex flex-col gap-2">{children}</div>
    ),
    Chart: ({ props }) => <LiveBlockChart props={props} />,
    Diagram: ({ bindings, props }) => (
      <LiveBlockDiagram bindings={bindings} props={props} />
    ),
    Formula: ({ props }) => <LiveBlockFormula props={props} />,
    Slider: ({ bindings, props }) => (
      <LiveBlockSlider bindings={bindings} props={props} />
    ),
    CardFooter: ({ children }) => (
      <CardFooter className="gap-2 px-0 pt-1">{children}</CardFooter>
    ),
    CardHeader: ({ children, props }) => (
      <div className="flex flex-col gap-0.5">
        {props.title ? (
          <div className="text-sm font-semibold">{props.title}</div>
        ) : null}
        {props.description ? (
          <div className="text-xs text-muted-foreground">
            {props.description}
          </div>
        ) : null}
        {children}
      </div>
    ),
    Grid: ({ children, props }) => (
      <div
        className={cn(
          'grid',
          props.columns === 3 && 'group/tier-grid',
          GRID_COL_CLASSES[props.columns ?? 2],
          GAP_CLASSES[props.gap ?? 'sm']
        )}
        data-compact-cards={props.columns === 3 ? 'true' : undefined}
      >
        {children}
      </div>
    ),
    Heading: ({ props }) => {
      if (props.level === 'h2') {
        return (
          <h2 className="text-base font-semibold tracking-tight">
            {props.text}
          </h2>
        );
      }
      if (props.level === 'h4') {
        return (
          <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            {props.text}
          </h4>
        );
      }

      return <h3 className="text-sm font-semibold">{props.text}</h3>;
    },
    Image: ({ props }) =>
      isSafeLiveBlockUrl(props.src, 'image', { allowRemoteMediaUrl }) ? (
        // oxlint-disable-next-line nextjs/no-img-element -- Copied registry UI renders spec-supplied images without the Next image loader.
        <img
          alt={props.alt ?? ''}
          className="max-h-64 w-full rounded-md border object-cover"
          src={props.src}
        />
      ) : null,
    Input: ({ bindings, props }) => {
      const { inDiffView, inert, store } = React.useContext(
        LiveBlockRuntimeContext
      );
      const id = React.useId();
      const path = bindings?.value;

      if (inDiffView) {
        return (
          <div className="flex flex-col gap-1.5">
            {props.label ? (
              <span className="text-xs font-medium text-muted-foreground">
                {props.label}
              </span>
            ) : null}
            <span className="rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-sm text-foreground">
              {props.value === undefined
                ? (props.placeholder ?? '')
                : String(props.value)}
            </span>
          </div>
        );
      }

      return (
        <div className="flex flex-col gap-1.5">
          {props.label ? (
            <label
              className="text-xs font-medium text-muted-foreground"
              htmlFor={id}
            >
              {props.label}
            </label>
          ) : null}
          <Input
            className="h-9 text-base md:h-8 md:text-sm"
            disabled={inert}
            id={id}
            inputMode={props.type === 'number' ? 'numeric' : undefined}
            placeholder={props.placeholder}
            type={props.type ?? 'text'}
            value={props.value === undefined ? '' : String(props.value)}
            onChange={(event) => {
              if (!path || !store) return;

              const raw = event.target.value;
              const numeric = Number(raw);

              if (props.type !== 'number') {
                store.setText(path, raw);
              } else if (raw !== '' && Number.isFinite(numeric)) {
                store.setText(path, numeric);
              }
            }}
          />
        </div>
      );
    },
    Link: ({ props }) =>
      isSafeLiveBlockUrl(props.href, 'navigation') ? (
        <a
          className="text-sm font-medium text-foreground underline decoration-foreground/40 underline-offset-4 transition-colors hover:decoration-foreground"
          href={props.href}
          rel="noopener noreferrer"
          target="_blank"
        >
          {props.label}
        </a>
      ) : (
        <span className="text-sm text-muted-foreground">{props.label}</span>
      ),
    Metric: ({ props }) => (
      <div className="flex min-w-0 flex-col gap-0.5">
        {props.label ? (
          <span className="text-xs text-muted-foreground">{props.label}</span>
        ) : null}
        <div className="flex flex-col gap-0.5 @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:items-end @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:leading-tight @max-[300px]/live-block:group-data-[compact-cards=true]/tier-grid:items-start">
          <span className="text-xl font-semibold tracking-tight tabular-nums @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:text-base">
            {props.value}
          </span>
          {props.caption ? (
            <span className="text-xs text-muted-foreground @max-[480px]/live-block:group-data-[compact-cards=true]/tier-grid:text-[11px]">
              {props.caption}
            </span>
          ) : null}
        </div>
      </div>
    ),
    Progress: ({ props }) => {
      const value = Math.max(0, Math.min(100, props.value));

      return (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{props.label ?? 'Progress'}</span>
            <span className="font-medium text-foreground tabular-nums">
              {value}%
            </span>
          </div>
          <div
            aria-label={props.label ?? 'Progress'}
            aria-valuemax={100}
            aria-valuemin={0}
            aria-valuenow={value}
            className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
            role="progressbar"
          >
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-300"
              style={{ width: `${value}%` }}
            />
          </div>
        </div>
      );
    },
    Separator: () => <Separator className="my-1" />,
    Stack: ({ children, props }) => (
      <div
        className={cn(
          'flex min-w-0',
          props.direction === 'horizontal' ? 'flex-row' : 'flex-col',
          GAP_CLASSES[props.gap ?? 'sm'],
          props.align && ALIGN_CLASSES[props.align],
          props.justify && JUSTIFY_CLASSES[props.justify],
          props.wrap && 'flex-wrap'
        )}
      >
        {children}
      </div>
    ),
    Switch: ({ bindings, emit, props }) => {
      const { inDiffView, inert } = React.useContext(LiveBlockRuntimeContext);
      const [checked, setChecked] = useBoundProp(
        props.checked,
        bindings?.checked
      );

      if (inDiffView) {
        const isChecked = checked ?? false;

        return (
          <div
            className="inline-flex items-center gap-2 text-sm text-foreground"
            data-slot="live-block-switch-readonly"
            data-state={isChecked ? 'checked' : 'unchecked'}
          >
            <span
              aria-hidden="true"
              className={cn(
                'inline-flex h-4 w-7 items-center rounded-full border p-0.5',
                isChecked
                  ? 'justify-end border-primary bg-primary'
                  : 'justify-start border-border bg-muted'
              )}
            >
              <span className="size-3 rounded-full bg-background shadow-xs" />
            </span>
            {props.label ? <span>{props.label}</span> : null}
          </div>
        );
      }

      return (
        <label className="inline-flex items-center gap-2 text-sm">
          <Switch
            checked={checked ?? false}
            disabled={inert}
            onCheckedChange={(next) => {
              setChecked(next);
              emit('change');
            }}
          />
          {props.label}
        </label>
      );
    },
    Table: ({ props }) => (
      <div className="overflow-hidden rounded-md border">
        <Table className="text-xs">
          <TableHeader className="bg-muted/50">
            <TableRow>
              {props.columns.map((column) => (
                <TableHead key={column.key} className="h-8 px-3">
                  {column.label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {props.rows
              .slice(0, MAX_LIVE_BLOCK_REPEAT_ITEMS)
              .map((row, index) => (
                // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Spec rows are read-only display data with no id.
                <TableRow key={index}>
                  {props.columns.map((column) => (
                    <TableCell key={column.key} className="px-3 py-2">
                      {formatCell(row[column.key])}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </div>
    ),
    Tabs: ({ bindings, emit, props }) => {
      const { inDiffView, inert } = React.useContext(LiveBlockRuntimeContext);
      const [value, setValue] = useBoundProp(props.value, bindings?.value);

      if (inDiffView) {
        if (bindings?.value === '/filter') return null;

        const currentValue = value ?? props.options[0]?.value;
        const activeOption =
          props.options.find((option) => option.value === currentValue) ??
          props.options[0];

        if (!activeOption) return null;

        return (
          <span
            className="inline-flex h-7 items-center rounded-full border border-border bg-muted/60 px-2.5 text-xs font-medium text-foreground"
            data-slot="live-block-readonly-tab"
          >
            {activeOption.label}
          </span>
        );
      }

      return (
        <Tabs
          value={value ?? props.options[0]?.value}
          onValueChange={(next) => {
            if (next === null) return;
            setValue(next);
            emit('change');
          }}
        >
          <TabsList className="h-10! rounded-full bg-muted p-0.5 md:h-7!">
            {props.options.map((option) => (
              <TabsTrigger
                key={option.value}
                className="extend-touch-target h-9 rounded-full px-2 text-xs text-neutral-600 data-[selected]:bg-background data-[selected]:text-foreground data-[selected]:shadow-xs data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs md:h-6 md:px-2.5 dark:text-neutral-300 dark:data-[selected]:text-foreground dark:data-[state=active]:text-foreground data-active:bg-background data-active:text-foreground data-active:shadow-xs dark:data-active:text-foreground"
                disabled={inert}
                value={option.value}
              >
                {option.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      );
    },
    Text: ({ props }) => {
      const isBullet = props.content.startsWith('• ');

      return (
        <p
          className={cn(
            'm-0!',
            isBullet
              ? 'flex items-start gap-1.5 text-xs! leading-snug'
              : 'text-sm!',
            props.tone === 'muted'
              ? 'text-muted-foreground!'
              : 'text-foreground!',
            props.tone === 'muted' && !isBullet && 'line-through',
            props.tone === 'strong' && 'leading-none font-medium! tabular-nums'
          )}
          data-bullet={isBullet ? 'true' : undefined}
        >
          {isBullet ? (
            <>
              <span aria-hidden className="shrink-0">
                •
              </span>
              <span className="min-w-0">{props.content.slice(2)}</span>
            </>
          ) : (
            props.content
          )}
        </p>
      );
    },
  },
});

export const liveBlockRegistry: ComponentRegistry = Object.assign(
  Object.create(null) as ComponentRegistry,
  liveBlockDefinition.registry
);
