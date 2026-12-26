'use client';

import { cn } from 'cn';
import {
  ArrowLeftIcon,
  CheckCheckIcon,
  CheckIcon,
  ChevronRightIcon,
  Code2Icon,
  EyeIcon,
  FileCodeIcon,
  GitBranchIcon,
  LockIcon,
  PencilLineIcon,
  TriangleAlertIcon,
  Undo2Icon,
} from 'lucide-react';
import {
  createEditor,
  definePlugin,
  type Descendant,
  type Editor as PlateEditor,
  type EditorDocumentValue,
  isElementNode,
  isTextNode,
  nodeText,
  nodeTexts,
  type Path,
  TrailingBlockPlugin,
  valueGet,
  valueReplace,
  childrenGet,
  decorationFacet,
  pluginStoreFacet,
  provide,
} from 'platejs';
import {
  type CommentThread,
  encodeCommentAnchor,
  type SavedComments,
} from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import { type BlockIdSpanMap, rebindDocumentIds } from 'platejs/labs/workspace';
import {
  computeUnifiedDiff,
  detectSourceRedactionViolations,
  type GitSourceDocument,
  type GitSourceUnit,
  type GitUnifiedDiff,
  parseFrontmatterFields,
  parseGitSourceDocument,
  patchGitSourceDocument,
  scanGitContentSecrets,
  validateRepoLinks,
} from 'platejs/labs/workspace/gitsync';
import {
  parseMarkdownWithSpans,
  serializeMarkdownPreservingSpans,
} from 'platejs/markdown';
import { EditorRoot, useCreateEditor } from 'platejs/react';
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
  /** Button label while the file contains `to`. */
  revertLabel?: string;
  to: string;
}>;

export type GitSyncWorkbenchProps = Readonly<{
  branch?: string;
  defaultBranch?: string;
  filePath?: string;
  /** File content on `branch` when the workbench opens. Defaults to `initialSource`. */
  initialDraftSource?: string;
  /** File content on `defaultBranch`, which every diff and check compares against. */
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
    if (!isElementNode(block)) continue;
    for (const [leafIndex, leaf] of block.children.entries()) {
      if (!isTextNode(leaf)) continue;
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

type WordRange = Readonly<{ end: number; start: number }>;

/** Finds the one run of words that differs between two texts. */
function diffWords(
  before: string,
  after: string
): Readonly<{ added: WordRange; removed: WordRange }> {
  const beforeWords = before.split(/(\s+)/);
  const afterWords = after.split(/(\s+)/);
  const limit = Math.min(beforeWords.length, afterWords.length);
  let head = 0;
  while (head < limit && beforeWords[head] === afterWords[head]) head += 1;
  let tail = 0;
  while (
    tail < limit - head &&
    beforeWords.at(-1 - tail) === afterWords.at(-1 - tail)
  ) {
    tail += 1;
  }
  const toRange = (words: readonly string[]): WordRange => ({
    end: words.slice(0, words.length - tail).join('').length,
    start: words.slice(0, head).join('').length,
  });
  return { added: toRange(afterWords), removed: toRange(beforeWords) };
}

/**
 * Pairs each entry of `after` with the `before` entry it keeps or edits, or
 * `undefined` when it was added. Unchanged entries bound what the ones between them can edit.
 */
function pairEntries(
  before: readonly string[],
  after: readonly string[]
): ReadonlyArray<string | undefined> {
  let cursor = 0;
  return after.map((entry, index) => {
    const kept = before.indexOf(entry, cursor);
    if (kept !== -1) {
      cursor = kept + 1;
      return entry;
    }
    const nextKept = after
      .slice(index + 1)
      .map((later) => before.indexOf(later, cursor))
      .find((position) => position !== -1);
    // An empty entry is a fresh line, so the text it pushed down keeps its own counterpart.
    if (entry === '' || cursor >= (nextKept ?? before.length)) return undefined;
    cursor += 1;
    return before[cursor - 1];
  });
}

const pointInBlock = (block: Descendant, blockPath: Path, offset: number) => {
  let rest = offset;
  for (const [leaf, path] of nodeTexts(block)) {
    if (rest <= leaf.text.length) {
      return { offset: rest, path: [...blockPath, ...path] };
    }
    rest -= leaf.text.length;
  }
  return null;
};

// Every block reads its own highlight, so one pairing per document version serves them all.
const blockCounterparts = new WeakMap<
  readonly Descendant[],
  ReturnType<typeof pairEntries>
>();

/** Highlights branch edits and inline `@file:` references without touching the document. */
const BranchEditsPlugin = definePlugin({
  key: 'gitsyncBranchEdits',
  build() {
    return [
      provide(pluginStoreFacet, {
        key: 'gitsyncBranchEdits',
        initialState: {
          /** Block texts of this unit on the default branch, or `null` when it cannot be parsed. */
          baseTexts: null as readonly string[] | null,
        },
      }),
      provide(decorationFacet, {
        decorate: {
          observe: ({
            editor,
            refresh,
          }: {
            editor: PlateEditor;
            refresh: (opts?: { nodeKeys?: 'all' | readonly string[] }) => void;
          }) =>
            editor.subscribe((commit) => {
              // Splitting or merging one block changes which default-branch block its neighbors compare against.
              if (commit.docChanged) refresh({ nodeKeys: 'all' });
            }),
          read: ({
            editor,
            entry: [block, path],
            store,
          }: {
            editor: PlateEditor;
            entry: readonly [Descendant, Path];
            store: any;
          }) => {
            if (path.length !== 1) return [];
            const blockText = nodeText(block);
            const ranges: Array<{
              attributes: Record<string, string>;
              key: string;
              range: {
                anchor: { offset: number; path: Path };
                focus: { offset: number; path: Path };
              };
            }> = [];

            for (const match of blockText.matchAll(/( )?(@file:[^\s,)\]]+)/g)) {
              const fullStart = match.index;
              const space = match[1];
              const ref = match[2];
              if (space) {
                const spaceAnchor = pointInBlock(block, path, fullStart);
                const spaceFocus = pointInBlock(block, path, fullStart + 1);
                if (spaceAnchor && spaceFocus) {
                  ranges.push({
                    attributes: {
                      className: 'inline-block w-1.5',
                      'data-gitsync-file-ref-gap': '',
                    },
                    key: `gitsync-file-ref-gap:${path[0]}:${fullStart}`,
                    range: { anchor: spaceAnchor, focus: spaceFocus },
                  });
                }
              }
              const refStart = fullStart + (space ? 1 : 0);
              const refEnd = refStart + ref.length;
              const anchor = pointInBlock(block, path, refStart);
              const focus = pointInBlock(block, path, refEnd);
              if (anchor && focus) {
                ranges.push({
                  attributes: {
                    className:
                      'inline-block whitespace-nowrap rounded-xs bg-muted/70 px-1 py-0.5 font-mono text-xs leading-tight text-muted-foreground',
                    'data-gitsync-file-ref': '',
                  },
                  key: `gitsync-file-ref:${path[0]}:${refStart}`,
                  range: { anchor, focus },
                });
              }
            }

            const baseTexts = store.get('baseTexts');
            if (!baseTexts) return ranges;
            const children = childrenGet(editor);
            let counterparts = blockCounterparts.get(children);
            if (!counterparts) {
              counterparts = pairEntries(baseTexts, children.map(nodeText));
              blockCounterparts.set(children, counterparts);
            }
            const { end, start } = diffWords(
              counterparts[path[0]] ?? '',
              blockText
            ).added;
            const anchor = pointInBlock(block, path, start);
            const focus = pointInBlock(block, path, end);
            if (start !== end && anchor && focus) {
              ranges.push({
                attributes: {
                  className:
                    'rounded-sm bg-emerald-500/20 box-decoration-clone ring-1 ring-emerald-500/35 text-emerald-950 dark:bg-emerald-500/22 dark:text-emerald-100',
                  'data-gitsync-branch-edit': '',
                },
                key: `gitsync-branch-edit:${path[0]}`,
                range: { anchor, focus },
              });
            }
            return ranges;
          },
          static: false,
        },
        pluginKey: 'gitsyncBranchEdits',
      }),
    ];
  },
});

