'use client';

import { cn } from 'cn';
import {
  ChevronDownIcon,
  GitCompareArrowsIcon,
  LockIcon,
  RotateCcwIcon,
  StarIcon,
  Undo2Icon,
  XIcon,
} from 'lucide-react';
import {
  definePlugin,
  defineRecordSet,
  property,
  type Editor,
  type EditorDocumentValue,
  valueGet,
  recordPatch,
  recordSet,
  schemaContribution,
} from 'platejs';
import {
  ARTIFACT_DESIGN_ACCENTS,
  ARTIFACT_DESIGN_PADDINGS,
  ARTIFACT_DESIGN_RADII,
  ARTIFACT_DESIGN_RECORD_SET,
  ARTIFACT_DESIGN_SURFACES,
  ARTIFACT_DESIGN_TONES,
  type ArtifactDesignAccent,
  type ArtifactDesignPadding,
  type ArtifactDesignRadius,
  type ArtifactDesignRecord,
  type ArtifactDesignSurface,
  type ArtifactDesignTokenValues,
  type ArtifactDesignTone,
  sanitizeDocumentForShare,
  validateArtifactDesignRecord,
} from 'platejs/ai/artifacts';
import { projectAuthoredDocument } from 'platejs/authored';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';

export {
  ArtifactStatusDot,
  ArtifactStatusPill,
  type ArtifactStatusPillProps,
  type ArtifactStatusTone,
  getArtifactStatusPillClassName,
} from './artifact-status-pill';

/** Design records keyed by target id, as `artifactDesignState` holds them. */
export type ArtifactDesignState = Readonly<
  Record<string, ArtifactDesignRecord>
>;

const ARTIFACT_FRAME_TARGET_ID = 'artifact-frame';

// Drops every entry that is not a closed-enum record for its own key, so a
// loaded document can only pick classes this file ships.
const decodeDesignState = (value: unknown): ArtifactDesignState => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {};
  }

  const entries: Array<[string, unknown]> = Object.entries(value);
  const state: Record<string, ArtifactDesignRecord> = {};

  for (const [targetId, raw] of entries) {
    const validation = validateArtifactDesignRecord(raw, targetId);

    if (validation.ok) state[targetId] = validation.record;
  }

  return state;
};

/**
 * Closed-enum CRDT record set for zero-token artifact design tweaks.
 * Rejects unknown fields and off-list token values in client edits, document
 * loads, and SyncServer admission.
 */
export const artifactDesignStateSet = defineRecordSet(
  ARTIFACT_DESIGN_RECORD_SET,
  {
    fields: {
      accent: property.enum(ARTIFACT_DESIGN_ACCENTS),
      padding: property.enum(ARTIFACT_DESIGN_PADDINGS),
      radius: property.enum(ARTIFACT_DESIGN_RADII),
      surface: property.enum(ARTIFACT_DESIGN_SURFACES),
      targetId: property.string(),
      tone: property.enum(ARTIFACT_DESIGN_TONES),
    },
    mutable: true,
    scope: 'document',
    unknownFields: 'reject',
  }
);

/** Installs the typed `artifactDesignState` record set on an artifact editor. */
export const ArtifactDesignPlugin = definePlugin({
  key: 'artifactDesign',
  build() {
    return [
      schemaContribution(
        {
          records: {
            [ARTIFACT_DESIGN_RECORD_SET]: artifactDesignStateSet,
          },
        },
        'artifactDesign'
      ),
    ];
  },
});

/**
 * Writes a design-token change for one target as its own undo step via
 * `tx.records.put` (initial write) or `tx.records.patch` (updates). The merged
 * record must pass the closed-enum validator, so off-list values never reach
 * the document.
 */
export function applyArtifactDesignRecordUpdate(
  editor: Editor,
  targetId: string,
  patch: ArtifactDesignTokenValues
) {
  const existing = readArtifactDesignRecord(valueGet(editor), targetId);
  const validation = validateArtifactDesignRecord(
    { ...existing, ...patch, targetId },
    targetId
  );

  if (!validation.ok) return false;

  editor.update((tx) => {
    tx.history.newBatch();
    if (existing) {
      const nextFields: Record<string, string> = {};
      if (patch.accent !== undefined) nextFields.accent = patch.accent;
      if (patch.padding !== undefined) nextFields.padding = patch.padding;
      if (patch.radius !== undefined) nextFields.radius = patch.radius;
      if (patch.surface !== undefined) nextFields.surface = patch.surface;
      if (patch.tone !== undefined) nextFields.tone = patch.tone;
      if (Object.keys(nextFields).length > 0) {
        recordPatch(tx, artifactDesignStateSet, targetId, {
          set: nextFields,
        });
      }
    } else {
      recordSet(tx, artifactDesignStateSet, targetId, validation.record);
    }
  });

  return true;
}

