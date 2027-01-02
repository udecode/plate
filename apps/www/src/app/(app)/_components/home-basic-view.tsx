'use client';

import { CheckIcon, CopyIcon } from 'lucide-react';
import dynamic from 'next/dynamic';
import { isElementNode, type NodeJSON } from 'platejs';
import * as React from 'react';

import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { cn } from '@/lib/utils';

import { HOME_STAGE_BODY_HEIGHT } from './home-apps';
import { HOME_BASIC_VALUE } from './home-content';
import {
  CANVAS,
  EditorSkeleton,
  PanelLabel,
  REDLINE_STATUS,
} from './home-starter-shared';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

const LazyBasicEditor = dynamic(
  () =>
    import('@/registry/blocks/editor-basic/components/editor/rich-text-editor').then(
      (mod) => mod.RichTextEditor
    ),
  { loading: EditorSkeleton, ssr: false }
);

type IntakeFields = Readonly<{
  client: string;
  effectiveDate: string;
  leadCounsel: string;
  matterType: string;
}>;

const INITIAL_INTAKE_FIELDS: IntakeFields = {
  client: 'Halcyon Bank, N.A.',
  effectiveDate: 'Jan 15, 2027',
  leadCounsel: 'Maya Chen',
  matterType: 'Commercial contract',
};

const INTAKE_FIELD_META: ReadonlyArray<
  Readonly<{
    key: keyof IntakeFields;
    label: string;
  }>
> = [
  { key: 'client', label: 'Client' },
  { key: 'matterType', label: 'Matter type' },
  { key: 'leadCounsel', label: 'Lead counsel' },
  { key: 'effectiveDate', label: 'Effective date' },
];

const BASIC_VIEWS = [
  { id: 'form', label: 'Form' },
  { id: 'record', label: 'Preview' },
] as const;

type BasicView = (typeof BASIC_VIEWS)[number]['id'];

function RecordList({
  items,
  label,
  ordered,
}: {
  items: readonly string[];
  label: string;
  ordered?: boolean;
}) {
  if (items.length === 0) return null;

  const List = ordered ? 'ol' : 'ul';

  return (
    <div className="border-t pt-2">
      <p className="flex items-center justify-between text-xs text-muted-foreground">
        {label}
        <span className="tabular-nums">{items.length}</span>
      </p>
      <List className="mt-1 flex flex-col gap-0.5 text-[13px] leading-5">
        {items.map((item, index) => (
          <li key={`${index}-${item}`} className="flex gap-2 text-pretty">
            <span
              aria-hidden
              className="w-3 shrink-0 text-muted-foreground tabular-nums"
            >
              {ordered ? `${index + 1}.` : '•'}
            </span>
            <span className="min-w-0 [overflow-wrap:anywhere]">{item}</span>
          </li>
        ))}
      </List>
    </div>
  );
}

const hasOverflowBelow = (el: HTMLDivElement) => {
  const paddingBottom =
    Number.parseFloat(window.getComputedStyle(el).paddingBottom) || 0;

  return el.scrollHeight - paddingBottom - el.scrollTop - el.clientHeight > 2;
};

