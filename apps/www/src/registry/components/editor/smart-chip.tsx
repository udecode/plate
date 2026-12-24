'use client';

import { cn } from 'cn';
import {
  BanIcon,
  CheckCheckIcon,
  CheckIcon,
  CircleDotIcon,
  CloudIcon,
  Code2Icon,
  ExternalLinkIcon,
  Link2Icon,
  Loader2Icon,
  LockIcon,
  MoreHorizontalIcon,
  PenLineIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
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
  nodeText,
  pathNext,
  selectionRoot as plateSelectionRoot,
  nodesAbove,
  nodesGet,
  nodesInsert,
  nodesRemove,
  nodesReplaceChildren,
  pointsAfter,
  rootsGet,
  selectionGet,
  selectionSet,
  linkUpsert,
} from 'platejs';
import { AuthoredPlugin, authoredView } from 'platejs/authored';
import { BaseLockPlugin, isLocked } from 'platejs/lock';
import {
  type EditableSiblingProps,
  type EditorElementProps,
  EditorElement,
  toReactPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  usePath,
} from 'platejs/react';
import {
  type ParsedSmartChipUrl,
  type SmartChipActionInput,
  type SmartChipActionResult,
  type SmartChipActionType,
  type SmartChipAppearance,
  type SmartChipCiState,
  type SmartChipProviderId,
  type SmartChipResolution,
  type SmartChipStatusTone,
  type SmartChipSummaryResult,
  isValidSmartChipAppearance,
  parseSmartChipUrl,
} from 'platejs/smart-chip';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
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
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { useMounted } from '@/registry/hooks/use-mounted';

import {
  BaseSmartChipPlugin,
  insertSmartChip,
  setSmartChipAppearance,
  SMART_CHIP_TYPE,
  SmartChipRules,
} from './smart-chip-plugin';

const HOVER_OPEN_DELAY = 150;
const HOVER_CLOSE_DELAY = 200;
const DEFAULT_BATCH_WINDOW_MS = 16;
const DEFAULT_STALE_MS = 60_000;

export const SmartChipPlugin = toReactPlugin(BaseSmartChipPlugin);