/** Every validated design record in a document value, keyed by target id. */
export function readArtifactDesignState(
  value: EditorDocumentValue | undefined
): ArtifactDesignState {
  return decodeDesignState(value?.records?.[ARTIFACT_DESIGN_RECORD_SET]);
}

/** The validated design record for `targetId` in a document value. */
export function readArtifactDesignRecord(
  value: EditorDocumentValue | undefined,
  targetId: string
): ArtifactDesignRecord | undefined {
  return readArtifactDesignState(value)[targetId];
}

const collectVisibleIds = (node: unknown, ids: Set<string>): void => {
  if (Array.isArray(node)) {
    for (const item of node) collectVisibleIds(item, ids);
    return;
  }
  if (typeof node !== 'object' || node === null) return;
  const record = node as Record<string, unknown>;
  if (typeof record.id === 'string' && record.id.length > 0) {
    ids.add(record.id);
  }
  if (Array.isArray(record.children)) {
    collectVisibleIds(record.children, ids);
  }
};

/**
 * Read-only share snapshot: pending suggestions resolve to their accepted
 * text, `sanitizeDocumentForShare` strips authored, lock and suggestion
 * metadata, and only design records whose target survives (plus the workspace
 * frame when content survives) are kept in `records.artifactDesignState`.
 */
export function projectArtifactShareSnapshot(
  value: EditorDocumentValue
): EditorDocumentValue {
  const { document } = projectAuthoredDocument(value, {
    projection: 'accepted',
  });
  const allowedTargets = new Set<string>();
  collectVisibleIds(document.children, allowedTargets);
  if (document.roots) {
    for (const rootNodes of Object.values(document.roots)) {
      collectVisibleIds(rootNodes, allowedTargets);
    }
  }
  if (document.children.length > 0) {
    allowedTargets.add(ARTIFACT_FRAME_TARGET_ID);
  }

  const { children, records, roots } = sanitizeDocumentForShare(
    {
      children: document.children,
      records: { [ARTIFACT_DESIGN_RECORD_SET]: readArtifactDesignState(value) },
      ...(document.roots ? { roots: document.roots } : {}),
    },
    allowedTargets
  );
  const design = decodeDesignState(
    typeof records === 'object' && records !== null && !Array.isArray(records)
      ? Reflect.get(records, ARTIFACT_DESIGN_RECORD_SET)
      : undefined
  );

  return {
    children: children as EditorDocumentValue['children'],
    ...(roots ? { roots: roots as EditorDocumentValue['roots'] } : {}),
    ...(Object.keys(design).length > 0
      ? {
          records: {
            [ARTIFACT_DESIGN_RECORD_SET]: design,
          },
        }
      : {}),
  };
}

const FRAME_SURFACE: Record<ArtifactDesignSurface, string> = {
  dark: 'dark border-white/10 bg-zinc-950 text-zinc-50',
  default: 'border-border bg-background',
  elevated:
    'border-border bg-card shadow-xl shadow-black/5 dark:shadow-black/40',
  subtle: 'border-transparent bg-muted/50',
};

const FRAME_PADDING: Record<ArtifactDesignPadding, string> = {
  comfortable: 'p-2 sm:p-4',
  compact: 'p-0',
  spacious: 'p-4 sm:p-8',
};

const FRAME_RADIUS: Record<ArtifactDesignRadius, string> = {
  '2xl': 'rounded-2xl',
  full: 'rounded-[2rem]',
  lg: 'rounded-lg',
  md: 'rounded-md',
  sm: 'rounded-sm',
  xl: 'rounded-xl',
};

