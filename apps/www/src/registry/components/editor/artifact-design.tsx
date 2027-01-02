'use client';

import {
  CheckIcon,
  PaletteIcon,
  PlusIcon,
  RefreshCwIcon,
  SaveIcon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import type { DocumentJSON, Editor, Json, Plugin } from 'platejs';
import { hasEdits, hasPlugin, historyOf, valueOf } from 'platejs';
import {
  ARTIFACT_DESIGN_RECORD_SET,
  ARTIFACT_DESIGN_TOKEN_KEYS,
  type ArtifactDesignRecord,
  type ArtifactDesignTokenValues,
  diffArtifactDesignRecords,
  validateArtifactDesignRecord,
} from 'platejs/agent/artifacts';
import { EditorRoot, useCreateEditor, useEditorSelector } from 'platejs/react';
import { SyncPlugin } from 'platejs/sync';
import { useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { observeResize } from '@/registry/lib/resize-observer';

import type { EditorApplicationSchema } from './agent-workspace-types';
import {
  ARTIFACT_HEADER_BUTTON,
  ArtifactModalityShell,
} from './artifact-modality-shell';
import {
  createBrowserLruCache,
  formatSchemaCacheKey,
  hasArtifactContent,
  isBlankArtifactDocument,
  parseArtifactDocumentJson,
} from './artifact-storage-cache';
import {
  ArtifactDesignInspector,
  ArtifactDesignPlugin,
  applyArtifactDesignRecordUpdate,
  getArtifactDesignClasses,
  readLiveDesignRecord,
  readArtifactDesignRecord,
  readArtifactDesignState,
} from './artifact-ux';
import { BasicNodesKit } from './basic-nodes';
import { LiveBlockKit } from './live-block';
import { LIVE_BLOCK_TYPE, type LiveBlockSpec } from './live-block-schema';
import { SyncCanvasViewport } from './sync-status-indicator';

/** Design record target that styles the whole canvas frame. */
export const DESIGN_FRAME_ID = 'design-studio-frame';

export type DesignSystemPreset = Readonly<{
  builtIn?: boolean;
  id: string;
  name: string;
  tokens: ArtifactDesignTokenValues;
}>;

const DEFAULT_DESIGN_TOKENS: Readonly<Required<ArtifactDesignTokenValues>> = {
  accent: 'default',
  padding: 'comfortable',
  radius: 'md',
  surface: 'default',
  tone: 'zinc',
};

export const BUILT_IN_DESIGN_PRESETS: readonly DesignSystemPreset[] = [
  {
    builtIn: true,
    id: 'builtin-default',
    name: 'Default',
    tokens: DEFAULT_DESIGN_TOKENS,
  },
  {
    builtIn: true,
    id: 'builtin-editorial',
    name: 'Editorial',
    tokens: {
      accent: 'default',
      padding: 'spacious',
      radius: 'sm',
      surface: 'subtle',
      tone: 'amber',
    },
  },
  {
    builtIn: true,
    id: 'builtin-crisp',
    name: 'Crisp',
    tokens: {
      accent: 'blue',
      padding: 'compact',
      radius: 'md',
      surface: 'elevated',
      tone: 'blue',
    },
  },
  {
    builtIn: true,
    id: 'builtin-studio',
    name: 'Studio',
    tokens: {
      accent: 'violet',
      padding: 'comfortable',
      radius: '2xl',
      surface: 'dark',
      tone: 'violet',
    },
  },
];

/** Client plugins of the design workspace; a synced room server mirrors their schema. */
export const ArtifactDesignKit = [
  ...BasicNodesKit,
  ArtifactDesignPlugin,
  ...LiveBlockKit,
];

const DEFAULT_DESIGN_BLOCK_SPEC: LiveBlockSpec = {
  elements: {
    card: {
      children: ['metric', 'cta'],
      props: {
        description: 'Live blocks inherit design tokens from this frame.',
        highlighted: true,
        title: 'Pro workspace',
      },
      type: 'Card',
    },
    cta: {
      children: [],
      on: {
        press: {
          action: 'stepState',
          params: { delta: 1, max: 99, min: 1, statePath: '/seats' },
        },
      },
      props: { label: 'Add seat', size: 'sm', variant: 'default' },
      type: 'Button',
    },
    metric: {
      children: [],
      props: {
        caption: 'Active seats',
        label: 'Team seats',
        value: { $state: '/seats' },
      },
      type: 'Metric',
    },
    root: {
      children: ['card'],
      props: { direction: 'vertical', gap: 'md' },
      type: 'Stack',
    },
  },
  root: 'root',
  state: { seats: 5 },
  subtitle: 'Click to update state and preview token styles live',
  title: 'Interactive block',
};

export function buildInitialDesignDoc(): DocumentJSON {
  return {
    children: [
      {
        children: [{ text: 'Q4 launch blocks' }],
        id: 'design-heading',
        level: 2,
        type: 'heading',
      },
      {
        children: [
          { text: 'Customize surface, accent, radius, and spacing live.' },
        ],
        id: 'design-intro',
        type: 'paragraph',
      },
      {
        children: [{ text: '' }],
        id: 'design-live-block',
        spec: DEFAULT_DESIGN_BLOCK_SPEC as unknown as Json,
        stateMode: 'document',
        stateVersion: 1,
        title: 'Interactive block',
        type: LIVE_BLOCK_TYPE,
      },
    ],
  };
}

const DESIGN_PREVIEW_CACHE_PREFIX = 'artifact-design-preview:v2:';
const DESIGN_PREVIEW_CACHE_INDEX_KEY = 'artifact-design-preview:v2:index';
const MAX_DESIGN_PREVIEW_CACHE_ENTRIES = 20;
const MAX_DESIGN_PREVIEW_CACHE_BYTES = 262_144;

const DESIGN_STOP_MESSAGES: Readonly<Record<string, string>> = {
  auth: 'Your session expired before this design room could sync. Recover to reconnect.',
  protocol:
    'A newer version is available. Refresh to keep syncing this design.',
  room: 'This design room is temporarily unavailable. Recover to retry.',
  unservable:
    'This design cannot sync with the server right now. Copy or export your content.',
};

const snapshotDesignPreview = (value: DocumentJSON): DocumentJSON | null => {
  if (isBlankArtifactDocument(value)) return null;
  const designState = readArtifactDesignState(value);
  return {
    children: value.children,
    ...(Object.keys(designState).length > 0
      ? { records: { [ARTIFACT_DESIGN_RECORD_SET]: designState } }
      : {}),
  };
};

const applyInitialDesignTokens = (
  doc: DocumentJSON,
  initialTokens?: ArtifactDesignTokenValues
): DocumentJSON => {
  if (!initialTokens || readArtifactDesignRecord(doc, DESIGN_FRAME_ID)) {
    return doc;
  }
  const validation = validateArtifactDesignRecord(
    { ...initialTokens, targetId: DESIGN_FRAME_ID },
    DESIGN_FRAME_ID
  );
  if (!validation.ok) return doc;
  const existingState = readArtifactDesignState(doc);
  return {
    ...doc,
    records: {
      ...doc.records,
      [ARTIFACT_DESIGN_RECORD_SET]: {
        ...existingState,
        [DESIGN_FRAME_ID]: validation.record,
      },
    },
  };
};

const designPreviewCache = createBrowserLruCache<DocumentJSON>({
  indexKey: DESIGN_PREVIEW_CACHE_INDEX_KEY,
  maxBytes: MAX_DESIGN_PREVIEW_CACHE_BYTES,
  maxEntries: MAX_DESIGN_PREVIEW_CACHE_ENTRIES,
  parse: (raw) => {
    const parsed = parseArtifactDocumentJson(raw);
    return parsed ? snapshotDesignPreview(parsed) : null;
  },
  prefix: DESIGN_PREVIEW_CACHE_PREFIX,
});

/** Reads a previously synced design preview snapshot (including saved frame tokens). */
export const readCachedDesignPreview = (
  cacheKey: string | undefined,
  schema?: EditorApplicationSchema
): DocumentJSON | undefined => {
  if (!cacheKey) return undefined;
  return designPreviewCache.get(formatSchemaCacheKey(cacheKey, schema));
};

/** Persists a synced design preview snapshot (blocks and validated tokens) in a bounded LRU cache. */
export const writeCachedDesignPreview = (
  cacheKey: string | undefined,
  schema: EditorApplicationSchema | undefined,
  value: DocumentJSON
) => {
  if (!cacheKey) return;
  const snapshot = snapshotDesignPreview(value);
  if (!snapshot) return;
  designPreviewCache.set(formatSchemaCacheKey(cacheKey, schema), snapshot);
};

function DesignPreviewSkeleton() {
  return (
    <div
      aria-label="Loading design preview"
      className="flex flex-col gap-3"
      data-slot="artifact-design-skeleton"
      role="status"
    >
      <div className="h-6 w-44 rounded-md bg-muted/60 motion-safe:animate-pulse" />
      <div className="h-4 w-72 max-w-full rounded-md bg-muted/45 motion-safe:animate-pulse" />
      <div className="mt-1 flex flex-col gap-3 rounded-xl border bg-card p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="space-y-1.5">
            <div className="h-4 w-32 rounded bg-muted/60 motion-safe:animate-pulse" />
            <div className="h-3 w-52 max-w-full rounded bg-muted/40 motion-safe:animate-pulse" />
          </div>
          <div className="h-6 w-20 rounded-full bg-muted/50 motion-safe:animate-pulse" />
        </div>
        <div className="grid gap-2.5 sm:grid-cols-3">
          <div className="h-28 rounded-lg border bg-muted/25 motion-safe:animate-pulse" />
          <div className="h-28 rounded-lg border bg-muted/25 motion-safe:animate-pulse" />
          <div className="h-28 rounded-lg border bg-muted/25 motion-safe:animate-pulse" />
        </div>
      </div>
    </div>
  );
}

const tokensOf = (
  record: ArtifactDesignTokenValues | undefined
): ArtifactDesignTokenValues => {
  const tokens: {
    -readonly [
      K in keyof ArtifactDesignTokenValues
    ]: ArtifactDesignTokenValues[K];
  } = {};
  if (!record) return tokens;
  if (record.accent) tokens.accent = record.accent;
  if (record.padding) tokens.padding = record.padding;
  if (record.radius) tokens.radius = record.radius;
  if (record.surface) tokens.surface = record.surface;
  if (record.tone) tokens.tone = record.tone;
  return tokens;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Keeps each persisted custom preset whose tokens pass the closed design
 * enums, dropping duplicates and built-in ids.
 */
export function normalizeDesignSystemPresets(
  raw: unknown
): readonly DesignSystemPreset[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set(BUILT_IN_DESIGN_PRESETS.map((preset) => preset.id));
  const presets: DesignSystemPreset[] = [];

  for (const item of raw) {
    if (!isRecord(item)) continue;
    const { id, name, tokens } = item;
    if (typeof id !== 'string' || !id || seen.has(id)) continue;
    if (typeof name !== 'string' || !name.trim()) continue;
    if (!isRecord(tokens)) continue;
    const validation = validateArtifactDesignRecord(
      { ...tokens, targetId: DESIGN_FRAME_ID },
      DESIGN_FRAME_ID
    );
    if (!validation.ok) continue;
    const valid = tokensOf(validation.record);
    if (Object.keys(valid).length === 0) continue;
    seen.add(id);
    presets.push({ id, name: name.trim().slice(0, 40), tokens: valid });
  }

  return presets;
}

const effectiveTokens = (
  record: ArtifactDesignTokenValues | undefined
): Readonly<Required<ArtifactDesignTokenValues>> => ({
  accent: record?.accent ?? DEFAULT_DESIGN_TOKENS.accent,
  padding: record?.padding ?? DEFAULT_DESIGN_TOKENS.padding,
  radius: record?.radius ?? DEFAULT_DESIGN_TOKENS.radius,
  surface: record?.surface ?? DEFAULT_DESIGN_TOKENS.surface,
  tone: record?.tone ?? DEFAULT_DESIGN_TOKENS.tone,
});

const samePreset = (
  preset: DesignSystemPreset,
  record: ArtifactDesignTokenValues | undefined
) => {
  const current = effectiveTokens(record);
  const target = effectiveTokens(preset.tokens);
  return ARTIFACT_DESIGN_TOKEN_KEYS.every(
    (key) => target[key] === current[key]
  );
};

const sameRecord = (
  next: ArtifactDesignRecord | undefined,
  previous: ArtifactDesignRecord | undefined
) => JSON.stringify(next) === JSON.stringify(previous);

function DesignPresetsCard({
  active,
  onApply,
  onDelete,
  onSave,
  presets,
  tokens,
}: {
  readonly active: DesignSystemPreset | undefined;
  readonly onApply: (preset: DesignSystemPreset) => void;
  readonly onDelete?: (presetId: string) => void;
  readonly onSave?: (preset: DesignSystemPreset) => void;
  readonly presets: readonly DesignSystemPreset[];
  readonly tokens: ArtifactDesignTokenValues;
}) {
  const [name, setName] = React.useState('');
  const [savingOpen, setSavingOpen] = React.useState(false);
  const canSave = name.trim().length > 0 && Object.keys(tokens).length > 0;

  const save = () => {
    if (!canSave || !onSave) return;
    onSave({
      id: `preset-${crypto.randomUUID()}`,
      name: name.trim().slice(0, 40),
      tokens,
    });
    setName('');
    setSavingOpen(false);
  };

  return (
    <section
      aria-label="Design presets"
      className="flex min-w-0 flex-col gap-2 rounded-xl border bg-background px-2.5 py-2"
      data-slot="artifact-design-presets"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <h3 className="me-1 shrink-0 text-xs font-medium text-muted-foreground">
          Presets
        </h3>
        <ul className="contents">
          {presets.map((preset) => {
            const selected = preset.id === active?.id;
            return (
              <li
                className={cn(
                  'flex h-7 max-w-full min-w-0 items-center rounded-full border text-xs transition-colors',
                  selected
                    ? 'border-primary/50 bg-primary/10 text-foreground'
                    : 'bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
                key={preset.id}
              >
                <button
                  aria-pressed={selected}
                  className="extend-touch-target flex h-full min-w-0 items-center gap-1 rounded-full px-2.5 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => onApply(preset)}
                  type="button"
                >
                  {selected ? <CheckIcon className="size-3 shrink-0" /> : null}
                  <span className="truncate">{preset.name}</span>
                </button>
                {!preset.builtIn && onDelete ? (
                  <button
                    aria-label={`Delete preset ${preset.name}`}
                    className="extend-touch-target me-1 grid size-5 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => onDelete(preset.id)}
                    type="button"
                  >
                    <XIcon className="size-3" />
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
        {onSave && !savingOpen ? (
          <Button
            aria-expanded={false}
            className="extend-touch-target ms-auto h-7 shrink-0 gap-1 rounded-full px-2.5 text-xs"
            onClick={() => setSavingOpen(true)}
            size="sm"
            type="button"
            variant="ghost"
          >
            <PlusIcon className="size-3" />
            Save preset
          </Button>
        ) : null}
      </div>
      {onSave && savingOpen ? (
        <form
          className="flex min-w-0 items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <Input
            aria-label="Preset name"
            autoFocus
            className="h-8 min-w-0 flex-1 text-xs pointer-coarse:text-base"
            maxLength={40}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setSavingOpen(false);
                setName('');
              }
            }}
            placeholder="Save current as preset…"
            value={name}
          />
          <Button
            className="extend-touch-target h-8 shrink-0 px-2.5 text-xs"
            disabled={!canSave}
            size="sm"
            type="submit"
            variant="secondary"
          >
            Save
          </Button>
          <Button
            aria-label="Cancel saving preset"
            className="extend-touch-target size-8 shrink-0 p-0 text-muted-foreground"
            onClick={() => {
              setSavingOpen(false);
              setName('');
            }}
            size="sm"
            type="button"
            variant="ghost"
          >
            <XIcon className="size-3.5" />
          </Button>
        </form>
      ) : null}
    </section>
  );
}

/**
 * Design canvas with live blocks, closed-enum design tokens, saved design
 * presets and a token inspector. Token edits are document records, so they
 * sync and undo like any other edit.
 */
export function ArtifactDesignWorkspace({
  cacheKey,
  className,
  initialDocument,
  initialTokens,
  onDeletePreset,
  onReloadBlocks,
  onSaveBlockState,
  onSavePreset,
  plugins,
  reloadingBlocks = false,
  savedPresets,
  savingState = false,
  schema,
  status = null,
  syncEnabled = false,
  syncStatusSlot,
  title = 'Design & Live Blocks',
  userId,
}: Readonly<{
  cacheKey?: string;
  className?: string;
  initialDocument?: DocumentJSON;
  initialTokens?: ArtifactDesignTokenValues;
  onDeletePreset?: (presetId: string) => void;
  onReloadBlocks?: (editor: Editor) => Promise<void> | void;
  onSaveBlockState?: () => Promise<void> | void;
  onSavePreset?: (preset: DesignSystemPreset) => void;
  plugins?: readonly Plugin[];
  reloadingBlocks?: boolean;
  savedPresets?: readonly DesignSystemPreset[];
  savingState?: boolean;
  schema?: EditorApplicationSchema;
  status?: Readonly<{ ok: boolean; text: string }> | null;
  syncEnabled?: boolean;
  syncStatusSlot?: React.ReactNode;
  title?: string;
  userId?: string;
}>) {
  // Hydrate immediately from the persistent preview cache or token-seeded
  // document so saved surface, accent, radius, padding, and heading tokens
  // render on frame 0 before sync opens.
  const [initialValue] = React.useState(() => {
    const cached = readCachedDesignPreview(cacheKey, schema);
    const base = cached ?? initialDocument ?? buildInitialDesignDoc();
    return applyInitialDesignTokens(base, initialTokens);
  });
  const editor = useCreateEditor({
    initialValue,
    plugins: [...ArtifactDesignKit, ...(plugins ?? [])],
    ...(userId ? { userId } : {}),
  });
  const hasSync = hasPlugin(editor, SyncPlugin);
  const syncStatus = useSyncStatus(hasSync ? editor : null);
  const hasDesignContent = useEditorSelector(hasArtifactContent, {
    dependsOn: 'document',
    editor,
  });
  const isSyncConnected =
    !syncEnabled || !hasSync || syncStatus.connection === 'live';

  // Selecting on document re-renders for local edits, undo, and remote room commits alike.
  const designRecord = useEditorSelector(
    (current) => readLiveDesignRecord(current, DESIGN_FRAME_ID),
    { dependsOn: 'document', equalityFn: sameRecord, editor }
  );

  const pendingCacheStateRef = React.useRef<Editor['state'] | null>(null);
  const cacheTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const previewFrameRef = React.useRef<HTMLDivElement | null>(null);
  const [canScrollPreviewDown, setCanScrollPreviewDown] = React.useState(false);

  React.useEffect(() => {
    const frame = previewFrameRef.current;
    const scroller = frame?.querySelector<HTMLElement>(
      '[data-slot="artifact-design-preview-scroll"]'
    );
    if (!scroller) return undefined;

    const update = () => {
      setCanScrollPreviewDown(
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 1
      );
    };

    update();
    scroller.addEventListener('scroll', update, { passive: true });
    const stopScroller = observeResize(scroller, update);
    const content = scroller.querySelector<HTMLElement>(
      `[data-artifact-node="${DESIGN_FRAME_ID}"]`
    );
    const stopContent = content ? observeResize(content, update) : undefined;

    return () => {
      scroller.removeEventListener('scroll', update);
      stopScroller();
      stopContent?.();
    };
  }, [hasDesignContent, isSyncConnected]);

  const flushDesignCache = React.useCallback(() => {
    if (cacheTimerRef.current !== null) {
      clearTimeout(cacheTimerRef.current);
      cacheTimerRef.current = null;
    }
    const pending = pendingCacheStateRef.current;
    pendingCacheStateRef.current = null;
    if (pending && cacheKey) {
      writeCachedDesignPreview(cacheKey, schema, valueOf(pending));
    }
  }, [cacheKey, schema]);

  const scheduleDesignCacheWrite = React.useCallback(
    (snapshot: Editor['state']) => {
      if (!cacheKey) return;
      pendingCacheStateRef.current = snapshot;
      if (cacheTimerRef.current !== null) return;
      cacheTimerRef.current = setTimeout(flushDesignCache, 200);
    },
    [cacheKey, flushDesignCache]
  );

  React.useEffect(() => {
    if (!cacheKey || !isSyncConnected) return;
    scheduleDesignCacheWrite(editor.state);
  }, [
    cacheKey,
    designRecord,
    editor,
    isSyncConnected,
    scheduleDesignCacheWrite,
  ]);

  React.useEffect(() => {
    window.addEventListener('pagehide', flushDesignCache);
    return () => {
      window.removeEventListener('pagehide', flushDesignCache);
      flushDesignCache();
    };
  }, [flushDesignCache]);
  const canUndo = useEditorSelector(
    (current) => Boolean(historyOf(current)?.canUndo),
    { editor }
  );
  const presets = React.useMemo(
    () => [...BUILT_IN_DESIGN_PRESETS, ...(savedPresets ?? [])],
    [savedPresets]
  );
  const tokens = tokensOf(designRecord);
  const baselineDesignRecord = React.useMemo(
    () => readArtifactDesignRecord(initialValue, DESIGN_FRAME_ID),
    [initialValue]
  );
  const designDiffs = React.useMemo(
    () =>
      diffArtifactDesignRecords(
        {
          [DESIGN_FRAME_ID]: {
            ...effectiveTokens(baselineDesignRecord),
            targetId: DESIGN_FRAME_ID,
          },
        },
        {
          [DESIGN_FRAME_ID]: {
            ...effectiveTokens(designRecord),
            targetId: DESIGN_FRAME_ID,
          },
        }
      ),
    [baselineDesignRecord, designRecord]
  );
  const activePreset = presets.find((preset) =>
    samePreset(preset, designRecord)
  );

  const isSyncReadOnly = Boolean(
    syncEnabled &&
    hasSync &&
    (syncStatus.connection === 'loading' ||
      syncStatus.connection === 'stopped' ||
      syncStatus.access === 'read')
  );

  const onDesignChange = React.useEffectEvent(() => {
    if (cacheKey && isSyncConnected) {
      scheduleDesignCacheWrite(editor.state);
    }
  });

  React.useEffect(
    () =>
      editor.subscribe((receipt) => {
        if (!hasEdits(receipt)) return;
        onDesignChange();
      }),
    [editor]
  );

  const applyTokens = (patch: ArtifactDesignTokenValues) => {
    if (isSyncReadOnly) return;
    applyArtifactDesignRecordUpdate(editor, DESIGN_FRAME_ID, patch);
  };

  const headerActions = (
    <>
      {onReloadBlocks ? (
        <Button
          aria-label="Reload blocks"
          className={ARTIFACT_HEADER_BUTTON}
          disabled={reloadingBlocks}
          onClick={() => void onReloadBlocks(editor)}
          size="sm"
          type="button"
          variant="outline"
        >
          <RefreshCwIcon
            className={cn('size-3.5', reloadingBlocks && 'animate-spin')}
          />
          <span className="hidden @[520px]:inline">
            {reloadingBlocks ? 'Reloading…' : 'Reload blocks'}
          </span>
        </Button>
      ) : null}
      {onSaveBlockState ? (
        <Button
          aria-label="Save state"
          className={ARTIFACT_HEADER_BUTTON}
          disabled={savingState}
          onClick={() => void onSaveBlockState()}
          size="sm"
          type="button"
          variant="ghost"
        >
          <SaveIcon className="size-3.5" />
          <span className="hidden @[600px]:inline">Save state</span>
        </Button>
      ) : null}
    </>
  );

  const statusBanner = status ? (
    <div
      className="flex shrink-0 items-center gap-1.5 border-b bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground"
      role="status"
    >
      {status.ok ? (
        <CheckIcon className="size-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
      ) : (
        <TriangleAlertIcon className="size-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
      )}
      <span className="min-w-0 truncate" title={status.text}>
        {status.text}
      </span>
    </div>
  ) : null;

  return (
    <EditorRoot editor={editor}>
      <ArtifactModalityShell
        banner={statusBanner}
        className={className}
        dataSlot="artifact-design-pane"
        headerActions={headerActions}
        icon={<PaletteIcon className="size-4 shrink-0 text-muted-foreground" />}
        status={syncStatusSlot}
        title={title}
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain @4xl:flex-row @4xl:overflow-hidden">
          <div
            ref={previewFrameRef}
            className="relative flex min-h-0 min-w-0 flex-1 flex-col"
            data-slot="artifact-design-preview-frame"
          >
            <SyncCanvasViewport
              ariaLabel="Design canvas"
              className="min-w-0 p-3 sm:p-4 @4xl:min-h-0 @4xl:flex-1 @4xl:overflow-y-auto"
              connectingFallback={<DesignPreviewSkeleton />}
              connectingLabel="Connecting design studio…"
              connectingSlot="design-connecting-state"
              containerSlot="artifact-design-preview-scroll"
              contentClassName="min-h-full outline-none [&>:first-child]:mt-0 [&>:first-child_h1]:mt-0 [&>:first-child_h2]:mt-0 [&>:first-child_h3]:mt-0 [&_h2]:mb-3 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_p]:mb-3 [&_p]:text-sm [&_p]:text-muted-foreground"
              frameClassName={cn(
                'mx-auto w-full max-w-5xl transition-[background-color,border-color,box-shadow] duration-200',
                getArtifactDesignClasses(effectiveTokens(designRecord)),
                'mx-auto my-0 sm:mx-auto sm:my-0'
              )}
              frameDataArtifactNode={DESIGN_FRAME_ID}
              hasContent={hasDesignContent}
              messages={DESIGN_STOP_MESSAGES}
              pausedTitle="Design sync paused"
              recoverySlot="design-recovery-state"
              syncEnabled={syncEnabled}
            />
            {canScrollPreviewDown ? (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-10 bg-linear-to-t from-background from-20% via-background/85 via-60% to-transparent"
                data-slot="artifact-design-preview-fade"
              />
            ) : null}
          </div>

          <aside
            aria-label="Design inspector"
            className="flex shrink-0 flex-col gap-2 border-t bg-muted/20 p-2.5 @4xl:w-72 @4xl:overflow-y-auto @4xl:border-s @4xl:border-t-0"
          >
            <DesignPresetsCard
              active={activePreset}
              onApply={(preset) => applyTokens(preset.tokens)}
              onDelete={onDeletePreset}
              onSave={onSavePreset}
              presets={presets}
              tokens={tokens}
            />
            <ArtifactDesignInspector
              canUndo={canUndo}
              className="w-full max-w-none shadow-none"
              diffs={designDiffs}
              onChange={applyTokens}
              onUndo={() => historyOf(editor)?.undo()}
              target="Live block surface"
              value={tokens}
            />
          </aside>
        </div>
      </ArtifactModalityShell>
    </EditorRoot>
  );
}
