import {
  CheckIcon,
  MessageSquareTextIcon,
  PencilLineIcon,
  SmilePlusIcon,
  XIcon,
} from 'lucide-react';
import Image from 'next/image';
import type { ElementNode, NodeJSON } from 'platejs';
import * as React from 'react';

import { cn } from '@/lib/utils';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import {
  HOME_DOCS_RETENTION_PROPOSAL,
  HOME_DOCS_THREAD,
  HOME_DOCS_TITLE,
  HOME_USERS,
  homeDocsComments,
  homeDocsValue,
} from './home-content-docs';
import {
  HOME_DOCS_COMMENT_HIGHLIGHT_CLASS,
  HOME_DOCS_COMPACT_EDITOR_CLASS,
  HOME_DOCS_LINT_CLASS,
  HOME_DOCS_MARGIN_ANCHOR_NAME,
  HOME_DOCS_NARROW_BADGE_CLASS,
  HOME_DOCS_RESTING_DELETE_CLASS,
  HOME_DOCS_RESTING_INSERT_CLASS,
  MayaPresenceCaret,
} from './home-docs-shared';

const DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
  year: 'numeric',
});

const formatFallbackDate = (iso: string) =>
  DATE_FORMATTER.format(new Date(iso));

const isElement = (node: NodeJSON): node is ElementNode =>
  'children' in node && Array.isArray(node.children);

const plainText = (node: NodeJSON): string =>
  isElement(node) ? node.children.map(plainText).join('') : node.text;

const findBlockById = (id: string): ElementNode | undefined =>
  homeDocsValue.children.find(
    (node): node is ElementNode => isElement(node) && node.id === id
  );

const splitOnce = (
  source: string,
  target: string
): [string, string, string] => {
  const index = source.indexOf(target);
  if (index === -1) return [source, '', ''];
  return [
    source.slice(0, index),
    source.slice(index, index + target.length),
    source.slice(index + target.length),
  ];
};

const renderWithLintSpan = (
  text: string,
  target: string,
  severity: keyof typeof HOME_DOCS_LINT_CLASS
) => {
  const [before, match, after] = splitOnce(text, target);
  if (!match) return text;
  return (
    <>
      {before}
      <span className={HOME_DOCS_LINT_CLASS[severity]}>{match}</span>
      {after}
    </>
  );
};

const META_BLOCK = findBlockById('lr.meta');
const RETENTION_TEXT = (() => {
  const block = findBlockById('lr.retention');
  return block ? plainText(block) : '';
})();
const REVIEW_TEXT = (() => {
  const block = findBlockById('lr.review');
  return block ? plainText(block) : '';
})();
const GO_TITLE = (() => {
  const block = findBlockById('lr.go.title');
  return block ? plainText(block) : 'Go / no-go';
})();
const TASK_ITEMS = homeDocsValue.children
  .filter(
    (node): node is ElementNode => isElement(node) && node.listType === 'task'
  )
  .map((node) => ({
    checked: Boolean(node.checked),
    id: String(node.id ?? plainText(node)),
    label: plainText(node),
  }));
const SIGN_OFF_TITLE = (() => {
  const block = findBlockById('lr.signoff.title');
  return block ? plainText(block) : 'Sign-off';
})();
const SIGN_OFF_TABLE = (() => {
  const table = findBlockById('lr.signoff');
  if (!table) return { headers: [] as string[], rows: [] as string[][] };
  const rows = table.children
    .filter(isElement)
    .map((row) => row.children.filter(isElement).map(plainText));
  return {
    headers: rows[0] ?? [],
    rows: rows.slice(1),
  };
})();

const REVIEW_ANCHOR = homeDocsComments.anchors[HOME_DOCS_THREAD];
const REVIEW_THREAD = homeDocsComments.threads.find(
  (thread) => thread.id === HOME_DOCS_THREAD
);

const RETENTION_LEAD = RETENTION_TEXT.slice(
  0,
  HOME_DOCS_RETENTION_PROPOSAL.offset
);
const RETENTION_TAIL = RETENTION_TEXT.slice(
  HOME_DOCS_RETENTION_PROPOSAL.offset +
    HOME_DOCS_RETENTION_PROPOSAL.oldText.length
);

const [REVIEW_LEAD, REVIEW_QUOTE, REVIEW_TAIL] = splitOnce(
  REVIEW_TEXT,
  REVIEW_ANCHOR?.quote.exact ?? ''
);

