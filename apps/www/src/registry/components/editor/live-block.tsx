'use client';

import {
  getByPath,
  parseSpecStreamLine,
  type StateModel,
  type StateStore,
} from '@json-render/core';
import {
  type ComponentRegistry,
  defineRegistry,
  JSONUIProvider,
  Renderer,
  type SetState,
  useBoundProp,
} from '@json-render/react';
import {
  LockIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UserIcon,
  UsersIcon,
} from 'lucide-react';
import type { Editor } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { useIsLocked } from 'platejs/lock/react';
import {
  EditorElement,
  type EditorElementProps,
  HistoryPlugin,
  toReactPlugin,
  useEditorReadOnly,
  useEditorSelector,
  useElementSelected,
  usePath,
} from 'platejs/react';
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
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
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

import {
  applySafeLiveBlockSpecPatches,
  BaseLiveBlockPlugin,
  createLiveBlockSpecStream,
  isSafeLiveBlockUrl,
  LIVE_BLOCK_COMPUTED_FUNCTIONS,
  liveBlockCatalog,
  liveBlockDocStateSet,
  liveBlockSessionStateSet,
  type LiveBlockSpec,
  MAX_LIVE_BLOCK_REPEAT_ITEMS,
  mergeLiveBlockState,
  normalizeLiveBlockRecordValue,
  type SanitizeLiveBlockOptions,
  sanitizeLiveBlockSpec,
  sanitizeStatePath,
  setLiveBlockStateByPath,
} from './live-block-engine';

/**
 * Remote image hosts this app trusts. Relative URLs and raster `data:` images
 * always render; any other remote image is dropped until its host is listed.
 */
const TRUSTED_MEDIA_HOSTS: ReadonlySet<string> = new Set<string>();

const allowRemoteMediaUrl = (url: string) =>
  URL.canParse(url) && TRUSTED_MEDIA_HOSTS.has(new URL(url).hostname);

/** Typing into the same field within this window stays one undo step. */
const TEXT_MERGE_MS = 500;

const GAP_CLASSES: Readonly<Record<string, string>> = {
  lg: 'gap-4',
  md: 'gap-3',
  sm: 'gap-2',
  xs: 'gap-1.5',
};

const ALIGN_CLASSES: Readonly<Record<string, string>> = {
  baseline: 'items-baseline',
  center: 'items-center',
  end: 'items-end',
  start: 'items-start',
  stretch: 'items-stretch',
};

const JUSTIFY_CLASSES: Readonly<Record<string, string>> = {
  between: 'justify-between',
  center: 'justify-center',
  end: 'justify-end',
  start: 'justify-start',
};

const GRID_COL_CLASSES: Readonly<Record<number, string>> = {
  1: 'grid-cols-1',
  2: 'grid-cols-1 sm:grid-cols-2',
  3: 'grid-cols-1 sm:grid-cols-3',
  4: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4',
};

const BUTTON_SIZES = {
  default: 'sm',
  icon: 'icon-sm',
  lg: 'default',
  sm: 'xs',
} as const;

const isSameJson = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (
    typeof left !== 'object' ||
    typeof right !== 'object' ||
    left === null ||
    right === null ||
    Array.isArray(left) !== Array.isArray(right)
  ) {
    return false;
  }

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const keys = Object.keys(leftRecord);

  return (
    keys.length === Object.keys(rightRecord).length &&
    keys.every(
      (key) =>
        Object.hasOwn(rightRecord, key) &&
        isSameJson(leftRecord[key], rightRecord[key])
    )
  );
};

const formatCell = (value: unknown) =>
  typeof value === 'string' ||
  typeof value === 'number' ||
  typeof value === 'boolean'
    ? String(value)
    : '';

const isStateRecord = (value: unknown): value is StateModel =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Flatten what an updater changed into JSON Pointer keys. */
const collectChangedPointers = (
  prev: StateModel,
  next: StateModel,
  base: string,
  out: Record<string, unknown>
) => {
  for (const key of new Set([...Object.keys(prev), ...Object.keys(next)])) {
    const before = prev[key];
    const after = next[key];

    if (before === after) continue;

    const pointer = `${base}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`;

    if (isStateRecord(before) && isStateRecord(after)) {
      collectChangedPointers(before, after, pointer, out);
    } else {
      out[pointer] = after;
    }
  }
};

