'use client';

import {
  CheckIcon,
  PaletteIcon,
  RefreshCwIcon,
  SaveIcon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import type {
  Editor,
  EditorApplicationSchema,
  EditorDocumentValue,
  PluginReference,
} from 'platejs';
import {
  ARTIFACT_DESIGN_RECORD_SET,
  ARTIFACT_DESIGN_TOKEN_KEYS,
  type ArtifactDesignRecord,
  type ArtifactDesignTokenValues,
  validateArtifactDesignRecord,
} from 'platejs/ai/artifacts';
import {
  EditorContent,
  EditorRoot,
  useCreateEditor,
  useEditorSelector,
} from 'platejs/react';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

import {
  ArtifactDesignInspector,
  ArtifactDesignPlugin,
  applyArtifactDesignRecordUpdate,
  artifactDesignStateSet,
  getArtifactDesignClasses,
  readArtifactDesignRecord,
  readArtifactDesignState,
} from './artifact-ux';
import { BasicNodesKit } from './basic-nodes';
import { LiveBlockKit } from './live-block';
import { LIVE_BLOCK_TYPE, type LiveBlockSpec } from './live-block-schema';

/** Design record target that styles the whole canvas frame. */
export const DESIGN_FRAME_ID = 'design-studio-frame';

export type DesignSystemPreset = Readonly<{
  builtIn?: boolean;
  id: string;
  name: string;
  tokens: ArtifactDesignTokenValues;
}>;

export const BUILT_IN_DESIGN_PRESETS: readonly DesignSystemPreset[] = [
  {
    builtIn: true,
    id: 'builtin-default',
    name: 'Default',
    tokens: {
      accent: 'default',
      padding: 'comfortable',
      radius: 'lg',
      surface: 'default',
      tone: 'zinc',
    },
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

export function buildInitialDesignDoc(): EditorDocumentValue {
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
        spec: DEFAULT_DESIGN_BLOCK_SPEC,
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
const LEGACY_DESIGN_PREVIEW_CACHE_PREFIX = 'artifact-design-preview:v1:';
const MAX_DESIGN_PREVIEW_CACHE_ENTRIES = 20;
const MAX_DESIGN_PREVIEW_CACHE_BYTES = 262_144;
const designPreviewMemoryCache = new Map<string, EditorDocumentValue>();

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isBlankDesignDocument = (
  value: EditorDocumentValue | undefined
): boolean => {
  if (!value || value.children.length === 0) return true;
  if (value.children.length !== 1) return false;
  const first = value.children[0];
  return (
    'type' in first &&
    first.type === 'paragraph' &&
    Array.isArray(first.children) &&
    first.children.length === 1 &&
    'text' in first.children[0] &&
    first.children[0].text === ''
  );
};

const resolvePreviewCacheKey = (
  cacheKey: string,
  schema?: EditorApplicationSchema
) => `${schema?.id ?? 'default'}:${schema?.version ?? 0}:${cacheKey}`;

const snapshotDesignPreview = (
  value: EditorDocumentValue
): EditorDocumentValue | null => {
  if (isBlankDesignDocument(value)) return null;
  const designState = readArtifactDesignState(value);
  return {
    children: value.children,
    ...(Object.keys(designState).length > 0
      ? { records: { [ARTIFACT_DESIGN_RECORD_SET]: designState } }
      : {}),
  };
};

const applyInitialDesignTokens = (
  doc: EditorDocumentValue,
  initialTokens?: ArtifactDesignTokenValues
): EditorDocumentValue => {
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

const storePreviewInMemory = (key: string, doc: EditorDocumentValue) => {
  if (designPreviewMemoryCache.has(key)) {
    designPreviewMemoryCache.delete(key);
  } else if (
    designPreviewMemoryCache.size >= MAX_DESIGN_PREVIEW_CACHE_ENTRIES
  ) {
    const oldest = designPreviewMemoryCache.keys().next().value;
    if (oldest !== undefined) designPreviewMemoryCache.delete(oldest);
  }
  designPreviewMemoryCache.set(key, doc);
};

const parseStoredDesignPreview = (
  raw: string | null
): EditorDocumentValue | undefined => {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.children)) return undefined;
    const candidate: EditorDocumentValue = {
      children: parsed.children as EditorDocumentValue['children'],
      ...(isRecord(parsed.records)
        ? { records: parsed.records as EditorDocumentValue['records'] }
        : {}),
    };
    return snapshotDesignPreview(candidate) ?? undefined;
  } catch {
    return undefined;
  }
};

const readPersistentPreviewIndex = (storage: Storage): string[] => {
  try {
    const raw = storage.getItem(DESIGN_PREVIEW_CACHE_INDEX_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === 'string')
      : [];
  } catch {
    return [];
  }
};

const writePersistentPreview = (fullKey: string, serialized: string) => {
  if (
    typeof window === 'undefined' ||
    serialized.length > MAX_DESIGN_PREVIEW_CACHE_BYTES
  ) {
    return;
  }
  try {
    const storage = window.localStorage;
    const nextIndex = readPersistentPreviewIndex(storage).filter(
      (entry) => entry !== fullKey
    );
    nextIndex.push(fullKey);
    while (nextIndex.length > MAX_DESIGN_PREVIEW_CACHE_ENTRIES) {
      const evicted = nextIndex.shift();
      if (evicted) {
        storage.removeItem(`${DESIGN_PREVIEW_CACHE_PREFIX}${evicted}`);
      }
    }
    storage.setItem(`${DESIGN_PREVIEW_CACHE_PREFIX}${fullKey}`, serialized);
    storage.setItem(DESIGN_PREVIEW_CACHE_INDEX_KEY, JSON.stringify(nextIndex));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
};

/** Reads a previously synced design preview snapshot (including saved frame tokens). */
export const readCachedDesignPreview = (
  cacheKey: string | undefined,
  schema?: EditorApplicationSchema
): EditorDocumentValue | undefined => {
  if (!cacheKey) return undefined;
  const fullKey = resolvePreviewCacheKey(cacheKey, schema);
  const memory = designPreviewMemoryCache.get(fullKey);
  if (memory && !isBlankDesignDocument(memory)) {
    return structuredClone(memory);
  }
  if (typeof window === 'undefined') return undefined;
  try {
    const fromLocal = parseStoredDesignPreview(
      window.localStorage.getItem(`${DESIGN_PREVIEW_CACHE_PREFIX}${fullKey}`)
    );
    const sanitized =
      fromLocal ??
      parseStoredDesignPreview(
        window.sessionStorage.getItem(
          `${LEGACY_DESIGN_PREVIEW_CACHE_PREFIX}${fullKey}`
        )
      );
    if (!sanitized) return undefined;
    storePreviewInMemory(fullKey, sanitized);
    if (!fromLocal) {
      writePersistentPreview(fullKey, JSON.stringify(sanitized));
    }
    return structuredClone(sanitized);
  } catch {
    return undefined;
  }
};

/** Persists a synced design preview snapshot (blocks and validated tokens) in a bounded LRU cache. */
export const writeCachedDesignPreview = (
  cacheKey: string | undefined,
  schema: EditorApplicationSchema | undefined,
  value: EditorDocumentValue
) => {
  if (!cacheKey) return;
  const snapshot = snapshotDesignPreview(value);
  if (!snapshot) return;
  const fullKey = resolvePreviewCacheKey(cacheKey, schema);
  const cloned = structuredClone(snapshot);
  storePreviewInMemory(fullKey, cloned);
  writePersistentPreview(fullKey, JSON.stringify(cloned));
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

const samePreset = (
  preset: DesignSystemPreset,
  record: ArtifactDesignTokenValues | undefined
) =>
  record !== undefined &&
  ARTIFACT_DESIGN_TOKEN_KEYS.every((key) => preset.tokens[key] === record[key]);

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
  const canSave = name.trim().length > 0 && Object.keys(tokens).length > 0;

  const save = () => {
    if (!canSave || !onSave) return;
    onSave({
      id: `preset-${crypto.randomUUID()}`,
      name: name.trim().slice(0, 40),
      tokens,
    });
    setName('');
  };

  return (
    <section
      aria-label="Design presets"
      className="flex min-w-0 flex-col gap-2.5 rounded-xl border bg-background p-3"
      data-slot="artifact-design-presets"
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h3 className="text-xs font-medium">Design presets</h3>
        <span
          className={cn(
            'min-w-0 truncate text-xs',
            active ? 'text-primary' : 'text-muted-foreground'
          )}
        >
          {active ? active.name : 'Custom'}
        </span>
      </div>
      <ul className="flex min-w-0 flex-wrap gap-1.5">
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
      {onSave ? (
        <form
          className="flex min-w-0 items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <Input
            aria-label="Preset name"
            className="h-8 min-w-0 flex-1 text-xs pointer-coarse:text-base"
            maxLength={40}
            onChange={(event) => setName(event.target.value)}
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
  headerTarget,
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
}: Readonly<{
  cacheKey?: string;
  className?: string;
  headerTarget?: HTMLElement | null;
  initialDocument?: EditorDocumentValue;
  initialTokens?: ArtifactDesignTokenValues;
  onDeletePreset?: (presetId: string) => void;
  onReloadBlocks?: (editor: Editor) => Promise<void> | void;
  onSaveBlockState?: () => Promise<void> | void;
  onSavePreset?: (preset: DesignSystemPreset) => void;
  plugins?: readonly PluginReference[];
  reloadingBlocks?: boolean;
  savedPresets?: readonly DesignSystemPreset[];
  savingState?: boolean;
  schema?: EditorApplicationSchema;
  status?: Readonly<{ ok: boolean; text: string }> | null;
  syncEnabled?: boolean;
  syncStatusSlot?: React.ReactNode;
  title?: string;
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
    ...(schema ? { schema } : {}),
  });
  const syncApi = useSyncApi(editor);
  const syncStatus = useSyncStatus(syncApi ? editor : null);
  const isBlank = useEditorSelector(
    editor,
    (current) => isBlankDesignDocument(current.read.value()),
    { dependsOn: 'document' }
  );
  const isSyncConnected =
    !syncEnabled || !syncApi || syncStatus.connection === 'connected';
  const isWaitingEmpty = Boolean(
    syncEnabled &&
    syncApi &&
    syncStatus.connection !== 'connected' &&
    syncStatus.connection !== 'stopped' &&
    isBlank
  );

  // Selecting on the record set re-renders for local edits, undo, and
  // remote room commits alike.
  const designRecord = useEditorSelector(
    editor,
    (current) =>
      readArtifactDesignRecord(current.read.value(), DESIGN_FRAME_ID),
    { dependsOn: { recordSet: artifactDesignStateSet }, equalityFn: sameRecord }
  );

  React.useEffect(() => {
    if (!cacheKey || !isSyncConnected) return;
    writeCachedDesignPreview(cacheKey, schema, editor.read.value());
  }, [cacheKey, designRecord, editor, isSyncConnected, schema]);
  const canUndo = useEditorSelector(
    editor,
    (current) => current.read.history().undos.length > 0
  );
  const presets = React.useMemo(
    () => [...BUILT_IN_DESIGN_PRESETS, ...(savedPresets ?? [])],
    [savedPresets]
  );
  const tokens = tokensOf(designRecord);
  const activePreset = presets.find((preset) =>
    samePreset(preset, designRecord)
  );

  const isSyncReadOnly = Boolean(
    syncEnabled &&
    syncApi &&
    (syncStatus.connection === 'opening' ||
      syncStatus.connection === 'stopped' ||
      syncStatus.access === 'read')
  );

  const applyTokens = (patch: ArtifactDesignTokenValues) => {
    if (isSyncReadOnly) return;
    applyArtifactDesignRecordUpdate(editor, DESIGN_FRAME_ID, patch);
  };

  const headerActions = (
    <>
      {syncStatusSlot}
      {onReloadBlocks ? (
        <Button
          aria-label="Reload blocks"
          className="extend-touch-target h-7 gap-1 px-2 text-xs"
          disabled={reloadingBlocks}
          onClick={() => void onReloadBlocks(editor)}
          size="sm"
          type="button"
          variant="outline"
        >
          <RefreshCwIcon
            className={cn('size-3.5', reloadingBlocks && 'animate-spin')}
          />
          <span className="hidden sm:inline">
            {reloadingBlocks ? 'Reloading…' : 'Reload blocks'}
          </span>
        </Button>
      ) : null}
      {onSaveBlockState ? (
        <Button
          aria-label="Save state"
          className="extend-touch-target h-7 gap-1 px-2 text-xs"
          disabled={savingState}
          onClick={() => void onSaveBlockState()}
          size="sm"
          type="button"
          variant="ghost"
        >
          <SaveIcon className="size-3.5" />
          <span className="hidden sm:inline">Save state</span>
        </Button>
      ) : null}
    </>
  );

  return (
    <EditorRoot
      editor={editor}
      onValueChange={({ value }) => {
        if (cacheKey && isSyncConnected) {
          writeCachedDesignPreview(cacheKey, schema, value);
        }
      }}
    >
      <div
        className={cn(
          '@container flex h-full min-h-0 flex-col bg-background',
          className
        )}
        data-slot="artifact-design-pane"
      >
        {headerTarget === undefined ? (
          <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b px-3">
            <div className="flex min-w-0 items-center gap-2">
              <PaletteIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate text-sm font-medium">{title}</span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {headerActions}
            </div>
          </div>
        ) : headerTarget ? (
          createPortal(headerActions, headerTarget)
        ) : null}

        {status ? (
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
        ) : null}

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain @4xl:flex-row @4xl:overflow-hidden">
          <div className="min-w-0 shrink-0 px-4 py-5 sm:px-8 sm:py-7 @4xl:min-h-0 @4xl:flex-1 @4xl:shrink @4xl:overflow-y-auto">
            <div
              className={cn(
                'mx-auto w-full max-w-5xl transition-[background-color,border-color,box-shadow] duration-200',
                getArtifactDesignClasses(designRecord),
                'mx-auto my-0 sm:mx-auto sm:my-0',
                Boolean(
                  designRecord &&
                  !designRecord.padding &&
                  (designRecord.accent ||
                    designRecord.radius ||
                    designRecord.surface ||
                    designRecord.tone)
                ) && 'p-4'
              )}
              data-artifact-node={DESIGN_FRAME_ID}
            >
              {isWaitingEmpty ? <DesignPreviewSkeleton /> : null}
              <EditorContent
                aria-label="Design canvas"
                className={cn(
                  'min-h-full outline-none [&>:first-child]:mt-0 [&>:first-child_h1]:mt-0 [&>:first-child_h2]:mt-0 [&>:first-child_h3]:mt-0 [&_h2]:mb-3 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_p]:mb-3 [&_p]:text-sm [&_p]:text-muted-foreground',
                  isWaitingEmpty && 'sr-only'
                )}
              />
            </div>
          </div>

          <aside
            aria-label="Design inspector"
            className="flex shrink-0 flex-col gap-3 border-t bg-muted/20 p-3 @4xl:w-72 @4xl:overflow-y-auto @4xl:border-s @4xl:border-t-0"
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
              onChange={applyTokens}
              onUndo={() => editor.api.history.undo()}
              target="Live block surface"
              value={tokens}
            />
          </aside>
        </div>
      </div>
    </EditorRoot>
  );
}
