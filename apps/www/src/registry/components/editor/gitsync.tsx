'use client';

import { cn } from 'cn';
import {
  CheckCheckIcon,
  CheckIcon,
  ChevronRightIcon,
  Code2Icon,
  EyeIcon,
  FileCodeIcon,
  FileTextIcon,
  LockIcon,
  PencilLineIcon,
  SquareSplitHorizontalIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import {
  createEditor,
  type EditorDocumentValue,
  ElementApi,
  TextApi,
  TrailingBlockPlugin,
} from 'platejs';
import {
  type CommentThread,
  encodeCommentAnchor,
  type SavedComments,
} from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import {
  parseMarkdownWithSpans,
  serializeMarkdownPreservingSpans,
} from 'platejs/markdown';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import { type BlockIdSpanMap, rebindDocumentIds } from 'platejs/workspace/fs';
import {
  computeRfcReadiness,
  computeUnifiedDiff,
  detectSourceRedactionViolations,
  extractRfcChecklists,
  type GitSourceDocument,
  type GitSourceUnit,
  type GitUnifiedDiff,
  parseFrontmatterFields,
  parseGitSourceDocument,
  patchChecklistItem,
  patchGitSourceDocument,
  scanGitContentSecrets,
  validateRepoLinks,
} from 'platejs/workspace/gitsync';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FixedToolbarKit } from '@/registry/components/editor/fixed-toolbar-buttons';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { EditorKit } from '@/registry/components/editor/plugins';
import {
  UserDirectoryProvider,
  type UserProfile,
} from '@/registry/components/editor/user-directory';

const EMPTY_REPO_FILES: Readonly<Record<string, string>> = {};

const FIXED_TOOLBAR_PLUGINS = new Set<unknown>(FixedToolbarKit);

const GITSYNC_UNIT_PLUGINS = EditorKit.filter(
  (plugin) =>
    !FIXED_TOOLBAR_PLUGINS.has(plugin) && plugin !== TrailingBlockPlugin
);

export type GitSyncViewMode = 'diff' | 'source' | 'visual';

export type GitSyncSubmitPrPayload = Readonly<{
  branch: string;
  content: string;
  diff: GitUnifiedDiff;
  filePath: string;
  repoName: string;
}>;

/** A review thread anchored to the first editable block containing `phrase`. */
export type GitSyncReviewComment = Readonly<{
  phrase: string;
  thread: Omit<CommentThread, 'excerpt' | 'target'>;
  users: Readonly<Record<string, UserProfile>>;
  viewerId: string;
}>;

/** One-click Raw .md edit that swaps `from` and `to` in the file. */
export type GitSyncRawEditPreset = Readonly<{
  from: string;
  label: string;
  to: string;
}>;

export type GitSyncWorkbenchProps = Readonly<{
  branch?: string;
  defaultBranch?: string;
  filePath?: string;
  initialSource: string;
  onSourceChange?: (nextSource: string) => void;
  onSubmitPr?: (payload: GitSyncSubmitPrPayload) => void;
  rawEditPreset?: GitSyncRawEditPreset;
  repoFiles?: Readonly<Record<string, string>>;
  repoName?: string;
  review?: GitSyncReviewComment;
}>;

type SpanBase = Readonly<{
  doc: EditorDocumentValue;
  spans: BlockIdSpanMap;
  text: string;
}>;

const EMPTY_DOC: EditorDocumentValue = { children: [] };
const BLOCK_ID_TAG = /<block\b[^>]*\bid=/g;
const utf8 = new TextEncoder();

const parseWithStableIds = (
  text: string,
  idPrefix: string,
  previous?: Readonly<{ doc: EditorDocumentValue; spans?: BlockIdSpanMap }>
): SpanBase | null => {
  const parsed = parseMarkdownWithSpans(text, {
    lossPolicy: 'allow',
    plugins: GITSYNC_UNIT_PLUGINS,
  });
  if (!parsed.ok) return null;
  // Deterministic ids keep server and client renders identical and give comment anchors a stable elementId.
  const rebound = rebindDocumentIds({
    baseDoc: previous?.doc ?? EMPTY_DOC,
    ...(previous?.spans ? { baseSpans: previous.spans } : {}),
    mintId: (index, _block, occupied) => {
      let id = `${idPrefix}-${index}`;
      for (let n = 1; occupied.has(id); n += 1) {
        id = `${idPrefix}-${index}-${n}`;
      }
      return id;
    },
    nextDoc: parsed.document,
    nextSpans: parsed.blockSpans,
  });
  const listIdMap = new Map<string, string>();
  const children = rebound.document.children.map((node) => {
    if (!('listId' in node) || typeof node.listId !== 'string') return node;
    let stable = listIdMap.get(node.listId);
    if (!stable) {
      stable = `${idPrefix}-list-${listIdMap.size}`;
      listIdMap.set(node.listId, stable);
    }
    return { ...node, listId: stable };
  });
  return {
    doc: { ...rebound.document, children },
    spans: rebound.blockIdSpanMap,
    text,
  };
};

/** Parses a Markdown file into a span-mapped base with stable block ids. */
export const createGitSyncSpanBase = (text: string) =>
  parseWithStableIds(text, 'span');

export type GitSyncSpanReport = Readonly<{
  blockIdTags: number;
  lossless: boolean;
  patched: Readonly<{
    byteEnd: number;
    byteStart: number;
    end: number;
    start: number;
  }> | null;
  preservedSpanCount: number;
  rewrittenSpanCount: number;
}>;

/**
 * Reparses `nextText`, rebinds its block ids onto `base`, and re-serializes it
 * with `serializeMarkdownPreservingSpans` so only changed block spans are rewritten.
 */
export const computeGitSyncSpanReport = (
  base: SpanBase,
  nextText: string
): GitSyncSpanReport | null => {
  const blockCount = Object.keys(base.spans).length;
  if (nextText === base.text) {
    return {
      blockIdTags: nextText.match(BLOCK_ID_TAG)?.length ?? 0,
      lossless: true,
      patched: null,
      preservedSpanCount: blockCount,
      rewrittenSpanCount: 0,
    };
  }
  const next = parseWithStableIds(nextText, 'span', base);
  if (!next) return null;
  const out = serializeMarkdownPreservingSpans({
    baseDoc: base.doc,
    baseSpans: base.spans,
    baseText: base.text,
    nextDoc: next.doc,
    options: { lossPolicy: 'allow', plugins: GITSYNC_UNIT_PLUGINS },
  });
  if (!out.ok) return null;
  const a = base.text;
  const b = out.text;
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start += 1;
  }
  let tail = 0;
  while (
    tail < a.length - start &&
    tail < b.length - start &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail += 1;
  }
  const end = b.length - tail;
  const byteStart = utf8.encode(b.slice(0, start)).length;
  return {
    blockIdTags: b.match(BLOCK_ID_TAG)?.length ?? 0,
    lossless: b === nextText,
    patched: {
      byteEnd: byteStart + utf8.encode(b.slice(start, end)).length,
      byteStart,
      end,
      start,
    },
    preservedSpanCount: out.preservedSpanCount,
    rewrittenSpanCount: out.rewrittenSpanCount,
  };
};