function FallbackTask({
  checked,
  children,
}: {
  checked: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="relative ms-6 px-0 py-1">
      <div
        aria-hidden
        className="absolute -start-6 top-1 flex h-[1lh] items-center select-none"
      >
        <span
          className="cn-checkbox shrink-0 border-muted-foreground data-checked:border-primary"
          data-checked={checked || undefined}
          data-state={checked ? 'checked' : 'unchecked'}
        >
          {checked && (
            <span className="cn-checkbox-indicator grid place-content-center text-current">
              <CheckIcon className="size-3.5" />
            </span>
          )}
        </span>
      </div>
      <div
        className={
          checked ? 'text-muted-foreground line-through' : 'text-foreground'
        }
      >
        {children}
      </div>
    </div>
  );
}

/**
 * Static SSR preview rendered inside the Docs tile while the live Plate editor
 * chunk loads. Content, proposal/comment data, presence caret, and compact
 * editor classes derive from `home-content-docs.ts` and `home-docs-shared.tsx`
 * so hydration swaps cleanly without layout or visual jumps.
 */
export function HomeDocsFallback() {
  const suggestionAuthor =
    HOME_USERS[HOME_DOCS_RETENTION_PROPOSAL.authorId]?.name ?? 'Agent';

  return (
    <div
      aria-busy="true"
      className="@container relative size-full overflow-hidden bg-card text-card-foreground select-none"
      data-slot="home-docs-fallback"
    >
      <div
        className={cn(
          'min-w-0 leading-6 break-words whitespace-pre-wrap sm:leading-5 @min-[560px]:pe-[296px]',
          HOME_DOCS_COMPACT_EDITOR_CLASS
        )}
      >
        <p className="mt-0 mb-1 pb-1 font-heading text-[1.25rem] leading-7 font-bold tracking-tight text-foreground">
          <span className="relative">
            {HOME_DOCS_TITLE}
            <MayaPresenceCaret
              className="top-0 left-full h-full"
              flip={false}
              placement="above"
            />
          </span>
        </p>
        {META_BLOCK && (
          <p className="m-0 px-0 py-1 text-foreground">
            {META_BLOCK.children.map((leaf, index) => {
              if (isElement(leaf)) return null;
              return leaf.bold ? (
                <strong className="font-bold" key={index}>
                  {leaf.text}
                </strong>
              ) : (
                <React.Fragment key={index}>{leaf.text}</React.Fragment>
              );
            })}
          </p>
        )}
        <p className="m-0 px-0 py-1 text-foreground">
          {RETENTION_LEAD}
          <span
            className={HOME_DOCS_RESTING_DELETE_CLASS}
            data-suggestion="home-docs-retention"
            data-suggestion-kind="delete"
            style={{
              anchorName: HOME_DOCS_MARGIN_ANCHOR_NAME,
            }}
          >
            {HOME_DOCS_RETENTION_PROPOSAL.oldText}
          </span>
          <span
            className={HOME_DOCS_RESTING_INSERT_CLASS}
            data-suggestion="home-docs-retention"
            data-suggestion-kind="insert"
          >
            {HOME_DOCS_RETENTION_PROPOSAL.newText}
          </span>
          {renderWithLintSpan(RETENTION_TAIL, 'backup stores', 'warning')}
          <span
            aria-hidden
            className={HOME_DOCS_NARROW_BADGE_CLASS}
            data-discussion-block-trigger=""
          >
            <PencilLineIcon aria-hidden="true" className="size-3.5 shrink-0" />
            <span aria-hidden="true" className="leading-none" data-count="1">
              1
            </span>
          </span>
        </p>
        <p className="m-0 px-0 py-1 text-foreground">
          {REVIEW_LEAD}
          {REVIEW_QUOTE && (
            <span className={HOME_DOCS_COMMENT_HIGHLIGHT_CLASS}>
              {REVIEW_QUOTE}
            </span>
          )}
          {renderWithLintSpan(REVIEW_TAIL, 'audit ledger', 'error')}
          <span
            aria-hidden
            className={HOME_DOCS_NARROW_BADGE_CLASS}
            data-discussion-block-trigger=""
          >
            <MessageSquareTextIcon
              aria-hidden="true"
              className="size-3.5 shrink-0"
            />
            <span aria-hidden="true" className="leading-none" data-count="1">
              1
            </span>
          </span>
        </p>
        <p className="mt-4 mb-1 pb-px font-heading text-base leading-6 font-semibold tracking-tight text-foreground">
          {GO_TITLE}
        </p>
        {TASK_ITEMS.map((item) => (
          <FallbackTask checked={item.checked} key={item.id}>
            {renderWithLintSpan(item.label, 'Section 8.2', 'info')}
          </FallbackTask>
        ))}

        <p className="mt-4 mb-1 pb-px font-heading text-base leading-6 font-semibold tracking-tight text-foreground">
          {SIGN_OFF_TITLE}
        </p>
        <div className="pt-5">
          <table className="w-full min-w-[252px] table-fixed border-collapse text-[13px] leading-[19.5px]">
            <thead>
              <tr>
                {SIGN_OFF_TABLE.headers.map((header) => (
                  <th
                    className="border border-border bg-muted/50 px-2 py-1.5 text-left font-semibold text-foreground"
                    key={header}
                  >
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {SIGN_OFF_TABLE.rows.map((cells, rowIndex) => (
                <tr key={cells[0] ?? rowIndex}>
                  {cells.map((cell, cellIndex) => (
                    <td
                      className="border border-border px-2 py-1.5 text-foreground"
                      key={cellIndex}
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div
        aria-hidden
        className="pointer-events-none absolute top-[157px] right-3 hidden w-[268px] flex-col gap-2.5 @min-[560px]:flex @min-[575px]:top-[129px] @min-[628px]:top-[109px]"
        data-floating-discussion=""
      >
        <div
          className="rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-xs"
          data-floating-discussion-card="home-docs-retention"
          data-suggestion-review=""
        >
          <div className="flex min-h-6 items-center gap-1.5">
            <PlateAiIcon
              aria-hidden
              className="size-5 shrink-0 text-foreground"
              still
            />
            <div className="flex min-w-0 flex-1 flex-nowrap items-baseline gap-1 overflow-hidden">
              <span className="min-w-0 truncate text-sm leading-5 font-semibold text-foreground">
                {suggestionAuthor}
              </span>
              <span className="shrink-0 text-xs leading-4 text-muted-foreground tabular-nums">
                now
              </span>
            </div>
          </div>
          <div className="mt-1 mb-1 flex flex-col gap-1.5 text-sm">
            <p className="text-foreground">
              Replace &ldquo;{HOME_DOCS_RETENTION_PROPOSAL.oldText}&rdquo; with
              &ldquo;{HOME_DOCS_RETENTION_PROPOSAL.newText}&rdquo;
            </p>
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="inline-flex h-6 items-center gap-1 rounded-md border bg-background px-1.5 text-xs font-medium text-foreground shadow-2xs">
                <CheckIcon className="size-3.5" />
                Accept
              </span>
              <span className="inline-flex h-6 items-center gap-1 rounded-md border bg-background px-1.5 text-xs font-medium text-foreground shadow-2xs">
                <XIcon className="size-3.5" />
                Reject
              </span>
            </div>
          </div>
        </div>

        {REVIEW_THREAD && (
          <div
            className="rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-xs"
            data-floating-discussion-card={REVIEW_THREAD.id}
          >
            {REVIEW_THREAD.messages.map((message, index) => {
              const user = HOME_USERS[message.userId];
              const isReply = index > 0;

              return (
                <div
                  className={
                    isReply
                      ? 'mt-2.5 [@media(max-height:1000px)]:hidden'
                      : undefined
                  }
                  key={message.id}
                >
                  <div className="flex min-h-6 items-center gap-1.5">
                    {user?.avatarUrl && (
                      <Image
                        alt={user.name}
                        className="size-5 shrink-0 rounded-full"
                        height={20}
                        src={user.avatarUrl}
                        unoptimized
                        width={20}
                      />
                    )}
                    <div className="flex min-w-0 flex-1 flex-nowrap items-baseline gap-1 overflow-hidden">
                      <span className="min-w-0 truncate text-sm leading-5 font-semibold text-foreground">
                        {user?.name ?? message.userId}
                      </span>
                      <span className="shrink-0 text-xs leading-4 text-muted-foreground tabular-nums">
                        {formatFallbackDate(message.createdAt)}
                      </span>
                    </div>
                    <div className="ms-auto -me-1.5 flex shrink-0 items-center">
                      <span className="inline-flex size-6 items-center justify-center p-1 text-muted-foreground">
                        <SmilePlusIcon className="size-4" />
                      </span>
                      {index === 0 && (
                        <span className="inline-flex size-6 items-center justify-center p-1 text-muted-foreground">
                          <CheckIcon className="size-4" />
                        </span>
                      )}
                    </div>
                  </div>
                  <div
                    className={cn(
                      'relative mb-1 text-sm',
                      index === 0 ? 'mt-1.5' : 'mt-1'
                    )}
                  >
                    <p className="text-foreground">
                      {message.body.map(plainText).join('')}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