function EditableMarkdownUnitEditor({
  baseRaw,
  currentValue,
  dialect,
  onUnitChange,
  referenceDefSuffix,
  referenceDefs,
  remarkStringifyOptions,
  review,
  unit,
}: Readonly<{
  /** The unit's Markdown on the default branch, empty when the branch added it. */
  baseRaw: string;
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
    const parse = (raw: string) =>
      parseWithStableIds(`${raw}${referenceDefSuffix}\n`, unit.id);
    const base = parse(currentValue);
    const defaultBranch = baseRaw === currentValue ? base : parse(baseRaw);
    return {
      base,
      baseTexts: defaultBranch?.doc.children.map(nodeText) ?? null,
      comments: base && review ? anchorReviewComment(base.doc, review) : null,
    };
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
      plugins: [
        ...GITSYNC_UNIT_PLUGINS,
        BranchEditsPlugin.configure({
          initialState: { baseTexts: setup.baseTexts },
        }),
        ...(setup.comments
          ? [
              ...DiscussionKit,
              CommentsPlugin.configure({
                initialState: { initialComments: setup.comments },
              }),
            ]
          : []),
      ],
      ...(setup.base ? { initialValue: setup.base.doc } : {}),
      ...(review ? { userId: review.viewerId } : {}),
    },
    []
  );

  // Raw .md edits rebind onto the live block ids so untouched blocks and their comment anchors survive.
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
        doc: valueGet(editor),
        ...(baseRef.current ? { spans: baseRef.current.spans } : {}),
      }
    );
    if (next) {
      hydratingRef.current = true;
      try {
        editor.update((tx) => {
          valueReplace(tx, next.doc);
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
      nextDoc: valueGet(editor),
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
              className="min-h-0 py-1.5 ps-3 pe-3 text-sm leading-relaxed sm:pe-13"
              placeholder="Write Markdown..."
              variant="none"
            />
          </EditorContainer>
        </EditorFrame>
      </EditorRoot>
    </div>
  );
}

const formatSpanSummary = ({
  preservedSpanCount,
  rewrittenSpanCount,
}: GitSyncSpanReport) =>
  `${rewrittenSpanCount} of ${rewrittenSpanCount + preservedSpanCount} spans changed`;

function splitRawLines(value: string) {
  const parts = value.split('\n');
  const lines: Array<{
    end: number;
    number: number;
    start: number;
    text: string;
  }> = [];
  let offset = 0;
  for (const [index, text] of parts.entries()) {
    const start = offset;
    const end = start + text.length;
    offset = end + 1;
    lines.push({ end, number: index + 1, start, text });
  }
  return lines;
}

function RawSpanPane({
  dialect,
  onChange,
  preset,
  report,
  scrollToTop = false,
  value,
}: Readonly<{
  dialect: 'md' | 'mdx';
  onChange: (nextText: string) => void;
  preset: Readonly<{
    applied: boolean;
    label: string;
    nextText: string;
  }> | null;
  report: GitSyncSpanReport | null;
  scrollToTop?: boolean;
  value: string;
}>) {
  const backdropRef = React.useRef<HTMLDivElement>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const markRef = React.useRef<HTMLElement>(null);
  const prevScrollToTopRef = React.useRef(scrollToTop);
  const [scrollEdges, setScrollEdges] = React.useState({
    bottom: false,
    top: false,
  });
  const patched =
    report?.lossless &&
    report.patched &&
    report.patched.end > report.patched.start
      ? report.patched
      : null;
  const rewritten = report?.rewrittenSpanCount ?? 0;

  const patchedStart = patched?.start;
  const patchedEnd = patched?.end;

  const rawLines = React.useMemo(() => splitRawLines(value), [value]);

  const firstPatchedLineIndex = patched
    ? rawLines.findIndex(
        (line) => patched.start < line.end && patched.end > line.start
      )
    : -1;

  const updateScrollEdges = React.useCallback(
    (textarea: HTMLTextAreaElement) => {
      const top = textarea.scrollTop > 2;
      const bottom =
        textarea.scrollTop + textarea.clientHeight < textarea.scrollHeight - 2;
      setScrollEdges((prev) =>
        prev.top === top && prev.bottom === bottom ? prev : { bottom, top }
      );
    },
    []
  );

  React.useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    if (patchedStart === undefined || patchedEnd === undefined) {
      updateScrollEdges(textarea);
      return;
    }
    const mark = markRef.current;
    if (!mark) {
      updateScrollEdges(textarea);
      return;
    }
    // While the user types here the browser already keeps the caret in view.
    if (textarea.ownerDocument.activeElement === textarea) {
      updateScrollEdges(textarea);
      return;
    }
    const lineHeight =
      Number.parseFloat(getComputedStyle(textarea).lineHeight) || 20;
    const markTop = mark.parentElement
      ? mark.parentElement.offsetTop
      : mark.offsetTop;
    const rawTop = Math.max(
      0,
      markTop - Math.floor(textarea.clientHeight * 0.45)
    );
    const targetTop = Math.floor(rawTop / lineHeight) * lineHeight;
    textarea.scrollTop = targetTop;
    if (backdropRef.current) {
      backdropRef.current.scrollTop = targetTop;
    }
    updateScrollEdges(textarea);
  }, [patchedStart, patchedEnd, updateScrollEdges]);

  React.useEffect(() => {
    const wasTop = prevScrollToTopRef.current;
    prevScrollToTopRef.current = scrollToTop;
    if (!scrollToTop || wasTop) return;
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.scrollTop = 0;
    if (backdropRef.current) {
      backdropRef.current.scrollTop = 0;
    }
    updateScrollEdges(textarea);
  }, [scrollToTop, updateScrollEdges]);

  return (
    <section
      className="flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card max-lg:order-first lg:sticky lg:top-4"
      data-slot="gitsync-raw-pane"
    >
      <header className="flex h-10 items-center gap-2 border-b bg-muted/30 px-3 text-xs text-muted-foreground">
        <b className="shrink-0 font-medium text-foreground">
          {dialect === 'mdx' ? 'Raw MDX' : 'Raw Markdown'}
        </b>
        {preset && (
          <Button
            className="ms-auto"
            data-gitsync-action="raw-preset"
            onClick={() => onChange(preset.nextText)}
            size="xs"
            type="button"
            variant="outline"
          >
            {preset.applied ? <Undo2Icon /> : <PencilLineIcon />}
            {preset.label}
          </Button>
        )}
      </header>
      <div className="relative py-3">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 left-0 w-9 border-r bg-muted/20"
        />
        <div className="relative h-[320px] lg:h-[400px]">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 [scrollbar-gutter:stable] overflow-hidden pr-3 pl-12 font-mono text-xs leading-5 break-words whitespace-pre-wrap text-transparent"
            ref={backdropRef}
          >
            {rawLines.map((line, index) => {
              const overlapStart = patched
                ? Math.max(line.start, patched.start) - line.start
                : 0;
              const overlapEnd = patched
                ? Math.min(line.end, patched.end) - line.start
                : 0;
              const hasOverlap = Boolean(patched && overlapEnd > overlapStart);
              return (
                <div className="relative min-h-5" key={line.number}>
                  <span className="pointer-events-none absolute -left-12 w-7 text-right text-muted-foreground tabular-nums select-none">
                    {line.number}
                  </span>
                  {hasOverlap ? (
                    <>
                      {line.text.slice(0, overlapStart)}
                      <mark
                        className="rounded-sm bg-emerald-500/20 text-transparent ring-1 ring-emerald-500/35"
                        data-patched-span=""
                        ref={
                          index === firstPatchedLineIndex ? markRef : undefined
                        }
                      >
                        {line.text.slice(overlapStart, overlapEnd)}
                      </mark>
                      {line.text.slice(overlapEnd)}
                    </>
                  ) : (
                    line.text || '\u00A0'
                  )}
                </div>
              );
            })}
          </div>
          <textarea
            aria-label={
              dialect === 'mdx' ? 'Raw MDX file' : 'Raw Markdown file'
            }
            className="absolute inset-0 size-full resize-none [scrollbar-gutter:stable] overflow-y-auto bg-transparent py-0 pr-3 pl-12 font-mono text-xs leading-5 text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset"
            onChange={(event) => onChange(event.target.value)}
            onScroll={(event) => {
              const target = event.currentTarget;
              if (backdropRef.current) {
                backdropRef.current.scrollTop = target.scrollTop;
              }
              updateScrollEdges(target);
            }}
            ref={textareaRef}
            spellCheck={false}
            value={value}
          />
          {scrollEdges.top && (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 top-0 left-9 h-5 bg-linear-to-b from-card to-transparent"
            />
          )}
          {scrollEdges.bottom && (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 left-9 h-5 bg-linear-to-t from-card to-transparent"
            />
          )}
        </div>
      </div>
      <div aria-hidden className="relative h-1 bg-muted">
        {patched && (
          <span
            className="absolute inset-y-0 min-w-1 bg-emerald-500"
            style={{
              left: `${(patched.start / Math.max(value.length, 1)) * 100}%`,
              width: `${((patched.end - patched.start) / Math.max(value.length, 1)) * 100}%`,
            }}
          />
        )}
      </div>
      <footer
        className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-3 py-2 font-mono text-xs whitespace-nowrap text-muted-foreground"
        data-block-id-tags={report?.blockIdTags}
        data-preserved-spans={report?.preservedSpanCount}
        data-rewritten-spans={rewritten}
        data-slot="gitsync-span-report"
      >
        {report ? (
          <>
            <span
              className={cn(
                rewritten > 0 && 'text-emerald-700 dark:text-emerald-300'
              )}
            >
              {formatSpanSummary(report)}
            </span>
            {report.blockIdTags > 0 && (
              <span className="text-destructive">
                {report.blockIdTags} {'<block id>'} tags
              </span>
            )}
            <span className="ms-auto">
              {report.lossless
                ? patched
                  ? `bytes ${patched.byteStart}..${patched.byteEnd}`
                  : 'byte-identical'
                : 'reserialized'}
            </span>
          </>
        ) : (
          <span>Span map unavailable for this file</span>
        )}
      </footer>
    </section>
  );
}

