'use client';

import { Check, Frame, Sparkles, Undo2, Wand2, X } from 'lucide-react';
import { createEditorView, type Editor, type Value } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { useOptionalEditor } from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type { DeckJsonNode } from '@/registry/components/editor/deck-projection';

export type DeckSlideLayoutKind =
  | 'bullets'
  | 'callout'
  | 'code'
  | 'comparison'
  | 'math'
  | 'section'
  | 'title'
  | 'two-column';

export type DeckSlideColumn = Readonly<{
  bullets: readonly string[];
  heading: string;
}>;

export type DeckSlideTable = Readonly<{
  headers: readonly string[];
  rows: ReadonlyArray<readonly string[]>;
}>;

export type DeckOutlineSlideSpec = Readonly<{
  bullets?: readonly string[];
  callout?: Readonly<{ icon?: string; text: string; variant?: string }>;
  code?: Readonly<{ content: string; language?: string }>;
  columns?: readonly DeckSlideColumn[];
  id?: string;
  layout: DeckSlideLayoutKind;
  math?: Readonly<{ latex: string }>;
  notes?: string;
  subtitle?: string;
  table?: DeckSlideTable;
  title: string;
}>;

export type DeckLayoutPlan = Readonly<{
  slides: readonly DeckOutlineSlideSpec[];
  source: 'ai' | 'offline';
  title: string;
  warnings?: readonly string[];
}>;

export type DeckLayoutApplyMode = 'insert' | 'propose' | 'replace';

export type DeckOutlineAiGenerator = (
  input: Readonly<{
    maxSlides: number;
    outline: string;
    signal?: AbortSignal;
  }>
) => Promise<DeckLayoutPlan | readonly DeckOutlineSlideSpec[] | string>;

export type DeckLayoutApplyResult = Readonly<{
  appliedMode: DeckLayoutApplyMode;
  blockCount: number;
  changeId: string | null;
  slideCount: number;
}>;

export type DeckLayoutPanelProps = Readonly<{
  defaultMode?: DeckLayoutApplyMode;
  defaultOutline?: string;
  editor?: Editor | null;
  generator?: DeckOutlineAiGenerator;
  inline?: boolean;
  maxSlides?: number;
  onApplied?: (result: DeckLayoutApplyResult) => void;
  onOpenChange?: (open: boolean) => void;
  open?: boolean;
}>;

export const DECK_LAYOUT_AUTHOR_ID = 'ai:deck-layout';
export const DECK_LAYOUT_CHANGE_ID = 'deck-outline-layout';

const VALID_LAYOUT_KINDS = new Set<DeckSlideLayoutKind>([
  'bullets',
  'callout',
  'code',
  'comparison',
  'math',
  'section',
  'title',
  'two-column',
]);

const LAYOUT_LABELS: Readonly<Record<DeckSlideLayoutKind, string>> = {
  bullets: 'Bullets',
  callout: 'Callout',
  code: 'Code',
  comparison: 'Table',
  math: 'Math',
  section: 'Section',
  title: 'Title',
  'two-column': '2-Column',
};

const SAMPLE_OUTLINE = `# Q4 Architecture Review
One Plate document driving live slides, handouts, and native PPTX exports.
Notes: Open by showing how one canonical document eliminates slide drift.

## Core Pipeline
### Authoring
- Write naturally with headings, columns, and callouts
- Track AI slide drafts through AuthoredPlugin review
### Delivery
- Present full-screen with speaker notes and blackout
- Export standalone HTML, 16:9 PDF, and native PPTX

## Pure OOXML Compiler
\`\`\`ts
const pptx = await compileDeckPptx(document, {
  theme: 'editorial',
  includeNotes: true,
});
\`\`\`
Notes: Zero runtime dependencies and deterministic ZIP bytes.

## Audience Safety Matrix
| Surface | Speaker Notes | Hidden Drafts |
| --- | --- | --- |
| Presenter | Included | Included |
| Audience | Stripped | Stripped |

## Key Takeaway
> Zero proprietary slide schema means every review, diff, and export stays grounded in one document.`;

const NOTE_PREFIX_RE =
  /^(?:(?:speaker|presenter)\s+)?notes?\s*[:\-–—]\s*(.+)$/i;
const CALLOUT_PREFIX_RE =
  /^(?:callout|takeaway|key\s+takeaway|tip|warning)\s*[:\-–—]\s*(.+)$/i;
const BULLET_PREFIX_RE = /^(?:[-*+•]|\d+[.)])\s+(.+)$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePipeRow(line: string): string[] | null {
  const trimmed = line.trim();

  if (!trimmed.includes('|')) return null;

  const stripped = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  const cells = stripped.split('|').map((cell) => cell.trim());

  return cells.length >= 2 ? cells : null;
}