export type SmartChipBatchRequest = Readonly<{
  appearance: SmartChipAppearance;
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
  ensureResolved: (url: string, appearance?: SmartChipAppearance) => void;
  getResolution: (url: string) => SmartChipResolution;
  getViewerKey: () => string;
  invalidate: (url?: string) => void;
  refresh: (url: string, appearance?: SmartChipAppearance) => void;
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
  const pendingUrls = new Map<string, SmartChipAppearance>();
  // Full-metadata appearance requested while an inline fetch was in flight.
  const pendingUpgrades = new Map<string, SmartChipAppearance>();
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
    pendingUpgrades.clear();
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
      { appearance: SmartChipAppearance; urls: string[] }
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
              const upgrade = pendingUpgrades.get(url);
              pendingUpgrades.delete(url);
              if (
                upgrade &&
                next.status === 'resolved' &&
                next.appearance === 'inline'
              ) {
                scheduleUrl(url, upgrade);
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
              pendingUpgrades.delete(url);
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

  const scheduleUrl = (url: string, appearance: SmartChipAppearance) => {
    const existing = pendingUrls.get(url);
    if (existing === undefined || existing === 'inline') {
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
        (current.appearance !== 'inline' || appearance === 'inline') &&
        Date.now() - current.fetchedAt < staleTimeMs;

      if (current?.status === 'loading') {
        if (appearance !== 'inline') {
          if (pendingUrls.has(url)) {
            pendingUrls.set(url, appearance);
          } else {
            pendingUpgrades.set(url, appearance);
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
        pendingUpgrades.delete(url);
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
      pendingUpgrades.delete(url);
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

export type SmartChipActionOption = Readonly<{
  action: SmartChipActionType;
  /** Replaces the button with this read-only line, so name the blocked action. */
  disabledReason?: string;
  label: string;
  payload: Readonly<Record<string, string>>;
}>;

export type SmartChipActionContext = Readonly<{
  provider: SmartChipProviderId;
  resolution: SmartChipResolution;
  url: string;
}>;

type SmartChipContextValue = Readonly<{
  /** Write-back actions offered for a resolved chip. Never runs on its own. */
  getAvailableActions?: (
    ctx: SmartChipActionContext
  ) => readonly SmartChipActionOption[];
  onConnectProvider?: (provider: SmartChipProviderId) => void;
  /** Runs a guarded write-back the viewer explicitly clicked. */
  onExecuteAction?: (
    input: SmartChipActionInput
  ) => Promise<SmartChipActionResult>;
  /** Builds a summary on explicit request only, never on mount or hover. */
  onRequestSummary?: (url: string) => Promise<SmartChipSummaryResult>;
  store: SmartChipStore;
}>;

const SmartChipContext = React.createContext<SmartChipContextValue | null>(
  null
);

export function SmartChipProvider({
  children,
  getAvailableActions,
  onConnectProvider,
  onExecuteAction,
  onRequestSummary,
  store,
}: Readonly<{ children: React.ReactNode }> & SmartChipContextValue) {
  const value = React.useMemo(
    () => ({
      getAvailableActions,
      onConnectProvider,
      onExecuteAction,
      onRequestSummary,
      store,
    }),
    [
      getAvailableActions,
      onConnectProvider,
      onExecuteAction,
      onRequestSummary,
      store,
    ]
  );

  return (
    <SmartChipContext.Provider value={value}>
      {children}
    </SmartChipContext.Provider>
  );
}

function canMutateAt(editor: Editor, at: Path, root?: string): boolean {
  if (editor.state.readOnly) return false;

  const lock = editor.plugin(BaseLockPlugin);
  const rootedAt = root ? { offset: 0, path: [...at, 0], root } : at;
  if (lock.installed && isLocked(editor, rootedAt)) return false;

  const authored = editor.plugin(AuthoredPlugin);
  if (authored.installed) {
    const view = authoredView(editor);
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
 * `smartChip` when its destination is a supported GitHub, Linear, HubSpot, or
 * Salesforce URL.
 */
export function convertLinkToSmartChip(
  editor: Editor,
  at?: Path,
  explicitRoot?: string
): boolean {
  const linkPlugin = editor.plugin(BaseLinkPlugin);
  if (!linkPlugin.installed) return false;

  const selection = selectionGet(editor);
  const root = explicitRoot ?? (at ? undefined : plateSelectionRoot(selection));
  const view = root ? createEditorView(editor, { root }) : editor;
  const lookupAt = at ?? selection?.anchor;
  if (!lookupAt) return false;

  const linkEntry =
    (at ? nodesGet(view, at, { type: BaseLinkPlugin }) : undefined) ??
    nodesAbove(view, {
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
    nodesRemove(tx, { at: linkPath });
    nodesInsert(
      tx,
      {
        children: [{ text: '' }],
        type: SMART_CHIP_TYPE,
        url: parsed.canonicalUrl,
      },
      { at: linkPath }
    );
    const afterPoint = pointsAfter(tx, linkPath);
    if (afterPoint) {
      selectionSet(tx, afterPoint);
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
  const selection = selectionGet(editor);
  const root = explicitRoot ?? (at ? undefined : plateSelectionRoot(selection));
  const view = root ? createEditorView(editor, { root }) : editor;
  const chipEntry = at
    ? nodesGet(view, at, { type: BaseSmartChipPlugin })
    : selection
      ? nodesAbove(view, {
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
      const afterPoint = pointsAfter(tx, chipPath);
      if (!afterPoint) return;
      const result = linkUpsert(tx, {
        at: afterPoint,
        text: label,
        url,
      });
      if (!result) return;
      nodesRemove(tx, { at: chipPath });
      const candidatePaths = [chipPath, pathNext(chipPath)];
      for (const candidatePath of candidatePaths) {
        const insertedLink = nodesGet(tx, candidatePath, {
          type: BaseLinkPlugin,
        });
        if (insertedLink && insertedLink[0].url === url) {
          const [, insertedLinkPath] = insertedLink;
          nodesReplaceChildren(tx, [{ ...preservedMarks, text: label }], {
            at: insertedLinkPath,
          });
          break;
        }
      }
      converted = true;
      return;
    }

    nodesRemove(tx, { at: chipPath });
    nodesInsert(tx, { ...preservedMarks, text: url }, { at: chipPath });
    converted = true;
  });

  return converted;
}

const PROVIDER_LABELS: Readonly<Record<SmartChipProviderId, string>> = {
  github: 'GitHub',
  hubspot: 'HubSpot',
  linear: 'Linear',
  salesforce: 'Salesforce',
};

const APPEARANCE_OPTIONS = [
  { label: 'Pill', value: 'inline' },
  { label: 'Card', value: 'card' },
  { label: 'Embed', value: 'embed' },
] as const;

const FAILED_REQUEST = {
  code: 'upstream_error',
  retryable: true,
  status: 'error',
} as const;

type SmartChipSummaryState =
  | Readonly<{ status: 'loading' }>
  | SmartChipSummaryResult;

type SmartChipActionState =
  | Readonly<{ status: 'pending' }>
  | SmartChipActionResult;

type SmartChipActionRun = Readonly<{
  id: string;
  label: string;
  result: SmartChipActionState;
  scope: string;
}>;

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
        <CircleDotIcon className="size-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
      );
    }
    case 'hubspot': {
      return (
        <UsersIcon className="size-3.5 shrink-0 text-orange-600 dark:text-orange-400" />
      );
    }
    case 'salesforce': {
      return (
        <CloudIcon className="size-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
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

/** Finds the content root that owns the chip rendered at `path`. */
function findChipRoot(
  editor: Editor,
  path: Path,
  element: unknown
): string | undefined {
  const holdsChip = (root: string) =>
    nodesGet(createEditorView(editor, { root }), path)?.[0] === element;
  const selectionRoot = plateSelectionRoot(selectionGet(editor));
  if (selectionRoot && holdsChip(selectionRoot)) return selectionRoot;

  return rootsGet(editor).find((entry) => holdsChip(entry.root))?.root;
}

function renderSummaryFeedback(state: SmartChipSummaryState) {
  switch (state.status) {
    case 'loading': {
      return null;
    }
    case 'ready': {
      return (
        <span className="flex gap-1.5 rounded-md border border-violet-200 bg-violet-50 p-2 leading-relaxed text-foreground dark:border-violet-500/30 dark:bg-violet-500/10">
          <PlateAiIcon className="mt-0.5 size-3 shrink-0 text-violet-600 dark:text-violet-400" />
          <span>{state.summary}</span>
        </span>
      );
    }
    case 'unavailable': {
      return (
        <span className="text-muted-foreground">
          No summary at your access level.
        </span>
      );
    }
    case 'unauthorized': {
      return (
        <span className="text-amber-700 dark:text-amber-300">
          Connect {PROVIDER_LABELS[state.provider]} to summarize.
        </span>
      );
    }
    default: {
      return (
        <span className="text-rose-700 dark:text-rose-300">
          Summary failed ({state.code}).
        </span>
      );
    }
  }
}

function renderActionFeedback({ label, result }: SmartChipActionRun) {
  switch (result.status) {
    case 'pending': {
      return (
        <span className="text-muted-foreground">
          Checking access and record version...
        </span>
      );
    }
    case 'applied': {
      return (
        <span className="flex flex-wrap items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
          <CheckIcon className="size-3" />
          {label} applied
          {result.auditReceipt && (
            <span
              className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 font-medium"
              data-receipt={result.auditReceipt}
              data-slot="smart-chip-receipt"
              title={result.auditReceipt}
            >
              <ShieldCheckIcon className="size-3" />
              Verified
            </span>
          )}
        </span>
      );
    }
    case 'forbidden': {
      return (
        <span className="text-rose-700 dark:text-rose-300">
          Your role cannot change this record.
        </span>
      );
    }
    case 'conflict': {
      return (
        <span className="text-amber-700 dark:text-amber-300">
          The record changed upstream. Review the refreshed values and retry.
        </span>
      );
    }
    case 'unauthorized': {
      return (
        <span className="text-amber-700 dark:text-amber-300">
          Connect {PROVIDER_LABELS[result.provider]} to write back.
        </span>
      );
    }
    default: {
      return (
        <span className="text-rose-700 dark:text-rose-300">
          Write-back failed ({result.code}).
        </span>
      );
    }
  }
}

function SmartChipActionSlot({
  actions,
  onRequestSummary,
  onRun,
  run,
  summary,
}: Readonly<{
  actions: readonly SmartChipActionOption[];
  onRequestSummary?: () => void;
  onRun: (option: SmartChipActionOption) => void;
  run?: SmartChipActionRun;
  summary?: SmartChipSummaryState;
}>) {
  const pending = run?.result.status === 'pending';
  const summarizing = summary?.status === 'loading';
  const enabledActions = actions.filter(
    (option) => option.disabledReason === undefined
  );
  const disabledReasons = new Set(
    actions.flatMap((option) => option.disabledReason ?? [])
  );
  const canSummarize = onRequestSummary && summary?.status !== 'ready';

  return (
    <>
      {(actions.length > 0 || canSummarize) && (
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          {enabledActions.map((option, index) => (
            <Button
              key={`${option.action}:${option.label}`}
              data-slot="smart-chip-action"
              disabled={pending}
              onClick={() => onRun(option)}
              size="xs"
              type="button"
              variant={index === 0 ? 'default' : 'secondary'}
            >
              {pending ? (
                <Loader2Icon className="animate-spin" />
              ) : (
                <PenLineIcon />
              )}
              {option.label}
            </Button>
          ))}
          {canSummarize && (
            <Button
              disabled={summarizing}
              onClick={onRequestSummary}
              size="xs"
              type="button"
              variant="outline"
            >
              {summarizing ? (
                <Loader2Icon className="animate-spin" />
              ) : (
                <PlateAiIcon className="size-3" />
              )}
              AI summary
            </Button>
          )}
          {[...disabledReasons].map((reason) => (
            <span
              key={reason}
              className="flex items-center gap-1 text-muted-foreground"
              data-slot="smart-chip-action-disabled"
            >
              <LockIcon className="size-3 shrink-0" />
              {reason}
            </span>
          ))}
        </span>
      )}
      {run && (
        <span
          data-slot="smart-chip-action-result"
          data-state={run.result.status}
        >
          {renderActionFeedback(run)}
        </span>
      )}
      {summary && !summarizing && (
        <span data-slot="smart-chip-summary" data-state={summary.status}>
          {renderSummaryFeedback(summary)}
        </span>
      )}
    </>
  );
}

export function SmartChipElement(
  props: EditorElementProps<typeof SmartChipPlugin>
) {
  const { element } = props;
  const editor = useEditor();
  const path = usePath();
  const readOnly = useEditorReadOnly();
  const mounted = useMounted();
  const context = React.useContext(SmartChipContext);

  const appearance = isValidSmartChipAppearance(element.appearance)
    ? element.appearance
    : 'inline';
  const fullAppearance = appearance === 'inline' ? 'card' : appearance;
  const parsed = parseSmartChipUrl(element.url);
  const fallbackLabel = parsed?.fallbackLabel ?? element.url;
  const href = getLinkHref(element.url, { allowedSchemes: ['https'] });
  const leaf = element.children[0] ?? { text: '' };
  const hasUnderline = leaf.underline === true;
  const hasStrikethrough = leaf.strikethrough === true;

  const subscribe = React.useCallback(
    (listener: () => void) =>
      context ? context.store.subscribe(element.url, listener) : () => {},
    [context, element.url]
  );
  const resolution = React.useSyncExternalStore(
    subscribe,
    () =>
      context ? context.store.getResolution(element.url) : IDLE_RESOLUTION,
    () => IDLE_RESOLUTION
  );
  const viewerKey = React.useSyncExternalStore(
    subscribe,
    () => context?.store.getViewerKey() ?? '',
    () => ''
  );

  React.useEffect(() => {
    context?.store.ensureResolved(element.url, appearance);
  }, [appearance, context, element.url, resolution.status]);

  // Summaries and write-back feedback belong to one viewer and URL.
  const scope = `${viewerKey}\n${element.url}`;
  const [summary, setSummary] = React.useState<Readonly<{
    id: string;
    scope: string;
    state: SmartChipSummaryState;
  }> | null>(null);
  const [actionRun, setActionRun] = React.useState<SmartChipActionRun | null>(
    null
  );
  if (summary && summary.scope !== scope) setSummary(null);
  if (actionRun && actionRun.scope !== scope) setActionRun(null);

  // Leaving the chip closes a hover preview but never a pinned popover.
  const [openMode, setOpenMode] = React.useState<'closed' | 'hover' | 'pinned'>(
    'closed'
  );
  const open = openMode !== 'closed';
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
      setOpenMode((mode) => (mode === 'closed' ? 'hover' : mode));
      context?.store.ensureResolved(element.url, 'card');
    }, HOVER_OPEN_DELAY);
  };

  const handlePointerLeave = () => {
    clearHoverTimer();
    hoverTimerRef.current = setTimeout(() => {
      setOpenMode((mode) => (mode === 'hover' ? 'closed' : mode));
    }, HOVER_CLOSE_DELAY);
  };

  const requestSummary = () => {
    const onRequestSummary = context?.onRequestSummary;
    if (!onRequestSummary) return;
    const id = crypto.randomUUID();
    const settle = (state: SmartChipSummaryState) =>
      setSummary((prev) => (prev?.id === id ? { ...prev, state } : prev));
    setSummary({ id, scope, state: { status: 'loading' } });
    onRequestSummary(element.url).then(settle, () => settle(FAILED_REQUEST));
  };

  const actions =
    resolution.status === 'resolved' &&
    context?.getAvailableActions &&
    context.onExecuteAction
      ? context.getAvailableActions({
          provider: resolution.provider,
          resolution,
          url: element.url,
        })
      : [];

  const runAction = (option: SmartChipActionOption) => {
    if (!context?.onExecuteAction || resolution.status !== 'resolved') return;
    const { onExecuteAction, store } = context;
    const id = crypto.randomUUID();
    const settle = (result: SmartChipActionState) =>
      setActionRun((prev) => (prev?.id === id ? { ...prev, result } : prev));
    setActionRun({
      id,
      label: option.label,
      result: { status: 'pending' },
      scope,
    });
    onExecuteAction({
      action: option.action,
      idempotencyKey: id,
      ifMatch: resolution.etag ?? '*',
      payload: option.payload,
      url: element.url,
    }).then(
      (result) => {
        settle(result);
        if (result.status === 'applied' || result.status === 'conflict') {
          setSummary(null);
          store.refresh(element.url, fullAppearance);
        }
      },
      () => settle(FAILED_REQUEST)
    );
  };

  const switchAppearance = (next: SmartChipAppearance) => {
    setOpenMode('closed');
    const root = findChipRoot(editor, path, element);
    if (next === appearance || !canMutateAt(editor, path, root)) return;
    (root ? createEditorView(editor, { root }) : editor).update((tx) => {
      setSmartChipAppearance(tx, next, { at: path });
    });
  };

  const resolvedData =
    resolution.status === 'resolved' ? resolution.data : undefined;
  const providerLabel = parsed ? PROVIDER_LABELS[parsed.provider] : undefined;
  const primaryText = resolvedData?.title ?? fallbackLabel;
  const eyebrow =
    resolvedData?.title || !providerLabel ? fallbackLabel : providerLabel;
  const headerTitle =
    !resolvedData?.title &&
    providerLabel &&
    primaryText.startsWith(`${providerLabel} `)
      ? primaryText.slice(providerLabel.length + 1)
      : primaryText;
  const fieldRows = resolvedData
    ? [
        ['Stage', resolvedData.stage],
        ['Amount', resolvedData.amount],
        ['Owner', resolvedData.owner],
        ['Assignee', resolvedData.assignee?.name],
        ['CI checks', resolvedData.ci?.label ?? resolvedData.ci?.state],
        ['Priority', resolvedData.priority],
        ['Updated', resolvedData.updatedAt],
      ].filter((row): row is [string, string] => Boolean(row[1]))
    : [];

  const header = (
    <span className="flex items-start justify-between gap-2">
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-1.5 font-medium text-muted-foreground">
          {renderProviderIcon(parsed)}
          <span className="truncate">{eyebrow}</span>
        </span>
        <span className="text-sm leading-snug font-semibold text-foreground">
          {headerTitle}
        </span>
      </span>
      {resolvedData?.status ? (
        <span
          className={cn(
            'shrink-0 rounded px-1.5 py-0.5 font-semibold',
            statusPillClasses(resolvedData.status.tone)
          )}
          data-slot="smart-chip-status"
        >
          {resolvedData.status.label}
        </span>
      ) : (
        (resolution.status === 'idle' || resolution.status === 'loading') && (
          <Loader2Icon className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
        )
      )}
    </span>
  );

  const details = (
    <>
      {fieldRows.length > 0 && (
        <span
          className={cn(
            'grid gap-x-3 gap-y-1.5 rounded-md bg-muted/40 p-2',
            'grid-cols-2',
            appearance === 'embed' &&
              (fieldRows.length <= 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-4')
          )}
          data-slot="smart-chip-fields"
        >
          {fieldRows.map(([label, value]) => (
            <span key={label} className="flex min-w-0 flex-col">
              <span className="text-muted-foreground">{label}</span>
              <span className="truncate font-medium text-foreground">
                {value}
              </span>
            </span>
          ))}
        </span>
      )}

      {resolvedData?.labels && resolvedData.labels.length > 0 && (
        <span className="flex flex-wrap gap-1" data-slot="smart-chip-labels">
          {resolvedData.labels.map((tag) => (
            <span
              key={tag}
              className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground"
            >
              {tag}
            </span>
          ))}
        </span>
      )}

      {resolution.status === 'unauthorized' && (
        <span className="flex flex-col items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-2 text-amber-800 dark:text-amber-200">
          <span>
            Connect your {PROVIDER_LABELS[resolution.provider]} account to see
            live fields for this link.
          </span>
          {context?.onConnectProvider && (
            <Button
              onClick={() => context.onConnectProvider?.(resolution.provider)}
              size="xs"
              type="button"
              variant="outline"
            >
              <LockIcon />
              Connect {PROVIDER_LABELS[resolution.provider]}
            </Button>
          )}
        </span>
      )}

      {resolution.status === 'unavailable' && (
        <span className="flex items-center gap-1.5 rounded-md bg-muted/50 p-2 text-muted-foreground">
          <LockIcon className="size-3 shrink-0" />
          Restricted for your access level.
        </span>
      )}

      {resolution.status === 'error' && (
        <span className="rounded-md bg-rose-500/10 p-2 text-rose-700 dark:text-rose-300">
          Could not load live metadata ({resolution.code}).
        </span>
      )}

      <SmartChipActionSlot
        actions={actions}
        onRequestSummary={
          context?.onRequestSummary &&
          (resolution.status === 'resolved' ||
            resolution.status === 'unavailable')
            ? requestSummary
            : undefined
        }
        onRun={runAction}
        run={actionRun ?? undefined}
        summary={summary?.state}
      />
    </>
  );

  const footer = (
    <span className="flex items-center gap-1 border-t border-border pt-2">
      {href && (
        <Button asChild size="xs" variant="ghost">
          <a
            aria-label="Open link"
            href={href}
            rel="noopener noreferrer"
            target="_blank"
          >
            <ExternalLinkIcon />
            Open
          </a>
        </Button>
      )}
      {!readOnly && (
        <span
          aria-label="Chip appearance"
          className="ms-auto inline-flex rounded-md bg-muted p-0.5"
          role="group"
        >
          {APPEARANCE_OPTIONS.map((option) => (
            <button
              key={option.value}
              aria-pressed={appearance === option.value}
              className="rounded px-1.5 py-0.5 text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
              data-slot="smart-chip-appearance"
              onClick={() => switchAppearance(option.value)}
              title={
                option.value === 'inline'
                  ? 'Switch to pill'
                  : `Show as ${option.label.toLowerCase()}`
              }
              type="button"
            >
              {option.label}
            </button>
          ))}
        </span>
      )}
      {(context || !readOnly) && (
        <DropdownMenu
          modal={false}
          onOpenChange={(menuOpen) => {
            // The menu renders outside the popover, so reaching for it must not close the hover preview.
            if (menuOpen) {
              setOpenMode((mode) => (mode === 'hover' ? 'pinned' : mode));
            }
          }}
        >
          <DropdownMenuTrigger>
            <Button
              aria-label="More chip actions"
              className={cn(readOnly && 'ms-auto')}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <MoreHorizontalIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {context && (
              <DropdownMenuItem
                onSelect={() =>
                  context.store.refresh(element.url, fullAppearance)
                }
              >
                <RefreshCwIcon />
                Refresh
              </DropdownMenuItem>
            )}
            {!readOnly && (
              <DropdownMenuItem
                onSelect={() => {
                  convertSmartChipToLink(
                    editor,
                    path,
                    findChipRoot(editor, path, element)
                  );
                  setOpenMode('closed');
                }}
              >
                <UnlinkIcon />
                Plain link
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </span>
  );

  const attributes = {
    ...props.attributes,
    contentEditable: false,
    'data-editor-smart-chip-provider': parsed?.provider,
    'data-editor-smart-chip-url': element.url,
    'data-slot': 'smart-chip',
  } as const;

  if (appearance !== 'inline') {
    return (
      <EditorElement
        {...props}
        as="span"
        attributes={{ ...attributes, draggable: !readOnly }}
        className={cn(
          'group/selected my-1 align-top select-none',
          appearance === 'embed' ? 'flex w-full' : 'inline-flex max-w-full'
        )}
      >
        {mounted && IS_APPLE ? props.children : null}
        <span
          className={cn(
            'flex min-w-0 flex-col gap-2.5 rounded-lg border bg-card p-3 text-xs text-card-foreground shadow-xs in-data-[editor-focused=true]:group-data-[editor-selected=true]/selected:ring-2 in-data-[editor-focused=true]:group-data-[editor-selected=true]/selected:ring-ring',
            appearance === 'embed' ? 'w-full' : 'w-80 max-w-full'
          )}
          data-appearance={appearance}
          data-slot="smart-chip-card"
          data-state={resolution.status}
        >
          {header}
          {details}
          {footer}
        </span>
        {mounted && IS_APPLE ? null : props.children}
      </EditorElement>
    );
  }

  const chipBody = (
    <button
      ref={setAnchor}
      aria-expanded={open}
      aria-haspopup="dialog"
      className={cn(
        'inline-flex max-w-full cursor-pointer items-center gap-1.5 h-5.5 rounded-md border border-border bg-muted/60 px-1.5 align-baseline text-xs leading-tight text-foreground transition-colors hover:bg-muted in-data-[editor-focused=true]:group-data-[editor-selected=true]/selected:ring-2 in-data-[editor-focused=true]:group-data-[editor-selected=true]/selected:ring-ring',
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
        clearHoverTimer();
        if (openMode === 'pinned') {
          setOpenMode('closed');
          return;
        }
        setOpenMode('pinned');
        context?.store.ensureResolved(element.url, 'card');
      }}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      type="button"
    >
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
            'shrink-0 rounded px-1 py-0.5 text-xs font-semibold leading-none whitespace-nowrap',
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
          className="shrink-0 rounded bg-orange-500/15 px-1 py-0.5 text-xs leading-none font-semibold whitespace-nowrap text-orange-700 dark:text-orange-300"
          data-slot="smart-chip-amount"
        >
          {resolvedData.amount}
        </span>
      )}

      {resolution.status === 'unauthorized' && (
        <span
          className="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-500/15 px-1 py-0.5 text-xs leading-none font-medium text-amber-700 dark:text-amber-300"
          data-slot="smart-chip-unauthorized"
        >
          <LockIcon className="size-2.5" />
          Connect
        </span>
      )}

      {resolution.status === 'unavailable' && (
        <span
          className="inline-flex shrink-0 items-center gap-0.5 rounded bg-muted px-1 py-0.5 text-xs leading-none font-medium text-muted-foreground"
          data-slot="smart-chip-unavailable"
        >
          <LockIcon className="size-2.5" />
          Restricted
        </span>
      )}
    </button>
  );

  return (
    <EditorElement
      {...props}
      as="span"
      attributes={{ ...attributes, draggable: !readOnly && !open }}
      className="group/selected inline-block max-w-full align-baseline select-none"
    >
      {mounted && IS_APPLE ? props.children : null}
      <FloatingPopover
        insideElement={anchor}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setOpenMode('closed');
        }}
        open={open}
      >
        <FloatingPopoverAnchor element={chipBody} />

        <FloatingPopoverContent
          align="start"
          className="z-50 flex w-80 flex-col gap-2.5 rounded-lg border border-border bg-popover p-3 text-xs text-popover-foreground shadow-md ring-0"
          contentEditable={false}
          onInitialFocus={(event) => {
            if (openMode === 'hover') event.preventDefault();
          }}
          onPointerEnter={clearHoverTimer}
          onPointerLeave={handlePointerLeave}
          side="bottom"
          sideOffset={6}
        >
          {header}
          {details}
          {footer}
        </FloatingPopoverContent>
      </FloatingPopover>
      {mounted && IS_APPLE ? null : props.children}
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
      const selection = selectionGet(currentEditor);
      if (!selection) return null;
      const entry = nodesAbove(currentEditor, {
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
      <PlateAiIcon />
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
        PROVIDER_LABELS[item.provider],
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
                insertSmartChip(tx, { url: item.url }, { trailingSpace: true });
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
  return parsed?.fallbackLabel ?? nodeText({ text: url });
}