/**
 * Maps a Raw .md edit onto per-unit edits so mounted unit editors rehydrate in
 * place. Returns `null` when the edit changes the unit layout or an opaque island.
 */
export const mapRawSourceToUnitEdits = (
  visualParsed: GitSourceDocument,
  text: string,
  frontmatterEdits: Readonly<Record<string, string>>,
  filePath: string
): Record<string, string> | null => {
  const next = parseGitSourceDocument(text, { filePath });
  if (next.units.length !== visualParsed.units.length) return null;
  const unitEdits: Record<string, string> = {};
  for (const [index, unit] of visualParsed.units.entries()) {
    const nextUnit = next.units[index];
    if (unit.kind !== nextUnit.kind) return null;
    if (unit.raw === nextUnit.raw || unit.kind === 'frontmatter') continue;
    if (!unit.editable) return null;
    unitEdits[unit.id] = nextUnit.raw;
  }
  const operations = Object.entries(unitEdits).map(([unitId, content]) => ({
    content,
    op: 'replace' as const,
    unitId,
  }));
  const fmEntries = Object.keys(frontmatterEdits).length > 0;
  const res = patchGitSourceDocument(visualParsed, {
    expectedBaseSha256: visualParsed.baseSourceSha256,
    filePath,
    ...(fmEntries ? { frontmatterPatch: { set: frontmatterEdits } } : {}),
    ...(operations.length > 0 ? { operations } : {}),
  });
  return res.ok && res.content === text ? unitEdits : null;
};

const anchorReviewComment = (
  doc: EditorDocumentValue,
  review: GitSyncReviewComment
): SavedComments | null => {
  for (const [blockIndex, block] of doc.children.entries()) {
    if (!ElementApi.isElement(block)) continue;
    for (const [leafIndex, leaf] of block.children.entries()) {
      if (!TextApi.isText(leaf)) continue;
      const offset = leaf.text.indexOf(review.phrase);
      if (offset === -1) continue;
      const anchor = encodeCommentAnchor(createEditor({ initialValue: doc }), {
        anchor: { offset, path: [blockIndex, leafIndex] },
        focus: {
          offset: offset + review.phrase.length,
          path: [blockIndex, leafIndex],
        },
      });
      if (!anchor) return null;
      return {
        anchors: { [review.thread.id]: anchor },
        threads: [
          {
            ...review.thread,
            excerpt: review.phrase,
            target: { type: 'range' },
          },
        ],
      };
    }
  }
  return null;
};

export function escapeMdxCurlyBraces(markdown: string): string {
  const lines = markdown.split('\n');
  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;
  let inBlockMath = false;
  return lines
    .map((line) => {
      const fenceMatch = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
      if (fenceMatch) {
        const marker = fenceMatch[1];
        const ch = marker[0] as '`' | '~';
        if (fenceChar === null) {
          fenceChar = ch;
          fenceLen = marker.length;
          return line;
        }
        if (
          ch === fenceChar &&
          marker.length >= fenceLen &&
          fenceMatch[2].trim() === ''
        ) {
          fenceChar = null;
          fenceLen = 0;
        }
        return line;
      }
      if (fenceChar !== null) return line;
      if (/^[ \t]*\$\$[ \t]*$/.test(line)) {
        inBlockMath = !inBlockMath;
        return line;
      }
      if (inBlockMath) return line;
      // Escape unescaped braces outside inline backtick code spans and inline math `$...$`
      let out = '';
      let i = 0;
      while (i < line.length) {
        if (line[i] === '`') {
          let ticks = 0;
          while (i + ticks < line.length && line[i + ticks] === '`') ticks += 1;
          const delim = '`'.repeat(ticks);
          const closeIdx = line.indexOf(delim, i + ticks);
          if (closeIdx !== -1) {
            out += line.slice(i, closeIdx + ticks);
            i = closeIdx + ticks;
            continue;
          }
          out += delim;
          i += ticks;
          continue;
        }
        if (line[i] === '$') {
          const isDouble = line[i + 1] === '$';
          const delim = isDouble ? '$$' : '$';
          const nextCh = line[i + delim.length] ?? '';
          // Single-$ inline math must not open with whitespace; skip currency amounts like "$5 ... $10"
          const validOpen = isDouble || (nextCh !== '' && !/\s/.test(nextCh));
          if (validOpen) {
            const closeIdx = line.indexOf(delim, i + delim.length);
            const prevCloseCh = closeIdx > 0 ? line[closeIdx - 1] : '';
            const afterCloseCh =
              closeIdx !== -1 ? (line[closeIdx + delim.length] ?? '') : '';
            const validClose =
              closeIdx !== -1 &&
              (isDouble ||
                (!/\s/.test(prevCloseCh) && !/\d/.test(afterCloseCh)));
            if (validClose) {
              out += line.slice(i, closeIdx + delim.length);
              i = closeIdx + delim.length;
              continue;
            }
          }
        }
        if (line[i] === '\\' && i + 1 < line.length) {
          out += line[i] + line[i + 1];
          i += 2;
          continue;
        }
        if (line[i] === '{' || line[i] === '}') {
          out += `\\${line[i]}`;
          i += 1;
          continue;
        }
        out += line[i];
        i += 1;
      }
      return out;
    })
    .join('\n');
}

function buildReferenceDefSuffix(parsed: GitSourceDocument): string {
  const defs = parsed.units
    .filter((u) => u.kind === 'reference-defs')
    .map((u) => u.raw)
    .join('\n\n');
  return defs.length > 0 ? `\n\n${defs}` : '';
}

type ReferenceDefEntry = Readonly<{
  label: string;
  url: string;
}>;

function extractReferenceDefMap(
  parsed: GitSourceDocument
): readonly ReferenceDefEntry[] {
  const entries: ReferenceDefEntry[] = [];
  for (const unit of parsed.units) {
    if (unit.kind !== 'reference-defs') continue;
    for (const line of unit.raw.split(/\r?\n/)) {
      const m =
        /^ {0,3}\[([^\]]+)\]:\s*<?([^\s>]+)>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/.exec(
          line
        );
      if (m) {
        entries.push({ label: m[1], url: m[2] });
      }
    }
  }
  return entries;
}

