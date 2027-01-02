import { CheckIcon, RotateCcwIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import { HOME_MSA, HOME_MSA_EXCERPT } from './home-content';
import {
  ClauseExcerpt,
  LEGAL_SERIF,
  type Redline,
  REDLINE_STATUS,
} from './home-starter-shared';

export function RedlineMessage({
  status,
  onChange,
}: {
  status: Redline;
  onChange: (status: Redline) => void;
}) {
  const badge = REDLINE_STATUS[status];

  return (
    <li
      className="relative flex gap-2.5 rounded-lg px-2 pt-1.5 pb-1"
      data-slot="home-comment-redline"
      data-status={status}
    >
      <span
        aria-hidden="true"
        className="mt-0.5 flex size-8 shrink-0 items-center justify-center text-foreground"
      >
        <PlateAiIcon
          blink
          className="size-6"
          state={
            status === 'accepted'
              ? 'done'
              : status === 'dismissed'
                ? 'idle'
                : 'confirm'
          }
        />
      </span>
      <div className="min-w-0 flex-1 text-sm">
        <div className="flex h-5 min-w-0 items-center gap-1.5">
          <span className="shrink-0 font-semibold text-foreground">Agent</span>
          <span className="rounded-[4px] bg-muted px-1 py-px text-xs leading-4 font-medium text-muted-foreground">
            App
          </span>
          <span className="shrink-0 text-xs text-muted-foreground max-[359px]:hidden">
            Just now
          </span>
          <span
            className={cn(
              'ml-auto shrink-0 rounded-full px-2 py-px text-xs leading-4 font-medium',
              badge.className
            )}
            data-slot="home-comment-redline-status"
          >
            {badge.label}
          </span>
        </div>
        <div className="mt-1 overflow-hidden rounded-lg border bg-background">
          <p
            className={cn(
              'border-s-2 px-3 py-2 text-[13px] leading-5',
              status === 'accepted'
                ? 'border-emerald-500/60 dark:border-emerald-400/50'
                : status === 'dismissed'
                  ? 'border-border text-muted-foreground'
                  : 'border-amber-500/60 dark:border-amber-400/50'
            )}
          >
            <span
              className={cn(
                status === 'dismissed'
                  ? 'text-foreground'
                  : 'text-red-700 line-through decoration-red-600/70 dark:text-red-400'
              )}
            >
              {HOME_MSA.cap.before}
            </span>
            {status === 'dismissed' ? ' → ' : ' '}
            <span
              className={cn(
                status === 'pending' &&
                  'text-emerald-700 underline decoration-emerald-600/60 underline-offset-2 dark:text-emerald-400',
                status === 'accepted' &&
                  'font-medium text-emerald-700 dark:text-emerald-400',
                status === 'dismissed' && 'line-through'
              )}
            >
              12 months of fees
            </span>
            <span className="text-muted-foreground max-sm:block">
              <span className="max-sm:hidden">, </span>per{' '}
              <span className="font-mono text-xs">playbooks/liability.md</span>
            </span>
          </p>
          <div className="flex items-center gap-1.5 border-t bg-muted/30 px-2 py-1.5">
            {status === 'pending' ? (
              <>
                <Button
                  className="h-7 shrink-0 gap-1 text-xs"
                  size="sm"
                  onClick={() => onChange('accepted')}
                >
                  <CheckIcon className="size-3.5" />
                  Accept
                </Button>
                <Button
                  className="h-7 shrink-0 text-xs"
                  size="sm"
                  variant="ghost"
                  onClick={() => onChange('dismissed')}
                >
                  Dismiss
                </Button>
                <span className="ms-auto shrink-0 text-xs text-muted-foreground max-[359px]:hidden">
                  <span className="max-sm:hidden">Applies to </span>§8.2
                </span>
              </>
            ) : (
              <>
                <span className="min-w-0 flex-1 truncate ps-1 text-xs text-muted-foreground">
                  {status === 'accepted' ? (
                    <>
                      <span className="max-sm:hidden">Maya Chen applied </span>
                      <span className="sm:hidden">Applied </span>
                      the redline to §8.2
                    </>
                  ) : (
                    <>
                      <span className="max-sm:hidden">Maya Chen kept </span>
                      <span className="sm:hidden">Kept </span>
                      the original cap
                    </>
                  )}
                </span>
                <Button
                  className="ms-auto h-7 shrink-0 gap-1 text-xs"
                  size="sm"
                  variant="ghost"
                  onClick={() => onChange('pending')}
                >
                  <RotateCcwIcon className="size-3.5" />
                  Undo
                </Button>
              </>
            )}
          </div>
        </div>
      </div>
    </li>
  );
}

const CLAUSE_CUE_TONE = {
  amber: 'text-amber-700 dark:text-amber-300',
  emerald: 'text-emerald-700 dark:text-emerald-300',
  muted: 'text-muted-foreground',
} as const;

function getClauseCue(
  redline: Redline,
  resolved: boolean
): { label: string; tone: keyof typeof CLAUSE_CUE_TONE } | null {
  if (redline === 'pending') {
    return resolved ? { label: 'In review', tone: 'amber' } : null;
  }
  if (resolved) return { label: 'Ready', tone: 'emerald' };

  return redline === 'accepted'
    ? { label: 'Updated', tone: 'emerald' }
    : { label: 'Kept', tone: 'muted' };
}

/** Reports the thread's decision on the Clause tab while the clause is hidden. */
export function ClauseTabCue({
  redline,
  resolved,
}: {
  redline: Redline;
  resolved: boolean;
}) {
  const cue = getClauseCue(redline, resolved);

  if (!cue) return null;

  return (
    <span
      key={cue.label}
      className={cn(
        'inline-flex animate-in items-center gap-1 text-xs whitespace-nowrap duration-200 zoom-in-90 fade-in-0 motion-reduce:animate-none',
        CLAUSE_CUE_TONE[cue.tone]
      )}
      data-slot="home-comment-clause-cue"
    >
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {cue.label}
    </span>
  );
}

const CLAUSE = cn('text-[13px] leading-6 text-pretty', LEGAL_SERIF);

export function MsaDocument({
  className,
  id,
  redline,
  resolved,
}: {
  className?: string;
  id?: string;
  redline: Redline;
  resolved: boolean;
}) {
  const pending = redline === 'pending';

  return (
    <section
      className={cn(
        'flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border bg-background',
        className
      )}
      id={id}
    >
      <header className="flex items-center justify-between gap-3 border-b px-5 py-3">
        <div className="min-w-0">
          <p className={cn('truncate text-[15px] font-semibold', LEGAL_SERIF)}>
            {HOME_MSA.title}
          </p>
          <p className="text-xs text-pretty text-muted-foreground">
            {HOME_MSA.parties}
          </p>
        </div>
        <span className="shrink-0 rounded-md border bg-muted/40 px-2 py-0.5 font-mono text-xs text-muted-foreground">
          v4 · {pending ? 'redline' : 'clean'}
        </span>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [mask-image:linear-gradient(to_bottom,black_88%,transparent_100%)] px-5 pt-4 pb-8">
        {HOME_MSA_EXCERPT.map((section, sectionIndex) => (
          <div key={section.heading} className="flex flex-col gap-2.5 pb-5">
            <p className="text-xs font-semibold tracking-[0.12em] text-muted-foreground uppercase">
              {section.heading}
            </p>
            {section.clauses.map(([label, clause]) => (
              <p key={label} className={CLAUSE}>
                <strong className="font-semibold">{label}</strong> {clause}
              </p>
            ))}
            {sectionIndex === 0 && (
              <>
                <ClauseExcerpt highlight={!resolved} redline={redline} />
                <p className={CLAUSE}>
                  <strong className="font-semibold">
                    8.3 Excluded claims.
                  </strong>{' '}
                  The cap does not apply to breach of Section 9, which is
                  subject to a super-cap of two times (2x) that amount.
                </p>
              </>
            )}
          </div>
        ))}
      </div>
      <footer className="flex items-center gap-2 border-t bg-muted/30 px-5 py-2.5 text-xs text-muted-foreground">
        <span className="inline-flex shrink-0 items-center gap-1.5 font-medium whitespace-nowrap text-foreground">
          <span
            className={cn(
              'size-1.5 rounded-full',
              pending || !resolved ? 'bg-amber-500' : 'bg-emerald-500'
            )}
          />
          {pending || !resolved ? 'In review' : 'Ready to sign'}
        </span>
        <span aria-hidden="true" className="shrink-0">
          ·
        </span>
        <span className="min-w-0 truncate">
          <span className={cn(!pending && resolved && 'max-sm:hidden')}>
            {pending ? '1 tracked change' : 'No tracked changes'} ·{' '}
          </span>
          {resolved ? 'Thread resolved' : '1 open thread'}
        </span>
        <span className="ms-auto hidden shrink-0 whitespace-nowrap tabular-nums sm:inline">
          Effective Jan 15, 2027
        </span>
      </footer>
    </section>
  );
}
