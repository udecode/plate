'use client';

import { Check, Frame, Undo2, X } from 'lucide-react';
import {
  type Descendant,
  type Editor,
  type Value,
  BaseBoldPlugin,
  BaseCodePlugin,
  BaseHighlightPlugin,
  BaseItalicPlugin,
  BaseLinkPlugin,
  BaseParagraphPlugin,
  BaseStrikethroughPlugin,
  BaseUnderlinePlugin,
  createEditor,
  createEditorView,
  ElementApi,
  TextApi,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import {
  type DeckJsonNode,
  type DeckSlide,
  type DeckThemeTokens,
  extractDeckNodeText,
} from 'platejs/deck';
import { MarkdownPlugin } from 'platejs/markdown';
import { useOptionalEditor } from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  type DeckAspectRatio,
  type DeckDesignRecord,
  type DeckReadabilityIssue,
  checkDeckDesignContrast,
} from '@/registry/components/editor/deck-design';
import { MarkdownKit } from '@/registry/components/editor/markdown';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

export type DeckSlideLayoutKind =
  | 'bullets'
  | 'callout'
  | 'chart'
  | 'code'
  | 'comparison'
  | 'diagram'
  | 'math'
  | 'metrics'
  | 'section'
  | 'title'
  | 'two-column';

export type DeckSlideColumn = Readonly<{
  bullets: readonly string[];
  heading: string;
}>;

export type DeckSlideMetric = Readonly<{
  caption?: string;
  label: string;
  value: string;
}>;

export type DeckSlideChartPoint = Readonly<{
  display?: string;
  label: string;
  value: number;
}>;

export type DeckSlideChart = Readonly<{
  chartType?: 'area' | 'bar' | 'line' | 'pie';
  data: readonly DeckSlideChartPoint[];
  title?: string;
}>;

export type DeckSlideDiagram = Readonly<{
  source: string;
  title?: string;
}>;

export type DeckSlideTable = Readonly<{
  headers: readonly string[];
  rows: ReadonlyArray<readonly string[]>;
}>;