const FRAME_TONE: Record<ArtifactDesignTone, string> = {
  amber:
    '[&_h2]:text-amber-700 [&_h3]:text-amber-700 [&_[data-slot=card-title]]:text-amber-700 [&_[data-slot=live-block-title]]:text-amber-700 dark:[&_h2]:text-amber-300 dark:[&_h3]:text-amber-300 dark:[&_[data-slot=card-title]]:text-amber-300 dark:[&_[data-slot=live-block-title]]:text-amber-300',
  blue: '[&_h2]:text-blue-700 [&_h3]:text-blue-700 [&_[data-slot=card-title]]:text-blue-700 [&_[data-slot=live-block-title]]:text-blue-700 dark:[&_h2]:text-blue-300 dark:[&_h3]:text-blue-300 dark:[&_[data-slot=card-title]]:text-blue-300 dark:[&_[data-slot=live-block-title]]:text-blue-300',
  emerald:
    '[&_h2]:text-emerald-700 [&_h3]:text-emerald-700 [&_[data-slot=card-title]]:text-emerald-700 [&_[data-slot=live-block-title]]:text-emerald-700 dark:[&_h2]:text-emerald-300 dark:[&_h3]:text-emerald-300 dark:[&_[data-slot=card-title]]:text-emerald-300 dark:[&_[data-slot=live-block-title]]:text-emerald-300',
  rose: '[&_h2]:text-rose-700 [&_h3]:text-rose-700 [&_[data-slot=card-title]]:text-rose-700 [&_[data-slot=live-block-title]]:text-rose-700 dark:[&_h2]:text-rose-300 dark:[&_h3]:text-rose-300 dark:[&_[data-slot=card-title]]:text-rose-300 dark:[&_[data-slot=live-block-title]]:text-rose-300',
  violet:
    '[&_h2]:text-violet-700 [&_h3]:text-violet-700 [&_[data-slot=card-title]]:text-violet-700 [&_[data-slot=live-block-title]]:text-violet-700 dark:[&_h2]:text-violet-300 dark:[&_h3]:text-violet-300 dark:[&_[data-slot=card-title]]:text-violet-300 dark:[&_[data-slot=live-block-title]]:text-violet-300',
  zinc: '',
};

const FRAME_ACCENT: Record<ArtifactDesignAccent, string> = {
  blue: 'ring-2 ring-blue-500/40 [--primary:var(--color-blue-600)] [--primary-foreground:var(--color-white)] [--ring:var(--color-blue-500)]',
  default: '',
  emerald:
    'ring-2 ring-emerald-500/40 [--primary:var(--color-emerald-700)] [--primary-foreground:var(--color-white)] [--ring:var(--color-emerald-600)]',
  violet:
    'ring-2 ring-violet-500/40 [--primary:var(--color-violet-600)] [--primary-foreground:var(--color-white)] [--ring:var(--color-violet-500)]',
};

/**
 * Maps a design record to fixed Tailwind classes for an artifact frame.
 * Unset tokens add nothing, so a frame without a record keeps its own look.
 */
export function getArtifactDesignClasses(
  record: ArtifactDesignTokenValues | undefined
) {
  if (!record) return '';

  const { accent, padding, radius, surface, tone } = record;
  const styled = Boolean(accent || padding || radius || surface || tone);

  return cn(
    styled && 'm-2 border sm:m-3',
    surface && FRAME_SURFACE[surface],
    padding && FRAME_PADDING[padding],
    radius && FRAME_RADIUS[radius],
    tone && FRAME_TONE[tone],
    accent && FRAME_ACCENT[accent]
  );
}

const TONE_SWATCH: Record<ArtifactDesignTone, string> = {
  amber: 'bg-amber-500',
  blue: 'bg-blue-600',
  emerald: 'bg-emerald-600',
  rose: 'bg-rose-600',
  violet: 'bg-violet-600',
  zinc: 'bg-zinc-900 dark:bg-zinc-100',
};

const ACCENT_SWATCH: Record<ArtifactDesignAccent, string> = {
  blue: 'bg-blue-600',
  default: 'bg-foreground',
  emerald: 'bg-emerald-600',
  violet: 'bg-violet-600',
};

/** The token values an inspector offers; a missing key hides that control. */
export type ArtifactDesignOptions = Readonly<{
  accent?: readonly ArtifactDesignAccent[];
  padding?: readonly ArtifactDesignPadding[];
  radius?: readonly ArtifactDesignRadius[];
  surface?: readonly ArtifactDesignSurface[];
  tone?: readonly ArtifactDesignTone[];
}>;

const ALL_DESIGN_OPTIONS: ArtifactDesignOptions = {
  accent: ['default', 'blue', 'emerald', 'violet'],
  padding: ['compact', 'comfortable', 'spacious'],
  radius: ['sm', 'md', 'lg', 'xl', '2xl', 'full'],
  surface: ['default', 'subtle', 'elevated', 'dark'],
  tone: ['zinc', 'blue', 'emerald', 'amber', 'rose', 'violet'],
};

