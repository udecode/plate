import { cn } from 'cn';
import { LockIcon, ShieldCheckIcon } from 'lucide-react';
import * as React from 'react';

import type {
  BuildingBlockDefinition,
  DropdownPreset,
  StyleBlueprint,
  StyleBlueprintSlot,
} from '@/registry/lib/format-blocks-engine';

import {
  DROPDOWN_DOT_CLASSES,
  DROPDOWN_TONE_CLASSES,
  dropdownPillClassName,
} from './dropdown-chip-static';

const SLOT_LABELS: Readonly<
  Record<StyleBlueprintSlot['kind'], (slot: StyleBlueprintSlot) => string>
> = {
  callout: (slot) => `Callout · ${'tone' in slot ? slot.tone : ''}`,
  divider: () => 'Divider',
  'dropdown-row': () => 'Status row',
  heading: (slot) => `H${'level' in slot ? slot.level : ''}`,
  list: (slot) =>
    'ordered' in slot && slot.ordered ? 'Numbered list' : 'Bullet list',
  paragraph: () => 'Paragraph',
  table: (slot) =>
    'columnCount' in slot ? `Table · ${slot.columnCount} cols` : 'Table',
};

export function formatBlueprintSlot(slot: StyleBlueprintSlot): string {
  return SLOT_LABELS[slot.kind](slot);
}

/**
 * Lists a blueprint's tokens. A `StyleBlueprint` holds only enums and
 * buckets, so nothing here can echo exemplar text.
 */
export function StyleBlueprintTokens({
  blueprint,
  className,
}: Readonly<{ blueprint: StyleBlueprint; className?: string }>) {
  const { metrics, outlineSlots, typography } = blueprint;
  const tokens: ReadonlyArray<readonly [string, string]> = [
    ['Font', typography.fontFamily],
    ['Headings', typography.headingScale],
    ['Line height', typography.lineHeight],
    ['Spacing', typography.paragraphSpacing],
    ['Align', typography.alignment],
    ['Callouts', typography.calloutTone],
    ['Voice', metrics.voiceRegister],
    ['Sentence', `~${metrics.avgSentenceWordsBucket} words`],
    ['Bullets', metrics.bulletDensity],
    ['Status pills', metrics.usesDropdownChips ? 'yes' : 'no'],
  ];

  return (
    <div
      className={cn('flex flex-col gap-2 text-xs', className)}
      data-slot="style-blueprint-tokens"
    >
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
        {tokens.map(([label, value]) => (
          <div key={label} className="flex min-w-0 justify-between gap-2">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="truncate font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      {outlineSlots.length > 0 && (
        <p
          className="text-muted-foreground"
          data-slot="style-blueprint-outline"
        >
          {outlineSlots.map(formatBlueprintSlot).join(' → ')}
        </p>
      )}
    </div>
  );
}

export type FormatBlocksSummaryStaticProps = Readonly<{
  blocks: readonly BuildingBlockDefinition[];
  blueprint?: StyleBlueprint | null;
  className?: string;
  presets: readonly DropdownPreset[];
}>;

/** Server-rendered summary of a workspace's style, blocks and status presets. */
export function FormatBlocksSummaryStatic({
  blocks,
  blueprint,
  className,
  presets,
}: FormatBlocksSummaryStaticProps) {
  const approved = blocks.filter(
    (block) => block.scope === 'org' && block.status === 'approved'
  );

  return (
    <section
      className={cn('flex flex-col gap-4 text-sm', className)}
      data-slot="format-blocks-summary-static"
    >
      {blueprint && (
        <div className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold text-muted-foreground uppercase">
            Style blueprint
          </h3>
          <StyleBlueprintTokens blueprint={blueprint} />
        </div>
      )}
      <div className="flex flex-col gap-2">
        <h3 className="text-xs font-semibold text-muted-foreground uppercase">
          Approved building blocks
        </h3>
        <ul className="flex flex-col gap-1">
          {approved.map((block) => (
            <li key={block.blockId} className="flex items-center gap-2">
              <ShieldCheckIcon className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span className="truncate font-medium">{block.title}</span>
              {block.locked && (
                <LockIcon
                  aria-label="Locked"
                  className="size-3 text-muted-foreground"
                />
              )}
              <span className="ms-auto text-xs text-muted-foreground">
                {block.category}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-col gap-2">
        <h3 className="text-xs font-semibold text-muted-foreground uppercase">
          Status presets
        </h3>
        <ul className="flex flex-col gap-1.5">
          {presets.map((preset) => (
            <li
              key={preset.presetId}
              className="flex flex-wrap items-center gap-1"
            >
              <span className="me-1 font-medium">{preset.label}</span>
              {preset.options.map((option) => (
                <span
                  key={option.value}
                  className={cn(
                    dropdownPillClassName,
                    DROPDOWN_TONE_CLASSES[option.tone]
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      'size-1.5 rounded-full',
                      DROPDOWN_DOT_CLASSES[option.tone]
                    )}
                  />
                  {option.label}
                </span>
              ))}
              {preset.locked && (
                <LockIcon
                  aria-label="Locked org preset"
                  className="size-3 text-muted-foreground"
                />
              )}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
