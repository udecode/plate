'use client';

import { cn } from 'cn';
import { PencilLineIcon, RotateCcwIcon } from 'lucide-react';
import * as React from 'react';

import type { UiSubmitEvent } from './editable-ai-reply-model';

/**
 * Full-bleed vermilion & carbon-black screen-printed festival poster typeset
 * directly from the actual submitted artist names (zero hardcoded presets).
 */
export function FestivalPoster({
  event,
  heading,
  onEdit,
  onReplay,
}: Readonly<{
  event: UiSubmitEvent;
  heading: string;
  onEdit: () => void;
  onReplay: () => void;
}>) {
  const names = event.selectedItems.map((item) => item.label.trim());
  const customCount = event.selectedItems.filter(
    (item) => item.isCustom
  ).length;
  const longest = names.reduce((max, name) => Math.max(max, name.length), 0);

  const headlineScaleClass =
    names.length <= 2 && longest <= 8
      ? 'text-[clamp(1.625rem,min(4.6vw,6.2vh),3.75rem)] leading-[0.88]'
      : names.length <= 3 && longest <= 12
        ? 'text-[clamp(1.375rem,min(3.6vw,5vh),2.9rem)] leading-[0.9]'
        : 'text-[clamp(1.125rem,min(2.6vw,4vh),2.25rem)] leading-[0.94]';

  return (
    <article
      aria-label={`Generated festival poster for ${names.join(' + ')}`}
      className="relative flex min-h-fit flex-1 flex-col overflow-hidden rounded-xl border border-[#0D0C0B]/20 bg-[#E8391D] text-[#0D0C0B] shadow-md"
      data-revision={event.baseRevision}
      data-slot="festival-poster"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.09] mix-blend-multiply"
        style={{
          backgroundImage:
            'radial-gradient(#0D0C0B 0.75px, transparent 0.75px)',
          backgroundSize: '5px 5px',
        }}
      />

      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-2 left-2 size-2.5 border-t-2 border-l-2 border-[#0D0C0B]/70"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-2 right-2 size-2.5 border-t-2 border-r-2 border-[#0D0C0B]/70"
      />

      <div className="relative z-10 flex flex-1 flex-col justify-between p-4 sm:p-5 [@media(max-height:600px)]:px-4 [@media(max-height:600px)]:py-3.5">
        <header className="flex shrink-0 items-start justify-between gap-2 border-b-2 border-[#0D0C0B] pb-2 font-mono text-[11px] font-bold tracking-[0.06em] uppercase sm:pb-2.5 sm:text-xs sm:tracking-[0.08em]">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate whitespace-nowrap">
              NIGHT SIGNAL · EDITION 01
            </span>
            <span className="truncate opacity-75">{heading.toUpperCase()}</span>
          </div>
          <div className="shrink-0 text-right">
            <span className="inline-block rounded-xs bg-[#0D0C0B] px-1.5 py-0.5 whitespace-nowrap text-[#F8F3EC] tabular-nums">
              REV #{event.baseRevision}
            </span>
          </div>
        </header>

        <div
          className="my-auto flex flex-col gap-0.5 py-3 sm:py-5 [@media(max-height:600px)]:py-2"
          data-slot="festival-poster-lineup"
        >
          {event.selectedItems.map((item, index) => (
            <React.Fragment key={item.id}>
              {index > 0 && (
                <div className="flex items-center gap-3 py-0.5">
                  <span
                    aria-hidden="true"
                    className="h-[2.5px] flex-1 bg-[#0D0C0B]"
                  />
                  <span className="font-mono text-sm font-black tracking-tight sm:text-base">
                    +
                  </span>
                  <span
                    aria-hidden="true"
                    className="h-[2.5px] flex-1 bg-[#0D0C0B]"
                  />
                </div>
              )}
              <div className="flex items-baseline justify-between gap-2">
                <h3
                  className={cn(
                    'min-w-0 break-words font-black tracking-[-0.045em] uppercase',
                    headlineScaleClass
                  )}
                  data-custom-artist={item.isCustom ? 'true' : undefined}
                  data-slot="festival-poster-artist"
                >
                  {item.label}
                </h3>
                {item.isCustom && (
                  <span className="shrink-0 rounded-xs border border-[#0D0C0B] px-1.5 py-0.5 font-mono text-xs font-bold tracking-wider uppercase">
                    Added
                  </span>
                )}
              </div>
            </React.Fragment>
          ))}
        </div>

        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t-2 border-[#0D0C0B] pt-2.5 sm:gap-3 sm:pt-3">
          <div className="font-mono text-xs font-semibold tracking-[0.06em] uppercase">
            <span>
              {event.selectedItems.length}{' '}
              {event.selectedItems.length === 1 ? 'ACT' : 'ACTS'} ON BILL
            </span>
            {customCount > 0 && (
              <span className="ms-2 opacity-80">
                · {customCount} HUMAN-ADDED
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[#0D0C0B] px-3 text-xs font-semibold text-[#F8F3EC] transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-[#0D0C0B] focus-visible:ring-offset-2 focus-visible:ring-offset-[#E8391D] focus-visible:outline-none"
              data-slot="poster-edit-button"
              type="button"
              onClick={onEdit}
            >
              <PencilLineIcon className="size-3.5" />
              Edit lineup
            </button>
            <button
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#0D0C0B]/40 bg-[#0D0C0B]/10 px-2.5 text-xs font-semibold text-[#0D0C0B] transition-colors hover:bg-[#0D0C0B]/20 focus-visible:ring-2 focus-visible:ring-[#0D0C0B] focus-visible:ring-offset-2 focus-visible:ring-offset-[#E8391D] focus-visible:outline-none"
              data-slot="poster-replay-button"
              type="button"
              onClick={onReplay}
            >
              <RotateCcwIcon className="size-3.5" />
              Replay
            </button>
          </div>
        </footer>
      </div>
    </article>
  );
}