const SEGMENT_PILL =
  'h-6 shrink-0 rounded-md px-2 text-xs font-medium whitespace-nowrap text-muted-foreground capitalize transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-50 aria-checked:bg-background aria-checked:text-foreground aria-checked:shadow-xs';

const SWATCH =
  'grid size-6 place-items-center rounded-full ring-offset-2 ring-offset-background transition-[box-shadow,transform] outline-none hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 aria-checked:ring-2 aria-checked:ring-foreground';

function TokenRow({
  children,
  label,
}: {
  children: React.ReactNode;
  label: string;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
      <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
      <div
        aria-label={label}
        className="flex max-w-full min-w-0 flex-wrap justify-end gap-1"
        role="radiogroup"
      >
        {children}
      </div>
    </div>
  );
}

const NO_DIFFS: ReadonlyArray<
  Readonly<{ after: string; before: string; token: string }>
> = [];

function CopyField({
  disabled,
  label,
  maxLength,
  onCommit,
  value,
}: {
  disabled: boolean;
  label: string;
  maxLength?: number;
  onCommit: (value: string) => void;
  value: string;
}) {
  const commit = (input: string) => {
    const next = input.trim();

    if (next && next !== value) onCommit(next);
  };

  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <Input
        className="h-8 text-xs"
        data-slot="artifact-design-copy"
        disabled={disabled}
        defaultValue={value}
        maxLength={maxLength}
        onBlur={(event) => commit(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit(event.currentTarget.value);
          }
        }}
      />
    </label>
  );
}

/**
 * Compact visual inspector for closed design tokens. Every change is a direct
 * edit that costs no model tokens, and `onUndo` reverts the last one.
 */