type DiffRow = Readonly<{
  changed?: WordRange;
  key: string;
  kind: 'add' | 'context' | 'del' | 'meta';
  line: string;
}>;

/** Finds the words that differ between two diff lines, or `null` when the whole line does. */
function diffLineWords(removedLine: string, addedLine: string) {
  const { added, removed } = diffWords(
    removedLine.slice(1),
    addedLine.slice(1)
  );
  // Ranges skip the leading `-` or `+` marker.
  const shift = ({ end, start }: WordRange): WordRange => ({
    end: end + 1,
    start: start + 1,
  });
  const isWholeLine =
    added.start === 0 &&
    added.end === addedLine.length - 1 &&
    removed.end === removedLine.length - 1;
  return isWholeLine ? null : { added: shift(added), removed: shift(removed) };
}

function buildDiffRows(diff: GitUnifiedDiff, filePath: string): DiffRow[] {
  const rows: DiffRow[] = [];
  const push = (kind: DiffRow['kind'], line: string, changed?: WordRange) => {
    rows.push({
      ...(changed ? { changed } : {}),
      key: `${rows.length}`,
      kind,
      line,
    });
  };
  push('meta', `--- a/${filePath}`);
  push('meta', `+++ b/${filePath}`);
  for (const { header, lines } of diff.hunks) {
    push('meta', header);
    let index = 0;
    while (index < lines.length) {
      let addStart = index;
      while (lines[addStart]?.startsWith('-')) addStart += 1;
      let end = addStart;
      while (lines[end]?.startsWith('+')) end += 1;
      if (end === index) {
        const line = lines[index];
        push(line.startsWith('\\') ? 'meta' : 'context', line);
        index += 1;
        continue;
      }
      const removed = lines.slice(index, addStart);
      const added = lines.slice(addStart, end);
      const words =
        removed.length === added.length
          ? removed.map((line, n) => diffLineWords(line, added[n]))
          : [];
      for (const [n, line] of removed.entries()) {
        push('del', line, words[n]?.removed);
      }
      for (const [n, line] of added.entries()) {
        push('add', line, words[n]?.added);
      }
      index = end;
    }
  }
  return rows;
}

