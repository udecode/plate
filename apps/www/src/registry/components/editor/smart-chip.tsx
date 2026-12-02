'use client';

import { cn } from 'cn';
import {
  BanIcon,
  CheckCheckIcon,
  CheckIcon,
  Code2Icon,
  ExternalLinkIcon,
  Link2Icon,
  Loader2Icon,
  LockIcon,
  RefreshCwIcon,
  SparklesIcon,
  TriangleAlertIcon,
  UnlinkIcon,
  UsersIcon,
} from 'lucide-react';
import {
  type Editor,
  type Path,
  BaseLinkPlugin,
  createEditorView,
  getLinkHref,
  IS_APPLE,
  NodeApi,
  PathApi,
  SelectionApi,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseLockPlugin } from 'platejs/lock';
import {
  type EditableSiblingProps,
  type EditorElementProps,
  EditorElement,
  toReactPlugin,
  useEditor,
  useEditorFocused,
  useEditorReadOnly,
  useEditorSelector,
  useElementSelected,
  usePath,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import {
  InlineCombobox,
  InlineComboboxContent,
  InlineComboboxEmpty,
  InlineComboboxGroup,
  InlineComboboxGroupLabel,
  InlineComboboxItem,
  rankOptions,
  useInlineComboboxQuery,
} from '@/registry/components/editor/inline-combobox';
import { useMounted } from '@/registry/hooks/use-mounted';

import {
  type ParsedSmartChipUrl,
  type SmartChipCiState,
  type SmartChipProviderId,
  type SmartChipResolution,
  type SmartChipStatusTone,
  parseSmartChipUrl,
} from './smart-chip-engine';
import {
  BaseSmartChipPlugin,
  SMART_CHIP_TYPE,
  SmartChipRules,
} from './smart-chip-plugin';

const HOVER_OPEN_DELAY = 150;
const HOVER_CLOSE_DELAY = 200;
const DEFAULT_BATCH_WINDOW_MS = 16;
const DEFAULT_STALE_MS = 60_000;

export const SmartChipPlugin = toReactPlugin(BaseSmartChipPlugin);

export type SmartChipBatchRequest = Readonly<{
  appearance: 'card' | 'inline';
  urls: readonly string[];
  viewerKey: string;
}>;

export type SmartChipBatchResolver = (
  request: SmartChipBatchRequest,
  signal: AbortSignal
) => Promise<Readonly<Record<string, SmartChipResolution>>>;

export type SmartChipStoreOptions = Readonly<{
  batchWindowMs?: number;
  resolveBatch: SmartChipBatchResolver;
  staleTimeMs?: number;
  viewerKey?: string;
}>;

export type SmartChipStore = Readonly<{
  ensureResolved: (url: string, appearance?: 'card' | 'inline') => void;
  getResolution: (url: string) => SmartChipResolution;
  getViewerKey: () => string;
  invalidate: (url?: string) => void;
  refresh: (url: string, appearance?: 'card' | 'inline') => void;
  setViewerKey: (nextViewerKey: string) => void;
  subscribe: (url: string, listener: () => void) => () => void;
}>;

const IDLE_RESOLUTION: SmartChipResolution = { status: 'idle' };

/**
 * Out-of-band, viewer-session-keyed client store with domain-batched
 * resolution, in-flight deduplication, and stale-viewer-generation rejection.
 */
export function createSmartChipStore(
  options: SmartChipStoreOptions
): SmartChipStore {
  const batchWindowMs = options.batchWindowMs ?? DEFAULT_BATCH_WINDOW_MS;
  const staleTimeMs = options.staleTimeMs ?? DEFAULT_STALE_MS;

  let viewerKey = options.viewerKey ?? 'default';
  let viewerGeneration = 0;

  const entries = new Map<string, SmartChipResolution>();
  const listeners = new Map<string, Set<() => void>>();
  const urlTokens = new Map<string, number>();
  const urlBatchController = new Map<string, AbortController>();
  const batchMembers = new Map<AbortController, Set<string>>();
  const pendingUrls = new Map<string, 'card' | 'inline'>();
  const pendingCardUpgrades = new Set<string>();
  const maxBatchSize = 25;
  let nextUrlToken = 0;
  let batchTimer: ReturnType<typeof setTimeout> | undefined;

  const notifyUrl = (url: string) => {
    const bucket = listeners.get(url);
    if (!bucket) return;
    for (const listener of [...bucket]) {
      listener();
    }
  };

  const notifyAll = () => {
    const allListeners = new Set<() => void>();
    for (const bucket of listeners.values()) {
      for (const listener of bucket) {
        allListeners.add(listener);
      }
    }
    for (const listener of allListeners) {
      listener();
    }
  };

  const detachUrlFromBatch = (url: string) => {
    const controller = urlBatchController.get(url);
    if (!controller) return;
    urlBatchController.delete(url);
    const members = batchMembers.get(controller);
    if (members) {
      members.delete(url);
      if (members.size === 0) {
        batchMembers.delete(controller);
        controller.abort();
      }
    }
  };

  const abortAllInflight = () => {
    if (batchTimer !== undefined) {
      clearTimeout(batchTimer);
      batchTimer = undefined;
    }
    pendingUrls.clear();
    pendingCardUpgrades.clear();
    for (const controller of batchMembers.keys()) {
      controller.abort();
    }
    batchMembers.clear();
    urlBatchController.clear();
  };

  const flushBatch = () => {
    batchTimer = undefined;
    if (pendingUrls.size === 0) return;

    const batchGeneration = viewerGeneration;
    const grouped = new Map<
      string,
      { appearance: 'card' | 'inline'; urls: string[] }
    >();

    for (const [url, appearance] of pendingUrls.entries()) {
      const parsed = parseSmartChipUrl(url);
      const groupKey = `${parsed?.provider ?? 'other'}:${appearance}`;
      const existing = grouped.get(groupKey);
      if (existing) {
        existing.urls.push(url);
      } else {
        grouped.set(groupKey, { appearance, urls: [url] });
      }
    }
    pendingUrls.clear();

    for (const group of grouped.values()) {
      for (let i = 0; i < group.urls.length; i += maxBatchSize) {
        const chunkUrls = group.urls.slice(i, i + maxBatchSize);
        const controller = new AbortController();
        const members = new Set<string>(chunkUrls);
        batchMembers.set(controller, members);

        const chunkTokens = new Map<string, number>();
        const loadingNotifies: string[] = [];

        for (const url of chunkUrls) {
          detachUrlFromBatch(url);
          nextUrlToken += 1;
          urlTokens.set(url, nextUrlToken);
          chunkTokens.set(url, nextUrlToken);
          urlBatchController.set(url, controller);
          const current = entries.get(url);
          if (
            !current ||
            current.status === 'idle' ||
            current.status === 'error'
          ) {
            entries.set(url, { status: 'loading' });
            loadingNotifies.push(url);
          }
        }

        for (const url of loadingNotifies) {
          notifyUrl(url);
        }

        void options
          .resolveBatch(
            {
              appearance: group.appearance,
              urls: chunkUrls,
              viewerKey,
            },
            controller.signal
          )
          .then((results) => {
            batchMembers.delete(controller);
            const updated: string[] = [];
            for (const url of chunkUrls) {
              if (urlBatchController.get(url) === controller) {
                urlBatchController.delete(url);
              }
              if (
                batchGeneration !== viewerGeneration ||
                urlTokens.get(url) !== chunkTokens.get(url)
              ) {
                continue;
              }
              const next = results[url] ?? { status: 'unavailable' as const };
              entries.set(url, next);
              updated.push(url);
              if (
                pendingCardUpgrades.delete(url) &&
                next.status === 'resolved' &&
                next.appearance !== 'card'
              ) {
                scheduleUrl(url, 'card');
              }
            }
            for (const url of updated) {
              notifyUrl(url);
            }
          })
          .catch(() => {
            batchMembers.delete(controller);
            const updated: string[] = [];
            for (const url of chunkUrls) {
              if (urlBatchController.get(url) === controller) {
                urlBatchController.delete(url);
              }
              pendingCardUpgrades.delete(url);
              if (
                batchGeneration !== viewerGeneration ||
                urlTokens.get(url) !== chunkTokens.get(url)
              ) {
                continue;
              }
              entries.set(url, {
                code: 'upstream_error',
                retryable: true,
                status: 'error',
              });
              updated.push(url);
            }
            for (const url of updated) {
              notifyUrl(url);
            }
          });
      }
    }
  };

  const scheduleUrl = (url: string, appearance: 'card' | 'inline') => {
    const existing = pendingUrls.get(url);
    if (existing !== 'card') {
      pendingUrls.set(url, appearance);
    }
    if (batchTimer === undefined) {
      batchTimer = setTimeout(flushBatch, batchWindowMs);
    }
  };

  const rescheduleSubscribedUrls = () => {
    for (const url of listeners.keys()) {
      if (parseSmartChipUrl(url)) {
        scheduleUrl(url, 'inline');
      }
    }
  };

  return {
    ensureResolved: (url, appearance = 'inline') => {
      if (!parseSmartChipUrl(url)) return;
      const current = entries.get(url);
      const isFresh =
        current?.status === 'resolved' &&
        (current.appearance === 'card' || appearance === 'inline') &&
        Date.now() - current.fetchedAt < staleTimeMs;

      if (current?.status === 'loading') {
        if (appearance === 'card') {
          if (pendingUrls.has(url)) {
            pendingUrls.set(url, 'card');
          } else {
            pendingCardUpgrades.add(url);
          }
        }
        return;
      }

      if (
        isFresh ||
        current?.status === 'unauthorized' ||
        current?.status === 'unavailable' ||
        current?.status === 'error'
      ) {
        return;
      }

      scheduleUrl(url, appearance);
    },
    getResolution: (url) => entries.get(url) ?? IDLE_RESOLUTION,
    getViewerKey: () => viewerKey,
    invalidate: (url) => {
      if (url) {
        pendingUrls.delete(url);
        pendingCardUpgrades.delete(url);
        nextUrlToken += 1;
        urlTokens.set(url, nextUrlToken);
        detachUrlFromBatch(url);
        entries.delete(url);
        if (listeners.has(url) && parseSmartChipUrl(url)) {
          scheduleUrl(url, 'inline');
        }
        notifyUrl(url);
        return;
      }
      viewerGeneration += 1;
      abortAllInflight();
      entries.clear();
      rescheduleSubscribedUrls();
      notifyAll();
    },
    refresh: (url, appearance = 'card') => {
      if (!parseSmartChipUrl(url)) return;
      pendingUrls.delete(url);
      pendingCardUpgrades.delete(url);
      nextUrlToken += 1;
      urlTokens.set(url, nextUrlToken);
      detachUrlFromBatch(url);
      entries.set(url, { status: 'loading' });
      notifyUrl(url);
      scheduleUrl(url, appearance);
    },
    setViewerKey: (nextViewerKey) => {
      if (nextViewerKey === viewerKey) return;
      viewerKey = nextViewerKey;
      viewerGeneration += 1;
      abortAllInflight();
      entries.clear();
      rescheduleSubscribedUrls();
      notifyAll();
    },
    subscribe: (url, listener) => {
      let bucket = listeners.get(url);
      if (!bucket) {
        bucket = new Set();
        listeners.set(url, bucket);
      }
      bucket.add(listener);
      return () => {
        bucket?.delete(listener);
        if (bucket && bucket.size === 0) {
          listeners.delete(url);
        }
      };
    },
  };
}

type SmartChipContextValue = Readonly<{
  onConnectProvider?: (provider: SmartChipProviderId) => void;
  store: SmartChipStore;
}>;

const SmartChipContext = React.createContext<SmartChipContextValue | null>(
  null
);

export function SmartChipProvider({
  children,
  onConnectProvider,
  store,
}: Readonly<{
  children: React.ReactNode;
  onConnectProvider?: (provider: SmartChipProviderId) => void;
  store: SmartChipStore;
}>) {
  const value = React.useMemo(
    () => ({ onConnectProvider, store }),
    [onConnectProvider, store]
  );

  return (
    <SmartChipContext.Provider value={value}>
      {children}
    </SmartChipContext.Provider>
  );
}

function canMutateAt(editor: Editor, at: Path, root?: string): boolean {
  if (editor.read.view.isReadOnly()) return false;

  const lock = editor.plugin(BaseLockPlugin);
  const rootedAt = root ? { offset: 0, path: [...at, 0], root } : at;
  if (lock.installed && lock.read.isLocked(rootedAt)) return false;

  const authored = editor.plugin(AuthoredPlugin);
  if (authored.installed) {
    const view = authored.read.view();
    if (view.intent === 'propose') return false;
    if (
      'projection' in view &&
      view.projection !== undefined &&
      view.projection !== 'working'
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Converts a plain `link` node at `at` (or the current caret) into a
 * `smartChip` when its destination is a supported GitHub, Linear, or HubSpot URL.
 */
export function convertLinkToSmartChip(
  editor: Editor,
  at?: Path,
  explicitRoot?: string
): boolean {
  const linkPlugin = editor.plugin(BaseLinkPlugin);
  if (!linkPlugin.installed) return false;

  const selection = editor.read.selection();
  const root = explicitRoot ?? (at ? undefined : SelectionApi.root(selection));
  const view = root ? createEditorView(editor, { root }) : editor;
  const lookupAt = at ?? selection?.anchor;
  if (!lookupAt) return false;

  const linkEntry =
    (at ? view.read.nodes.get(at, { type: BaseLinkPlugin }) : undefined) ??
    view.read.nodes.above({
      at: lookupAt,
      type: BaseLinkPlugin,
    });
  if (!linkEntry) return false;

  const [linkNode, linkPath] = linkEntry;
  if (!canMutateAt(editor, linkPath, root)) return false;

  const parsed =
    typeof linkNode.url === 'string' ? parseSmartChipUrl(linkNode.url) : null;
  if (!parsed) return false;

  view.update((tx) => {
    tx.nodes.remove({ at: linkPath });
    tx.nodes.insert(
      {
        children: [{ text: '' }],
        type: SMART_CHIP_TYPE,
        url: parsed.canonicalUrl,
      },
      { at: linkPath }
    );
    const afterPoint = tx.points.after(linkPath);
    if (afterPoint) {
      tx.selection.set(afterPoint);
    }
  });

  return true;
}

/**
 * Converts a `smartChip` node at `at` (or the current caret) back into a plain
 * `link` element, falling back to plain URL text when `BaseLinkPlugin` is not installed.
 * Leaves the chip intact and returns `false` if the link plugin refuses the URL.
 */
export function convertSmartChipToLink(
  editor: Editor,
  at?: Path,
  explicitRoot?: string
): boolean {
  const selection = editor.read.selection();
  const root = explicitRoot ?? (at ? undefined : SelectionApi.root(selection));
  const view = root ? createEditorView(editor, { root }) : editor;
  const chipEntry = at
    ? view.read.nodes.get(at, { type: BaseSmartChipPlugin })
    : selection
      ? view.read.nodes.above({
          at: selection.anchor,
          type: BaseSmartChipPlugin,
        })
      : undefined;

  if (!chipEntry) return false;

  const [chipNode, chipPath] = chipEntry;
  if (!canMutateAt(editor, chipPath, root)) return false;

  const { url } = chipNode;
  const parsed = parseSmartChipUrl(url);
  const label = parsed?.fallbackLabel ?? url;
  const linkPlugin = editor.plugin(BaseLinkPlugin);
  const chipLeaf = chipNode.children[0];
  const preservedMarks: Record<string, boolean> = {};
  if (chipLeaf && typeof chipLeaf === 'object') {
    for (const [key, val] of Object.entries(chipLeaf)) {
      if (key !== 'text' && typeof val === 'boolean') {
        preservedMarks[key] = val;
      }
    }
  }

  let converted = false;
  view.update((tx) => {
    if (linkPlugin.installed) {
      const afterPoint = tx.points.after(chipPath);
      if (!afterPoint) return;
      const result = tx.plugin(BaseLinkPlugin).upsert({
        at: afterPoint,
        text: label,
        url,
      });
      if (result === undefined) return;
      tx.nodes.remove({ at: chipPath });
      const candidatePaths = [chipPath, PathApi.next(chipPath)];
      for (const candidatePath of candidatePaths) {
        const insertedLink = tx.nodes.get(candidatePath, {
          type: BaseLinkPlugin,
        });
        if (insertedLink && insertedLink[0].url === url) {
          const [, insertedLinkPath] = insertedLink;
          tx.nodes.replaceChildren([{ ...preservedMarks, text: label }], {
            at: insertedLinkPath,
          });
          break;
        }
      }
      converted = true;
      return;
    }

    tx.nodes.remove({ at: chipPath });
    tx.nodes.insert({ ...preservedMarks, text: url }, { at: chipPath });
    converted = true;
  });

  return converted;
}

function renderProviderIcon(parsed: ParsedSmartChipUrl | null) {
  switch (parsed?.provider) {
    case 'github': {
      return parsed.kind === 'github-pr' ? (
        <Code2Icon className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
      ) : (
        <TriangleAlertIcon className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
      );
    }
    case 'linear': {
      return (
        <SparklesIcon className="size-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
      );
    }
    case 'hubspot': {
      return (
        <UsersIcon className="size-3.5 shrink-0 text-orange-600 dark:text-orange-400" />
      );
    }
    default: {
      return <Link2Icon className="size-3.5 shrink-0 text-muted-foreground" />;
    }
  }
}

function statusPillClasses(tone: SmartChipStatusTone): string {
  switch (tone) {
    case 'merged': {
      return 'bg-purple-500/15 text-purple-700 dark:text-purple-300';
    }
    case 'done':
    case 'open': {
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
    }
    case 'in_progress': {
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300';
    }
    case 'blocked':
    case 'closed': {
      return 'bg-rose-500/15 text-rose-700 dark:text-rose-300';
    }
    default: {
      return 'bg-muted text-muted-foreground';
    }
  }
}

function renderCiBadge(state: SmartChipCiState, label?: string) {
  switch (state) {
    case 'passing': {
      return (
        <span
          className="inline-flex items-center gap-0.5 text-xs font-medium text-emerald-600 dark:text-emerald-400"
          data-ci-state="passing"
          title={label ?? 'CI passing'}
        >
          <CheckIcon className="size-3" />
          <span className="sr-only">{label ?? 'CI passing'}</span>
        </span>
      );
    }
    case 'failing': {
      return (
        <span
          className="inline-flex items-center gap-0.5 text-xs font-medium text-rose-600 dark:text-rose-400"
          data-ci-state="failing"
          title={label ?? 'CI failing'}
        >
          <BanIcon className="size-3" />
          <span className="sr-only">{label ?? 'CI failing'}</span>
        </span>
      );
    }
    case 'pending': {
      return (
        <span
          className="inline-flex items-center gap-0.5 text-xs font-medium text-amber-600 dark:text-amber-400"
          data-ci-state="pending"
          title={label ?? 'CI pending'}
        >
          <Loader2Icon className="size-3" />
          <span className="sr-only">{label ?? 'CI pending'}</span>
        </span>
      );
    }
    default: {
      return null;
    }
  }
}

export function SmartChipElement(
  props: EditorElementProps<typeof SmartChipPlugin>
) {
  const { element } = props;
  const editor = useEditor();
  const path = usePath();
  const selected = useElementSelected();
  const focused = useEditorFocused();
  const readOnly = useEditorReadOnly();
  const mounted = useMounted();
  const context = React.useContext(SmartChipContext);

  const parsed = parseSmartChipUrl(element.url);
  const fallbackLabel = parsed?.fallbackLabel ?? element.url;
  const href = getLinkHref(element.url, { allowedSchemes: ['https'] });
  const leaf = element.children[0] ?? { text: '' };
  const hasUnderline = leaf.underline === true;
  const hasStrikethrough = leaf.strikethrough === true;

  const resolution = React.useSyncExternalStore(
    React.useCallback(
      (listener) =>
        context ? context.store.subscribe(element.url, listener) : () => {},
      [context, element.url]
    ),
    () =>
      context ? context.store.getResolution(element.url) : IDLE_RESOLUTION,
    () => IDLE_RESOLUTION
  );

  React.useEffect(() => {
    context?.store.ensureResolved(element.url, 'inline');
  }, [context, element.url, resolution.status]);

  const [open, setOpen] = React.useState(false);
  const [anchor, setAnchor] = React.useState<HTMLButtonElement | null>(null);
  const hoverTimerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  );

  const clearHoverTimer = () => {
    if (hoverTimerRef.current !== undefined) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = undefined;
    }
  };

  React.useEffect(
    () => () => {
      if (hoverTimerRef.current !== undefined) {
        clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = undefined;
      }
    },
    []
  );

  const handlePointerEnter = () => {
    clearHoverTimer();
    hoverTimerRef.current = setTimeout(() => {
      setOpen(true);
      context?.store.ensureResolved(element.url, 'card');
    }, HOVER_OPEN_DELAY);
  };

  const handlePointerLeave = () => {
    clearHoverTimer();
    hoverTimerRef.current = setTimeout(() => {
      setOpen(false);
    }, HOVER_CLOSE_DELAY);
  };

  const resolvedData =
    resolution.status === 'resolved' ? resolution.data : undefined;
  const primaryText = resolvedData?.title ?? fallbackLabel;

  const chipBody = (
    <button
      ref={setAnchor}
      aria-expanded={open}
      aria-haspopup="dialog"
      className={cn(
        'inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md border border-border bg-muted/60 px-1.5 py-0.5 align-baseline text-xs leading-tight text-foreground transition-colors hover:bg-muted',
        selected && focused && 'ring-2 ring-ring',
        leaf.bold === true && 'font-bold',
        leaf.italic === true && 'italic',
        hasUnderline && hasStrikethrough
          ? '[text-decoration-line:underline_line-through]'
          : cn(hasUnderline && 'underline', hasStrikethrough && 'line-through')
      )}
      data-slot="smart-chip-pill"
      data-state={resolution.status}
      onClick={(event) => {
        event.preventDefault();
        if ((event.metaKey || event.ctrlKey) && href) {
          window.open(href, '_blank', 'noopener,noreferrer');
          return;
        }
        setOpen((prev) => {
          const next = !prev;
          if (next) {
            context?.store.ensureResolved(element.url, 'card');
          }
          return next;
        });
      }}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      type="button"
    >
      {mounted && IS_APPLE ? props.children : null}
      {resolution.status === 'resolved' &&
      resolvedData?.status?.tone === 'merged' &&
      parsed?.kind === 'github-pr' ? (
        <CheckCheckIcon className="size-3.5 shrink-0 text-purple-600 dark:text-purple-400" />
      ) : (
        renderProviderIcon(parsed)
      )}

      <span className="max-w-[240px] truncate font-medium">{primaryText}</span>

      {resolvedData?.status && (
        <span
          className={cn(
            'rounded px-1 py-0.5 text-xs font-semibold leading-none',
            statusPillClasses(resolvedData.status.tone)
          )}
          data-slot="smart-chip-status"
        >
          {resolvedData.status.label}
        </span>
      )}

      {resolvedData?.assignee && (
        <span
          className="hidden text-xs text-muted-foreground sm:inline"
          data-slot="smart-chip-assignee"
        >
          {resolvedData.assignee.name}
        </span>
      )}

      {resolvedData?.ci &&
        renderCiBadge(resolvedData.ci.state, resolvedData.ci.label)}

      {resolvedData?.amount && (
        <span
          className="rounded bg-orange-500/15 px-1 py-0.5 text-xs font-semibold text-orange-700 dark:text-orange-300"
          data-slot="smart-chip-amount"
        >
          {resolvedData.amount}
        </span>
      )}

      {resolution.status === 'unauthorized' && (
        <span
          className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-300"
          data-slot="smart-chip-unauthorized"
        >
          <LockIcon className="size-2.5" />
          Connect
        </span>
      )}

      {resolution.status === 'unavailable' && (
        <span
          className="inline-flex items-center gap-0.5 rounded bg-muted px-1 py-0.5 text-xs font-medium text-muted-foreground"
          data-slot="smart-chip-unavailable"
        >
          <LockIcon className="size-2.5" />
          Restricted
        </span>
      )}
      {mounted && IS_APPLE ? null : props.children}
    </button>
  );

  return (
    <EditorElement
      {...props}
      as="span"
      attributes={{
        ...props.attributes,
        contentEditable: false,
        'data-editor-smart-chip-provider': parsed?.provider,
        'data-editor-smart-chip-url': element.url,
        'data-slot': 'smart-chip',
        draggable: !readOnly && !open,
      }}
      className="inline-block align-baseline select-none"
    >
      <FloatingPopover
        insideElement={anchor}
        onOpenChange={setOpen}
        open={open}
      >
        <FloatingPopoverAnchor element={chipBody} />

        <FloatingPopoverContent
          align="start"
          className="z-50 w-80 space-y-2.5 rounded-lg border bg-popover p-3 text-xs text-popover-foreground shadow-md"
          contentEditable={false}
          onPointerEnter={clearHoverTimer}
          onPointerLeave={handlePointerLeave}
          side="bottom"
          sideOffset={6}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                {renderProviderIcon(parsed)}
                <span className="truncate">{fallbackLabel}</span>
              </div>
              <p className="text-sm leading-snug font-semibold text-foreground">
                {resolvedData?.title ?? fallbackLabel}
              </p>
            </div>
            {resolvedData?.status && (
              <span
                className={cn(
                  'shrink-0 rounded px-1.5 py-0.5 text-xs font-semibold',
                  statusPillClasses(resolvedData.status.tone)
                )}
              >
                {resolvedData.status.label}
              </span>
            )}
          </div>

          {resolution.status === 'resolved' && (
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-md bg-muted/40 p-2 text-xs">
              {resolvedData?.assignee && (
                <div>
                  <dt className="text-muted-foreground">Assignee</dt>
                  <dd className="font-medium text-foreground">
                    {resolvedData.assignee.name}
                  </dd>
                </div>
              )}
              {resolvedData?.owner && (
                <div>
                  <dt className="text-muted-foreground">Owner</dt>
                  <dd className="font-medium text-foreground">
                    {resolvedData.owner}
                  </dd>
                </div>
              )}
              {resolvedData?.ci && (
                <div>
                  <dt className="text-muted-foreground">CI Checks</dt>
                  <dd className="font-medium text-foreground">
                    {resolvedData.ci.label ?? resolvedData.ci.state}
                  </dd>
                </div>
              )}
              {resolvedData?.priority && (
                <div>
                  <dt className="text-muted-foreground">Priority</dt>
                  <dd className="font-medium text-foreground">
                    {resolvedData.priority}
                  </dd>
                </div>
              )}
              {resolvedData?.stage && (
                <div>
                  <dt className="text-muted-foreground">Stage</dt>
                  <dd className="font-medium text-foreground">
                    {resolvedData.stage}
                  </dd>
                </div>
              )}
              {resolvedData?.amount && (
                <div>
                  <dt className="text-muted-foreground">Amount</dt>
                  <dd className="font-medium text-foreground">
                    {resolvedData.amount}
                  </dd>
                </div>
              )}
              {resolvedData?.updatedAt && (
                <div>
                  <dt className="text-muted-foreground">Updated</dt>
                  <dd className="font-medium text-foreground">
                    {resolvedData.updatedAt}
                  </dd>
                </div>
              )}
            </dl>
          )}

          {resolvedData?.labels && resolvedData.labels.length > 0 && (
            <div className="flex flex-wrap gap-1" data-slot="smart-chip-labels">
              {resolvedData.labels.map((tag) => (
                <span
                  key={tag}
                  className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
                >
                  {tag}
                </span>
              ))}
            </div>
          )}

          {resolution.status === 'unauthorized' && (
            <div className="space-y-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-800 dark:text-amber-200">
              <p>
                Connect your {resolution.provider} account to inspect live
                fields for this link.
              </p>
              {context?.onConnectProvider && (
                <Button
                  onClick={() =>
                    context.onConnectProvider?.(resolution.provider)
                  }
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  Connect {resolution.provider}
                </Button>
              )}
            </div>
          )}

          {resolution.status === 'unavailable' && (
            <p className="rounded-md bg-muted/50 p-2 text-xs text-muted-foreground">
              This external resource is restricted or unavailable for the
              current viewer.
            </p>
          )}

          {resolution.status === 'error' && (
            <p className="rounded-md bg-rose-500/10 p-2 text-xs text-rose-700 dark:text-rose-300">
              Could not load live metadata ({resolution.code}).
            </p>
          )}

          <div className="flex items-center justify-between gap-1 border-t border-border pt-2">
            <div className="flex items-center gap-1">
              {href && (
                <Button asChild size="xs" variant="ghost">
                  <a href={href} rel="noopener noreferrer" target="_blank">
                    <ExternalLinkIcon className="mr-1 size-3" />
                    Open
                  </a>
                </Button>
              )}
              {context && (
                <Button
                  onClick={() => context.store.refresh(element.url, 'card')}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  <RefreshCwIcon className="mr-1 size-3" />
                  Refresh
                </Button>
              )}
            </div>
            {!readOnly && (
              <Button
                onClick={() => {
                  let resolvedRoot = SelectionApi.root(editor.read.selection());
                  if (
                    !resolvedRoot ||
                    createEditorView(editor, {
                      root: resolvedRoot,
                    }).read.nodes.get(path)?.[0] !== element
                  ) {
                    resolvedRoot = undefined;
                    for (const entry of editor.read.roots()) {
                      if (
                        createEditorView(editor, {
                          root: entry.root,
                        }).read.nodes.get(path)?.[0] === element
                      ) {
                        resolvedRoot = entry.root;
                        break;
                      }
                    }
                  }
                  convertSmartChipToLink(editor, path, resolvedRoot);
                  setOpen(false);
                }}
                size="xs"
                type="button"
                variant="ghost"
              >
                <UnlinkIcon className="mr-1 size-3" />
                Plain link
              </Button>
            )}
          </div>
        </FloatingPopoverContent>
      </FloatingPopover>
    </EditorElement>
  );
}

/**
 * Toolbar action that converts the selected `link` node into a live `smartChip`
 * without adding any coupling inside `link.tsx`.
 */
export function SmartChipToolbarButton() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const convertibleUrl = useEditorSelector(
    (currentEditor) => {
      const linkPlugin = currentEditor.plugin(BaseLinkPlugin);
      if (!linkPlugin.installed) return null;
      const selection = currentEditor.read.selection();
      if (!selection) return null;
      const entry = currentEditor.read.nodes.above({
        at: selection.anchor,
        type: BaseLinkPlugin,
      });
      if (!entry) return null;
      const [linkNode] = entry;
      const parsed =
        typeof linkNode.url === 'string'
          ? parseSmartChipUrl(linkNode.url)
          : null;
      return parsed?.canonicalUrl ?? null;
    },
    { dependsOn: ['selection', 'document'] }
  );

  if (readOnly || !convertibleUrl) return null;

  return (
    <Button
      onClick={() => {
        convertLinkToSmartChip(editor);
      }}
      size="xs"
      type="button"
      variant="secondary"
    >
      <SparklesIcon className="mr-1 size-3.5" />
      Convert to chip
    </Button>
  );
}

export type SmartChipCatalogItem = Readonly<{
  description?: string;
  label: string;
  provider: SmartChipProviderId;
  url: string;
}>;

export type SmartChipComboboxProps = EditableSiblingProps &
  Readonly<{
    items: readonly SmartChipCatalogItem[];
    trigger?: string;
  }>;

function SmartChipComboboxContent({
  items,
}: Readonly<{
  items: readonly SmartChipCatalogItem[];
}>) {
  const query = useInlineComboboxQuery();

  const ranked = React.useMemo(() => {
    const searchable = items.map((item) => ({
      ...item,
      keywords: [
        item.provider,
        item.url,
        ...(item.description ? [item.description] : []),
      ],
    }));

    return rankOptions(searchable, query);
  }, [items, query]);

  return (
    <InlineComboboxContent>
      <InlineComboboxEmpty>No external records found</InlineComboboxEmpty>
      <InlineComboboxGroup>
        <InlineComboboxGroupLabel>
          External smart chips
        </InlineComboboxGroupLabel>
        {ranked.map((item) => {
          const parsed = parseSmartChipUrl(item.url);

          return (
            <InlineComboboxItem
              key={item.url}
              onSelect={(tx) => {
                tx.plugin(BaseSmartChipPlugin).insert(
                  { url: item.url },
                  { trailingSpace: true }
                );
              }}
            >
              <span className="flex items-center gap-2">
                {renderProviderIcon(parsed)}
                <span className="font-medium">{item.label}</span>
                {item.description && (
                  <span className="text-xs text-muted-foreground">
                    {item.description}
                  </span>
                )}
              </span>
            </InlineComboboxItem>
          );
        })}
      </InlineComboboxGroup>
    </InlineComboboxContent>
  );
}

export function SmartChipCombobox({
  editableRef,
  items,
  trigger = '@',
}: SmartChipComboboxProps) {
  return (
    <InlineCombobox editableRef={editableRef} trigger={trigger}>
      <SmartChipComboboxContent items={items} />
    </InlineCombobox>
  );
}

export const SmartChipKit = [
  SmartChipPlugin.configure({
    component: SmartChipElement,
    inputRules: [SmartChipRules.paste()],
  }),
] as const;

export function getSmartChipPlainLinkLabel(url: string): string {
  const parsed = parseSmartChipUrl(url);
  return parsed?.fallbackLabel ?? NodeApi.string({ text: url });
}