function restoreReferenceLinks(
  serialized: string,
  originalUnitRaw: string,
  refDefs: readonly ReferenceDefEntry[]
): string {
  if (refDefs.length === 0) return serialized;
  const usedByUrl = new Map<string, string>();
  for (const entry of refDefs) {
    const refPattern = new RegExp(
      `\\]\\[${entry.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]`,
      'i'
    );
    if (refPattern.test(originalUnitRaw)) {
      usedByUrl.set(entry.url, entry.label);
    }
  }
  if (usedByUrl.size === 0) return serialized;
  return serialized.replace(
    /\[([^\]]+)\]\(([^\s)]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)/g,
    (full, text: string, dest: string) => {
      const refLabel = usedByUrl.get(dest);
      return refLabel ? `[${text}][${refLabel}]` : full;
    }
  );
}

function EditableMarkdownUnitEditor({
  currentValue,
  dialect,
  onUnitChange,
  referenceDefSuffix,
  referenceDefs,
  remarkStringifyOptions,
  review,
  unit,
}: Readonly<{
  currentValue: string;
  dialect: 'md' | 'mdx';
  onUnitChange: (unitId: string, nextRaw: string) => void;
  referenceDefSuffix: string;
  referenceDefs: readonly ReferenceDefEntry[];
  remarkStringifyOptions: Readonly<{
    bullet: '*' | '+' | '-';
    emphasis: '*' | '_';
    fence: '`' | '~';
    rule: '*' | '-' | '_';
    strong: '*' | '_';
  }>;
  review?: GitSyncReviewComment;
  unit: GitSourceUnit;
}>) {
  // Reference definitions ride along so `[text][label]` parses as a link; they are stripped on the way out.
  const [setup] = React.useState(() => {
    const base = parseWithStableIds(
      `${currentValue}${referenceDefSuffix}\n`,
      unit.id
    );
    const comments =
      base && review ? anchorReviewComment(base.doc, review) : null;
    return { base, comments };
  });
  const baseRef = React.useRef<SpanBase | null>(setup.base);
  const originalRawRef = React.useRef<string>(unit.raw);
  const lastEmittedRef = React.useRef<string | null>(currentValue);
  const hydratingRef = React.useRef(false);

  const unitStringifyOptions = React.useMemo(() => {
    const localBullet = /^ {0,3}([-*+])[ \t]+/m.exec(unit.raw)?.[1] as
      | '*'
      | '+'
      | '-'
      | undefined;
    return localBullet && localBullet !== remarkStringifyOptions.bullet
      ? { ...remarkStringifyOptions, bullet: localBullet }
      : remarkStringifyOptions;
  }, [remarkStringifyOptions, unit.raw]);

  const editor = useCreateEditor(
    {
      plugins: setup.comments
        ? [
            ...GITSYNC_UNIT_PLUGINS,
            ...DiscussionKit,
            CommentsPlugin.configure({
              initialState: { initialComments: setup.comments },
            }),
          ]
        : GITSYNC_UNIT_PLUGINS,
      ...(setup.base ? { initialValue: setup.base.doc } : {}),
      ...(review ? { userId: review.viewerId } : {}),
    },
    []
  );

  // External edits (Raw .md, checklist toggles) rebind onto the live block ids so untouched blocks and their comment anchors survive.
  React.useEffect(() => {
    const normalizeEol = (s: string) => s.replace(/\r\n/g, '\n');
    // Skip re-parsing when this unit change originated from our own visual edit so focus, caret, and undo stay intact.
    if (
      lastEmittedRef.current !== null &&
      normalizeEol(lastEmittedRef.current) === normalizeEol(currentValue)
    ) {
      return;
    }
    const next = parseWithStableIds(
      `${currentValue}${referenceDefSuffix}\n`,
      unit.id,
      {
        doc: editor.read.value(),
        ...(baseRef.current ? { spans: baseRef.current.spans } : {}),
      }
    );
    if (next) {
      hydratingRef.current = true;
      try {
        editor.update((tx) => {
          tx.value.replace(next.doc);
        });
      } finally {
        hydratingRef.current = false;
      }
      baseRef.current = next;
    }
    originalRawRef.current = unit.raw;
    lastEmittedRef.current = currentValue;
  }, [currentValue, editor, referenceDefSuffix, unit.id, unit.raw]);

  const handleChange = React.useCallback(() => {
    const base = baseRef.current;
    if (hydratingRef.current || !base) return;
    const out = serializeMarkdownPreservingSpans({
      baseDoc: base.doc,
      baseSpans: base.spans,
      baseText: base.text,
      nextDoc: editor.read.value(),
      options: {
        lossPolicy: 'allow',
        plugins: GITSYNC_UNIT_PLUGINS,
        projection: 'accepted',
        remarkStringifyOptions: unitStringifyOptions,
      },
    });
    if (!out.ok) return;
    let body = out.text.trimEnd();
    if (referenceDefSuffix && body.endsWith(referenceDefSuffix)) {
      body = body.slice(0, -referenceDefSuffix.length).trimEnd();
    }
    let finalText = body;
    if (out.rewrittenSpanCount > 0) {
      const restored = restoreReferenceLinks(
        body,
        originalRawRef.current,
        referenceDefs
      );
      finalText = dialect === 'mdx' ? escapeMdxCurlyBraces(restored) : restored;
    }
    if (finalText !== lastEmittedRef.current) {
      lastEmittedRef.current = finalText;
      onUnitChange(unit.id, finalText);
    }
  }, [
    dialect,
    editor,
    onUnitChange,
    referenceDefSuffix,
    referenceDefs,
    unit.id,
    unitStringifyOptions,
  ]);

  return (
    <div
      className="rounded-lg border border-transparent transition-colors focus-within:border-border/80 focus-within:bg-background"
      data-slot="gitsync-markdown-unit"
      data-unit-id={unit.id}
    >
      <EditorRoot editor={editor} onValueChange={handleChange}>
        <EditorFrame>
          <EditorContainer className="min-h-0">
            <Editor
              className="min-h-0 px-3 py-1.5 text-sm leading-relaxed"
              placeholder="Write Markdown..."
              variant="none"
            />
          </EditorContainer>
        </EditorFrame>
      </EditorRoot>
    </div>
  );
}

