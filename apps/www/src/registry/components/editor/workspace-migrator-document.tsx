'use client';

import {
  Check,
  CircleAlert,
  FileText,
  Paperclip,
  TriangleAlert,
  Unlink,
} from 'lucide-react';
import type {
  MigratedAsset,
  MigratedDocument,
  MigratedRecordCell,
  MigratedRecordColumnKind,
  MigratedRecordTable,
  MigrationInputEntry,
} from 'platejs/labs/workspace/migrator';
import * as React from 'react';

import { cn } from '@/lib/utils';
import {
  isNeutralizedCell,
  type WorkspaceMigratorReviewItem,
} from '@/registry/components/editor/workspace-migrator-review';

export type WorkspaceMigratorLinks = Readonly<{
  assets: ReadonlyMap<string, MigratedAsset>;
  onOpen: (path: string) => void;
  /** Page titles by vault path. */
  titles: ReadonlyMap<string, string>;
}>;

/** `id` is the position in the source text, which never reorders. */
type Text = Readonly<{ id: string; text: string }>;

type ListItem = Text &
  Readonly<{ checked: boolean | null; depth: number; marker: string | null }>;

type Row = Readonly<{ cells: readonly Text[]; id: string }>;

type Block = Readonly<{ id: string }> &
  (
    | Readonly<{ header: Row; kind: 'table'; rows: readonly Row[] }>
    | Readonly<{ items: readonly ListItem[]; kind: 'list' }>
    | Readonly<{ kind: 'callout'; text: string; tone: string | null }>
    | Readonly<{ kind: 'code' | 'paragraph'; text: string }>
    | Readonly<{ kind: 'heading'; level: number; text: string }>
    | Readonly<{ kind: 'rule' }>
  );

const LIST_ITEM = /^(\s*)(?:[-*+]|(\d+[.)]))\s+(?:\[([ x])\]\s+)?(.*)$/iu;
const BLOCK_START = /^(?:#{1,6}\s|>|\s*(?:`{3}|~{3}|(?:[-*+]|\d+[.)])\s))/u;
const TABLE_DIVIDER = /^[\s|:]*-[\s|:-]*$/u;
const INLINE =
  /(?<code>`[^`\n]+`)|(?<wiki>!?\[\[[^\]\n]+\]\])|(?<link>!?\[[^\]\n]*\]\((?:<[^>\n]+>|[^)\s]+)(?:\s+"[^"]*")?\))|\*\*(?<bold>[^*\n]+)\*\*|\*(?<italic>[^*\s][^*\n]*)\*|(?<missing>\[unresolved-block:[^\]]+\])|(?<locked>\[encrypted-evernote-span\][\w+/=]*)|(?<raw>\(\([\da-f-]{8,}\)\)|<\/?[a-z][^>\n]*>|^\s*[\w-]+::(?=\s))/gimu;

const HIDDEN_PROPERTIES: ReadonlySet<string> = new Set([
  'cloud_safe',
  'cloudsafe_reason',
  'private',
  'prop_private',
  'record_table',
  'source',
  'source_id',
  'title',
]);

const COLUMN_LABELS: Readonly<Record<MigratedRecordColumnKind, string>> = {
  boolean: 'Checkbox',
  date: 'Date',
  email: 'Email',
  multi_select: 'Multi-select',
  number: 'Number',
  select: 'Select',
  text: 'Text',
  url: 'URL',
};

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  gif: 'image/gif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  svg: 'image/svg+xml',
  webp: 'image/webp',
};

const toTexts = (parts: readonly string[]): readonly Text[] =>
  parts.map((text, index) => ({ id: String(index), text }));

const toRow = (line: string, index: number): Row => ({
  cells: toTexts(
    line
      .trim()
      .replaceAll(/^\||\|$/gu, '')
      .split(/(?<!\\)\|/u)
      .map((cell) => cell.trim().replaceAll('\\|', '|'))
  ),
  id: String(index),
});

const parseBlocks = (source: string): readonly Block[] => {
  const lines = source.replaceAll(/\r\n?/gu, '\n').split('\n');
  const blocks: Block[] = [];
  let index = 0;

  const takeWhile = (test: (line: string) => boolean) => {
    const start = index;
    while (index < lines.length && test(lines[index])) index += 1;
    return lines.slice(start, index);
  };

  while (index < lines.length) {
    const line = lines[index];
    const id = String(index);
    const fence = /^\s*(`{3,}|~{3,})/u.exec(line)?.[1];
    const heading = /^(#{1,6})\s+(.*)$/u.exec(line);

    if (line.trim() === '') {
      index += 1;
    } else if (fence) {
      index += 1;
      const text = takeWhile((next) => !next.trim().startsWith(fence));
      index += 1;
      blocks.push({ id, kind: 'code', text: text.join('\n') });
    } else if (heading) {
      index += 1;
      blocks.push({
        id,
        kind: 'heading',
        level: heading[1].length,
        text: heading[2],
      });
    } else if (/^(?:-{3,}|\*{3,}|_{3,})$/u.test(line.trim())) {
      index += 1;
      blocks.push({ id, kind: 'rule' });
    } else if (line.startsWith('>')) {
      const text = takeWhile((next) => next.startsWith('>'))
        .map((next) => next.replace(/^>\s?/u, ''))
        .join('\n');
      const tone = /^\[!(\w+)\]\s*/u.exec(text);
      blocks.push({
        id,
        kind: 'callout',
        text: text.slice(tone?.[0].length ?? 0).trim(),
        tone: tone?.[1].toLowerCase() ?? null,
      });
    } else if (
      line.startsWith('|') &&
      TABLE_DIVIDER.test((lines[index + 1] ?? '').trim())
    ) {
      const [header, , ...rows] = takeWhile((next) => next.startsWith('|')).map(
        toRow
      );
      blocks.push({ header, id, kind: 'table', rows });
    } else if (LIST_ITEM.test(line)) {
      const items: ListItem[] = [];
      while (index < lines.length) {
        const item = LIST_ITEM.exec(lines[index]);
        const previous = items.at(-1);
        if (item) {
          const [, indent, marker, check, text] = item;
          items.push({
            checked: check === undefined ? null : check !== ' ',
            depth: Math.floor(indent.replaceAll('\t', '  ').length / 2),
            id: String(index),
            marker: marker ?? null,
            text,
          });
        } else if (previous && /^\s+\S/u.test(lines[index])) {
          items[items.length - 1] = {
            ...previous,
            text: `${previous.text}\n${lines[index].trim()}`,
          };
        } else if (
          lines[index].trim() !== '' ||
          !LIST_ITEM.test(lines[index + 1] ?? '')
        ) {
          break;
        }
        index += 1;
      }
      blocks.push({ id, items, kind: 'list' });
    } else {
      const start = index;
      index += 1;
      takeWhile((next) => next.trim() !== '' && !BLOCK_START.test(next));
      blocks.push({
        id,
        kind: 'paragraph',
        text: lines.slice(start, index).join('\n'),
      });
    }
  }

  return blocks;
};