export type DeckOutlineSlideSpec = Readonly<{
  bullets?: readonly string[];
  callout?: Readonly<{ icon?: string; text: string; variant?: string }>;
  chart?: DeckSlideChart;
  code?: Readonly<{ content: string; language?: string }>;
  columns?: readonly DeckSlideColumn[];
  diagram?: DeckSlideDiagram;
  durationSeconds?: number;
  id?: string;
  layout: DeckSlideLayoutKind;
  math?: Readonly<{ latex: string }>;
  metrics?: readonly DeckSlideMetric[];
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

export const DECK_SLIDE_MAX_BULLETS = 5;
export const DECK_SLIDE_MAX_BULLET_CHARS = 120;
export const DECK_SLIDE_MAX_VERTICAL_UNITS = 9.5;

/**
 * Reusable prompt guidelines for `DeckOutlineAiGenerator` hosts enforcing
 * 16:9 vertical budgets, visual layout variety (`metrics`, `chart`, `diagram`),
 * and split-over-shrink density discipline.
 */
export const DECK_AI_AUTHORING_GUIDELINES = [
  'Target a 16:9 slide stage with zero vertical overflow.',
  'Keep at most 5 short bullets per slide (<= 120 chars each); split into two slides instead of shrinking text.',
  'Budget tables and callouts together: keep <= 4 data rows when pairing a table with a callout, <= 6 rows standalone, and <= 12 lines of code per slide.',
  'Prefer visual layouts (`metrics`, `chart`, `diagram`, `two-column`, `comparison`, `callout`) over consecutive bullet slides.',
  'Put spoken script and pacing cues in `notes` and optional `durationSeconds`, never on screen.',
].join('\n');

const VALID_LAYOUT_KINDS = new Set<DeckSlideLayoutKind>([
  'bullets',
  'callout',
  'chart',
  'code',
  'comparison',
  'diagram',
  'math',
  'metrics',
  'section',
  'title',
  'two-column',
]);

const VALID_CHART_TYPES = new Set(['area', 'bar', 'line', 'pie']);

const LAYOUT_LABELS: Readonly<Record<DeckSlideLayoutKind, string>> = {
  bullets: 'Bullets',
  callout: 'Callout',
  chart: 'Chart',
  code: 'Code',
  comparison: 'Table',
  diagram: 'Diagram',
  math: 'Math',
  metrics: 'Metrics',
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
const METRIC_PREFIX_RE = /^(?:metric|kpi|stat)\s*[:\-–—]\s*(.+)$/i;
const BULLET_PREFIX_RE = /^(?:[-*+•]|\d+[.)])\s+(.+)$/;

function parseMetricLine(raw: string): DeckSlideMetric | null {
  const parts = raw
    .split('|')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (parts.length < 2 || !parts[0] || !parts[1]) return null;

  return {
    ...(parts[2] ? { caption: parts[2] } : {}),
    label: parts[1],
    value: parts[0],
  };
}

function parseChartFenceLines(
  lines: readonly string[],
  chartTypeRaw?: string
): DeckSlideChart | undefined {
  const data: DeckSlideChartPoint[] = [];

  for (const line of lines) {
    const trimmed = line.trim();

    if (!trimmed) continue;
    const pipeParts = trimmed.includes('|')
      ? trimmed.split('|').map((part) => part.trim())
      : null;

    if (pipeParts && pipeParts.length >= 2 && pipeParts[0] && pipeParts[1]) {
      const parsedValue = Number(pipeParts[1].replaceAll(/[^0-9.-]/g, ''));

      if (Number.isFinite(parsedValue)) {
        data.push({
          ...(pipeParts[2] ? { display: pipeParts[2] } : {}),
          label: pipeParts[0],
          value: parsedValue,
        });
      }
      continue;
    }

    const colonMatch = /^([^:]+):\s*([-+]?\d+(?:\.\d+)?)(.*)$/.exec(trimmed);

    if (colonMatch?.[1] && colonMatch[2]) {
      const parsedValue = Number(colonMatch[2]);

      if (Number.isFinite(parsedValue)) {
        const suffix = colonMatch[3]?.trim();

        data.push({
          ...(suffix ? { display: `${colonMatch[2]}${suffix}` } : {}),
          label: colonMatch[1].trim(),
          value: parsedValue,
        });
      }
    }
  }

  if (data.length === 0) return undefined;

  const normalizedType = chartTypeRaw?.toLowerCase();
  const chartType: DeckSlideChart['chartType'] =
    normalizedType && VALID_CHART_TYPES.has(normalizedType)
      ? (normalizedType as DeckSlideChart['chartType'])
      : 'bar';

  return { chartType, data };
}

/**
 * Estimate a slide's vertical consumption on a 16:9 stage in normalized units
 * (1 unit ≈ 10% of usable stage height) across headings, tables, callouts,
 * code blocks, columns, bullets, and visual blocks.
 */
export function estimateDeckSlideVerticalUnits(
  slide: DeckOutlineSlideSpec
): number {
  let units = 1.4;

  if (slide.subtitle) {
    units += 0.8 + Math.floor(slide.subtitle.length / 90) * 0.4;
  }

  if (slide.table && slide.table.headers.length > 0) {
    units += 1.3;

    for (const row of slide.table.rows) {
      const longestCell = row.reduce(
        (max, cell) => Math.max(max, cell.trim().length),
        0
      );
      const wrapExtra =
        longestCell > 42 ? Math.ceil((longestCell - 42) / 42) * 0.45 : 0;

      units += 1.05 + wrapExtra;
    }
  }

  if (slide.code) {
    const lineCount = slide.code.content.split('\n').length;

    units += 1.2 + lineCount * 0.45;
  }

  if (slide.columns && slide.columns.length >= 2) {
    const tallestCol = slide.columns.reduce(
      (max, col) =>
        Math.max(
          max,
          (col.heading ? 1 : 0) +
            col.bullets.reduce(
              (sum, bullet) => sum + 1 + (bullet.length > 70 ? 0.4 : 0),
              0
            )
        ),
      0
    );

    units += tallestCol;
  }

  if (slide.bullets && slide.bullets.length > 0) {
    for (const bullet of slide.bullets) {
      units += 0.95 + (bullet.length > 85 ? 0.45 : 0);
    }
  }

  if (slide.callout) {
    units += 1.6 + Math.floor(slide.callout.text.length / 95) * 0.45;
  }

  if (slide.metrics && slide.metrics.length > 0) {
    units += Math.ceil(slide.metrics.length / 3) * 3.2;
  }

  if (slide.chart && slide.chart.data.length > 0) {
    units += 5.2;
  }

  if (slide.diagram?.source) {
    units += 5.4;
  }

  if (slide.math?.latex) {
    units += 2;
  }

  return Math.round(units * 10) / 10;
}

/**
 * Audit a slide plan against 16:9 vertical-budget density rules and return
 * actionable split suggestions for dense slides.
 */
export function checkSlideDensityWarnings(
  slides: readonly DeckOutlineSlideSpec[]
): readonly string[] {
  const warnings: string[] = [];

  for (let idx = 0; idx < slides.length; idx += 1) {
    const slide = slides[idx];

    if (!slide) continue;
    const label = `Slide ${idx + 1} ("${deckInlineMarkdownToPlainText(slide.title)}")`;
    let emittedSlideWarning = false;

    if (slide.bullets && slide.bullets.length > DECK_SLIDE_MAX_BULLETS) {
      warnings.push(
        `${label} has ${slide.bullets.length} bullets (recommended max ${DECK_SLIDE_MAX_BULLETS}); consider splitting into two slides.`
      );
      emittedSlideWarning = true;
    }

    const longBullet = slide.bullets?.find(
      (bullet) =>
        deckInlineMarkdownToPlainText(bullet).length >
        DECK_SLIDE_MAX_BULLET_CHARS
    );

    if (longBullet) {
      const visibleLength = deckInlineMarkdownToPlainText(longBullet).length;

      warnings.push(
        `${label} has a long bullet (${visibleLength} chars); shorten copy to avoid 16:9 overflow.`
      );
      emittedSlideWarning = true;
    }

    const verticalUnits = estimateDeckSlideVerticalUnits(slide);

    if (verticalUnits > DECK_SLIDE_MAX_VERTICAL_UNITS && !emittedSlideWarning) {
      const reasons: string[] = [];

      if (slide.table && slide.table.rows.length > 0) {
        reasons.push(`${slide.table.rows.length}-row table`);
      }
      if (slide.callout) reasons.push('callout');
      if (slide.code) {
        reasons.push(`${slide.code.content.split('\n').length}-line code`);
      }
      if (slide.bullets && slide.bullets.length > 0) {
        reasons.push(`${slide.bullets.length} bullets`);
      }
      const detail = reasons.length > 0 ? ` (${reasons.join(' + ')})` : '';

      warnings.push(
        `${label} exceeds the 16:9 vertical budget${detail}; split into two slides or trim rows to avoid overflow.`
      );
    }
  }

  return warnings;
}

const DECK_PLACEHOLDER_RE =
  /\b(?:lorem ipsum|todo|tbd|xxx)\b|\[(?:placeholder|tbd|todo|insert [^\]]{1,40})\]/i;

