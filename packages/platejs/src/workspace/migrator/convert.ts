import { classifyUrlSafety, escapeMarkdownTextFromHtml } from './markdown';
import {
  LINE_TAG,
  type MarkupAttributes,
  type MarkupMode,
  scanMigrationXmlSafe,
} from './markup';
import type { ResolvedMigrationLimits } from './policy';

/** Tags that run or load something. Nothing inside them reaches the note. */
const ACTIVE = /^(?:embed|iframe|object|script|style)$/;
const MARKS: ReadonlyMap<string, string> = new Map([
  ['b', '**'],
  ['code', '`'],
  ['em', '*'],
  ['i', '*'],
  ['strong', '**'],
]);
type Write = (markdown: string) => void;

/** What only one format has. A handler that returns true took care of the tag. */
export type MarkupDialect = Readonly<{
  limits: ResolvedMigrationLimits;
  mode: MarkupMode;
  /** Whether images can point to files that came along. */
  hasRelativeImages?: boolean;
  onCdata?: (text: string, write: Write) => void;
  onClose?: (tag: string, write: Write) => boolean;
  onOpen?: (tag: string, attrs: MarkupAttributes, write: Write) => boolean;
  /** Changes escaped text before it is written. */
  onText?: (safe: string, text: string) => string;
}>;

/** Turns the HTML of a note into Markdown, without scripts, event handlers and unsafe links. */
export function convertMarkup(source: string, dialect: MarkupDialect) {
  const out: string[] = [];
  const externalUrls = new Set<string>();
  let link: { href: string; label: string } | null = null;
  let [blocked, listDepth, skipDepth] = [0, 0, 0];
  const write: Write = (markdown) => {
    if (link) link.label += markdown;
    else out.push(markdown);
  };
  const writeImage = ({ alt = '', src }: MarkupAttributes) => {
    const { kind, normalized } = classifyUrlSafety(src);
    if (kind === 'allowed') externalUrls.add(normalized);
    else if (kind !== 'relative' || !dialect.hasRelativeImages) {
      blocked += 1;
      return;
    }
    write(`![${escapeMarkdownTextFromHtml(alt)}](${normalized})`);
  };
  const writeLink = ({ href, label }: { href: string; label: string }) => {
    const shown = label.trim() || escapeMarkdownTextFromHtml(href);
    const { kind, normalized } = classifyUrlSafety(href);
    const isSafe = kind === 'allowed' || kind === 'relative';
    if (!isSafe) blocked += 1;
    write(isSafe ? `[${shown}](${normalized})` : shown);
  };

  scanMigrationXmlSafe(
    source,
    {
      onCdata:
        dialect.onCdata &&
        ((text) => {
          if (!skipDepth) dialect.onCdata?.(text, write);
        }),
      onCloseTag: (raw) => {
        const tag = raw.toLowerCase();
        if (skipDepth) {
          if (ACTIVE.test(tag)) skipDepth -= 1;
          return;
        }
        if (dialect.onClose?.(tag, write)) return;
        if (tag === 'a' && link) {
          const closed = link;
          link = null;
          writeLink(closed);
        } else if (MARKS.has(tag)) write(MARKS.get(tag) ?? '');
        else if (/^[ou]l$/.test(tag)) {
          listDepth -= 1;
          write('\n');
        } else if (/^t[dh]$/.test(tag)) write(' ');
        else if (LINE_TAG.test(tag)) write('\n');
      },
      onOpenTag: (raw, attrs) => {
        const tag = raw.toLowerCase();
        if (ACTIVE.test(tag)) {
          blocked += 1;
          skipDepth += 1;
        }
        if (skipDepth) return;
        blocked += Object.keys(attrs).filter((name) =>
          /^on[a-z]/i.test(name)
        ).length;
        if (dialect.onOpen?.(tag, attrs, write)) return;
        if (tag === 'a') link = { href: attrs.href ?? '', label: '' };
        else if (tag === 'img' && attrs.src) writeImage(attrs);
        else if (MARKS.has(tag)) write(MARKS.get(tag) ?? '');
        else if (/^h[1-6]$/.test(tag)) {
          write(`\n${'#'.repeat(Number(tag[1]))} `);
        } else if (tag === 'br') write('\n');
        else if (tag === 'hr') write('\n\n---\n');
        else if (/^[ou]l$/.test(tag)) listDepth += 1;
        else if (tag === 'li') {
          write(`${'  '.repeat(Math.max(0, listDepth - 1))}- `);
        }
      },
      onText: (text) => {
        if (skipDepth) return;
        const safe = escapeMarkdownTextFromHtml(text);
        write(dialect.onText?.(safe, text) ?? safe);
      },
    },
    { limits: dialect.limits, mode: dialect.mode }
  );
  const body = out
    .join('')
    .replaceAll(/\n{3,}/g, '\n\n')
    .trim();
  return { blocked, body, externalUrls: [...externalUrls] };
}