function DiffLine({ changed, kind, line }: Omit<DiffRow, 'key'>) {
  if (kind === 'meta') {
    return (
      <span className="block px-3 text-muted-foreground" data-diff-line={kind}>
        {line}
      </span>
    );
  }
  const marker = line[0] ?? ' ';
  const body = line.slice(1);
  const bodyStart = changed ? Math.max(0, changed.start - 1) : 0;
  const bodyEnd = changed ? Math.max(0, changed.end - 1) : 0;
  return (
    <span
      className={cn(
        'grid grid-cols-[1rem_minmax(0,1fr)] gap-1.5 px-3',
        kind === 'add' && 'bg-emerald-500/8',
        kind === 'del' && 'bg-rose-500/8'
      )}
      data-diff-line={kind}
    >
      <span
        aria-hidden={marker === ' '}
        className={cn(
          'select-none',
          kind === 'add' && 'text-emerald-700 dark:text-emerald-300',
          kind === 'del' && 'text-rose-700 dark:text-rose-300',
          kind === 'context' && 'text-muted-foreground'
        )}
      >
        {marker}
      </span>
      <span className="min-w-0">
        {changed && bodyEnd > bodyStart ? (
          <>
            {body.slice(0, bodyStart)}
            <span
              className={cn(
                'rounded-xs box-decoration-clone px-0.5 font-medium',
                kind === 'add' ? 'bg-emerald-500/20' : 'bg-rose-500/20'
              )}
              data-diff-word=""
            >
              {body.slice(bodyStart, bodyEnd)}
            </span>
            {body.slice(bodyEnd)}
          </>
        ) : (
          body
        )}
      </span>
    </span>
  );
}