const DECK_AI_SLOP_PHRASES = [
  'game-changer',
  'game changer',
  'delve',
  'tapestry',
  'seamless',
  'seamlessly',
  'revolutionize',
  'supercharge',
  'let that sink in',
  'secret sauce',
  "in today's fast-paced world",
  'harness the power',
] as const;

const DECK_AI_SLOP_RE = new RegExp(
  `(?:^|[^\\p{L}\\p{N}])(${DECK_AI_SLOP_PHRASES.map((phrase) =>
    phrase.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')
  ).join('|')})(?:$|[^\\p{L}\\p{N}])`,
  'iu'
);

export type DeckSlideReadabilityAuditOptions = Readonly<{
  aspectRatio?: DeckAspectRatio;
  autoFitScale?: number;
  design?: DeckDesignRecord;
  overflowPx?: number;
  photoIssue?: DeckReadabilityIssue | null;
  tokens?: DeckThemeTokens;
}>;

/**
 * Deterministic visual and editorial readability linter for one projected
 * slide. Audits vertical overflow, WCAG palette contrast, photo legibility,
 * readability font-size floor, bullet density, placeholder text, and telltale
 * AI-slop filler phrases without calling any model.
 */
export function lintDeckSlideReadability(
  slide: DeckSlide,
  options: DeckSlideReadabilityAuditOptions = {}
): readonly DeckReadabilityIssue[] {
  const issues: DeckReadabilityIssue[] = [];
  const slideIndex = slide.index;
  const aspectRatio =
    options.aspectRatio ?? options.design?.aspectRatio ?? '16:9';

  if (options.overflowPx && options.overflowPx > 0) {
    issues.push({
      code: 'text-overflow',
      fix: 'Click Split slide to move overflowing blocks, shorten copy, or keep Auto-fit enabled.',
      level: 'error',
      message: `Content runs ${options.overflowPx}px past the ${aspectRatio} frame.`,
      slideIndex,
    });
  }

  if (options.tokens) {
    for (const contrastIssue of checkDeckDesignContrast(
      options.tokens,
      options.design?.accentStyle
    )) {
      issues.push({ ...contrastIssue, slideIndex });
    }
  }

  if (options.photoIssue) {
    issues.push({ ...options.photoIssue, slideIndex });
  }

  const baseBodySize =
    options.design?.bodySizePx ?? options.tokens?.bodySizePx ?? 24;
  const effectiveBodySize = Math.round(
    baseBodySize * (options.autoFitScale ?? 1)
  );
  const minReadablePx = aspectRatio === '16:9' ? 18 : 26;

  if (effectiveBodySize < minReadablePx) {
    issues.push({
      code: 'small-text',
      fix: 'Cut words or split the slide so body text stays readable.',
      level: 'warning',
      message: `Body text is ${effectiveBodySize}px (below the ${minReadablePx}px readability floor for ${aspectRatio}).`,
      slideIndex,
    });
  }

  if (slide.kind !== 'document') {
    return issues;
  }

  const lines = slide.document.children
    .map((node) => extractDeckNodeText(node).trim())
    .filter((line) => line.length > 0);
  const fullText = lines.join('\n');

  const placeholderMatch = DECK_PLACEHOLDER_RE.exec(fullText);

  if (placeholderMatch) {
    issues.push({
      code: 'placeholder',
      fix: 'Replace placeholder copy before presenting or exporting.',
      level: 'error',
      message: `Placeholder text found ("${placeholderMatch[0]}").`,
      slideIndex,
    });
  }

  const slopMatch = DECK_AI_SLOP_RE.exec(fullText);

  if (slopMatch?.[1]) {
    issues.push({
      code: 'ai-slop',
      fix: 'Rewrite with plain, concrete language.',
      level: 'warning',
      message: `Machine-sounding phrase found ("${slopMatch[1]}").`,
      slideIndex,
    });
  }

  const bodyLines = lines.filter((line) => line !== slide.title);

  if (bodyLines.length > DECK_SLIDE_MAX_BULLETS) {
    issues.push({
      code: 'dense-bullets',
      fix: `Keep to ${DECK_SLIDE_MAX_BULLETS} points or split across two slides.`,
      level: 'warning',
      message: `Slide has ${bodyLines.length} body points (recommended max ${DECK_SLIDE_MAX_BULLETS}).`,
      slideIndex,
    });
  }

  const longLine = bodyLines.find(
    (line) => line.length > DECK_SLIDE_MAX_BULLET_CHARS
  );

  if (longLine) {
    issues.push({
      code: 'long-line',
      fix: 'Shorten long bullets so viewers can scan in 3 seconds.',
      level: 'warning',
      message: `A line is ${longLine.length} chars (recommended <= ${DECK_SLIDE_MAX_BULLET_CHARS}).`,
      slideIndex,
    });
  }

  return issues;
}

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