function isSeparatorRow(cells: readonly string[]): boolean {
  return cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

function buildSlideFromSection(
  rawTitle: string,
  bodyLines: readonly string[],
  slideIndex: number
): DeckOutlineSlideSpec {
  const isFirst = slideIndex === 0;
  const title = rawTitle.trim() || (isFirst ? 'Untitled Deck' : 'Slide');
  const notes: string[] = [];
  const bullets: string[] = [];
  const paragraphs: string[] = [];
  const columns: Array<{ bullets: string[]; heading: string }> = [];
  let activeColumn: { bullets: string[]; heading: string } | null = null;
  let codeBlock: { content: string; language?: string } | undefined;
  let mathBlock: { latex: string } | undefined;
  let callout: { icon?: string; text: string; variant?: string } | undefined;
  let table: { headers: string[]; rows: string[][] } | undefined;

  let i = 0;

  while (i < bodyLines.length) {
    const line = bodyLines[i] ?? '';
    const trimmed = line.trim();

    if (trimmed.length === 0) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const language = trimmed.slice(3).trim() || undefined;
      const codeLines: string[] = [];

      i += 1;
      while (
        i < bodyLines.length &&
        !(bodyLines[i] ?? '').trim().startsWith('```')
      ) {
        codeLines.push(bodyLines[i] ?? '');
        i += 1;
      }

      if (i < bodyLines.length) i += 1;
      codeBlock = { content: codeLines.join('\n'), language };
      continue;
    }

    if (trimmed.startsWith('$$')) {
      const singleLine = /^\$\$(.+?)\$\$$/.exec(trimmed);

      if (singleLine?.[1]?.trim()) {
        mathBlock = { latex: singleLine[1].trim() };
        i += 1;
        continue;
      }

      const mathLines: string[] = [];

      i += 1;
      while (
        i < bodyLines.length &&
        !(bodyLines[i] ?? '').trim().startsWith('$$')
      ) {
        mathLines.push(bodyLines[i] ?? '');
        i += 1;
      }

      if (i < bodyLines.length) i += 1;
      const expr = mathLines.join('\n').trim();

      if (expr.length > 0) mathBlock = { latex: expr };
      continue;
    }

    const noteMatch = NOTE_PREFIX_RE.exec(trimmed);

    if (noteMatch?.[1]) {
      notes.push(noteMatch[1].trim());
      i += 1;
      continue;
    }

    const subheadingMatch = /^###\s+(.+)$/.exec(trimmed);

    if (subheadingMatch?.[1]) {
      activeColumn = { bullets: [], heading: subheadingMatch[1].trim() };
      columns.push(activeColumn);
      i += 1;
      continue;
    }

    const maybeRow = parsePipeRow(trimmed);

    if (maybeRow && i + 1 < bodyLines.length) {
      const nextRow = parsePipeRow(bodyLines[i + 1] ?? '');

      if (nextRow && isSeparatorRow(nextRow)) {
        const rows: string[][] = [];

        i += 2;
        while (i < bodyLines.length) {
          const dataRow = parsePipeRow(bodyLines[i] ?? '');

          if (!dataRow) break;
          rows.push(dataRow);
          i += 1;
        }

        table = { headers: maybeRow, rows };
        continue;
      }
    }

    if (trimmed.startsWith('>')) {
      const quoteText = trimmed.replace(/^>\s*/, '').trim();

      if (quoteText.length > 0) {
        callout = {
          icon: '💡',
          text: callout ? `${callout.text} ${quoteText}` : quoteText,
          variant: 'info',
        };
      }

      i += 1;
      continue;
    }

    const calloutMatch = CALLOUT_PREFIX_RE.exec(trimmed);

    if (calloutMatch?.[1]) {
      callout = {
        icon: '💡',
        text: calloutMatch[1].trim(),
        variant: 'info',
      };
      i += 1;
      continue;
    }

    const bulletMatch = BULLET_PREFIX_RE.exec(trimmed);

    if (bulletMatch?.[1]) {
      const text = bulletMatch[1].trim();

      if (activeColumn) {
        activeColumn.bullets.push(text);
      } else {
        bullets.push(text);
      }

      i += 1;
      continue;
    }

    if (activeColumn) {
      activeColumn.bullets.push(trimmed);
    } else {
      paragraphs.push(trimmed);
    }

    i += 1;
  }

  let layout: DeckSlideLayoutKind = 'bullets';

  if (codeBlock) {
    layout = 'code';
  } else if (mathBlock) {
    layout = 'math';
  } else if (table) {
    layout = 'comparison';
  } else if (columns.length >= 2) {
    layout = 'two-column';
  } else if (callout && bullets.length === 0 && paragraphs.length === 0) {
    layout = 'callout';
  } else if (isFirst && bullets.length === 0 && columns.length === 0) {
    layout = 'title';
  } else if (
    bullets.length === 0 &&
    paragraphs.length === 0 &&
    columns.length === 0
  ) {
    layout = 'section';
  }

  const normalizedColumns =
    columns.length === 1 && columns[0]
      ? undefined
      : columns.length >= 2
        ? columns
        : undefined;
  const fallbackBullets =
    columns.length === 1 && columns[0]
      ? [...bullets, ...columns[0].bullets]
      : bullets;
  const subtitle =
    layout === 'title' && paragraphs.length > 0
      ? paragraphs.join(' ')
      : undefined;
  const bodyBullets =
    layout === 'title' ? fallbackBullets : [...paragraphs, ...fallbackBullets];

  return {
    bullets: bodyBullets.length > 0 ? bodyBullets : undefined,
    callout,
    code: codeBlock,
    columns: normalizedColumns,
    id: `slide-${slideIndex + 1}`,
    layout,
    ...(mathBlock ? { math: mathBlock } : {}),
    notes: notes.length > 0 ? notes.join('\n') : undefined,
    subtitle,
    table,
    title,
  };
}