function CheckRow({
  label,
  tone,
  value,
}: Readonly<{
  label: string;
  tone?: 'fail' | 'pass';
  value: string;
}>) {
  return (
    <li className="flex items-center justify-between gap-2">
      <span>{label}</span>
      <span
        className={cn(
          'tabular-nums',
          tone === 'fail' && 'text-destructive',
          tone === 'pass' && 'text-emerald-700 dark:text-emerald-300'
        )}
      >
        {value}
      </span>
    </li>
  );
}

type GitSyncEditSession = Readonly<{
  frontmatterEdits: Readonly<Record<string, string>>;
  sourceKey: string;
  unitEdits: Readonly<Record<string, string>>;
  visualBaseSource: string;
}>;

function createSession(
  sourceKey: string,
  visualBaseSource: string
): GitSyncEditSession {
  return {
    frontmatterEdits: {},
    sourceKey,
    unitEdits: {},
    visualBaseSource,
  };
}

/**
 * Visual Git/MDX docs and living engineering RFC workbench.
 * Preserves untouched Markdown, YAML/TOML comments, reference links, and MDX islands byte-for-byte
 * while highlighting branch edits and showing a live minimal unified PR diff and pre-merge checks.
 */
export function GitSyncWorkbench({
  branch = 'gitsync/rfc-042-sync',
  defaultBranch = 'main',
  filePath = 'docs/rfcs/rfc-042-sync.mdx',
  initialSource,
  initialDraftSource = initialSource,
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
    () => createSession(initialSource, initialDraftSource)
  );
  const [editMode, setEditMode] =
    React.useState<Exclude<GitSyncViewMode, 'diff'>>('visual');
  const [previewing, setPreviewing] = React.useState(false);
  const [showFrontmatter, setShowFrontmatter] = React.useState(false);
  const viewMode: GitSyncViewMode = previewing ? 'diff' : editMode;

  const session =
    sessionState.sourceKey === initialSource
      ? sessionState
      : createSession(initialSource, initialDraftSource);
  const { frontmatterEdits, unitEdits, visualBaseSource } = session;

  const updateSession = React.useCallback(
    (updater: (prev: GitSyncEditSession) => GitSyncEditSession) => {
      setSessionState((prev) =>
        updater(
          prev.sourceKey === initialSource
            ? prev
            : createSession(initialSource, initialDraftSource)
        )
      );
    },
    [initialDraftSource, initialSource]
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
    const editedEntries = Object.entries(unitEdits);
    const hasFrontmatterEdits = Object.keys(frontmatterEdits).length > 0;
    if (editedEntries.length === 0 && !hasFrontmatterEdits) {
      return visualBaseSource;
    }
    const operations = editedEntries.map(([unitId, content]) => ({
      content,
      op: 'replace' as const,
      unitId,
    }));
    const res = patchGitSourceDocument(visualParsed, {
      expectedBaseSha256: visualParsed.baseSourceSha256,
      filePath,
      ...(hasFrontmatterEdits
        ? { frontmatterPatch: { set: frontmatterEdits } }
        : {}),
      ...(operations.length > 0 ? { operations } : {}),
    });
    return res.ok ? res.content : visualBaseSource;
  }, [filePath, frontmatterEdits, unitEdits, visualBaseSource, visualParsed]);

  const prevEmittedSourceRef = React.useRef(initialDraftSource);
  React.useEffect(() => {
    if (currentSource !== prevEmittedSourceRef.current) {
      prevEmittedSourceRef.current = currentSource;
      onSourceChange?.(currentSource);
    }
  }, [currentSource, onSourceChange]);

  const openEditor = (nextMode: typeof editMode) => {
    setEditMode(nextMode);
    setPreviewing(false);
  };

  const handleShortcutToggle = React.useEffectEvent((event: KeyboardEvent) => {
    if (
      (event.metaKey || event.ctrlKey) &&
      event.shiftKey &&
      typeof event.key === 'string' &&
      event.key.toLowerCase() === 's'
    ) {
      event.preventDefault();
      openEditor(viewMode === 'source' ? 'visual' : 'source');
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

  const visibleUnits = React.useMemo(() => {
    const baseRaws = pairEntries(
      baseParsed.units.map((unit) => unit.raw),
      visualParsed.units.map((unit) => unit.raw)
    );
    return visualParsed.units.flatMap((unit, index) =>
      unit.editable ? [{ baseRaw: baseRaws[index] ?? '', unit }] : []
    );
  }, [baseParsed.units, visualParsed.units]);

  const preservedIslands = React.useMemo(
    () =>
      visualParsed.units.filter(
        (unit) => !unit.editable && unit.kind !== 'frontmatter'
      ),
    [visualParsed.units]
  );

  const reviewUnitId = review
    ? visibleUnits.find(({ unit }) => unit.raw.includes(review.phrase))?.unit.id
    : undefined;

  const spanBase = React.useMemo(
    () => createGitSyncSpanBase(baseSource),
    [baseSource]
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
          ? { ...prev, unitEdits: mapped }
          : createSession(prev.sourceKey, text)
      );
    },
    [filePath, frontmatterEdits, updateSession, visualParsed]
  );

  const presetApplied =
    rawEditPreset !== undefined && currentSource.includes(rawEditPreset.to);
  const rawPreset =
    rawEditPreset &&
    (presetApplied || currentSource.includes(rawEditPreset.from))
      ? {
          applied: presetApplied,
          label: presetApplied
            ? (rawEditPreset.revertLabel ?? 'Revert edit')
            : rawEditPreset.label,
          nextText: presetApplied
            ? currentSource.replace(rawEditPreset.to, () => rawEditPreset.from)
            : currentSource.replace(rawEditPreset.from, () => rawEditPreset.to),
        }
      : null;

  const frontmatterFields = React.useMemo(
    () =>
      parsed.frontmatter ? parseFrontmatterFields(parsed.frontmatter) : [],
    [parsed.frontmatter]
  );

  const liveDiff = React.useMemo(
    () => computeUnifiedDiff(baseSource, currentSource, { filePath }),
    [baseSource, currentSource, filePath]
  );

  const diffRows = React.useMemo(
    () => buildDiffRows(liveDiff, filePath),
    [filePath, liveDiff]
  );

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

  const handleFrontmatterUpdate = (key: string, nextValue: string) => {
    updateSession((prev) => ({
      ...prev,
      frontmatterEdits: { ...prev.frontmatterEdits, [key]: nextValue },
    }));
  };

  const handleUnitChange = React.useCallback(
    (unitId: string, nextRaw: string) => {
      const baseUnit = visualParsed.units.find((u) => u.id === unitId);
      updateSession((prev) => {
        if (baseUnit && nextRaw === baseUnit.raw) {
          if (!(unitId in prev.unitEdits)) return prev;
          const rest = { ...prev.unitEdits };
          delete rest[unitId];
          return { ...prev, unitEdits: rest };
        }
        if (prev.unitEdits[unitId] === nextRaw) return prev;
        return {
          ...prev,
          unitEdits: { ...prev.unitEdits, [unitId]: nextRaw },
        };
      });
    },
    [updateSession, visualParsed.units]
  );

  const handlePreviewPr = () => {
    setPreviewing(true);
    onSubmitPr?.({
      branch,
      content: currentSource,
      diff: liveDiff,
      filePath,
      repoName,
    });
  };

  const hasChanges = currentSource !== baseSource;

  const frontmatterComments = parsed.frontmatter
    ? parsed.frontmatter.raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith('#'))
    : [];

  const titleField = frontmatterFields.find((f) => f.key === 'title');
  const statusField = frontmatterFields.find((f) => f.key === 'status');
  const ownerField = frontmatterFields.find((f) => f.key === 'owner');

  const islandKinds = new Set(preservedIslands.map((unit) => unit.kind));
  const preservedLabel = [
    ...(frontmatterFields.length > 0 ? ['frontmatter'] : []),
    ...(islandKinds.has('mdx-esm') || islandKinds.has('mdx-jsx')
      ? ['MDX']
      : []),
    ...(islandKinds.has('html-comment') ? ['HTML comments'] : []),
    ...(islandKinds.has('markdown') ? ['source-only Markdown'] : []),
    ...(islandKinds.has('reference-defs') ? ['reference links'] : []),
  ]
    .join(', ')
    .replace(/, (?=[^,]*$)/, ' & ');

  return (
    <div
      className="flex flex-col gap-3 rounded-xl border bg-background p-3 shadow-xs sm:gap-4 sm:p-4"
      data-slot="gitsync-workbench"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b pb-3">
        <div className="flex min-w-0 items-center gap-2 text-xs sm:text-sm">
          <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
            <FileCodeIcon className="size-4 shrink-0 text-muted-foreground" />
            <MiddleTruncate>{filePath}</MiddleTruncate>
          </span>
          <Badge className="min-w-0 shrink font-normal" variant="secondary">
            <GitBranchIcon className="hidden shrink-0 sm:block" />
            <MiddleTruncate>{branch}</MiddleTruncate>
          </Badge>
          <span className="hidden shrink-0 items-center gap-1 text-xs text-muted-foreground sm:inline-flex">
            <LockIcon className="size-3" />
            PR into {defaultBranch}
          </span>
        </div>

        <div className="flex w-full items-center justify-between gap-2 sm:w-auto">
          <div
            aria-label="Editor view"
            className="inline-flex h-8 items-center rounded-lg border bg-muted/40 p-0.5"
            role="tablist"
          >
            <Button
              aria-selected={viewMode === 'visual'}
              className="h-full gap-1.5 px-2.5 text-xs"
              onClick={() => openEditor('visual')}
              role="tab"
              size="sm"
              type="button"
              variant={viewMode === 'visual' ? 'secondary' : 'ghost'}
            >
              <EyeIcon className="hidden size-3.5 sm:block" />
              Visual
            </Button>
            <Button
              aria-selected={viewMode === 'source'}
              className="h-full gap-1.5 px-2.5 text-xs"
              onClick={() => openEditor('source')}
              role="tab"
              size="sm"
              type="button"
              variant={viewMode === 'source' ? 'secondary' : 'ghost'}
            >
              <Code2Icon className="hidden size-3.5 sm:block" />
              Source
            </Button>
          </div>

          {viewMode === 'diff' ? (
            <Button
              className="h-8 min-w-36 justify-center text-xs"
              data-gitsync-action="back-to-editing"
              onClick={() => setPreviewing(false)}
              size="sm"
              type="button"
              variant="outline"
            >
              <ArrowLeftIcon className="size-3.5" />
              Back to editing
            </Button>
          ) : (
            <Button
              className="h-8 min-w-36 justify-center px-2.5 text-xs sm:px-3"
              data-gitsync-action="preview-pr"
              disabled={!hasChanges || !preMergeClear}
              onClick={handlePreviewPr}
              size="sm"
              type="button"
            >
              {hasChanges ? (
                <>
                  Preview PR
                  <span className="font-mono text-primary-foreground/75">
                    +{liveDiff.addedLines}/-{liveDiff.removedLines}
                  </span>
                </>
              ) : (
                'No changes'
              )}
            </Button>
          )}
        </div>
      </div>

      {/* The document canvas leads; the checks rail drops below while the split view needs the width */}
      <div
        className={cn(
          'grid gap-5',
          viewMode !== 'source' && 'lg:grid-cols-[minmax(0,1fr)_260px]'
        )}
      >
        <div
          className={cn(
            'grid min-w-0 gap-4',
            viewMode === 'source' && 'lg:grid-cols-2 lg:items-start'
          )}
        >
          <div className="flex min-w-0 flex-col gap-3">
            {viewMode !== 'diff' && (
              <>
                {preservedLabel && (
                  <div
                    className="overflow-hidden rounded-lg border bg-muted/20"
                    data-slot="gitsync-frontmatter"
                  >
                    <button
                      aria-expanded={showFrontmatter}
                      className={cn(
                        'flex w-full items-center gap-2 px-3 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/40',
                        showFrontmatter ? 'h-10 border-b' : 'h-[39px]'
                      )}
                      onClick={() => setShowFrontmatter((v) => !v)}
                      type="button"
                    >
                      <ChevronRightIcon
                        className={cn(
                          'size-3.5 shrink-0 transition-transform',
                          showFrontmatter && 'rotate-90'
                        )}
                      />
                      <span className="truncate font-medium text-foreground first-letter:uppercase">
                        {preservedLabel}
                      </span>
                      <span className="ms-auto hidden shrink-0 sm:inline">
                        {frontmatterComments.length > 0
                          ? 'YAML comments · exact bytes'
                          : 'Exact bytes kept'}
                      </span>
                    </button>
                    {showFrontmatter && (
                      <div className="flex flex-col gap-3 p-3">
                        {frontmatterComments.length > 0 && (
                          <div
                            className="rounded-md border border-dashed bg-background px-3 py-2"
                            data-slot="gitsync-yaml-comments"
                          >
                            <div className="mb-1 flex items-center justify-between gap-2">
                              <span className="text-xs font-medium text-muted-foreground">
                                YAML comment
                              </span>
                              <Badge className="text-xs" variant="outline">
                                Exact bytes kept
                              </Badge>
                            </div>
                            <pre className="font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-muted-foreground">
                              {frontmatterComments.join('\n')}
                            </pre>
                          </div>
                        )}
                        {frontmatterFields.length > 0 && (
                          <div className="grid gap-2 sm:grid-cols-3">
                            {frontmatterFields.map((field) => (
                              <label
                                className={cn(
                                  'flex flex-col gap-1 text-xs',
                                  (field.key === 'title' ||
                                    field.value.length > 24) &&
                                    'sm:col-span-3'
                                )}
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

                {titleField?.value && (
                  <div
                    className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 px-3 pt-1"
                    data-slot="gitsync-doc-header"
                  >
                    <h1 className="text-2xl leading-tight font-semibold tracking-tight text-balance">
                      {titleField.value.replace(/(?<=\w)-(?=\w)/g, '\u2011')}
                    </h1>
                    {(statusField?.value || ownerField?.value) && (
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        {statusField?.value && (
                          <Badge className="font-normal" variant="secondary">
                            {statusField.value}
                          </Badge>
                        )}
                        {ownerField?.value && (
                          <span className="font-mono">{ownerField.value}</span>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <UserDirectoryProvider initialUsers={review?.users ?? {}}>
                  <div
                    className="flex flex-col gap-1 [&_h2]:text-xl"
                    data-slot="gitsync-units"
                  >
                    {visibleUnits.map(({ baseRaw, unit }) => (
                      <EditableMarkdownUnitEditor
                        baseRaw={baseRaw}
                        currentValue={unitEdits[unit.id] ?? unit.raw}
                        dialect={visualParsed.dialect}
                        // The highlight reads the default-branch text at mount.
                        key={`${unit.id}:${baseRaw}`}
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
                <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span>
                    {repoName} · {branch}
                  </span>
                  {spanReport?.patched && (
                    <span className="font-mono">
                      bytes {spanReport.patched.byteStart}..
                      {spanReport.patched.byteEnd}
                    </span>
                  )}
                </div>
                {hasChanges ? (
                  <pre className="overflow-hidden rounded-md border bg-background py-2 font-mono text-xs leading-5 break-words whitespace-pre-wrap">
                    {diffRows.map(({ key, ...row }) => (
                      <DiffLine key={key} {...row} />
                    ))}
                  </pre>
                ) : (
                  <p className="py-8 text-center text-sm text-muted-foreground">
                    No pending changes yet. Edit any paragraph, frontmatter
                    field, or checklist item to preview a surgical Git PR diff.
                  </p>
                )}
              </div>
            )}
          </div>

          {viewMode === 'source' && (
            <RawSpanPane
              dialect={parsed.dialect}
              onChange={handleRawEdit}
              preset={rawPreset}
              report={spanReport}
              scrollToTop={showFrontmatter}
              value={currentSource}
            />
          )}
        </div>

        <aside className="min-w-0">
          <div
            className="rounded-lg border bg-muted/15 p-3"
            data-slot="gitsync-checks-panel"
          >
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold">Pre-PR Checks</span>
              {preMergeClear ? (
                <span className="inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-300">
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

            <ul
              className={cn(
                'flex flex-col gap-1.5 text-xs text-muted-foreground',
                viewMode === 'source' && 'sm:flex-row sm:flex-wrap sm:gap-x-6'
              )}
            >
              <CheckRow
                label="Secrets scan"
                tone={secretScan.ok ? 'pass' : 'fail'}
                value={
                  secretScan.ok
                    ? 'Pass'
                    : `${secretScan.findings.length} blocked`
                }
              />
              <CheckRow
                label="Visibility & redaction"
                tone={redactionViolations.length === 0 ? 'pass' : 'fail'}
                value={
                  redactionViolations.length === 0
                    ? 'Public safe'
                    : `${redactionViolations.length} blocked`
                }
              />
              <CheckRow
                label="Relative links & anchors"
                tone={linkValidation.ok ? 'pass' : 'fail'}
                value={
                  linkValidation.ok
                    ? `${linkValidation.checkedLinks} valid`
                    : `${linkValidation.issues.length} broken`
                }
              />
              <CheckRow
                label="Span patch"
                value={
                  spanReport ? formatSpanSummary(spanReport) : 'Unavailable'
                }
              />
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

            {viewMode === 'diff' && hasChanges && preMergeClear && (
              <div className="mt-3 flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                <CheckIcon className="size-3.5 shrink-0" />
                <span>
                  Surgical PR ready (+{liveDiff.addedLines}/-
                  {liveDiff.removedLines} lines)
                </span>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