const DECK_INLINE_LINK_SCHEMES = [
  'http',
  'https',
  'mailto',
  'tel',
  'prompt-cite-ref',
];

const INLINE_MARKDOWN_HINT_RE =
  /[*_`~[\]\\<&]|https?:\/\/|www\.|:[a-z0-9_+-]+:/i;

let cachedDeckInlineEditor: Editor | null = null;

function getDeckInlineMarkdownEditor(): Editor {
  if (!cachedDeckInlineEditor) {
    cachedDeckInlineEditor = createEditor({
      plugins: [
        BaseParagraphPlugin,
        BaseBoldPlugin,
        BaseItalicPlugin,
        BaseUnderlinePlugin,
        BaseCodePlugin,
        BaseStrikethroughPlugin,
        BaseHighlightPlugin,
        BaseLinkPlugin.configure({
          initialState: { allowedSchemes: DECK_INLINE_LINK_SCHEMES },
        }),
        ...MarkdownKit,
      ],
    });
  }

  return cachedDeckInlineEditor;
}

function collectInlineNodes(
  nodes: readonly Descendant[],
  out: DeckJsonNode[],
  editor: Editor
): void {
  for (const node of nodes) {
    if (TextApi.isText(node)) {
      out.push(node);
      continue;
    }

    if (ElementApi.isElement(node)) {
      if (editor.read.schema.isInline(node)) {
        out.push(node);
      } else {
        if (out.length > 0) out.push({ text: ' ' });
        collectInlineNodes(node.children, out, editor);
      }
    }
  }
}

/**
 * Parse inline Markdown (`**bold**`, `*italic*`, `` `code` ``, `~~strike~~`,
 * `[label](url)`) into Plate inline nodes using Plate's own `MarkdownPlugin`.
 */
export function parseDeckInlineMarkdown(
  raw: string,
  transform?: (text: string) => string
): readonly DeckJsonNode[] {
  const source = transform ? transform(raw) : raw;

  if (source.length === 0) return [{ text: '' }];
  if (!INLINE_MARKDOWN_HINT_RE.test(source)) return [{ text: source }];

  const editor = getDeckInlineMarkdownEditor();
  const { api } = editor.plugin(MarkdownPlugin);
  const inlineResult = api.parseInline(source, { lossPolicy: 'allow' });

  if (inlineResult.ok && inlineResult.slice.content.length > 0) {
    return inlineResult.slice.content;
  }

  const sliceResult = api.parseSlice(source, { lossPolicy: 'allow' });

  if (sliceResult.ok && sliceResult.slice.content.length > 0) {
    const flattened: DeckJsonNode[] = [];

    collectInlineNodes(sliceResult.slice.content, flattened, editor);

    if (flattened.length > 0) return flattened;
  }

  return [{ text: source }];
}

function deckInlineMarkdownToPlainText(raw: string): string {
  if (!INLINE_MARKDOWN_HINT_RE.test(raw)) return raw;

  const children = parseDeckInlineMarkdown(raw);

  return extractDeckNodeText({ children }).trim() || raw;
}

function isSeparatorRow(cells: readonly string[]): boolean {
  return cells.every((cell) => /^:?-{1,}:?$/.test(cell));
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
  const metrics: DeckSlideMetric[] = [];
  let activeColumn: { bullets: string[]; heading: string } | null = null;
  let chartBlock: DeckSlideChart | undefined;
  let codeBlock: { content: string; language?: string } | undefined;
  let diagramBlock: DeckSlideDiagram | undefined;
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
      const fenceHeader = trimmed.slice(3).trim();
      const language = fenceHeader || undefined;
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
      const lowerFence = fenceHeader.toLowerCase();

      if (lowerFence === 'mermaid' || lowerFence === 'diagram') {
        const source = codeLines.join('\n').trim();

        if (source.length > 0) diagramBlock = { source, title };
      } else if (lowerFence === 'chart' || lowerFence.startsWith('chart:')) {
        const parsedChart = parseChartFenceLines(
          codeLines,
          lowerFence.includes(':') ? lowerFence.split(':')[1] : undefined
        );

        if (parsedChart) chartBlock = { ...parsedChart, title };
      } else {
        codeBlock = { content: codeLines.join('\n'), language };
      }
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

    const metricMatch = METRIC_PREFIX_RE.exec(trimmed);

    if (metricMatch?.[1]) {
      const parsedMetric = parseMetricLine(metricMatch[1]);

      if (parsedMetric) {
        metrics.push(parsedMetric);
        i += 1;
        continue;
      }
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

  if (diagramBlock) {
    layout = 'diagram';
  } else if (chartBlock) {
    layout = 'chart';
  } else if (metrics.length > 0) {
    layout = 'metrics';
  } else if (codeBlock) {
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
    ...(chartBlock ? { chart: chartBlock } : {}),
    code: codeBlock,
    columns: normalizedColumns,
    ...(diagramBlock ? { diagram: diagramBlock } : {}),
    id: `slide-${slideIndex + 1}`,
    layout,
    ...(mathBlock ? { math: mathBlock } : {}),
    ...(metrics.length > 0 ? { metrics } : {}),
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

  warnings.push(...checkSlideDensityWarnings(slides));

  return {
    slides,
    source: 'offline',
    title: deckInlineMarkdownToPlainText(
      options.title?.trim() || slides[0]?.title || 'Slide Deck'
    ),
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

  const metrics = Array.isArray(raw.metrics)
    ? raw.metrics
        .filter(isRecord)
        .map((m) => ({
          ...(typeof m.caption === 'string' && m.caption.trim()
            ? { caption: m.caption.trim() }
            : {}),
          label: typeof m.label === 'string' ? m.label.trim() : '',
          value:
            typeof m.value === 'string' || typeof m.value === 'number'
              ? String(m.value).trim()
              : '',
        }))
        .filter((m) => m.label.length > 0 && m.value.length > 0)
    : undefined;

  const chart =
    isRecord(raw.chart) && Array.isArray(raw.chart.data)
      ? (() => {
          const data = raw.chart.data
            .filter(isRecord)
            .map((pt) => ({
              ...(typeof pt.display === 'string' && pt.display.trim()
                ? { display: pt.display.trim() }
                : {}),
              label: typeof pt.label === 'string' ? pt.label.trim() : '',
              value: Number(pt.value),
            }))
            .filter((pt) => pt.label.length > 0 && Number.isFinite(pt.value));

          if (data.length === 0) return undefined;

          const ct =
            typeof raw.chart.chartType === 'string' &&
            VALID_CHART_TYPES.has(raw.chart.chartType)
              ? (raw.chart.chartType as DeckSlideChart['chartType'])
              : 'bar';

          return {
            chartType: ct,
            data,
            ...(typeof raw.chart.title === 'string' && raw.chart.title.trim()
              ? { title: raw.chart.title.trim() }
              : {}),
          };
        })()
      : undefined;

  const diagram =
    isRecord(raw.diagram) &&
    typeof raw.diagram.source === 'string' &&
    raw.diagram.source.trim().length > 0
      ? {
          source: raw.diagram.source.trim(),
          ...(typeof raw.diagram.title === 'string' && raw.diagram.title.trim()
            ? { title: raw.diagram.title.trim() }
            : {}),
        }
      : undefined;

  const durationSeconds =
    typeof raw.durationSeconds === 'number' &&
    Number.isFinite(raw.durationSeconds) &&
    raw.durationSeconds >= 1 &&
    raw.durationSeconds <= 7200
      ? Math.round(raw.durationSeconds)
      : undefined;

  return {
    bullets: bullets && bullets.length > 0 ? bullets : undefined,
    callout: callout && callout.text.length > 0 ? callout : undefined,
    ...(chart ? { chart } : {}),
    code,
    columns: columns && columns.length > 0 ? columns : undefined,
    ...(diagram ? { diagram } : {}),
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    id:
      typeof raw.id === 'string' && raw.id.trim().length > 0
        ? raw.id.trim()
        : `slide-${slideIndex + 1}`,
    layout,
    ...(math && math.latex.length > 0 ? { math } : {}),
    ...(metrics && metrics.length > 0 ? { metrics } : {}),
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

  const title = deckInlineMarkdownToPlainText(
    isRecord(payload) &&
      typeof payload.title === 'string' &&
      payload.title.trim()
      ? payload.title.trim()
      : (slides[0]?.title ?? 'Slide Deck')
  );

  const densityWarnings = checkSlideDensityWarnings(slides);

  return {
    slides,
    source: 'ai',
    title,
    ...(densityWarnings.length > 0 ? { warnings: densityWarnings } : {}),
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
  plan: DeckLayoutPlan,
  options: Readonly<{
    allowLiveBlock?: boolean;
    transformInline?: (text: string) => string;
  }> = {}
): readonly DeckJsonNode[] {
  const allowLiveBlock = options.allowLiveBlock ?? true;
  const inline = (value: string) =>
    parseDeckInlineMarkdown(value, options.transformInline);
  const blocks: DeckJsonNode[] = [];

  for (let i = 0; i < plan.slides.length; i += 1) {
    const slide = plan.slides[i];

    if (!slide) continue;
    const isTitleSlide = i === 0 && slide.layout === 'title';
    const plainSlideTitle = deckInlineMarkdownToPlainText(slide.title);

    blocks.push({
      children: inline(slide.title),
      level: isTitleSlide ? 1 : 2,
      type: 'heading',
    });

    if (slide.subtitle) {
      blocks.push({
        children: inline(slide.subtitle),
        type: 'paragraph',
      });
    }

    if (slide.columns && slide.columns.length >= 2) {
      blocks.push({
        children: slide.columns.map((col) => {
          const colChildren: DeckJsonNode[] = [];

          if (col.heading) {
            colChildren.push({
              children: inline(col.heading),
              level: 3,
              type: 'heading',
            });
          }

          for (const bullet of col.bullets) {
            colChildren.push({
              children: inline(bullet),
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

    if (slide.metrics && slide.metrics.length > 0) {
      if (allowLiveBlock) {
        const elements: Record<string, unknown> = {
          root: {
            children: slide.metrics.map((_, idx) => `metric-card-${idx}`),
            props: {
              columns: Math.min(3, Math.max(1, slide.metrics.length)),
              gap: 'md',
            },
            type: 'Grid',
          },
        };

        for (let mIdx = 0; mIdx < slide.metrics.length; mIdx += 1) {
          const item = slide.metrics[mIdx];

          if (!item) continue;
          elements[`metric-card-${mIdx}`] = {
            children: [`metric-${mIdx}`],
            props: {},
            type: 'Card',
          };
          elements[`metric-${mIdx}`] = {
            props: {
              ...(item.caption
                ? { caption: deckInlineMarkdownToPlainText(item.caption) }
                : {}),
              label: deckInlineMarkdownToPlainText(item.label),
              value: deckInlineMarkdownToPlainText(item.value),
            },
            type: 'Metric',
          };
        }

        blocks.push({
          children: [{ text: '' }],
          id: `live-deck-${slide.id ?? i + 1}-metrics`,
          spec: {
            elements,
            root: 'root',
            title: plainSlideTitle,
          },
          stateMode: 'document',
          stateVersion: 1,
          title: plainSlideTitle,
          type: 'liveBlock',
        });
      } else {
        blocks.push({
          children: slide.metrics.map((item) => ({
            children: [
              {
                children: inline(item.value),
                level: 3,
                type: 'heading',
              },
              {
                children: inline(
                  item.caption ? `${item.label} (${item.caption})` : item.label
                ),
                type: 'paragraph',
              },
            ],
            type: 'column',
            width: 1,
          })),
          type: 'columnGroup',
        });
      }
    }

    if (slide.chart && slide.chart.data.length > 0) {
      if (allowLiveBlock) {
        const chartTitle = deckInlineMarkdownToPlainText(
          slide.chart.title ?? slide.title
        );

        blocks.push({
          children: [{ text: '' }],
          id: `live-deck-${slide.id ?? i + 1}-chart`,
          spec: {
            elements: {
              chart: {
                props: {
                  chartType: slide.chart.chartType ?? 'bar',
                  data: slide.chart.data.map((pt) => ({
                    ...pt,
                    ...(pt.display
                      ? { display: deckInlineMarkdownToPlainText(pt.display) }
                      : {}),
                    label: deckInlineMarkdownToPlainText(pt.label),
                  })),
                  height: 280,
                  title: chartTitle,
                },
                type: 'Chart',
              },
              root: {
                children: ['chart'],
                props: {},
                type: 'Card',
              },
            },
            root: 'root',
            title: chartTitle,
          },
          stateMode: 'document',
          stateVersion: 1,
          title: chartTitle,
          type: 'liveBlock',
        });
      } else {
        blocks.push({
          children: [
            {
              children: [
                {
                  children: [
                    { children: [{ text: 'Label' }], type: 'paragraph' },
                  ],
                  header: true,
                  type: 'tableCell',
                },
                {
                  children: [
                    { children: [{ text: 'Value' }], type: 'paragraph' },
                  ],
                  header: true,
                  type: 'tableCell',
                },
              ],
              type: 'tableRow',
            },
            ...slide.chart.data.map((pt) => ({
              children: [
                {
                  children: [{ children: inline(pt.label), type: 'paragraph' }],
                  type: 'tableCell',
                },
                {
                  children: [
                    {
                      children: inline(pt.display ?? String(pt.value)),
                      type: 'paragraph',
                    },
                  ],
                  type: 'tableCell',
                },
              ],
              type: 'tableRow',
            })),
          ],
          type: 'table',
        });
      }
    }

    if (slide.diagram?.source) {
      if (allowLiveBlock) {
        const diagramTitle = deckInlineMarkdownToPlainText(
          slide.diagram.title ?? slide.title
        );

        blocks.push({
          children: [{ text: '' }],
          id: `live-deck-${slide.id ?? i + 1}-diagram`,
          spec: {
            elements: {
              diagram: {
                props: {
                  height: 300,
                  source: slide.diagram.source,
                  title: diagramTitle,
                },
                type: 'Diagram',
              },
              root: {
                children: ['diagram'],
                props: {},
                type: 'Card',
              },
            },
            root: 'root',
            title: diagramTitle,
          },
          stateMode: 'document',
          stateVersion: 1,
          title: diagramTitle,
          type: 'liveBlock',
        });
      } else {
        blocks.push({
          children: [{ text: slide.diagram.source }],
          language: 'mermaid',
          type: 'codeBlock',
        });
      }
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
          children: [{ children: inline(header), type: 'paragraph' }],
          header: true,
          type: 'tableCell',
        })),
        type: 'tableRow',
      };
      const bodyRows: DeckJsonNode[] = table.rows.map((row) => ({
        children: table.headers.map((_, colIdx) => ({
          children: [
            { children: inline(row[colIdx] ?? ''), type: 'paragraph' },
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
          children: inline(bullet),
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
            children: inline(slide.callout.text),
            type: 'paragraph',
          },
        ],
        icon: slide.callout.icon ?? '💡',
        type: 'callout',
        variant: slide.callout.variant ?? 'info',
      });
    }

    const noteLines: string[] = [];

    if (slide.durationSeconds !== undefined) {
      noteLines.push(`Duration: ${slide.durationSeconds}s`);
    }
    if (slide.notes && slide.notes.trim().length > 0) {
      noteLines.push(...slide.notes.split('\n'));
    }

    if (noteLines.length > 0) {
      blocks.push({
        children: [
          { children: [{ text: 'Speaker notes' }], type: 'summary' },
          ...noteLines.map((line) => ({
            children: inline(line),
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
  const allowLiveBlock = editor.read.schema.isVoid({
    children: [{ text: '' }],
    type: 'liveBlock',
  });
  const blocks = compileSlidePlanToPlateBlocks(plan, { allowLiveBlock });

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

/** Accept or reject all pending `AuthoredPlugin` proposals on the editor in one undoable batch. */
export function decideAllPendingDeckProposals(
  editor: Editor,
  action: 'accept' | 'reject'
): number {
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return 0;

  const pending = authored.read.changes().items;

  if (pending.length === 0) return 0;

  editor.update((tx) => {
    tx.history.newBatch();
    tx.plugin(AuthoredPlugin).decide([{ action, changes: [...pending] }]);
  });

  return pending.length;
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
  const [previewTitles, setPreviewTitles] = React.useState<readonly string[]>(
    []
  );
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
          setPreviewTitles(
            nextPlan.slides.map((slide) =>
              deckInlineMarkdownToPlainText(slide.title)
            )
          );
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
    const samplePlan = parseOutlineToSlidePlan(SAMPLE_OUTLINE, {
      maxSlides: options.maxSlides,
    });

    setPlan(samplePlan);
    setPreviewTitles(
      samplePlan.slides.map((slide) =>
        deckInlineMarkdownToPlainText(slide.title)
      )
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
    previewTitles,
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
          <PlateAiIcon className="size-4 text-foreground" />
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
            <PlateAiIcon className="mr-1.5 size-3.5" />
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
                {idx + 1}. {controller.previewTitles[idx] ?? slide.title}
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