export function ArtifactDesignInspector({
  canUndo = false,
  className,
  copy,
  diffs = NO_DIFFS,
  locked = false,
  lockedReason = 'Locked',
  onChange,
  onClose,
  onCopyChange,
  onUndo,
  options = ALL_DESIGN_OPTIONS,
  target,
  value,
}: {
  canUndo?: boolean;
  className?: string;
  /** Optional inline text field committed on blur or Enter. */
  copy?: Readonly<{ label: string; maxLength?: number; value: string }>;
  diffs?: ReadonlyArray<
    Readonly<{ after: string; before: string; token: string }>
  >;
  locked?: boolean;
  lockedReason?: string;
  onChange: (patch: ArtifactDesignTokenValues) => void;
  onClose?: () => void;
  onCopyChange?: (value: string) => void;
  onUndo?: () => void;
  options?: ArtifactDesignOptions;
  /** Name of the inspected element, like `Artifact frame` or `<Button#cta>`. */
  target: string;
  value: ArtifactDesignTokenValues;
}) {
  const activeTone = value.tone ?? 'zinc';
  const activeAccent = value.accent ?? 'default';
  const activeSurface = value.surface ?? 'default';
  const activePadding = value.padding ?? 'comfortable';
  const activeRadius = value.radius ?? 'md';

  const pills = <T extends string>(
    token: 'padding' | 'radius' | 'surface',
    values: readonly T[] | undefined,
    current: T | undefined,
    patch: (next: T) => ArtifactDesignTokenValues
  ) =>
    values?.map((item) => (
      <button
        key={item}
        aria-checked={current === item}
        aria-label={`${token} ${item}`}
        className={SEGMENT_PILL}
        disabled={locked}
        onClick={() => onChange(patch(item))}
        role="radio"
        type="button"
      >
        {item}
      </button>
    ));

  const diffTitle = diffs
    .map((diff) => `${diff.token}: ${diff.before} → ${diff.after}`)
    .join('\n');

  return (
    <div
      className={cn(
        '@container/inspector flex w-88 max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-xl border bg-popover p-2.5 text-popover-foreground shadow-lg',
        className
      )}
      data-slot="artifact-design-inspector"
      data-state={locked ? 'locked' : 'open'}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 truncate text-xs font-medium">{target}</span>
        {diffs.length > 0 ? (
          <span
            className="shrink-0 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-px text-xs font-medium text-emerald-700 tabular-nums dark:text-emerald-300"
            data-slot="artifact-design-overrides"
            title={diffTitle || 'Direct edits never call the model'}
          >
            {diffs.length} {diffs.length === 1 ? 'override' : 'overrides'}
          </span>
        ) : null}
        {locked ? (
          <span
            className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground"
            data-slot="artifact-design-locked"
          >
            <LockIcon className="size-3" />
            {lockedReason}
          </span>
        ) : null}
        <div className="ms-auto flex shrink-0 items-center gap-1">
          {onUndo ? (
            <Button
              className="h-6 shrink-0 gap-1 px-1.5 text-xs"
              data-slot="artifact-design-undo"
              disabled={!canUndo || locked}
              onClick={onUndo}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Undo2Icon className="size-3" />
              Undo
            </Button>
          ) : null}
          {onClose ? (
            <button
              aria-label="Close design inspector"
              className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={onClose}
              type="button"
            >
              <XIcon className="size-3.5" />
            </button>
          ) : null}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        {options.tone || options.accent ? (
          <div className="grid grid-cols-1 gap-x-5 gap-y-2 @[440px]/inspector:grid-cols-2">
            {options.tone ? (
              <TokenRow label="Tone">
                {options.tone.map((tone) => (
                  <button
                    key={tone}
                    aria-checked={activeTone === tone}
                    aria-label={`tone ${tone}`}
                    className={SWATCH}
                    disabled={locked}
                    onClick={() => onChange({ tone })}
                    role="radio"
                    title={tone}
                    type="button"
                  >
                    <span
                      className={cn('size-4 rounded-full', TONE_SWATCH[tone])}
                    />
                  </button>
                ))}
              </TokenRow>
            ) : null}
            {options.accent ? (
              <TokenRow label="Accent">
                {options.accent.map((accent) => (
                  <button
                    key={accent}
                    aria-checked={activeAccent === accent}
                    aria-label={`accent ${accent}`}
                    className={SWATCH}
                    disabled={locked}
                    onClick={() => onChange({ accent })}
                    role="radio"
                    title={accent}
                    type="button"
                  >
                    <span
                      className={cn(
                        'size-4 rounded-full',
                        ACCENT_SWATCH[accent]
                      )}
                    />
                  </button>
                ))}
              </TokenRow>
            ) : null}
          </div>
        ) : null}
        {options.surface || options.padding || options.radius ? (
          <div className="grid grid-cols-1 gap-x-5 gap-y-2 @[560px]/inspector:grid-cols-2">
            {options.surface ? (
              <TokenRow label="Surface">
                <div className="flex max-w-full flex-wrap rounded-lg bg-muted/60 p-0.5">
                  {pills(
                    'surface',
                    options.surface,
                    activeSurface,
                    (surface) => ({
                      surface,
                    })
                  )}
                </div>
              </TokenRow>
            ) : null}
            {options.padding ? (
              <TokenRow label="Padding">
                <div className="flex max-w-full flex-wrap rounded-lg bg-muted/60 p-0.5">
                  {pills(
                    'padding',
                    options.padding,
                    activePadding,
                    (padding) => ({
                      padding,
                    })
                  )}
                </div>
              </TokenRow>
            ) : null}
            {options.radius ? (
              <TokenRow label="Radius">
                <div className="flex max-w-full flex-wrap rounded-lg bg-muted/60 p-0.5">
                  {pills('radius', options.radius, activeRadius, (radius) => ({
                    radius,
                  }))}
                </div>
              </TokenRow>
            ) : null}
          </div>
        ) : null}
        {copy && onCopyChange ? (
          // Keyed on the stored text, so an undo or a prompt edit resets it.
          <CopyField
            key={`${target}:${copy.value}`}
            disabled={locked}
            label={copy.label}
            maxLength={copy.maxLength}
            onCommit={onCopyChange}
            value={copy.value}
          />
        ) : null}
      </div>
    </div>
  );
}

/** One scrubbable version; `ArtifactCheckpoint` already has this shape. */
export type ArtifactVersionPill = Readonly<{
  bookmarked?: boolean;
  id: string;
  label: string;
  version: number;
}>;

/**
 * Inline `v1 · v2 ★ · v3` scrubber. Selecting a pill only previews it; the
 * live version stays untouched until the host restores one.
 */