/**
 * Deterministic offline parser converting a prose or Markdown outline into a
 * typed `DeckLayoutPlan` with automatic layout classification (`title`,
 * `two-column`, `comparison`, `code`, `callout`, `bullets`, `section`).
 */
export function parseOutlineToSlidePlan(
  outline: string,
  options: Readonly<{ maxSlides?: number; title?: string }> = {}
): DeckLayoutPlan {
  const maxSlides = Math.max(1, Math.min(30, options.maxSlides ?? 12));
  const normalized = outline.replaceAll('\r\n', '\n').trim();

  if (normalized.length === 0) {
    return {
      slides: [],
      source: 'offline',
      title: options.title?.trim() || 'Slide Deck',
    };
  }

  const lines = normalized.split('\n');
  const sections: Array<{ lines: string[]; title: string }> = [];
  let inCodeFence = false;
  let current: { lines: string[]; title: string } | null = null;

  for (const line of lines) {
    const trimmed = line.trim();

    if (trimmed.startsWith('```')) {
      inCodeFence = !inCodeFence;
      if (!current) current = { lines: [], title: 'Code Overview' };
      current.lines.push(line);
      continue;
    }

    if (!inCodeFence) {
      const headingMatch = /^(#{1,2})\s+(.+)$/.exec(trimmed);

      if (headingMatch?.[2]) {
        current = { lines: [], title: headingMatch[2].trim() };
        sections.push(current);
        continue;
      }

      if (/^-{3,}$/.test(trimmed) && current) {
        current = null;
        continue;
      }
    }

    if (!current) {
      current = { lines: [], title: '' };
      sections.push(current);
    }

    current.lines.push(line);
  }

  const nonEmptySections = sections.filter(
    (sec) =>
      sec.title.length > 0 || sec.lines.some((line) => line.trim().length > 0)
  );

  // If raw prose has no headings at all, chunk paragraph blocks into slides.
  const structuredSections =
    nonEmptySections.length === 1 &&
    (nonEmptySections[0]?.title.length ?? 0) === 0
      ? (() => {
          const blocks = normalized
            .split(/\n{2,}/)
            .map((chunk) => chunk.trim())
            .filter((chunk) => chunk.length > 0);

          return blocks.map((block, idx) => {
            const blockLines = block.split('\n');
            const firstLine = blockLines[0]?.trim() ?? '';
            const rest = blockLines.slice(1);
            const heading =
              firstLine.length <= 72 && rest.length > 0
                ? firstLine.replace(/[:.]$/, '')
                : idx === 0
                  ? options.title?.trim() || firstLine.slice(0, 64)
                  : `Slide ${idx + 1}`;
            const slideLines =
              firstLine.length <= 72 && rest.length > 0 ? rest : blockLines;

            return { lines: slideLines, title: heading };
          });
        })()
      : nonEmptySections;

  const slides = structuredSections
    .slice(0, maxSlides)
    .map((sec, idx) => buildSlideFromSection(sec.title, sec.lines, idx));

  const warnings: string[] = [];

  if (structuredSections.length > maxSlides) {
    warnings.push(
      `Truncated ${structuredSections.length} sections to ${maxSlides} slides.`
    );
  }

  return {
    slides,
    source: 'offline',
    title: options.title?.trim() || slides[0]?.title || 'Slide Deck',
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}

function normalizeSlideSpec(
  raw: unknown,
  slideIndex: number
): DeckOutlineSlideSpec | null {
  if (!isRecord(raw) || typeof raw.title !== 'string') return null;

  const title = raw.title.trim();

  if (title.length === 0) return null;

  const layoutRaw = typeof raw.layout === 'string' ? raw.layout : 'bullets';
  const layout: DeckSlideLayoutKind = VALID_LAYOUT_KINDS.has(
    layoutRaw as DeckSlideLayoutKind
  )
    ? (layoutRaw as DeckSlideLayoutKind)
    : 'bullets';

  const bullets = Array.isArray(raw.bullets)
    ? raw.bullets
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
    : undefined;

  const columns = Array.isArray(raw.columns)
    ? raw.columns
        .filter(isRecord)
        .map((col) => ({
          bullets: Array.isArray(col.bullets)
            ? col.bullets
                .filter((b): b is string => typeof b === 'string')
                .map((b) => b.trim())
                .filter((b) => b.length > 0)
            : [],
          heading: typeof col.heading === 'string' ? col.heading.trim() : '',
        }))
        .filter((col) => col.heading.length > 0 || col.bullets.length > 0)
    : undefined;

  const code =
    isRecord(raw.code) && typeof raw.code.content === 'string'
      ? {
          content: raw.code.content,
          language:
            typeof raw.code.language === 'string'
              ? raw.code.language.trim() || undefined
              : undefined,
        }
      : undefined;

  const callout =
    isRecord(raw.callout) && typeof raw.callout.text === 'string'
      ? {
          icon:
            typeof raw.callout.icon === 'string' ? raw.callout.icon : undefined,
          text: raw.callout.text.trim(),
          variant:
            typeof raw.callout.variant === 'string'
              ? raw.callout.variant
              : undefined,
        }
      : undefined;

  const table =
    isRecord(raw.table) &&
    Array.isArray(raw.table.headers) &&
    Array.isArray(raw.table.rows)
      ? {
          headers: raw.table.headers.map(String),
          rows: raw.table.rows
            .filter(Array.isArray)
            .map((row) => row.map(String)),
        }
      : undefined;

  const math =
    isRecord(raw.math) && typeof raw.math.latex === 'string'
      ? { latex: raw.math.latex.trim() }
      : undefined;

  return {
    bullets: bullets && bullets.length > 0 ? bullets : undefined,
    callout: callout && callout.text.length > 0 ? callout : undefined,
    code,
    columns: columns && columns.length > 0 ? columns : undefined,
    id:
      typeof raw.id === 'string' && raw.id.trim().length > 0
        ? raw.id.trim()
        : `slide-${slideIndex + 1}`,
    layout,
    ...(math && math.latex.length > 0 ? { math } : {}),
    notes:
      typeof raw.notes === 'string' && raw.notes.trim()
        ? raw.notes.trim()
        : undefined,
    subtitle:
      typeof raw.subtitle === 'string' && raw.subtitle.trim()
        ? raw.subtitle.trim()
        : undefined,
    table: table && table.headers.length > 0 ? table : undefined,
    title,
  };
}

function parseAiCandidate(
  candidate: unknown,
  maxSlides: number
): DeckLayoutPlan | null {
  let payload: unknown = candidate;

  if (typeof candidate === 'string') {
    const trimmed = candidate.trim();
    const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
    const jsonSource = fenceMatch?.[1]?.trim() ?? trimmed;

    try {
      payload = JSON.parse(jsonSource);
    } catch {
      return null;
    }
  }

  const rawSlides = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.slides)
      ? payload.slides
      : null;

  if (!rawSlides) return null;

  const slides = rawSlides
    .slice(0, maxSlides)
    .map((item, idx) => normalizeSlideSpec(item, idx))
    .filter((slide): slide is DeckOutlineSlideSpec => slide !== null);

  if (slides.length === 0) return null;

  const title =
    isRecord(payload) &&
    typeof payload.title === 'string' &&
    payload.title.trim()
      ? payload.title.trim()
      : (slides[0]?.title ?? 'Slide Deck');

  return {
    slides,
    source: 'ai',
    title,
  };
}

/**
 * Generate a typed `DeckLayoutPlan` using an optional AI generator, falling
 * back cleanly to deterministic offline outline layout compilation whenever no
 * generator is configured, the request fails, or the AI payload is invalid.
 */
export async function generateDeckLayoutPlan(
  options: Readonly<{
    generator?: DeckOutlineAiGenerator;
    maxSlides?: number;
    outline: string;
    signal?: AbortSignal;
    title?: string;
  }>
): Promise<DeckLayoutPlan> {
  const maxSlides = Math.max(1, Math.min(30, options.maxSlides ?? 12));

  if (!options.generator) {
    return parseOutlineToSlidePlan(options.outline, {
      maxSlides,
      title: options.title,
    });
  }

  try {
    const raw = await options.generator({
      maxSlides,
      outline: options.outline,
      signal: options.signal,
    });
    const parsed = parseAiCandidate(raw, maxSlides);

    if (parsed) return parsed;

    const fallback = parseOutlineToSlidePlan(options.outline, {
      maxSlides,
      title: options.title,
    });

    return {
      ...fallback,
      warnings: [
        ...(fallback.warnings ?? []),
        'AI layout response was empty or invalid; used offline layout compiler.',
      ],
    };
  } catch (error) {
    if (options.signal?.aborted) throw error;

    const fallback = parseOutlineToSlidePlan(options.outline, {
      maxSlides,
      title: options.title,
    });
    const detail = error instanceof Error ? error.message : 'unavailable';

    return {
      ...fallback,
      warnings: [
        ...(fallback.warnings ?? []),
        `AI layout generator fell back to offline compiler (${detail}).`,
      ],
    };
  }
}

/**
 * Compile a typed `DeckLayoutPlan` into canonical Plate v2 AST blocks ready
 * for `projectDeck`, `<DeckPresenter>`, and `@plate-pro/deck` HTML/PDF/PPTX
 * compilers.
 */
export function compileSlidePlanToPlateBlocks(
  plan: DeckLayoutPlan
): readonly DeckJsonNode[] {
  const blocks: DeckJsonNode[] = [];

  for (let i = 0; i < plan.slides.length; i += 1) {
    const slide = plan.slides[i];

    if (!slide) continue;
    const isTitleSlide = i === 0 && slide.layout === 'title';

    blocks.push({
      children: [{ text: slide.title }],
      level: isTitleSlide ? 1 : 2,
      type: 'heading',
    });

    if (slide.subtitle) {
      blocks.push({
        children: [{ text: slide.subtitle }],
        type: 'paragraph',
      });
    }

    if (slide.columns && slide.columns.length >= 2) {
      blocks.push({
        children: slide.columns.map((col) => {
          const colChildren: DeckJsonNode[] = [];

          if (col.heading) {
            colChildren.push({
              children: [{ text: col.heading }],
              level: 3,
              type: 'heading',
            });
          }

          for (const bullet of col.bullets) {
            colChildren.push({
              children: [{ text: bullet }],
              indent: 1,
              listType: 'bulleted',
              type: 'paragraph',
            });
          }

          if (colChildren.length === 0) {
            colChildren.push({ children: [{ text: '' }], type: 'paragraph' });
          }

          return {
            children: colChildren,
            type: 'column',
            width: 1,
          };
        }),
        type: 'columnGroup',
      });
    }

    if (slide.code) {
      blocks.push({
        children: [{ text: slide.code.content }],
        ...(slide.code.language ? { language: slide.code.language } : {}),
        type: 'codeBlock',
      });
    }

    if (slide.math?.latex) {
      blocks.push({
        children: [{ text: '' }],
        latex: slide.math.latex,
        type: 'equation',
      });
    }

    const { table } = slide;

    if (table && table.headers.length > 0) {
      const headerRow: DeckJsonNode = {
        children: table.headers.map((header) => ({
          children: [{ children: [{ text: header }], type: 'paragraph' }],
          header: true,
          type: 'tableCell',
        })),
        type: 'tableRow',
      };
      const bodyRows: DeckJsonNode[] = table.rows.map((row) => ({
        children: table.headers.map((_, colIdx) => ({
          children: [
            { children: [{ text: row[colIdx] ?? '' }], type: 'paragraph' },
          ],
          type: 'tableCell',
        })),
        type: 'tableRow',
      }));

      blocks.push({
        children: [headerRow, ...bodyRows],
        type: 'table',
      });
    }

    if (slide.bullets && slide.bullets.length > 0) {
      for (const bullet of slide.bullets) {
        blocks.push({
          children: [{ text: bullet }],
          indent: 1,
          listType: 'bulleted',
          type: 'paragraph',
        });
      }
    }

    if (slide.callout) {
      blocks.push({
        children: [
          {
            children: [{ text: slide.callout.text }],
            type: 'paragraph',
          },
        ],
        icon: slide.callout.icon ?? '💡',
        type: 'callout',
        variant: slide.callout.variant ?? 'info',
      });
    }

    if (slide.notes && slide.notes.trim().length > 0) {
      blocks.push({
        children: [
          { children: [{ text: 'Speaker notes' }], type: 'summary' },
          ...slide.notes.split('\n').map((line) => ({
            children: [{ text: line }],
            type: 'paragraph',
          })),
        ],
        type: 'details',
      });
    }
  }

  return blocks;
}

/** Check whether a pending deck-layout proposal exists on `AuthoredPlugin`. */
export function hasPendingDeckLayoutProposal(
  editor: Editor,
  changeId = DECK_LAYOUT_CHANGE_ID
): boolean {
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return false;

  return Boolean(authored.read.change(changeId));
}

/**
 * Apply a `DeckLayoutPlan` to a Plate editor via either an `AuthoredPlugin`
 * reviewable proposal (`mode: 'propose'`) or a single undoable transaction
 * (`mode: 'insert' | 'replace'`).
 */
export function applyDeckLayoutPlan(
  editor: Editor,
  plan: DeckLayoutPlan,
  options: Readonly<{
    authorId?: string;
    changeId?: string;
    mode?: DeckLayoutApplyMode;
  }> = {}
): DeckLayoutApplyResult {
  const blocks = compileSlidePlanToPlateBlocks(plan);

  if (blocks.length === 0) {
    return {
      appliedMode: options.mode ?? 'propose',
      blockCount: 0,
      changeId: null,
      slideCount: 0,
    };
  }

  const requestedMode = options.mode ?? 'propose';
  const changeId = options.changeId ?? DECK_LAYOUT_CHANGE_ID;
  const authorId = options.authorId ?? DECK_LAYOUT_AUTHOR_ID;
  const authoredInstalled = editor.plugin(AuthoredPlugin).installed;
  const effectiveMode: DeckLayoutApplyMode =
    requestedMode === 'propose' && !authoredInstalled
      ? 'insert'
      : requestedMode;

  if (effectiveMode === 'propose') {
    const existing = editor.plugin(AuthoredPlugin).read.change(changeId);

    createEditorView(editor, { authorId }).update((tx) => {
      tx.history.newBatch();

      if (existing) {
        tx.plugin(AuthoredPlugin).withdraw([existing]);
      }

      tx.plugin(AuthoredPlugin).propose({
        changeId,
        data: {
          reason: `Deck layout (${plan.slides.length} slides · ${plan.source})`,
        },
      });

      const insertStart = tx.value().children.length;

      for (let idx = 0; idx < blocks.length; idx += 1) {
        tx.nodes.insert(blocks[idx] as Value[number], {
          at: [insertStart + idx],
        });
      }
    });

    return {
      appliedMode: 'propose',
      blockCount: blocks.length,
      changeId,
      slideCount: plan.slides.length,
    };
  }

  editor.update((tx) => {
    tx.history.newBatch();

    if (effectiveMode === 'replace') {
      tx.nodes.replaceChildren(blocks as unknown as Value, { at: [] });
      return;
    }

    const insertStart = tx.value().children.length;

    for (let idx = 0; idx < blocks.length; idx += 1) {
      tx.nodes.insert(blocks[idx] as Value[number], {
        at: [insertStart + idx],
      });
    }
  });

  return {
    appliedMode: effectiveMode,
    blockCount: blocks.length,
    changeId: null,
    slideCount: plan.slides.length,
  };
}

/** Accept or reject a pending deck-layout proposal in one undoable batch. */
export function decideDeckLayoutProposal(
  editor: Editor,
  action: 'accept' | 'reject',
  changeId = DECK_LAYOUT_CHANGE_ID
): boolean {
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return false;

  const existing = authored.read.change(changeId);

  if (!existing) return false;

  editor.update((tx) => {
    tx.history.newBatch();
    tx.plugin(AuthoredPlugin).decide([{ action, changes: [existing] }]);
  });

  return true;
}

/**
 * Terminal React controller coordinating outline editing, async AI + offline
 * layout planning, and undoable / `AuthoredPlugin` slide insertion.
 */
export function useDeckLayoutController(
  options: Readonly<{
    defaultMode?: DeckLayoutApplyMode;
    defaultOutline?: string;
    editor: Editor | null;
    generator?: DeckOutlineAiGenerator;
    maxSlides?: number;
    onApplied?: (result: DeckLayoutApplyResult) => void;
  }>
) {
  const authoredAvailable = Boolean(
    options.editor?.plugin(AuthoredPlugin).installed
  );
  const [outline, setOutline] = React.useState(options.defaultOutline ?? '');
  const [mode, setMode] = React.useState<DeckLayoutApplyMode>(
    options.defaultMode ?? (authoredAvailable ? 'propose' : 'insert')
  );
  const [plan, setPlan] = React.useState<DeckLayoutPlan | null>(null);
  const [isGenerating, setIsGenerating] = React.useState(false);
  const [lastResult, setLastResult] =
    React.useState<DeckLayoutApplyResult | null>(null);
  const [hasPendingProposal, setHasPendingProposal] = React.useState(() =>
    options.editor ? hasPendingDeckLayoutProposal(options.editor) : false
  );
  const abortRef = React.useRef<AbortController | null>(null);

  React.useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    []
  );

  const refreshPending = React.useCallback(() => {
    setHasPendingProposal(
      options.editor ? hasPendingDeckLayoutProposal(options.editor) : false
    );
  }, [options.editor]);

  const generate = React.useCallback(
    async (overrideOutline?: string) => {
      const sourceText = overrideOutline ?? outline;

      abortRef.current?.abort();
      const controller = new AbortController();

      abortRef.current = controller;
      setIsGenerating(true);

      try {
        const nextPlan = await generateDeckLayoutPlan({
          generator: options.generator,
          maxSlides: options.maxSlides,
          outline: sourceText,
          signal: controller.signal,
        });

        if (!controller.signal.aborted) {
          setPlan(nextPlan);
        }

        return nextPlan;
      } finally {
        if (abortRef.current === controller) {
          setIsGenerating(false);
        }
      }
    },
    [options.generator, options.maxSlides, outline]
  );

  const apply = React.useCallback(
    async (overridePlan?: DeckLayoutPlan) => {
      if (!options.editor) return null;

      const targetPlan = overridePlan ?? plan ?? (await generate());

      if (!targetPlan || targetPlan.slides.length === 0) return null;

      const result = applyDeckLayoutPlan(options.editor, targetPlan, { mode });

      setLastResult(result);
      refreshPending();
      options.onApplied?.(result);

      return result;
    },
    [generate, mode, options, plan, refreshPending]
  );

  const decide = React.useCallback(
    (action: 'accept' | 'reject') => {
      if (!options.editor) return false;
      const ok = decideDeckLayoutProposal(options.editor, action);

      refreshPending();

      return ok;
    },
    [options.editor, refreshPending]
  );

  const loadSample = React.useCallback(() => {
    setOutline(SAMPLE_OUTLINE);
    setPlan(
      parseOutlineToSlidePlan(SAMPLE_OUTLINE, { maxSlides: options.maxSlides })
    );
  }, [options.maxSlides]);

  return {
    apply,
    authoredAvailable,
    decide,
    generate,
    hasPendingProposal,
    isGenerating,
    lastResult,
    loadSample,
    mode,
    outline,
    plan,
    setMode,
    setOutline,
  };
}

