'use client';

import { cn } from 'cn';
import * as React from 'react';

import {
  type LineupOption,
  parseLineupHeading,
} from './editable-ai-reply-model';

/**
 * Widest advance of each glyph group in the black uppercase face, in em. Names
 * are sized from it before paint, so a live keystroke never reflows the sheet.
 */
function posterEms(name: string): number {
  let ems = 0;
  for (const glyph of name.toUpperCase()) {
    if (/[\sI.,:;'’!|]/u.test(glyph)) ems += 0.27;
    else if (/[EFJL1-]/u.test(glyph)) ems += 0.57;
    else if (/[MW]/u.test(glyph) || (glyph.codePointAt(0) ?? 0) > 0x2e_7f) {
      ems += 1.02;
    } else ems += 0.74;
  }
  return Math.max(ems, 1);
}

/** Night Signal key art: a rising disc and its broadcast rings in a second ink. */
function SignalArt() {
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute -end-[14%] -bottom-[18%] h-[112%] max-w-none text-[#F6603F]"
      fill="none"
      viewBox="0 0 400 400"
    >
      <circle cx="200" cy="200" fill="currentColor" r="86" />
      {[116, 146, 176].map((radius, index) => (
        <circle
          key={radius}
          cx="200"
          cy="200"
          r={radius}
          stroke="currentColor"
          strokeWidth={14 - index * 4}
        />
      ))}
    </svg>
  );
}

function PosterAct({
  act,
  count,
  locked,
}: Readonly<{ act: LineupOption; count: number; locked: boolean }>) {
  const ems = posterEms(act.label);
  const compactLive = !locked && count >= 4;
  const metaLength = compactLive
    ? [act.stage, act.time].filter(Boolean).join(' · ').length
    : Math.max(act.stage.length, act.time.length);
  const hasMeta = metaLength > 0 || act.isCustom;
  const metaRem =
    (metaLength && metaLength * 0.43 + 1) + (act.isCustom ? 3.75 : 0);
  const row = `100cqh / ${count}`;
  const fontSize = locked
    ? `max(1rem, min((${row} - 1.35rem) * 1.15, 100cqw / ${ems}))`
    : `max(0.8125rem, min((${row}) * 0.88, (100cqw - min(${metaRem}rem, 54cqw)) / ${ems}))`;

  return (
    <li
      className={cn(
        'flex min-h-0 flex-1 border-[#0D0C0B] not-last:border-b-2',
        locked
          ? 'flex-col justify-center gap-1 [@media(min-height:800px)]:gap-2'
          : 'items-center justify-between gap-2'
      )}
    >
      <h3
        className="min-w-0 leading-[0.8] font-black tracking-[-0.045em] wrap-anywhere uppercase"
        data-custom-artist={act.isCustom ? 'true' : undefined}
        data-slot="festival-poster-artist"
        style={{ fontSize }}
      >
        {act.label}
      </h3>
      {hasMeta && (
        <p
          className={cn(
            'flex items-center gap-1.5 font-mono font-bold uppercase tabular-nums',
            locked
              ? 'gap-2 text-xs leading-none tracking-[0.06em] sm:text-sm sm:leading-none'
              : 'max-w-[54%] shrink-0 text-[10px] leading-[1.15] tracking-[0.02em] [@media(min-height:800px)]:text-[11px] [@media(min-height:800px)]:leading-[1.25]'
          )}
        >
          {act.isCustom && (
            <span
              className={cn(
                'shrink-0 rounded-xs bg-[#0D0C0B] px-1 text-[10px] leading-3.5 text-[#F8F3EC] [@media(min-height:800px)]:text-[11px] [@media(min-height:800px)]:leading-4',
                locked && 'order-1 -my-1'
              )}
            >
              Added
            </span>
          )}
          {metaLength > 0 &&
            (compactLive ? (
              <span className="truncate">
                {[act.stage, act.time].filter(Boolean).join(' · ')}
              </span>
            ) : (
              <span
                className={
                  locked ? 'contents' : 'flex min-w-0 flex-col items-end'
                }
              >
                <span className="max-w-full truncate">{act.stage}</span>
                <span
                  className={cn(
                    'max-w-full truncate',
                    locked && 'order-2 ms-auto'
                  )}
                >
                  {act.time}
                </span>
              </span>
            ))}
        </p>
      )}
    </li>
  );
}

/**
 * Vermilion and carbon-black screen print of the acts that are switched on.
 * It is a live proof until `lockedRevision` pins it.
 */
export function FestivalPoster({
  acts,
  emptyLabel,
  heading,
  lockedRevision,
}: Readonly<{
  acts: readonly LineupOption[];
  emptyLabel: string;
  heading: string;
  lockedRevision: number | null;
}>) {
  const { section, title } = parseLineupHeading(heading);
  const customCount = acts.filter((act) => act.isCustom).length;
  const isLocked = lockedRevision !== null;

  return (
    <article
      aria-label={`${isLocked ? 'Locked' : 'Live'} ${title} poster`}
      className={cn(
        'relative isolate flex flex-1 flex-col overflow-hidden rounded-lg bg-[#E8391D] text-[#0D0C0B] shadow-sm max-md:shrink-0 md:min-h-0',
        isLocked
          ? 'min-h-72 p-4 md:min-h-0 [@media(min-height:800px)]:p-5 sm:[@media(min-height:800px)]:p-6'
          : 'min-h-56 p-3.5 md:min-h-0 md:[@media(max-height:780px)]:p-2.5'
      )}
      data-revision={lockedRevision ?? undefined}
      data-slot="festival-poster"
      data-state={isLocked ? 'locked' : 'live'}
    >
      <SignalArt />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.1] mix-blend-multiply"
        style={{
          backgroundImage:
            'radial-gradient(#0D0C0B 0.75px, transparent 0.75px)',
          backgroundSize: '5px 5px',
        }}
      />

      <header
        className={cn(
          'relative flex shrink-0 items-end justify-between gap-3 border-b-4 border-[#0D0C0B]',
          isLocked
            ? 'pb-2 [@media(min-height:800px)]:pb-3'
            : 'pb-1.5 [@media(min-height:800px)]:pb-2'
        )}
      >
        <p
          className={cn(
            'min-w-0 truncate leading-none font-black tracking-[-0.03em] uppercase',
            isLocked
              ? 'text-xl [@media(min-height:800px)]:text-2xl sm:[@media(min-height:800px)]:text-3xl'
              : 'text-base [@media(min-height:800px)]:text-lg'
          )}
        >
          {title}
        </p>
        <span className="flex shrink-0 items-center gap-2 font-mono text-[11px] leading-none font-bold tracking-[0.06em] uppercase sm:text-xs">
          {section && <span className="max-sm:hidden">{section}</span>}
          {isLocked ? (
            <span className="inline-block rounded-xs bg-[#0D0C0B] px-1.5 py-1 text-[#F8F3EC] tabular-nums">
              REV #{lockedRevision}
            </span>
          ) : (
            <span className="inline-block rounded-xs border border-[#0D0C0B] px-1.5 py-[3px]">
              Live proof
            </span>
          )}
        </span>
      </header>

      {acts.length > 0 ? (
        <ol
          className="[container-type:size] relative flex min-h-0 flex-1 flex-col"
          data-slot="festival-poster-lineup"
          style={{
            minHeight: `${acts.length * (isLocked ? 2.5 : 1.1)}rem`,
          }}
        >
          {acts.map((act) => (
            <PosterAct
              key={act.id}
              act={act}
              count={acts.length}
              locked={isLocked}
            />
          ))}
        </ol>
      ) : (
        <p className="relative flex flex-1 items-center text-3xl leading-none font-black tracking-[-0.04em] text-balance uppercase">
          {emptyLabel}
        </p>
      )}

      <footer
        className={cn(
          'relative flex shrink-0 items-center justify-between gap-3 border-t-4 border-[#0D0C0B] font-mono text-[11px] leading-none font-bold tracking-[0.06em] uppercase sm:text-xs',
          isLocked
            ? 'pt-2 [@media(min-height:800px)]:pt-3'
            : 'pt-1.5 [@media(min-height:800px)]:pt-2'
        )}
      >
        <span className="tabular-nums">
          {acts.length} {acts.length === 1 ? 'act' : 'acts'} on bill
          {customCount > 0 && ` · ${customCount} human-added`}
        </span>
      </footer>
    </article>
  );
}