export function ArtifactVersionPills({
  className,
  comparedId = null,
  compareLabel = 'Compare',
  liveId: liveIdProp,
  onCompare,
  onSelect,
  onToggleBookmark,
  previewId = null,
  proposedIds,
  versions,
}: {
  className?: string;
  /** The secondary version being compared against, when compare mode is active. */
  comparedId?: string | null;
  compareLabel?: string;
  /** The live version; defaults to the last non-proposed one. */
  liveId?: string;
  onCompare?: () => void;
  onSelect: (id: string) => void;
  onToggleBookmark?: (id: string) => void;
  /** The previewed version, or null while the live version shows. */
  previewId?: string | null;
  /** Pending checkpoint ids awaiting review (shown as Proposed without the live dot). */
  proposedIds?: ReadonlySet<string>;
  versions: readonly ArtifactVersionPill[];
}) {
  const liveId =
    liveIdProp !== undefined
      ? liveIdProp
      : [...versions].reverse().find((item) => !proposedIds?.has(item.id))?.id;
  const shownId = previewId ?? liveId;

  return (
    <div
      aria-label="Versions"
      className={cn(
        'flex max-w-full min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]',
        className
      )}
      data-slot="artifact-version-pills"
      role="toolbar"
    >
      {versions.map((item, index) => {
        const proposed = Boolean(proposedIds?.has(item.id));
        const live = !proposed && item.id === liveId;
        const shown = proposed || item.id === shownId;
        const showBookmark = Boolean(
          onToggleBookmark &&
          (item.bookmarked || shown || item.id === comparedId)
        );

        return (
          <React.Fragment key={item.id}>
            {index > 0 ? (
              <span aria-hidden className="text-xs text-muted-foreground/50">
                ·
              </span>
            ) : null}
            <span
              className={cn(
                'group/pill inline-flex h-6 shrink-0 items-center rounded-full border border-transparent transition-colors',
                shown && 'border-border bg-background shadow-xs'
              )}
              data-slot="artifact-version-pill"
              data-state={
                proposed
                  ? 'proposed'
                  : live
                    ? 'live'
                    : shown
                      ? 'preview'
                      : 'idle'
              }
            >
              <button
                aria-label={`${proposed ? 'Proposed' : live ? 'Live' : 'Preview'} v${item.version}: ${item.label}`}
                aria-pressed={shown}
                className={cn(
                  'inline-flex h-6 items-center gap-1 rounded-full ps-2 text-xs font-medium tabular-nums transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                  showBookmark ? 'pe-0.5' : 'pe-2',
                  shown
                    ? 'text-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                onClick={() => onSelect(item.id)}
                title={item.label}
                type="button"
              >
                {live ? (
                  <span className="size-1.5 rounded-full bg-emerald-500" />
                ) : null}
                <span>v{item.version}</span>
                {proposed ? (
                  <span className="font-normal text-muted-foreground">
                    · Proposed
                  </span>
                ) : null}
              </button>
              {showBookmark ? (
                <button
                  aria-label={`${item.bookmarked ? 'Remove bookmark' : 'Bookmark'} v${item.version}`}
                  aria-pressed={Boolean(item.bookmarked)}
                  className="grid size-5 place-items-center rounded-full pe-0.5 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                  data-slot="artifact-version-bookmark"
                  onClick={() => onToggleBookmark?.(item.id)}
                  type="button"
                >
                  <StarIcon
                    className={cn(
                      'size-3',
                      item.bookmarked
                        ? 'fill-amber-400 text-amber-500'
                        : 'text-muted-foreground'
                    )}
                  />
                </button>
              ) : null}
            </span>
          </React.Fragment>
        );
      })}
      {onCompare ? (
        <button
          className="ms-1 inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          data-slot="artifact-version-compare"
          onClick={onCompare}
          type="button"
        >
          <GitCompareArrowsIcon className="size-3" />
          {compareLabel}
        </button>
      ) : null}
    </div>
  );
}

/**
 * Compact `v3 ▾` version menu for an artifact header. Selecting a row only
 * previews it; the live version stays untouched until the host restores one.
 * Pass `hydrating` while server persistence is loading so the trigger shows a
 * neutral placeholder instead of a guessed version, and `artifactKey` to scope
 * the monotonic non-downgrade guard to the active artifact.
 */
export function ArtifactVersionPicker({
  artifactKey,
  className,
  compareActive = false,
  hydrating = false,
  liveId: liveIdProp,
  onCompare,
  onExitPreview,
  onRestore,
  onSelect,
  onToggleBookmark,
  previewId = null,
  proposedIds,
  savedLabel,
  versions,
}: {
  /** Identity key of the artifact so monotonic non-downgrade resets on switch. */
  artifactKey?: string;
  className?: string;
  /** Whether compare mode is on; marks the Compare toggle pressed. */
  compareActive?: boolean;
  /** Renders a neutral skeleton pill until server-confirmed versions settle. */
  hydrating?: boolean;
  /** The live version; defaults to the last non-proposed one. */
  liveId?: string;
  onCompare?: () => void;
  onExitPreview?: () => void;
  onRestore?: (id: string) => void;
  onSelect: (id: string) => void;
  onToggleBookmark?: (id: string) => void;
  /** The previewed version, or null while the live version shows. */
  previewId?: string | null;
  /** Pending checkpoint ids awaiting review (shown as Proposed without the live dot). */
  proposedIds?: ReadonlySet<string>;
  /** Persistence status shown in the footer, such as `Saved v3`. */
  savedLabel?: string;
  versions: readonly ArtifactVersionPill[];
}) {
  const [open, setOpen] = React.useState(false);
  const latestId = versions.at(-1)?.id;
  const liveId =
    liveIdProp !== undefined
      ? liveIdProp
      : [...versions].reverse().find((item) => !proposedIds?.has(item.id))?.id;
  const shownId = previewId ?? latestId ?? liveId;
  const shown = versions.find((item) => item.id === shownId) ?? versions.at(-1);
  const resolvedKey =
    artifactKey ??
    (liveId?.includes(':')
      ? liveId.slice(0, liveId.indexOf(':'))
      : versions[0]?.id.includes(':')
        ? versions[0].id.slice(0, versions[0].id.indexOf(':'))
        : undefined);
  const [confirmedFloor, setConfirmedFloor] = React.useState<Readonly<{
    key: string | undefined;
    pill: ArtifactVersionPill;
  }> | null>(null);
  const previewing = Boolean(
    previewId && shown && shown.id !== (latestId ?? liveId)
  );

  if (!hydrating && !previewing && shown && shown.version > 0) {
    const sameKey = confirmedFloor?.key === resolvedKey;
    const shouldUpdate =
      !confirmedFloor ||
      !sameKey ||
      shown.version > confirmedFloor.pill.version ||
      (shown.version === confirmedFloor.pill.version &&
        (confirmedFloor.pill.id !== shown.id ||
          confirmedFloor.pill.bookmarked !== shown.bookmarked ||
          confirmedFloor.pill.label !== shown.label));

    if (shouldUpdate) {
      setConfirmedFloor({ key: resolvedKey, pill: shown });
    }
  }

  const activeFloor =
    confirmedFloor && confirmedFloor.key === resolvedKey
      ? confirmedFloor.pill
      : null;

  const hydratingPlaceholder = (
    <span
      aria-busy="true"
      aria-label="Loading versions"
      className={cn(
        'extend-touch-target inline-flex h-9 shrink-0 items-center gap-1 rounded-md border border-transparent bg-transparent px-2 text-xs font-medium text-muted-foreground md:h-7',
        className
      )}
      data-slot="artifact-version-picker"
      data-state="hydrating"
      role="status"
    >
      <span className="h-3 w-3.5 animate-pulse rounded-xs bg-muted-foreground/20 motion-reduce:animate-none" />
      <ChevronDownIcon className="size-3 text-muted-foreground/50" />
    </span>
  );

  if (hydrating && !activeFloor) {
    return hydratingPlaceholder;
  }

  const displayed =
    !previewing &&
    activeFloor &&
    (!shown || shown.version < activeFloor.version)
      ? activeFloor
      : shown;

  if (!displayed || displayed.version <= 0) {
    return hydrating ? hydratingPlaceholder : null;
  }

  const effectiveVersions =
    !previewing && !versions.some((item) => item.id === displayed.id)
      ? [...versions, displayed]
      : versions;
  const effectiveLiveId =
    !previewing && displayed.id !== shown?.id ? displayed.id : liveId;

  const displayedProposed = Boolean(proposedIds?.has(displayed.id));

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button
          aria-label={`Versions: ${previewing ? 'previewing' : displayedProposed ? 'proposed' : 'live'} v${displayed.version}`}
          className={cn(
            'extend-touch-target h-9 shrink-0 gap-1 rounded-md border border-transparent px-2 text-xs font-medium tabular-nums md:h-7',
            className
          )}
          data-slot="artifact-version-picker"
          data-state={
            previewing ? 'preview' : displayedProposed ? 'proposed' : 'live'
          }
          size="sm"
          type="button"
          variant="ghost"
        >
          {previewing ? (
            <span className="size-1.5 rounded-full bg-amber-500" />
          ) : null}
          <span>v{displayed.version}</span>
          {displayedProposed ? (
            <span className="ms-0.5 font-normal text-muted-foreground">
              Proposed
            </span>
          ) : null}
          {displayed.bookmarked ? (
            <StarIcon className="size-3 fill-amber-400 text-amber-500" />
          ) : null}
          <ChevronDownIcon className="size-3 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-88 max-w-[calc(100vw-2rem)] gap-0 p-1.5"
        data-slot="artifact-version-picker-content"
      >
        <div className="flex h-7 items-center justify-between gap-2 ps-2">
          <span className="text-xs font-medium text-muted-foreground">
            Versions
          </span>
          {onCompare ? (
            <Button
              aria-pressed={compareActive}
              className="h-6 gap-1 px-2 text-xs aria-pressed:bg-muted aria-pressed:text-foreground"
              data-slot="artifact-version-compare"
              onClick={onCompare}
              size="sm"
              type="button"
              variant="ghost"
            >
              <GitCompareArrowsIcon className="size-3" />
              Compare
            </Button>
          ) : null}
        </div>
        <ol
          aria-label="Versions"
          className="flex max-h-72 flex-col gap-0.5 overflow-y-auto py-0.5"
        >
          {[...effectiveVersions].reverse().map((item) => {
            const proposed = Boolean(proposedIds?.has(item.id));
            const live = !proposed && item.id === effectiveLiveId;
            const current = item.id === displayed.id;

            return (
              <li
                key={item.id}
                className={cn(
                  'group/version flex min-w-0 items-center gap-0.5 rounded-md pe-1 transition-colors hover:bg-muted/60',
                  current && 'bg-muted'
                )}
                data-slot="artifact-version-picker-item"
                data-state={
                  proposed
                    ? 'proposed'
                    : live
                      ? 'live'
                      : current
                        ? 'preview'
                        : 'idle'
                }
              >
                <button
                  aria-label={`${proposed ? 'Proposed' : live ? 'Live' : 'Preview'} v${item.version}: ${item.label}`}
                  aria-pressed={current}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                  onClick={() => {
                    onSelect(item.id);
                    setOpen(false);
                  }}
                  type="button"
                >
                  <span className="w-7 shrink-0 text-xs font-medium text-muted-foreground tabular-nums">
                    v{item.version}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm">
                    {item.label}
                  </span>
                  {proposed ? (
                    <span className="inline-flex shrink-0 items-center text-xs text-muted-foreground">
                      Proposed
                    </span>
                  ) : live ? (
                    <span className="inline-flex shrink-0 items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400">
                      <span className="size-1.5 rounded-full bg-emerald-500" />
                      Live
                    </span>
                  ) : null}
                </button>
                {onRestore && !live && !proposed ? (
                  <Button
                    aria-label={`Restore v${item.version}`}
                    className="size-6 shrink-0 text-muted-foreground hover:text-foreground"
                    data-slot="artifact-version-restore"
                    onClick={() => {
                      setConfirmedFloor(null);
                      onRestore(item.id);
                      setOpen(false);
                    }}
                    size="icon-xs"
                    title={`Restore v${item.version}`}
                    type="button"
                    variant="ghost"
                  >
                    <RotateCcwIcon className="size-3" />
                  </Button>
                ) : null}
                {onToggleBookmark ? (
                  <button
                    aria-label={`${item.bookmarked ? 'Remove bookmark' : 'Bookmark'} v${item.version}`}
                    aria-pressed={Boolean(item.bookmarked)}
                    className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                    data-slot="artifact-version-bookmark"
                    onClick={() => onToggleBookmark(item.id)}
                    type="button"
                  >
                    <StarIcon
                      className={cn(
                        'size-3',
                        item.bookmarked
                          ? 'fill-amber-400 text-amber-500'
                          : 'text-muted-foreground/70'
                      )}
                    />
                  </button>
                ) : null}
              </li>
            );
          })}
        </ol>
        {previewing && onExitPreview ? (
          <Button
            className="mt-1 h-7 w-full text-xs"
            data-slot="artifact-version-exit-preview"
            onClick={() => {
              onExitPreview();
              setOpen(false);
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            Exit preview
          </Button>
        ) : savedLabel ? (
          <p
            className="border-t px-2 pt-1.5 pb-0.5 font-mono text-xs text-muted-foreground"
            data-slot="artifact-version-saved"
          >
            {savedLabel}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