const rowText = ({ cells }: Row) => cells.map(({ text }) => text).join(' ');

const blockText = (block: Block) => {
  if (block.kind === 'rule') return '';
  if (block.kind === 'list') {
    return block.items.map(({ text }) => text).join('\n');
  }
  if (block.kind === 'table') {
    return [block.header, ...block.rows].map(rowText).join('\n');
  }
  return block.text;
};

const decodeText = (text: string) =>
  text.replaceAll('&lt;', '<').replaceAll('&gt;', '>');

/** The shadow and outline sit outside the box, so nothing on the page moves. */
const highlightClass = (tone: WorkspaceMigratorReviewItem['tone']) =>
  cn(
    'scroll-my-16 rounded-sm shadow-[0_0_0_6px_black] outline-1 outline-offset-6',
    tone === 'blocked'
      ? 'bg-destructive/10 shadow-destructive/10 outline-destructive/40'
      : 'bg-amber-500/10 shadow-amber-500/10 outline-amber-500/60'
  );

const revealHighlight = (node: HTMLElement | null) => {
  node
    ?.querySelector('[data-highlighted]')
    ?.scrollIntoView({ block: 'nearest' });
};

function RawText({ children, isLink }: { children: string; isLink: boolean }) {
  return (
    <span
      className={cn(
        'rounded box-decoration-clone px-1 py-0.5 font-mono text-[0.85em] wrap-anywhere whitespace-pre-wrap',
        isLink
          ? 'bg-amber-500/10 text-amber-800 dark:text-amber-300'
          : 'bg-muted text-muted-foreground'
      )}
    >
      {children}
    </span>
  );
}

const chipClass =
  'inline-block max-w-full rounded-md border px-1.5 text-left leading-5 wrap-anywhere [&_svg]:me-1 [&_svg]:inline [&_svg]:size-3.5 [&_svg]:align-[-0.15em]';