/** The matter an app would file, read from the form and stored blocks. */
function MatterRecord({
  fields,
  value,
}: {
  fields: IntakeFields;
  value: readonly NodeJSON[];
}) {
  const blocks = value.flatMap((block) => {
    const text = nodeText(block).trim();

    return text ? [{ listType: block.listType, text, type: block.type }] : [];
  });
  const title = blocks.find((block) => block.type === 'heading');
  const summary = blocks.find(
    (block) => block.type === 'paragraph' && !block.listType
  );
  const itemsOf = (listType: string) =>
    blocks
      .filter((block) => block.listType === listType)
      .map((block) => block.text);

  const scrollRef = React.useRef<HTMLDivElement>(null);
  const [canScrollDown, setCanScrollDown] = React.useState(false);

  const syncFade = () => {
    const el = scrollRef.current;

    if (!el) return;

    setCanScrollDown(hasOverflowBelow(el));
  };

  React.useEffect(() => {
    const el = scrollRef.current;

    if (!el) return undefined;

    const update = () => {
      setCanScrollDown(hasOverflowBelow(el));
    };

    update();

    if (typeof ResizeObserver === 'undefined') return undefined;

    const observer = new ResizeObserver(update);

    observer.observe(el);

    return () => observer.disconnect();
  }, [fields, value]);

  return (
    <div
      ref={scrollRef}
      className={cn(
        'flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-3 pt-3 pb-5 sm:px-4',
        canScrollDown &&
          '[mask-image:linear-gradient(to_bottom,black_88%,transparent_100%)]'
      )}
      data-slot="home-basic-record"
      onScroll={syncFade}
    >
      <div>
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-xs text-muted-foreground">
            MSA-2027-0142
          </span>
          <span
            className={cn(
              'shrink-0 rounded-full px-2 py-px text-xs leading-4 font-medium',
              REDLINE_STATUS.pending.className
            )}
          >
            In review
          </span>
        </div>
        <p className="mt-1 text-[15px] leading-5 font-semibold tracking-tight text-pretty [overflow-wrap:anywhere]">
          {title?.text ?? 'Untitled matter'}
        </p>
        {summary && (
          <p className="mt-0.5 line-clamp-2 text-[13px] leading-5 text-pretty [overflow-wrap:anywhere] text-muted-foreground">
            {summary.text}
          </p>
        )}
      </div>
      <dl
        className="grid grid-cols-2 gap-x-3 gap-y-1.5 border-t pt-2 text-xs"
        data-slot="home-basic-record-meta"
      >
        {INTAKE_FIELD_META.map(({ key, label }) => (
          <div key={key} className="min-w-0">
            <dt className="text-xs leading-4 text-muted-foreground">{label}</dt>
            <dd className="leading-4 font-medium text-pretty [overflow-wrap:anywhere] text-foreground">
              {fields[key].trim() || '—'}
            </dd>
          </div>
        ))}
      </dl>
      <RecordList items={itemsOf('bulleted')} label="Key changes" />
      <RecordList items={itemsOf('numbered')} label="Next steps" ordered />
    </div>
  );
}

const BASIC_CARD =
  'flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border bg-background';