/** Where a live block's state lives and whether this view may write it. */
export type LiveBlockStoreOptions = Readonly<{
  baseState?: StateModel;
  blockId: string;
  editor: Editor;
  /**
   * `write` patches the record set, `local` keeps changes in memory for
   * read-only and propose views, and `inert` drops every write.
   */
  mode: 'inert' | 'local' | 'write';
  /** `document` is shared with collaborators; `session` stays on this device. */
  scope: 'document' | 'session';
  stateVersion?: number;
}>;

/** Controlled json-render store backed by a live block's state record. */
export type LiveBlockStore = StateStore &
  Readonly<{
    key: number;
    notify: () => void;
    setState: SetState;
    setText: (path: string, value: unknown) => void;
  }>;

let liveBlockStoreCount = 0;

/**
 * Create the json-render `StateStore` for one live block. Writes land as
 * flattened JSON Pointer keys on the block's Plite record in one
 * `editor.update`, so every gesture is a single undo step.
 */
export function createLiveBlockStore({
  baseState,
  blockId,
  editor,
  mode,
  scope,
  stateVersion = 1,
}: LiveBlockStoreOptions): LiveBlockStore {
  const recordSet =
    scope === 'session'
      ? liveBlockSessionStateSet.name
      : liveBlockDocStateSet.name;
  const listeners = new Set<() => void>();
  let overlay: Record<string, unknown> = {};
  let cache:
    | Readonly<{
        overlay: Record<string, unknown>;
        record: unknown;
        snapshot: StateModel;
      }>
    | undefined;
  let lastText: Readonly<{ at: number; path: string }> | undefined;

  const getSnapshot = (): StateModel => {
    const record = blockId
      ? editor.read.records.get(recordSet, blockId)
      : undefined;

    if (
      cache &&
      cache.overlay === overlay &&
      isSameJson(cache.record, record)
    ) {
      return cache.snapshot;
    }

    const shared = mergeLiveBlockState(baseState, record, stateVersion);
    const snapshot = mergeLiveBlockState(
      shared,
      { ...overlay, $v: stateVersion },
      stateVersion
    );

    cache = { overlay, record, snapshot };

    return snapshot;
  };

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const write = (
    updates: Readonly<Record<string, unknown>>,
    textPath?: string
  ) => {
    if (mode === 'inert' || !blockId) return;

    const current = getSnapshot();
    const changes: Record<string, unknown> = {};
    const unset: string[] = [];

    for (const [rawPath, rawValue] of Object.entries(updates)) {
      const path = sanitizeStatePath(rawPath);

      if (!path) continue;

      const value = normalizeLiveBlockRecordValue(rawValue);

      if (value === undefined) {
        if (getByPath(current, path) !== undefined) unset.push(path);
      } else if (!isSameJson(getByPath(current, path), value)) {
        changes[path] = value;
      }
    }

    if (Object.keys(changes).length === 0 && unset.length === 0) return;

    if (mode === 'local' || editor.read.view.isReadOnly()) {
      overlay = Object.fromEntries(
        Object.entries({ ...overlay, ...changes }).filter(
          ([path]) => !unset.includes(path)
        )
      );
      notify();
      return;
    }

    const now = Date.now();
    const mergeText =
      textPath !== undefined &&
      lastText?.path === textPath &&
      now - lastText.at < TEXT_MERGE_MS;

    lastText = textPath === undefined ? undefined : { at: now, path: textPath };

    editor.update((tx) => {
      if (editor.plugin(HistoryPlugin).installed) {
        if (mergeText) {
          tx.history.merge();
        } else {
          tx.history.newBatch();
        }
      }
      if (!tx.records.has(recordSet, blockId)) {
        tx.records.put(recordSet, blockId, { $v: stateVersion });
      }
      tx.records.patch(recordSet, blockId, { set: changes, unset });
    });
    notify();
  };

  liveBlockStoreCount += 1;

  return {
    get: (path) => getByPath(getSnapshot(), path),
    getServerSnapshot: getSnapshot,
    getSnapshot,
    key: liveBlockStoreCount,
    notify,
    set: (path, value) => write({ [path]: value }),
    setState: (updater) => {
      const prev = getSnapshot();
      const updates: Record<string, unknown> = {};

      collectChangedPointers(prev, updater(prev), '', updates);
      write(updates);
    },
    setText: (path, value) => {
      const safePath = sanitizeStatePath(path);

      if (safePath) write({ [safePath]: value }, safePath);
    },
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    update: (updates) => write(updates),
  };
}