function RawSpanPane({
  fileName,
  onChange,
  preset,
  report,
  value,
}: Readonly<{
  fileName: string;
  onChange: (nextText: string) => void;
  preset: Readonly<{ label: string; nextText: string }> | null;
  report: GitSyncSpanReport | null;
  value: string;
}>) {
  const backdropRef = React.useRef<HTMLDivElement>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const markRef = React.useRef<HTMLElement>(null);
  const patched =
    report?.lossless &&
    report.patched &&
    report.patched.end > report.patched.start
      ? report.patched
      : null;
  const rewritten = report?.rewrittenSpanCount ?? 0;

  const patchedStart = patched?.start;
  const patchedEnd = patched?.end;

  React.useEffect(() => {
    if (patchedStart === undefined || patchedEnd === undefined) return;
    const textarea = textareaRef.current;
    const mark = markRef.current;
    if (!textarea || !mark) return;
    const targetTop = Math.max(
      0,
      mark.offsetTop - Math.floor(textarea.clientHeight * 0.45)
    );
    textarea.scrollTop = targetTop;
    if (backdropRef.current) {
      backdropRef.current.scrollTop = targetTop;
    }
  }, [patchedStart, patchedEnd]);

  return (
    <section
      className="flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card lg:sticky lg:top-4"
      data-slot="gitsync-raw-pane"
    >
      <header className="flex min-h-10 flex-wrap items-center gap-2 border-b bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground">
        <b className="font-medium text-foreground">Raw .md</b>
        <MiddleTruncate className="font-mono">{fileName}</MiddleTruncate>
        {preset && (
          <Button
            className="ms-auto"
            data-gitsync-action="raw-preset"
            onClick={() => onChange(preset.nextText)}
            size="xs"
            type="button"
            variant="outline"
          >
            <PencilLineIcon />
            {preset.label}
          </Button>
        )}
      </header>
      <div className="relative h-[min(60vh,520px)] min-h-72">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 overflow-hidden p-3 font-mono text-xs leading-5 break-words whitespace-pre-wrap text-transparent [scrollbar-gutter:stable]"
          ref={backdropRef}
        >
          {patched ? (
            <>
              {value.slice(0, patched.start)}
              <mark
                className="rounded-sm bg-amber-400/25 text-transparent ring-1 ring-amber-500/40"
                data-patched-span=""
                ref={markRef}
              >
                {value.slice(patched.start, patched.end)}
              </mark>
              {value.slice(patched.end)}
            </>
          ) : (
            value
          )}
          {'\n'}
        </div>
        <textarea
          aria-label="Raw Markdown file"
          className="absolute inset-0 size-full resize-none overflow-y-auto bg-transparent p-3 font-mono text-xs leading-5 text-foreground outline-none [scrollbar-gutter:stable] focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset"
          onChange={(event) => onChange(event.target.value)}
          onScroll={(event) => {
            if (backdropRef.current) {
              backdropRef.current.scrollTop = event.currentTarget.scrollTop;
            }
          }}
          ref={textareaRef}
          spellCheck={false}
          value={value}
        />
      </div>
      <div aria-hidden className="relative h-1 bg-muted">
        {patched && (
          <span
            className="absolute inset-y-0 min-w-1 bg-amber-500"
            style={{
              left: `${(patched.start / Math.max(value.length, 1)) * 100}%`,
              width: `${((patched.end - patched.start) / Math.max(value.length, 1)) * 100}%`,
            }}
          />
        )}
      </div>
      <footer
        className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 font-mono text-xs text-muted-foreground"
        data-block-id-tags={report?.blockIdTags}
        data-preserved-spans={report?.preservedSpanCount}
        data-rewritten-spans={rewritten}
        data-slot="gitsync-span-report"
      >
        {report ? (
          <>
            <span
              className={cn(
                rewritten > 0 && 'text-amber-700 dark:text-amber-300'
              )}
            >
              {rewritten} span{rewritten === 1 ? '' : 's'} patched
            </span>
            <span>{report.preservedSpanCount} preserved</span>
            <span
              className={
                report.blockIdTags === 0
                  ? 'text-emerald-700 dark:text-emerald-300'
                  : 'text-destructive'
              }
            >
              {report.blockIdTags} {'<block id>'} tags
            </span>
            <span className="ms-auto">
              {report.lossless
                ? patched
                  ? `bytes ${patched.byteStart}..${patched.byteEnd}`
                  : 'byte-identical to main'
                : 'fresh serialize fallback'}
            </span>
          </>
        ) : (
          <span>Span map unavailable for this file</span>
        )}
      </footer>
    </section>
  );
}

/**
 * Visual Git/MDX docs and living engineering RFC workbench.
 * Preserves untouched Markdown, YAML/TOML comments, reference links, and MDX islands byte-for-byte
 * while showing a live minimal unified PR diff, RFC checklist readiness, and pre-merge checks.
 */
type GitSyncEditSession = Readonly<{
  checklistEdits: Readonly<Record<string, boolean>>;
  frontmatterEdits: Readonly<Record<string, string>>;
  rawSourceOverride: string | null;
  sourceKey: string;
  submittedForSource: string | null;
  unitEdits: Readonly<Record<string, string>>;
  visualBaseSource: string;
}>;

function createEmptySession(initialSource: string): GitSyncEditSession {
  return {
    checklistEdits: {},
    frontmatterEdits: {},
    rawSourceOverride: null,
    sourceKey: initialSource,
    submittedForSource: null,
    unitEdits: {},
    visualBaseSource: initialSource,
  };
}