/**
 * Thin copied UI panel for turning prose outlines into typed Plate slide
 * layouts via `AuthoredPlugin` proposals or single undoable transactions,
 * with automatic offline fallback.
 */
export function DeckLayoutPanel({
  defaultMode,
  defaultOutline,
  editor: editorProp,
  generator,
  inline = false,
  maxSlides = 12,
  onApplied,
  onOpenChange,
  open = false,
}: DeckLayoutPanelProps) {
  const contextEditor = useOptionalEditor();
  const editor = editorProp ?? contextEditor;
  const dialogRef = React.useRef<HTMLDialogElement | null>(null);

  const controller = useDeckLayoutController({
    defaultMode,
    defaultOutline,
    editor,
    generator,
    maxSlides,
    onApplied,
  });

  React.useEffect(() => {
    if (inline) return;
    const dialog = dialogRef.current;

    if (!dialog) return;

    if (open) {
      if (!dialog.open && typeof dialog.showModal === 'function') {
        dialog.showModal();
      }
    } else if (dialog.open && typeof dialog.close === 'function') {
      dialog.close();
    }
  }, [inline, open]);

  const panelBody = (
    <div
      className="flex max-h-[85vh] flex-col gap-3 overflow-y-auto rounded-lg border bg-background p-4 text-foreground shadow-lg"
      data-slot="deck-layout-panel"
      data-state={controller.isGenerating ? 'generating' : 'idle'}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="size-4 text-foreground" />
          <h2 className="text-sm font-semibold">AI Slide Layout Generator</h2>
          {controller.plan && (
            <Badge
              data-slot="deck-layout-source"
              variant={
                controller.plan.source === 'ai' ? 'default' : 'secondary'
              }
            >
              {controller.plan.source === 'ai' ? 'AI' : 'Offline layout'}
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-1">
          <Button
            onClick={controller.loadSample}
            size="sm"
            type="button"
            variant="ghost"
          >
            Sample outline
          </Button>
          {!inline && (
            <Button
              aria-label="Close slide layout generator"
              onClick={() => onOpenChange?.(false)}
              size="icon-sm"
              type="button"
              variant="ghost"
            >
              <X className="size-4" />
            </Button>
          )}
        </div>
      </div>

      <Textarea
        aria-label="Slide outline"
        className="h-36 max-h-40 resize-y overflow-y-auto font-mono text-xs"
        data-slot="deck-layout-outline"
        onChange={(event) => controller.setOutline(event.target.value)}
        placeholder="Paste a Markdown or prose outline (# Title, ## Slide, ### Columns, ```code```, | tables |, Notes: ...)..."
        value={controller.outline}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          aria-label="Apply mode"
          className="flex items-center gap-1"
          role="group"
        >
          {(
            [
              {
                disabled: !controller.authoredAvailable,
                id: 'propose',
                label: 'Propose',
              },
              { disabled: false, id: 'insert', label: 'Insert' },
              { disabled: false, id: 'replace', label: 'Replace' },
            ] as const
          ).map((option) => (
            <Button
              data-state={controller.mode === option.id ? 'active' : 'inactive'}
              disabled={option.disabled}
              key={option.id}
              onClick={() => controller.setMode(option.id)}
              size="sm"
              type="button"
              variant={controller.mode === option.id ? 'default' : 'outline'}
            >
              {option.label}
            </Button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <Button
            disabled={
              controller.isGenerating || controller.outline.trim().length === 0
            }
            onClick={() => {
              void controller.generate();
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            <Wand2 className="mr-1.5 size-3.5" />
            {controller.isGenerating ? 'Planning...' : 'Preview slides'}
          </Button>
          <Button
            disabled={
              !editor ||
              controller.isGenerating ||
              controller.outline.trim().length === 0
            }
            onClick={() => {
              void controller.apply();
            }}
            size="sm"
            type="button"
          >
            <Frame className="mr-1.5 size-3.5" />
            Apply slides
          </Button>
        </div>
      </div>

      {controller.plan?.warnings && controller.plan.warnings.length > 0 && (
        <p
          className="rounded-md bg-muted px-2.5 py-1.5 text-xs text-muted-foreground"
          data-slot="deck-layout-warning"
        >
          {controller.plan.warnings.join(' ')}
        </p>
      )}

      {controller.plan && controller.plan.slides.length > 0 && (
        <div
          className="flex max-h-48 flex-col gap-1.5 overflow-y-auto rounded-md border bg-muted/30 p-2"
          data-slot="deck-layout-preview"
        >
          {controller.plan.slides.map((slide, idx) => (
            <div
              className="flex items-center justify-between gap-2 rounded border bg-background px-2.5 py-1.5 text-xs"
              data-layout={slide.layout}
              data-slot="deck-layout-slide-item"
              key={slide.id ?? `${slide.layout}-${slide.title}`}
            >
              <span className="truncate font-medium">
                {idx + 1}. {slide.title}
              </span>
              <div className="flex shrink-0 items-center gap-1">
                {slide.notes && <Badge variant="outline">Notes</Badge>}
                <Badge variant="secondary">{LAYOUT_LABELS[slide.layout]}</Badge>
              </div>
            </div>
          ))}
        </div>
      )}

      {controller.hasPendingProposal && (
        <div
          className="flex items-center justify-between gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-xs"
          data-slot="deck-layout-proposal-bar"
        >
          <span>Pending slide layout proposal ready for review.</span>
          <div className="flex items-center gap-1.5">
            <Button
              onClick={() => {
                controller.decide('reject');
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              <Undo2 className="mr-1 size-3.5" />
              Reject
            </Button>
            <Button
              onClick={() => {
                controller.decide('accept');
              }}
              size="sm"
              type="button"
            >
              <Check className="mr-1 size-3.5" />
              Accept
            </Button>
          </div>
        </div>
      )}
    </div>
  );

  if (inline) return panelBody;
  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <dialog
      aria-label="AI Slide Layout Generator"
      className="fixed inset-0 z-50 m-auto w-full max-w-2xl bg-transparent p-4 backdrop:bg-black/50"
      onCancel={(event) => {
        event.preventDefault();
        onOpenChange?.(false);
      }}
      ref={dialogRef}
    >
      {panelBody}
    </dialog>,
    document.body
  );
}