const LiveBlockRuntimeContext = React.createContext<
  Readonly<{ inert: boolean; store: LiveBlockStore | null }>
>({ inert: true, store: null });

const ignoreNavigation = () => {};

const setAt =
  (path: string, value: unknown) =>
  (prev: StateModel): StateModel =>
    setLiveBlockStateByPath(prev, path, value);

const liveBlockDefinition = defineRegistry(liveBlockCatalog, {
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
      const { inert } = React.useContext(LiveBlockRuntimeContext);

      return (
        <Button
          aria-pressed={props.active}
          className="shadow-none"
          disabled={inert || props.disabled}
          size={BUTTON_SIZES[props.size ?? 'sm']}
          type="button"
          variant={props.variant ?? (props.active ? 'default' : 'outline')}
          onClick={() => emit('press')}
        >
          {props.label}
        </Button>
      );
    },
    Card: ({ children, props }) => (
      <Card
        className={cn(
          'gap-2 py-3.5 shadow-xs transition-colors',
          props.active && 'border-primary ring-1 ring-primary/30',
          props.highlighted && !props.active && 'border-foreground/30'
        )}
        data-state={props.active ? 'active' : 'idle'}
      >
        {props.title || props.description ? (
          <CardHeader className="gap-0.5 px-3.5">
            {props.title ? (
              <CardTitle className="text-sm">{props.title}</CardTitle>
            ) : null}
            {props.description ? (
              <CardDescription className="text-xs">
                {props.description}
              </CardDescription>
            ) : null}
          </CardHeader>
        ) : null}
        <CardContent className="flex flex-col gap-2 px-3.5">
          {children}
        </CardContent>
      </Card>
    ),
    CardContent: ({ children }) => (
      <div className="flex flex-col gap-2">{children}</div>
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
          GRID_COL_CLASSES[props.columns ?? 2],
          GAP_CLASSES[props.gap ?? 'sm']
        )}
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
      const { inert, store } = React.useContext(LiveBlockRuntimeContext);
      const id = React.useId();
      const path = bindings?.value;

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
            className="h-8 text-sm"
            disabled={inert}
            id={id}
            inputMode={props.type === 'number' ? 'numeric' : undefined}
            placeholder={props.placeholder}
            type={props.type ?? 'text'}
            value={props.value ?? ''}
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
          className="text-sm font-medium text-primary underline underline-offset-4"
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
        <span className="text-xs text-muted-foreground">{props.label}</span>
        <div className="flex flex-wrap items-baseline gap-x-1.5">
          <span className="text-xl font-semibold tracking-tight tabular-nums">
            {props.value}
          </span>
          {props.caption ? (
            <span className="text-xs text-muted-foreground">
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
      const { inert } = React.useContext(LiveBlockRuntimeContext);
      const [checked, setChecked] = useBoundProp(
        props.checked,
        bindings?.checked
      );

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
      const { inert } = React.useContext(LiveBlockRuntimeContext);
      const [value, setValue] = useBoundProp(props.value, bindings?.value);

      return (
        <Tabs
          value={value ?? props.options[0]?.value}
          onValueChange={(next) => {
            setValue(next);
            emit('change');
          }}
        >
          <TabsList className="h-8">
            {props.options.map((option) => (
              <TabsTrigger
                key={option.value}
                className="px-2.5 text-xs"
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
    Text: ({ props }) => (
      <p
        className={cn(
          'text-sm',
          props.tone === 'muted' && 'text-xs text-muted-foreground',
          props.tone === 'strong' && 'font-medium'
        )}
      >
        {props.content}
      </p>
    ),
  },
});

const liveBlockRegistry: ComponentRegistry = Object.assign(
  Object.create(null) as ComponentRegistry,
  liveBlockDefinition.registry
);

/**
 * Apply one JSONL SpecStream line (an RFC 6902 patch) to a live block spec.
 * Returns `null` when the line is not a safe patch or the result does not
 * sanitize, so callers keep the previous spec.
 */
export function applyLiveBlockSpecStreamLine(
  spec: LiveBlockSpec,
  line: string,
  options?: SanitizeLiveBlockOptions
): LiveBlockSpec | null {
  const patch = parseSpecStreamLine(line);

  return patch ? applySafeLiveBlockSpecPatches(spec, [patch], options) : null;
}

/**
 * Stateful progressive JSONL SpecStream reader for multi-line RFC 6902 patch
 * streams where elements are added on one line and attached on the next.
 */
export function createLiveBlockJsonlStream(
  initialSpec: LiveBlockSpec,
  options?: SanitizeLiveBlockOptions
) {
  const stream = createLiveBlockSpecStream(initialSpec, options);

  return {
    pushLine: (line: string): LiveBlockSpec | null => {
      const patch = parseSpecStreamLine(line);

      return patch ? stream.pushPatch(patch) : null;
    },
  };
}

const pillClass =
  'inline-flex h-6 items-center gap-1 rounded-full border bg-muted/60 px-2 text-[11px] font-medium text-muted-foreground';

/** Interactive `liveBlock` element rendered from its sanitized spec. */
export function LiveBlockElement(
  props: EditorElementProps<typeof BaseLiveBlockPlugin>
) {
  const { editor, element } = props;
  const path = usePath();
  const readOnly = useEditorReadOnly();
  const locked = useIsLocked(path);
  const selected = useElementSelected({ mode: 'node' });
  const proposing = useEditorSelector(
    (current) => {
      const authored = current.plugin(AuthoredPlugin);

      if (!authored.installed) return false;

      const view = authored.read.view();

      return 'intent' in view && view.intent === 'propose';
    },
    { dependsOn: 'authored' }
  );
  const pending = useEditorSelector(
    (current) => {
      const authored = current.plugin(AuthoredPlugin);

      return (
        authored.installed &&
        authored.read
          .reviewOf(element)
          .marks.some((mark) => mark.kind === 'insert')
      );
    },
    { dependsOn: 'authored' }
  );

  const blockId = typeof element.id === 'string' ? element.id : '';
  const stateMode = element.stateMode === 'local' ? 'local' : 'document';
  const stateVersion =
    typeof element.stateVersion === 'number' ? element.stateVersion : 1;
  const scope = locked || stateMode === 'local' ? 'session' : 'document';
  const mode = pending ? 'inert' : readOnly || proposing ? 'local' : 'write';
  const canEdit = mode === 'write';
  const recordSet =
    scope === 'session'
      ? liveBlockSessionStateSet.name
      : liveBlockDocStateSet.name;

  // Re-render and notify json-render's external store when this block's record
  // changes through undo, redo, or a peer.
  const liveRecord = useEditorSelector(
    (current) => current.read.records.get(recordSet, blockId),
    {
      dependsOn: { id: blockId, recordSet },
    }
  );

  const spec = React.useMemo(
    () => sanitizeLiveBlockSpec(element.spec, { allowRemoteMediaUrl }),
    [element.spec]
  );
  const store = React.useMemo(
    () =>
      createLiveBlockStore({
        baseState: spec?.state,
        blockId,
        editor,
        mode,
        scope,
        stateVersion,
      }),
    [blockId, editor, mode, scope, spec, stateVersion]
  );

  React.useLayoutEffect(() => {
    store.notify();
  }, [liveRecord, store]);
  const handlers = React.useMemo(
    () => liveBlockDefinition.handlers(() => store.setState, store.getSnapshot),
    [store]
  );
  const runtime = React.useMemo(
    () => ({ inert: mode === 'inert', store }),
    [mode, store]
  );
  const title = spec?.title || element.title || 'Live block';

  return (
    <EditorElement {...props} className="my-3">
      <div
        aria-disabled={pending || undefined}
        className={cn(
          'group/live-block rounded-xl border bg-card text-card-foreground shadow-xs transition-shadow',
          selected && 'ring-2 ring-ring/40',
          pending && 'pointer-events-none opacity-80'
        )}
        contentEditable={false}
        data-live-block-id={blockId || undefined}
        data-live-block-mode={stateMode}
        data-slot="live-block"
        data-state={pending ? 'pending' : mode}
      >
        <div className="flex items-start justify-between gap-2 border-b px-3 py-2.5 sm:px-4">
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">{title}</div>
            {spec?.subtitle ? (
              <div className="truncate text-xs text-muted-foreground">
                {spec.subtitle}
              </div>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            {pending ? (
              <span className={pillClass}>Pending suggestion</span>
            ) : locked ? (
              <span className={pillClass}>
                <LockIcon className="size-3" />
                Locked · Personal
              </span>
            ) : canEdit ? (
              <Button
                className="h-6 gap-1 rounded-full px-2 text-[11px] text-muted-foreground"
                size="xs"
                title={
                  stateMode === 'document'
                    ? 'Everyone sees the same values. Switch to keep changes on this device.'
                    : 'Changes stay on this device. Switch to share them.'
                }
                type="button"
                variant="ghost"
                onClick={() =>
                  editor.update((tx) =>
                    tx.nodes.set(
                      {
                        stateMode:
                          stateMode === 'document' ? 'local' : 'document',
                      },
                      { at: element }
                    )
                  )
                }
              >
                {stateMode === 'document' ? (
                  <UsersIcon className="size-3" />
                ) : (
                  <UserIcon className="size-3" />
                )}
                {stateMode === 'document' ? 'Collaborative' : 'Personal'}
              </Button>
            ) : (
              <span className={pillClass}>
                {stateMode === 'document' ? 'Collaborative' : 'Personal'}
              </span>
            )}
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  aria-label="How this block stays safe"
                  className="size-6 rounded-full text-muted-foreground"
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                >
                  <ShieldCheckIcon className="size-3.5" />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-64 p-3 text-xs">
                <div className="mb-1 flex items-center gap-1.5 font-semibold">
                  <ShieldCheckIcon className="size-3.5 text-primary" />
                  CSP-safe
                </div>
                <p className="text-muted-foreground">
                  Rendered from a sanitized JSON spec: allowlisted components,
                  checked URLs, and no scripts or eval. Values save to the
                  document, so undo and collaboration just work.
                </p>
              </PopoverContent>
            </Popover>
            {canEdit && !locked ? (
              <Button
                aria-label="Remove block"
                className="size-6 rounded-full text-muted-foreground opacity-0 group-focus-within/live-block:opacity-100 group-hover/live-block:opacity-100 focus-visible:opacity-100 max-sm:opacity-100"
                size="icon-xs"
                type="button"
                variant="ghost"
                onClick={() =>
                  editor.update((tx) => tx.nodes.remove({ at: element }))
                }
              >
                <Trash2Icon className="size-3.5" />
              </Button>
            ) : null}
          </div>
        </div>
        <div className="p-3 sm:p-4">
          {spec ? (
            <LiveBlockRuntimeContext.Provider value={runtime}>
              <JSONUIProvider
                key={store.key}
                functions={LIVE_BLOCK_COMPUTED_FUNCTIONS}
                handlers={handlers}
                navigate={ignoreNavigation}
                registry={liveBlockRegistry}
                store={store}
              >
                <Renderer registry={liveBlockRegistry} spec={spec} />
              </JSONUIProvider>
            </LiveBlockRuntimeContext.Provider>
          ) : (
            <p className="text-xs text-muted-foreground">
              This block’s spec did not validate, so nothing renders.
            </p>
          )}
        </div>
      </div>
      {props.children}
    </EditorElement>
  );
}

/** React descriptor for `liveBlock`, rendered by `LiveBlockElement`. */
export const LiveBlockPlugin = toReactPlugin(BaseLiveBlockPlugin).configure({
  component: LiveBlockElement,
});

export const LiveBlockKit = [LiveBlockPlugin];