export function GitSyncWorkbench({
  branch = 'gitsync/rfc-042-sync',
  defaultBranch = 'main',
  filePath = 'docs/rfcs/rfc-042-sync.mdx',
  initialSource,
  onSourceChange,
  onSubmitPr,
  rawEditPreset,
  repoFiles = EMPTY_REPO_FILES,
  repoName = 'acme/engineering-rfcs',
  review,
}: GitSyncWorkbenchProps) {
  const baseSource = initialSource;
  // Visual edits stay anchored to visualBaseSource so pressing Enter inside a paragraph never splits or unmounts the focused editor.
  const [sessionState, setSessionState] = React.useState<GitSyncEditSession>(
    () => createEmptySession(initialSource)
  );
  const [viewMode, setViewMode] = React.useState<GitSyncViewMode>('visual');
  const [showFrontmatter, setShowFrontmatter] = React.useState(false);
  const [showRaw, setShowRaw] = React.useState(false);

  const session =
    sessionState.sourceKey === initialSource
      ? sessionState
      : createEmptySession(initialSource);
  const {
    checklistEdits,
    frontmatterEdits,
    rawSourceOverride,
    submittedForSource,
    unitEdits,
    visualBaseSource,
  } = session;

  const updateSession = React.useCallback(
    (updater: (prev: GitSyncEditSession) => GitSyncEditSession) => {
      setSessionState((prev) => {
        const current =
          prev.sourceKey === initialSource
            ? prev
            : createEmptySession(initialSource);
        return updater(current);
      });
    },
    [initialSource]
  );

  const baseParsed = React.useMemo(
    () => parseGitSourceDocument(baseSource, { filePath }),
    [baseSource, filePath]
  );

  const visualParsed = React.useMemo(
    () => parseGitSourceDocument(visualBaseSource, { filePath }),
    [filePath, visualBaseSource]
  );

  const currentSource = React.useMemo(() => {
    if (rawSourceOverride !== null) return rawSourceOverride;
    const editedEntries = Object.entries(unitEdits);
    const fmEntries = Object.entries(frontmatterEdits);
    const checklistEntries = Object.entries(checklistEdits);
    if (
      editedEntries.length === 0 &&
      fmEntries.length === 0 &&
      checklistEntries.length === 0
    ) {
      return visualBaseSource;
    }
    const operations = editedEntries.map(([unitId, content]) => ({
      content,
      op: 'replace' as const,
      unitId,
    }));
    const checklistToggles = checklistEntries.map(([id, checked]) => ({
      checked,
      id,
    }));
    const res = patchGitSourceDocument(visualParsed, {
      ...(checklistToggles.length > 0 ? { checklistToggles } : {}),
      expectedBaseSha256: visualParsed.baseSourceSha256,
      filePath,
      ...(fmEntries.length > 0
        ? { frontmatterPatch: { set: frontmatterEdits } }
        : {}),
      ...(operations.length > 0 ? { operations } : {}),
    });
    return res.ok ? res.content : visualBaseSource;
  }, [
    checklistEdits,
    filePath,
    frontmatterEdits,
    rawSourceOverride,
    unitEdits,
    visualBaseSource,
    visualParsed,
  ]);

  const prSubmitted = submittedForSource === currentSource;

  const prevEmittedSourceRef = React.useRef(initialSource);
  React.useEffect(() => {
    if (currentSource !== prevEmittedSourceRef.current) {
      prevEmittedSourceRef.current = currentSource;
      onSourceChange?.(currentSource);
    }
  }, [currentSource, onSourceChange]);

  const switchViewMode = React.useCallback(
    (nextMode: GitSyncViewMode) => {
      if (nextMode !== 'visual') setShowRaw(false);
      if (nextMode !== 'source' && rawSourceOverride !== null) {
        updateSession((prev) => ({
          ...createEmptySession(prev.sourceKey),
          submittedForSource: prev.submittedForSource,
          visualBaseSource: rawSourceOverride,
        }));
      }
      setViewMode(nextMode);
    },
    [rawSourceOverride, updateSession]
  );

  const handleShortcutToggle = React.useEffectEvent((event: KeyboardEvent) => {
    if (
      (event.metaKey || event.ctrlKey) &&
      event.shiftKey &&
      typeof event.key === 'string' &&
      event.key.toLowerCase() === 's'
    ) {
      event.preventDefault();
      switchViewMode(viewMode === 'source' ? 'visual' : 'source');
    }
  });

  // Cmd/Ctrl+Shift+S toggles Visual <-> Source mode (Mintlify shortcut)
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => handleShortcutToggle(event);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const parsed = React.useMemo(
    () => parseGitSourceDocument(currentSource, { filePath }),
    [currentSource, filePath]
  );

  const referenceDefSuffix = React.useMemo(
    () => buildReferenceDefSuffix(visualParsed),
    [visualParsed]
  );

  const referenceDefs = React.useMemo(
    () => extractReferenceDefMap(visualParsed),
    [visualParsed]
  );

  const { bulletChar, emphasisChar, fenceChar, ruleChar, strongChar } =
    visualParsed.conventions;

  const remarkStringifyOptions = React.useMemo(
    () => ({
      bullet: bulletChar,
      emphasis: emphasisChar,
      fence: fenceChar,
      rule: ruleChar,
      strong: strongChar,
    }),
    [bulletChar, emphasisChar, fenceChar, ruleChar, strongChar]
  );

  const visibleUnits = React.useMemo(
    () => visualParsed.units.filter((unit) => unit.editable),
    [visualParsed.units]
  );

  const preservedIslands = React.useMemo(
    () =>
      visualParsed.units.filter(
        (unit) => !unit.editable && unit.kind !== 'frontmatter'
      ),
    [visualParsed.units]
  );

  const mdxIslandCount = preservedIslands.filter(
    (unit) => unit.kind === 'mdx-esm' || unit.kind === 'mdx-jsx'
  ).length;

  const reviewUnitId = review
    ? visibleUnits.find((unit) => unit.raw.includes(review.phrase))?.id
    : undefined;

  const spanBase = React.useMemo(
    () => (showRaw ? createGitSyncSpanBase(baseSource) : null),
    [baseSource, showRaw]
  );

  const spanReport = React.useMemo(
    () => (spanBase ? computeGitSyncSpanReport(spanBase, currentSource) : null),
    [currentSource, spanBase]
  );

  const handleRawEdit = React.useCallback(
    (text: string) => {
      const mapped = mapRawSourceToUnitEdits(
        visualParsed,
        text,
        frontmatterEdits,
        filePath
      );
      updateSession((prev) =>
        mapped
          ? {
              ...prev,
              checklistEdits: {},
              rawSourceOverride: null,
              unitEdits: mapped,
            }
          : {
              ...createEmptySession(prev.sourceKey),
              submittedForSource: prev.submittedForSource,
              visualBaseSource: text,
            }
      );
    },
    [filePath, frontmatterEdits, updateSession, visualParsed]
  );

  const presetTarget =
    rawEditPreset && currentSource.includes(rawEditPreset.from)
      ? currentSource.replace(rawEditPreset.from, rawEditPreset.to)
      : rawEditPreset && currentSource.includes(rawEditPreset.to)
        ? currentSource.replace(rawEditPreset.to, rawEditPreset.from)
        : null;

  const frontmatterFields = React.useMemo(
    () =>
      parsed.frontmatter ? parseFrontmatterFields(parsed.frontmatter) : [],
    [parsed.frontmatter]
  );

  const checklistItems = React.useMemo(
    () => extractRfcChecklists(currentSource, { filePath }),
    [currentSource, filePath]
  );

  const readiness = React.useMemo(
    () => computeRfcReadiness(checklistItems),
    [checklistItems]
  );

  const diffReport = React.useMemo(() => {
    const sameCount = parsed.units.filter((u) =>
      baseParsed.units.some((b) => b.rawDigest === u.rawDigest)
    ).length;
    const opaquePreserved = parsed.units.filter(
      (u) =>
        (u.kind === 'mdx-esm' ||
          u.kind === 'mdx-jsx' ||
          u.kind === 'html-comment' ||
          u.kind === 'reference-defs') &&
        baseParsed.units.some((b) => b.rawDigest === u.rawDigest)
    ).length;
    return { opaquePreserved, sameCount };
  }, [baseParsed.units, parsed.units]);

  const liveDiff = React.useMemo(
    () => computeUnifiedDiff(baseSource, currentSource, { filePath }),
    [baseSource, currentSource, filePath]
  );

  const keyedDiffLines = React.useMemo(() => {
    if (!liveDiff.text) return [];
    const seen = new Map<string, number>();
    return liveDiff.text.split('\n').map((line) => {
      const count = seen.get(line) ?? 0;
      seen.set(line, count + 1);
      return { key: `${line}:${count}`, line };
    });
  }, [liveDiff.text]);

  const secretScan = React.useMemo(
    () => scanGitContentSecrets(currentSource, { dialect: parsed.dialect }),
    [currentSource, parsed.dialect]
  );

  const linkValidation = React.useMemo(
    () =>
      validateRepoLinks({
        content: currentSource,
        dialect: parsed.dialect,
        filePath,
        repoFiles,
      }),
    [currentSource, filePath, parsed.dialect, repoFiles]
  );

  const redactionViolations = React.useMemo(
    () =>
      detectSourceRedactionViolations(
        currentSource,
        { publicTarget: true },
        { filePath }
      ),
    [currentSource, filePath]
  );

  const preMergeClear =
    secretScan.ok && linkValidation.ok && redactionViolations.length === 0;

  const diagnosticItems = React.useMemo(() => {
    const out: Array<{ detail: string; key: string; line: number }> = [];
    for (const f of secretScan.findings) {
      out.push({
        detail: `Secret (${f.ruleId}): ${f.maskedPreview}`,
        key: `sec:${f.line}:${f.digestSha256}`,
        line: f.line,
      });
    }
    for (const v of redactionViolations) {
      out.push({
        detail: v.detail,
        key: `red:${v.line}:${v.code}:${v.detail}`,
        line: v.line,
      });
    }
    for (const issue of linkValidation.issues) {
      out.push({
        detail: `Link (${issue.code}): ${issue.destination}`,
        key: `lnk:${issue.line}:${issue.code}:${issue.destination}`,
        line: issue.line,
      });
    }
    return out.slice(0, 5);
  }, [linkValidation.issues, redactionViolations, secretScan.findings]);

  const handleFrontmatterUpdate = React.useCallback(
    (key: string, nextValue: string) => {
      if (rawSourceOverride !== null) {
        const res = patchGitSourceDocument(parsed, {
          expectedBaseSha256: parsed.baseSourceSha256,
          filePath,
          frontmatterPatch: { set: { [key]: nextValue } },
        });
        if (res.ok) {
          updateSession((prev) => ({
            ...prev,
            rawSourceOverride: res.content,
          }));
        }
        return;
      }
      updateSession((prev) => ({
        ...prev,
        frontmatterEdits: { ...prev.frontmatterEdits, [key]: nextValue },
      }));
    },
    [filePath, parsed, rawSourceOverride, updateSession]
  );

  const handleUnitChange = React.useCallback(
    (unitId: string, nextRaw: string) => {
      const baseUnit = visualParsed.units.find((u) => u.id === unitId);
      const unitChecklistIds = baseUnit
        ? new Set(
            extractRfcChecklists(baseUnit.raw, { filePath }).map((c) => c.id)
          )
        : null;
      updateSession((prev) => {
        let nextUnitEdits = prev.unitEdits;
        if (baseUnit && nextRaw === baseUnit.raw) {
          if (unitId in prev.unitEdits) {
            const copy = { ...prev.unitEdits };
            delete copy[unitId];
            nextUnitEdits = copy;
          }
        } else if (prev.unitEdits[unitId] !== nextRaw) {
          nextUnitEdits = { ...prev.unitEdits, [unitId]: nextRaw };
        }

        let nextChecklistEdits = prev.checklistEdits;
        if (unitChecklistIds && unitChecklistIds.size > 0) {
          let changed = false;
          const copy = { ...prev.checklistEdits };
          for (const id of Object.keys(copy)) {
            if (unitChecklistIds.has(id)) {
              delete copy[id];
              changed = true;
            }
          }
          if (changed) nextChecklistEdits = copy;
        }

        if (
          nextUnitEdits === prev.unitEdits &&
          nextChecklistEdits === prev.checklistEdits
        ) {
          return prev;
        }
        return {
          ...prev,
          checklistEdits: nextChecklistEdits,
          unitEdits: nextUnitEdits,
        };
      });
    },
    [filePath, updateSession, visualParsed.units]
  );

  const handleChecklistToggle = React.useCallback(
    (itemId: string, nextChecked: boolean) => {
      if (rawSourceOverride !== null) {
        const res = patchChecklistItem(
          rawSourceOverride,
          { checked: nextChecked, id: itemId },
          { filePath }
        );
        if (res.ok) {
          updateSession((prev) => ({
            ...prev,
            rawSourceOverride: res.content,
          }));
        }
        return;
      }
      const targetItem = checklistItems.find((c) => c.id === itemId);
      for (const [editedUnitId, editedRaw] of Object.entries(unitEdits)) {
        const subItems = extractRfcChecklists(editedRaw, { filePath });
        const matchedSub =
          subItems.find((s) => s.id === itemId) ??
          (targetItem
            ? subItems.find((s) => s.text === targetItem.text)
            : undefined);
        if (matchedSub) {
          const patchedUnit = patchChecklistItem(
            editedRaw,
            { checked: nextChecked, id: matchedSub.id },
            { filePath }
          );
          if (patchedUnit.ok) {
            updateSession((prev) => ({
              ...prev,
              unitEdits: {
                ...prev.unitEdits,
                [editedUnitId]: patchedUnit.content,
              },
            }));
          }
          return;
        }
      }
      updateSession((prev) => ({
        ...prev,
        checklistEdits: { ...prev.checklistEdits, [itemId]: nextChecked },
      }));
    },
    [checklistItems, filePath, rawSourceOverride, unitEdits, updateSession]
  );

  const handlePreviewPr = React.useCallback(() => {
    updateSession((prev) => ({
      ...prev,
      submittedForSource: currentSource,
    }));
    switchViewMode('diff');
    onSubmitPr?.({
      branch,
      content: currentSource,
      diff: liveDiff,
      filePath,
      repoName,
    });
  }, [
    branch,
    currentSource,
    filePath,
    liveDiff,
    onSubmitPr,
    repoName,
    switchViewMode,
    updateSession,
  ]);

  const hasChanges = currentSource !== baseSource;

  return (
    <div
      className="flex flex-col gap-4 rounded-xl border bg-background p-4 shadow-xs"
      data-slot="gitsync-workbench"
    >
      {/* Slim top toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
            <FileCodeIcon className="size-4 shrink-0 text-muted-foreground" />
            <MiddleTruncate>{filePath}</MiddleTruncate>
          </span>
          <Badge className="gap-1 font-normal" variant="secondary">
            <Code2Icon className="size-3" />
            <span>{branch}</span>
          </Badge>
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <LockIcon className="size-3" />
            <span>PR into {defaultBranch}</span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex max-w-full flex-wrap rounded-lg border bg-muted/40 p-1"
            role="tablist"
          >
            <Button
              aria-selected={viewMode === 'visual'}
              className="h-7 gap-1 px-2 text-xs sm:gap-1.5 sm:px-2.5"
              onClick={() => switchViewMode('visual')}
              role="tab"
              size="sm"
              type="button"
              variant={viewMode === 'visual' ? 'secondary' : 'ghost'}
            >
              <EyeIcon className="size-3.5" />
              Visual
            </Button>
            <Button
              aria-selected={viewMode === 'diff'}
              className="h-7 gap-1 px-2 text-xs sm:gap-1.5 sm:px-2.5"
              onClick={() => switchViewMode('diff')}
              role="tab"
              size="sm"
              type="button"
              variant={viewMode === 'diff' ? 'secondary' : 'ghost'}
            >
              <SquareSplitHorizontalIcon className="size-3.5" />
              Diff
              {hasChanges && (
                <span className="ml-0.5 font-mono text-xs text-emerald-600 dark:text-emerald-400">
                  +{liveDiff.addedLines}/-{liveDiff.removedLines}
                </span>
              )}
            </Button>
            <Button
              aria-selected={viewMode === 'source'}
              className="h-7 gap-1 px-2 text-xs sm:gap-1.5 sm:px-2.5"
              onClick={() => switchViewMode('source')}
              role="tab"
              size="sm"
              type="button"
              variant={viewMode === 'source' ? 'secondary' : 'ghost'}
            >
              <Code2Icon className="size-3.5" />
              Source
            </Button>
          </div>

          <Button
            aria-pressed={showRaw}
            className="h-8 gap-1.5 text-xs"
            data-gitsync-action="toggle-raw"
            onClick={() => {
              switchViewMode('visual');
              setShowRaw((open) => !open);
            }}
            size="sm"
            type="button"
            variant={showRaw ? 'secondary' : 'outline'}
          >
            <FileTextIcon className="size-3.5" />
            {showRaw ? 'Hide Raw .md' : 'Show Raw .md'}
          </Button>

          <Button
            className="h-8 gap-1.5 text-xs"
            disabled={!hasChanges || !preMergeClear}
            onClick={handlePreviewPr}
            size="sm"
            type="button"
          >
            {prSubmitted ? 'PR Ready' : 'Preview PR'}
          </Button>
        </div>
      </div>

      {/* Main workspace: the document canvas leads; the checklist rail drops below while Raw .md is open */}
      <div
        className={cn(
          'grid gap-5',
          !showRaw && 'lg:grid-cols-[minmax(0,1fr)_280px]'
        )}
      >
        <div
          className={cn(
            'grid min-w-0 gap-4',
            showRaw && 'lg:grid-cols-2 lg:items-start'
          )}
        >
          <div className="flex min-w-0 flex-col gap-3">
            {viewMode === 'visual' && (
              <>
                {(frontmatterFields.length > 0 ||
                  preservedIslands.length > 0) && (
                  <div
                    className="rounded-lg border bg-muted/20 p-1"
                    data-slot="gitsync-frontmatter"
                  >
                    <button
                      aria-expanded={showFrontmatter}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/40"
                      onClick={() => setShowFrontmatter((v) => !v)}
                      type="button"
                    >
                      <ChevronRightIcon
                        className={cn(
                          'size-3.5 shrink-0 transition-transform',
                          showFrontmatter && 'rotate-90'
                        )}
                      />
                      <span className="truncate font-medium text-foreground">
                        {frontmatterFields.length > 0 ? 'Frontmatter & ' : ''}
                        {mdxIslandCount} MDX island
                        {mdxIslandCount === 1 ? '' : 's'} preserved
                      </span>
                      <span className="ms-auto hidden shrink-0 sm:inline">
                        YAML comments · exact bytes
                      </span>
                    </button>
                    {showFrontmatter && (
                      <div className="flex flex-col gap-3 border-t p-3">
                        {frontmatterFields.length > 0 && (
                          <div className="grid gap-2 sm:grid-cols-2">
                            {frontmatterFields.map((field) => (
                              <label
                                className="flex flex-col gap-1 text-xs"
                                key={`${field.key}:${field.startLine}`}
                              >
                                <span className="font-mono text-xs text-muted-foreground">
                                  {field.key}
                                </span>
                                <Input
                                  aria-label={`Frontmatter ${field.key}`}
                                  className="h-8 bg-background text-xs"
                                  disabled={!field.editable}
                                  onChange={(e) =>
                                    handleFrontmatterUpdate(
                                      field.key,
                                      e.target.value
                                    )
                                  }
                                  value={field.value}
                                />
                              </label>
                            ))}
                          </div>
                        )}
                        {preservedIslands.map((unit) => (
                          <div
                            className="rounded-md border border-dashed bg-background px-3 py-2"
                            data-slot="gitsync-opaque-island"
                            data-unit-kind={unit.kind}
                            key={unit.id}
                          >
                            <div className="mb-1 flex items-center justify-between gap-2">
                              <span className="text-xs font-medium text-muted-foreground">
                                {unit.kind === 'mdx-esm'
                                  ? 'MDX import / export'
                                  : unit.kind === 'mdx-jsx'
                                    ? 'MDX component'
                                    : unit.kind === 'html-comment'
                                      ? 'HTML comment'
                                      : unit.kind === 'reference-defs'
                                        ? 'Reference links'
                                        : 'Source-preserved block'}
                              </span>
                              <Badge className="text-xs" variant="outline">
                                Exact bytes kept
                              </Badge>
                            </div>
                            <pre className="font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-muted-foreground">
                              {unit.raw}
                            </pre>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <UserDirectoryProvider initialUsers={review?.users ?? {}}>
                  <div
                    className="flex flex-col gap-1"
                    data-slot="gitsync-units"
                  >
                    {visibleUnits.map((unit) => (
                      <EditableMarkdownUnitEditor
                        currentValue={unitEdits[unit.id] ?? unit.raw}
                        dialect={visualParsed.dialect}
                        key={unit.id}
                        onUnitChange={handleUnitChange}
                        referenceDefs={referenceDefs}
                        referenceDefSuffix={referenceDefSuffix}
                        remarkStringifyOptions={remarkStringifyOptions}
                        {...(review && unit.id === reviewUnitId
                          ? { review }
                          : {})}
                        unit={unit}
                      />
                    ))}
                  </div>
                </UserDirectoryProvider>
              </>
            )}

            {viewMode === 'diff' && (
              <div
                className="rounded-lg border bg-muted/15 p-3"
                data-slot="gitsync-diff-view"
              >
                <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground">
                  <span>
                    {repoName} · {branch}
                  </span>
                  <span>
                    {diffReport.opaquePreserved} MDX/comment islands untouched
                  </span>
                </div>
                {hasChanges ? (
                  <pre className="rounded-md border bg-background p-3 font-mono text-xs leading-5 break-words whitespace-pre-wrap">
                    {keyedDiffLines.map(({ key, line }) => {
                      const cls = line.startsWith('+')
                        ? 'block bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : line.startsWith('-')
                          ? 'block bg-rose-500/10 text-rose-700 dark:text-rose-300'
                          : line.startsWith('@@')
                            ? 'block text-muted-foreground'
                            : 'block';
                      return (
                        <span className={cls} key={key}>
                          {line}
                        </span>
                      );
                    })}
                  </pre>
                ) : (
                  <p className="py-8 text-center text-sm text-muted-foreground">
                    No pending changes yet. Edit any paragraph, frontmatter
                    field, or checklist item to preview a surgical Git PR diff.
                  </p>
                )}
              </div>
            )}

            {viewMode === 'source' && (
              <div
                className="flex flex-col gap-2"
                data-slot="gitsync-source-view"
              >
                <textarea
                  aria-label="Raw MDX source"
                  className="min-h-[420px] w-full rounded-lg border bg-background p-3 font-mono text-xs leading-5 focus:ring-2 focus:ring-ring focus:outline-none"
                  onChange={(e) => {
                    const val = e.target.value;
                    updateSession((prev) => ({
                      ...prev,
                      rawSourceOverride: val,
                    }));
                  }}
                  spellCheck={false}
                  value={currentSource}
                />
              </div>
            )}
          </div>

          {showRaw && (
            <RawSpanPane
              fileName={filePath.slice(filePath.lastIndexOf('/') + 1)}
              onChange={handleRawEdit}
              preset={
                rawEditPreset && presetTarget !== null
                  ? { label: rawEditPreset.label, nextText: presetTarget }
                  : null
              }
              report={spanReport}
              value={currentSource}
            />
          )}
        </div>

        {/* Secondary rail: RFC Checklist + Pre-merge status */}
        <aside
          className={cn(
            'flex flex-col gap-3',
            showRaw && 'sm:grid sm:grid-cols-2 sm:items-start'
          )}
        >
          <div
            className="rounded-lg border bg-muted/15 p-3"
            data-slot="gitsync-checklist-panel"
          >
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold">RFC Spec Checklist</span>
              <Badge variant={readiness.ready ? 'default' : 'secondary'}>
                {readiness.checked}/{readiness.total}
              </Badge>
            </div>
            <div className="flex flex-col gap-2">
              {checklistItems.map((item) => (
                <label
                  className="flex cursor-pointer items-start gap-2 rounded-md border bg-background p-2 text-xs transition-colors hover:bg-muted/40"
                  key={item.id}
                >
                  <input
                    checked={item.checked}
                    className="mt-0.5 size-3.5 rounded accent-primary"
                    onChange={(e) =>
                      handleChecklistToggle(item.id, e.target.checked)
                    }
                    type="checkbox"
                  />
                  <span className="flex flex-col gap-1">
                    <span
                      className={
                        item.checked ? 'text-muted-foreground line-through' : ''
                      }
                    >
                      {item.text.replace(/\s*@file:[^\s,)\]]+/g, '').trim()}
                    </span>
                    {item.fileRefs.length > 0 && (
                      <span className="font-mono text-xs text-muted-foreground">
                        {item.fileRefs.join(', ')}
                      </span>
                    )}
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div
            className="rounded-lg border bg-muted/15 p-3"
            data-slot="gitsync-checks-panel"
          >
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold">Pre-PR Checks</span>
              {preMergeClear ? (
                <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
                  <CheckCheckIcon className="size-3.5" />
                  Clear
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-xs text-destructive">
                  <TriangleAlertIcon className="size-3.5" />
                  Blocked
                </span>
              )}
            </div>

            <ul className="flex flex-col gap-1.5 text-xs text-muted-foreground">
              <li className="flex items-center justify-between">
                <span>Secrets scan</span>
                <span
                  className={
                    secretScan.ok
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-destructive'
                  }
                >
                  {secretScan.ok
                    ? 'Pass'
                    : `${secretScan.findings.length} blocked`}
                </span>
              </li>
              <li className="flex items-center justify-between">
                <span>Visibility & redaction</span>
                <span
                  className={
                    redactionViolations.length === 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-destructive'
                  }
                >
                  {redactionViolations.length === 0
                    ? 'Public safe'
                    : `${redactionViolations.length} blocked`}
                </span>
              </li>
              <li className="flex items-center justify-between">
                <span>Relative links & anchors</span>
                <span
                  className={
                    linkValidation.ok
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-destructive'
                  }
                >
                  {linkValidation.ok
                    ? `${linkValidation.checkedLinks} valid`
                    : `${linkValidation.issues.length} broken`}
                </span>
              </li>
              <li className="flex items-center justify-between">
                <span>Untouched units kept</span>
                <span>
                  {diffReport.sameCount}/{parsed.units.length}
                </span>
              </li>
            </ul>

            {diagnosticItems.length > 0 && (
              <ul
                className="mt-2.5 flex flex-col gap-1 border-t pt-2 text-xs text-destructive"
                data-slot="gitsync-check-diagnostics"
              >
                {diagnosticItems.map((item) => (
                  <li className="break-words" key={item.key}>
                    <span className="font-mono">L{item.line}:</span>{' '}
                    {item.detail}
                  </li>
                ))}
              </ul>
            )}

            {prSubmitted && preMergeClear && (
              <div className="mt-3 flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                <CheckIcon className="size-3.5 shrink-0" />
                <span>
                  Surgical PR ready on {branch} (+{liveDiff.addedLines}/-
                  {liveDiff.removedLines} lines).
                </span>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