export function HomeBasicView() {
  const [fields, setFields] = React.useState<IntakeFields>(
    INITIAL_INTAKE_FIELDS
  );
  const [value, setValue] =
    React.useState<readonly NodeJSON[]>(HOME_BASIC_VALUE);
  const [view, setView] = React.useState<BasicView>('form');
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const fieldIdPrefix = React.useId();

  return (
    <div
      className={cn(
        HOME_STAGE_BODY_HEIGHT,
        'overflow-hidden p-3 sm:p-4 lg:p-6',
        CANVAS
      )}
    >
      <div className="relative grid size-full grid-rows-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_16rem] lg:gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <section className={cn(BASIC_CARD, view !== 'form' && 'max-lg:hidden')}>
          <header className="flex h-10 shrink-0 items-center border-b px-3 sm:px-4">
            <PanelLabel>New matter</PanelLabel>
          </header>
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain [mask-image:linear-gradient(to_bottom,black_92%,transparent_100%)] p-3 pb-6 sm:p-4 lg:overflow-hidden lg:[mask-image:none]">
            <div className="grid shrink-0 grid-cols-[minmax(0,0.97fr)_minmax(0,1.03fr)] gap-1.5 sm:grid-cols-2 sm:gap-2.5 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1.35fr)_minmax(0,0.9fr)_minmax(0,1fr)]">
              {INTAKE_FIELD_META.map(({ key, label }) => {
                const inputId = `${fieldIdPrefix}-${key}`;

                return (
                  <div key={key} className="min-w-0">
                    <label
                      className="block text-xs text-muted-foreground"
                      htmlFor={inputId}
                    >
                      {label}
                    </label>
                    <input
                      className="mt-1 w-full min-w-0 rounded-md border border-input bg-background px-1.5 py-1 text-base leading-5 tracking-[-0.03em] text-foreground transition-[border-color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:px-2.5 sm:py-1.5 sm:text-sm sm:tracking-normal"
                      id={inputId}
                      type="text"
                      value={fields[key]}
                      onChange={(event) => {
                        const nextValue = event.target.value;

                        setFields((current) => ({
                          ...current,
                          [key]: nextValue,
                        }));
                      }}
                    />
                  </div>
                );
              })}
            </div>
            <div className="flex shrink-0 flex-col gap-1.5 lg:min-h-0 lg:flex-1 lg:shrink">
              <span className="text-xs text-muted-foreground">Summary</span>
              <LazyBasicEditor
                className="min-h-[260px] flex-1 shadow-none lg:min-h-0 [&_[data-editor=true]]:pb-5 [&_[data-slot=editor-container]]:min-h-[200px] lg:[&_[data-slot=editor-container]]:min-h-0 lg:[&_[data-slot=editor-container]]:[mask-image:linear-gradient(to_bottom,black_94%,transparent_100%)]"
                initialValue={HOME_BASIC_VALUE}
                onValueChange={setValue}
              />
            </div>
          </div>
        </section>

        {/* One overlay on the visible card's header corner, so the toggle keeps
            focus when the card under it swaps below lg. */}
        <div className="absolute end-1.5 top-0 z-10 flex h-10 items-center gap-1.5 lg:end-2">
          <button
            aria-label="Copy JSON"
            className={cn(
              'extend-touch-target inline-flex h-7 min-w-[4.75rem] cursor-pointer items-center justify-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none sm:min-w-[6rem] sm:gap-1.5 pointer-coarse:h-8',
              isCopied && 'text-foreground',
              view === 'form' && 'max-lg:hidden'
            )}
            data-slot="home-basic-copy-json"
            title="Copy the stored record as JSON"
            type="button"
            onClick={() =>
              copyToClipboard(
                JSON.stringify({ ...fields, summary: value }, null, 2)
              )
            }
          >
            <span
              aria-live="polite"
              className="inline-flex shrink-0 items-center gap-1 sm:gap-1.5"
              role="status"
            >
              {isCopied ? (
                <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <CopyIcon className="size-3.5" />
              )}
              <span>
                {isCopied ? (
                  'Copied'
                ) : (
                  <>
                    <span className="max-sm:sr-only">Copy </span>JSON
                  </>
                )}
              </span>
            </span>
          </button>
          <div
            aria-label="Matter view"
            className="flex gap-0.5 rounded-lg bg-muted p-0.5 lg:hidden"
            role="group"
          >
            {BASIC_VIEWS.map(({ id, label }) => (
              <button
                key={id}
                aria-pressed={view === id}
                className={cn(
                  'h-6 cursor-pointer rounded-md px-2 text-xs font-medium transition-[color,background-color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none pointer-coarse:h-8 pointer-coarse:px-2.5',
                  view === id
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                type="button"
                onClick={() => setView(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <section className={cn(BASIC_CARD, view === 'form' && 'max-lg:hidden')}>
          <header className="flex h-10 shrink-0 items-center border-b px-3 sm:px-4">
            <PanelLabel>Matter record</PanelLabel>
          </header>
          <MatterRecord fields={fields} value={value} />
          <footer className="flex shrink-0 items-center gap-1.5 border-t bg-muted/30 px-3 py-2 text-xs text-muted-foreground sm:px-4">
            <span
              aria-hidden
              className="size-1.5 rounded-full bg-emerald-500"
            />
            Updates as you type
            <span className="ms-auto shrink-0 tabular-nums">
              {value.length} blocks
            </span>
          </footer>
        </section>
      </div>
    </div>
  );
}