function UnresolvedPill({
  children,
  title,
}: {
  children: string;
  title: string;
}) {
  return (
    <span
      className={cn(
        chipClass,
        'border-dashed border-amber-500/60 bg-amber-500/10 text-amber-800 dark:text-amber-300'
      )}
      title={title}
    >
      <Unlink aria-hidden="true" />
      {children}
    </span>
  );
}

function BytesImage({
  alt,
  bytes,
  type,
}: {
  alt: string;
  bytes: Uint8Array;
  type: string;
}) {
  const showBytes = React.useCallback(
    (node: HTMLImageElement | null) => {
      if (!node) return undefined;
      const url = URL.createObjectURL(new Blob([bytes.slice()], { type }));
      node.src = url;
      return () => URL.revokeObjectURL(url);
    },
    [bytes, type]
  );

  return (
    // oxlint-disable-next-line nextjs/no-img-element -- The image comes from bytes in the export, which the Next loader cannot fetch.
    <img
      alt={alt}
      className="my-1 block h-auto max-w-full rounded-lg border"
      onLoad={(event) => {
        revealHighlight(event.currentTarget.closest('article'));
      }}
      ref={showBytes}
    />
  );
}

function WikiLink({
  links,
  token,
}: {
  links: WorkspaceMigratorLinks;
  token: string;
}) {
  const inner = token.replace(/^!?\[\[/u, '').slice(0, -2);
  const pipe = inner.indexOf('|');
  const target = pipe === -1 ? inner : inner.slice(0, pipe);
  const alias =
    pipe === -1 ? '' : inner.slice(pipe + 1).replaceAll(/\\([|#])/gu, '$1');

  const asset = links.assets.get(target);
  if (asset) {
    const name = alias || (target.split('/').pop() ?? target);
    return token.startsWith('!') &&
      asset.bytes &&
      asset.mimeType.startsWith('image/') ? (
      <BytesImage alt={name} bytes={asset.bytes} type={asset.mimeType} />
    ) : (
      <span className={chipClass}>
        <Paperclip aria-hidden="true" className="text-muted-foreground" />
        {name}
      </span>
    );
  }

  const path = `${target.split('#')[0]}.md`;
  const title = links.titles.get(path);
  if (title === undefined) {
    return (
      <UnresolvedPill title="This page isn't in the export">
        {alias || target}
      </UnresolvedPill>
    );
  }

  return (
    <button
      className={cn(
        chipClass,
        'bg-muted/50 font-medium transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring'
      )}
      onClick={() => links.onOpen(path)}
      type="button"
    >
      <FileText aria-hidden="true" className="text-muted-foreground" />
      {alias || title}
    </button>
  );
}

function MarkdownLink({ token }: { token: string }) {
  const split = token.lastIndexOf('](');
  const label = decodeText(token.slice(token.indexOf('[') + 1, split));
  const href = token
    .slice(split + 2, -1)
    .replace(/\s+"[^"]*"$/u, '')
    .replaceAll(/^<|>$/gu, '');

  if (/^(?:https?:\/\/|mailto:)/iu.test(href)) {
    return (
      <a
        className="font-medium break-words underline underline-offset-4"
        href={href}
        rel="noreferrer"
        target="_blank"
      >
        {label || href}
      </a>
    );
  }
  if (href.startsWith('#')) return label;

  return (
    <UnresolvedPill title="This page isn't in the export">
      {label || href}
    </UnresolvedPill>
  );
}

/** Without `links`, source syntax such as hashed links and tags stays visible. */
function Inline({
  links,
  text,
}: {
  links: WorkspaceMigratorLinks | null;
  text: string;
}) {
  const nodes: React.ReactNode[] = [];
  let cursor = 0;

  for (const match of text.matchAll(INLINE)) {
    const token = match[0];
    const { bold, code, italic, link, locked, missing, raw, wiki } =
      match.groups ?? {};
    const key = match.index;
    nodes.push(decodeText(text.slice(cursor, key)));
    cursor = key + token.length;

    if (code) {
      nodes.push(
        <code
          className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em] break-words"
          key={key}
        >
          {code.slice(1, -1)}
        </code>
      );
    } else if (bold) {
      nodes.push(
        <strong className="font-semibold" key={key}>
          <Inline links={links} text={bold} />
        </strong>
      );
    } else if (italic) {
      nodes.push(
        <em key={key}>
          <Inline links={links} text={italic} />
        </em>
      );
    } else if (links === null || raw) {
      nodes.push(
        <RawText
          isLink={Boolean(link || wiki) || token.startsWith('((')}
          key={key}
        >
          {token}
        </RawText>
      );
    } else if (wiki) {
      nodes.push(<WikiLink key={key} links={links} token={wiki} />);
    } else if (link) {
      nodes.push(<MarkdownLink key={key} token={link} />);
    } else if (missing) {
      nodes.push(
        <UnresolvedPill key={key} title="This block isn't in the export">
          Missing block
        </UnresolvedPill>
      );
    } else if (locked) {
      nodes.push(
        <UnresolvedPill key={key} title="Locked with a passphrase in Evernote">
          Encrypted text
        </UnresolvedPill>
      );
    }
  }
  nodes.push(decodeText(text.slice(cursor)));

  return nodes;
}

function BlockView({
  block,
  highlight,
  links,
}: {
  block: Block;
  highlight: WorkspaceMigratorReviewItem | null;
  links: WorkspaceMigratorLinks | null;
}) {
  const spot = (text: string) =>
    highlight?.match && text.includes(highlight.match)
      ? {
          className: highlightClass(highlight.tone),
          'data-highlighted': '',
        }
      : { className: undefined };

  if (block.kind === 'rule') return <hr />;

  if (block.kind === 'table') {
    return (
      <table className="w-full text-left text-sm">
        <thead className="border-b text-muted-foreground">
          <tr>
            {block.header.cells.map(({ id, text }) => (
              <th className="py-2 pe-3 font-medium break-words" key={id}>
                <Inline links={links} text={text} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {block.rows.map((row) => (
            <tr key={row.id} {...spot(rowText(row))}>
              {row.cells.map(({ id, text }) => (
                <td className="py-2 pe-3 align-top break-words" key={id}>
                  <Inline links={links} text={text} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  if (block.kind === 'list') {
    return (
      <ul className="space-y-1.5">
        {block.items.map((item) => {
          const { className, ...marked } = spot(item.text);
          return (
            <li
              key={item.id}
              {...marked}
              className={cn('flex gap-2.5', className)}
              style={{ marginInlineStart: `${item.depth * 1.25}rem` }}
            >
              {item.checked === null ? (
                <span
                  aria-hidden="true"
                  className="min-w-4 shrink-0 text-center text-muted-foreground tabular-nums"
                >
                  {item.marker ?? '•'}
                </span>
              ) : (
                <span className="mt-1.5 flex size-4 shrink-0 items-center justify-center rounded border border-input bg-background">
                  {item.checked ? (
                    <Check aria-hidden="true" className="size-3" />
                  ) : null}
                  <span className="sr-only">
                    {item.checked ? 'Done:' : 'To do:'}
                  </span>
                </span>
              )}
              <span
                className={cn(
                  'min-w-0 break-words whitespace-pre-line',
                  item.checked && 'text-muted-foreground'
                )}
              >
                <Inline links={links} text={item.text} />
              </span>
            </li>
          );
        })}
      </ul>
    );
  }

  const { className, ...marked } = spot(block.text);

  if (block.kind === 'code') {
    return (
      <pre
        {...marked}
        className={cn(
          'rounded-lg bg-muted/60 px-4 py-3 font-mono text-[0.8125rem] leading-6 break-words whitespace-pre-wrap',
          className
        )}
      >
        {block.text}
      </pre>
    );
  }

  const content = <Inline links={links} text={block.text} />;

  if (block.kind === 'callout') {
    const isWarning = ['caution', 'danger', 'warning'].includes(
      block.tone ?? ''
    );
    return (
      <div
        {...marked}
        className={cn('flex gap-3 rounded-lg bg-muted/60 px-4 py-3', className)}
      >
        {isWarning ? (
          <TriangleAlert
            aria-hidden="true"
            className="mt-1.5 size-4 shrink-0 text-amber-600 dark:text-amber-400"
          />
        ) : (
          <CircleAlert
            aria-hidden="true"
            className="mt-1.5 size-4 shrink-0 text-muted-foreground"
          />
        )}
        <p className="min-w-0 break-words whitespace-pre-line">{content}</p>
      </div>
    );
  }

  if (block.kind === 'heading') {
    const Heading = (['h1', 'h2', 'h3'] as const)[block.level - 1] ?? 'h3';
    return (
      <Heading
        {...marked}
        className={cn(
          'font-semibold tracking-tight break-words',
          Heading === 'h1' && 'text-2xl text-balance',
          Heading === 'h2' && 'pt-2 text-lg',
          Heading === 'h3' && 'pt-1 text-base',
          className
        )}
      >
        {content}
      </Heading>
    );
  }

  return (
    <p {...marked} className={cn('break-words whitespace-pre-line', className)}>
      {content}
    </p>
  );
}

function CellValue({ cell }: { cell: MigratedRecordCell | undefined }) {
  if (cell === null || cell === undefined || cell === '') {
    return <span className="text-muted-foreground">Empty</span>;
  }
  if (typeof cell === 'boolean') return cell ? 'Yes' : 'No';
  if (Array.isArray(cell)) return cell.join(', ');
  if (isNeutralizedCell(cell)) {
    return (
      <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-mono text-xs break-all">{cell}</span>
        <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">
          Made safe
        </span>
      </span>
    );
  }
  return String(cell);
}

function PageShell({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <article
      className={cn(
        'mx-auto w-full max-w-2xl space-y-4 px-5 py-6 text-[0.9375rem] leading-7 @3xl:px-8 @3xl:py-8',
        className
      )}
      ref={revealHighlight}
    >
      {children}
    </article>
  );
}

function ReviewNotice({ item }: { item: WorkspaceMigratorReviewItem }) {
  return (
    <div
      className={cn('px-1 text-sm leading-6', highlightClass(item.tone))}
      data-highlighted=""
    >
      <p className="font-medium">{item.title}</p>
      <p className="text-muted-foreground">{item.description}</p>
    </div>
  );
}

export function WorkspaceMigratorPage({
  document,
  highlight,
  links,
  record,
}: {
  document: MigratedDocument;
  highlight: WorkspaceMigratorReviewItem | null;
  links: WorkspaceMigratorLinks;
  /** The database this page is a row of. */
  record?: MigratedRecordTable;
}) {
  const blocks = parseBlocks(document.body);
  const [first] = blocks;
  const hasTitle = first?.kind === 'heading' && first.level === 1;
  const row = record?.rows.find(
    ({ rowNotePath }) => rowNotePath === document.vaultPath
  );
  const properties =
    record && row
      ? record.columns
          .slice(1)
          .map(({ id, name }) => ({ cell: row.cells[id], id, name }))
      : Object.entries(document.frontmatter)
          .filter(([id]) => !HIDDEN_PROPERTIES.has(id))
          .map(([id, value]) => {
            const name = id.replaceAll('_', ' ');
            return {
              cell: Array.isArray(value)
                ? value.map(String)
                : (value as MigratedRecordCell),
              id,
              name: name.charAt(0).toUpperCase() + name.slice(1),
            };
          });
  const match = highlight?.match;
  const isInPage =
    match && blocks.some((block) => blockText(block).includes(match));

  return (
    <PageShell>
      <h1 className="text-2xl font-semibold tracking-tight text-balance break-words">
        {hasTitle ? first.text : document.title}
      </h1>
      {properties.length > 0 ? (
        <dl className="space-y-1 text-sm">
          {properties.map(({ cell, id, name }) => (
            <div className="flex gap-3" key={id}>
              <dt className="w-20 shrink-0 text-muted-foreground">{name}</dt>
              <dd className="min-w-0 break-words">
                <CellValue cell={cell} />
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {highlight && !isInPage ? <ReviewNotice item={highlight} /> : null}
      {(hasTitle ? blocks.slice(1) : blocks).map((block) => (
        <BlockView
          block={block}
          highlight={highlight}
          key={block.id}
          links={links}
        />
      ))}
    </PageShell>
  );
}

export function WorkspaceMigratorTable({
  highlight,
  onOpen,
  record,
}: {
  highlight: WorkspaceMigratorReviewItem | null;
  onOpen: (path: string) => void;
  record: MigratedRecordTable;
}) {
  return (
    <PageShell className="max-w-none">
      <h1 className="text-2xl font-semibold tracking-tight text-balance break-words">
        {record.name}
      </h1>
      <div className="@3xl:overflow-x-auto">
        <table className="block w-full text-left text-sm leading-6 @3xl:table">
          <thead className="hidden border-y @3xl:table-header-group">
            <tr>
              {record.columns.map((column) => (
                <th
                  className="py-2 pe-4 align-top font-medium whitespace-nowrap"
                  key={column.id}
                >
                  {column.name}
                  <span className="block text-xs leading-4 font-normal text-muted-foreground">
                    {COLUMN_LABELS[column.kind]}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="block divide-y @3xl:table-row-group">
            {record.rows.map((row) => (
              <tr className="block py-3 @3xl:table-row @3xl:py-0" key={row.id}>
                {record.columns.map((column, index) => {
                  const cell = row.cells[column.id];
                  const isSpot =
                    highlight?.match && highlight.match === cell
                      ? highlight
                      : null;
                  return (
                    <td
                      className="flex gap-3 py-0.5 align-top @3xl:table-cell @3xl:py-2.5 @3xl:pe-4"
                      key={column.id}
                    >
                      {index === 0 ? (
                        <button
                          className="rounded-sm text-left font-medium break-words underline decoration-border underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={() => onOpen(row.rowNotePath)}
                          type="button"
                        >
                          {row.title}
                        </button>
                      ) : (
                        <>
                          <span
                            aria-hidden="true"
                            className="w-20 shrink-0 text-muted-foreground @3xl:hidden"
                          >
                            {column.name}
                          </span>
                          <span
                            className={cn(
                              'min-w-0 break-words',
                              isSpot &&
                                cn(
                                  '@3xl:inline-block',
                                  highlightClass(isSpot.tone)
                                )
                            )}
                            data-highlighted={isSpot ? '' : undefined}
                          >
                            <CellValue cell={cell} />
                          </span>
                        </>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </PageShell>
  );
}

function RawMarkup({ text }: { text: string }) {
  return (
    <pre className="font-mono text-xs leading-6 break-words whitespace-pre-wrap">
      {toTexts(text.split(/(<[^>]*>|[\w+/=]{60,})/u)).map((part) => (
        <span
          className={
            Number(part.id) % 2 === 1 ? 'text-muted-foreground' : undefined
          }
          key={part.id}
        >
          {part.text}
        </span>
      ))}
    </pre>
  );
}

function RawCsv({ text }: { text: string }) {
  return (
    <ol className="font-mono text-xs leading-6">
      {toTexts(text.trimEnd().split(/\r?\n/u)).map((line) => (
        <li className="flex gap-3 border-b py-2 last:border-b-0" key={line.id}>
          <span
            aria-hidden="true"
            className="w-4 shrink-0 text-right text-muted-foreground"
          >
            {Number(line.id) + 1}
          </span>
          <span className="min-w-0 break-words">
            {toTexts(line.text.split(/(,)/u)).map((part) =>
              part.text === ',' ? (
                <React.Fragment key={part.id}>
                  <span className="text-muted-foreground">,</span>
                  <wbr />
                </React.Fragment>
              ) : (
                part.text
              )
            )}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** One file of the export as it arrived, before anything is cleaned up. */
export function WorkspaceMigratorSourceFile({
  file,
}: {
  file: MigrationInputEntry;
}) {
  const extension = file.path.split('.').pop()?.toLowerCase() ?? '';
  const imageType = IMAGE_TYPES[extension];

  if (imageType && file.bytes) {
    return (
      <PageShell>
        <BytesImage alt={file.path} bytes={file.bytes} type={imageType} />
      </PageShell>
    );
  }
  if (file.text === undefined) {
    return (
      <PageShell>
        <p className="text-muted-foreground">
          The contents of this file show up here after the import.
        </p>
      </PageShell>
    );
  }
  if (extension === 'csv') {
    return (
      <PageShell>
        <RawCsv text={file.text} />
      </PageShell>
    );
  }
  if (extension !== 'docx' && extension !== 'md' && extension !== 'markdown') {
    return (
      <PageShell>
        <RawMarkup text={file.text} />
      </PageShell>
    );
  }

  const frontmatter = /^(?<fence>---|\+{3})\n[\s\S]*?\n\k<fence>(?=\n|$)/u.exec(
    file.text
  )?.[0];

  return (
    <PageShell>
      {frontmatter ? (
        <pre className="font-mono text-xs leading-6 break-words whitespace-pre-wrap text-muted-foreground">
          {frontmatter}
        </pre>
      ) : null}
      {parseBlocks(file.text.slice(frontmatter?.length ?? 0)).map((block) => (
        <BlockView block={block} highlight={null} key={block.id} links={null} />
      ))}
    </PageShell>
  );
}
