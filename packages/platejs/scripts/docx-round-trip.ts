/**
 * Property-based formal check for direct OOXML DOCX export -> import round-trips.
 *
 * Verifies six invariants over fast-check generated Plate documents with DOM
 * globals (`DOMParser`, `HTMLElement`, `Node`) explicitly disabled:
 *   1. Strict round-trip & idempotency (`exportDocx -> importDocx` lossless,
 *      preserving text/structure, and round 1 === round 2).
 *   2. Node/server safety (zero DOM global access during export and import).
 *   3. Comment round-trip (body text, author, threading, resolved state, anchor).
 *   4. Authored review round-trip (`proposed` and `accepted` parity after import).
 *   5. Loss-policy honesty (omitting a used plugin fails `reject` and warns `allow`).
 *   6. Retained-source safety (exported packages pass passive source eligibility).
 */
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import fc from 'fast-check';
import { docxRule, schemaContribution } from 'platejs';

import {
  authoredChanges,
  AuthoredPlugin,
  authoredPropose,
  openAuthored,
  projectAuthoredDocument,
  saveAuthored,
} from '../src/authored';
import {
  type DocumentJSON,
  type Editor,
  type EditorState,
  type NodeJSON,
  type NodeKey,
  type Plugin,
  type Point,
  type Props,
  type Span,
  type Transaction,
  deleteRange,
  elementOf,
  insertText,
  isElementNode,
  isTextNode,
  merge,
  move,
  point,
  removeNode,
  replace,
  setMark,
  setProps,
  span,
  split,
  unwrap,
  valueOf,
  widthOf,
  wrap,
} from '../src/core';
import { exportDocx } from '../src/docx/export/lib/exportDocx';
import { renderLatexToOmml } from '../src/docx/export/lib/mathOmml';
import { checkDocxOutput } from '../src/docx/export/lib/outputSafety';
import { importDocx } from '../src/docx/import/lib/importDocx';
import {
  fromDocxComments,
  toDocxComments,
} from '../src/docx/internal/docxComments';
import {
  DEFAULT_DOCX_IMPORT_LIMITS,
  readBoundedDocxPackage,
  writeDocxPackage,
} from '../src/docx/internal/docxPackage';
import {
  REVIEW_PART_NAMESPACE,
  reviewBindingBookmarks,
  reviewBindingFingerprints,
  reviewPackageKeys,
} from '../src/docx/internal/reviewPart';
import { findDocxSourceViolations } from '../src/docx/internal/source';
import type { DocxComment } from '../src/docx/internal/types';
import { ommlElementToTex } from '../src/docx/internal/wordMath';
import {
  parseXmlTree,
  xmlElements,
  xmlTextContent,
} from '../src/docx/internal/xmlTree';
import { CommentsPlugin, encodeCommentAnchor } from '../src/features/comments';
import { FieldPlugin } from '../src/features/field';
import {
  FootnoteDefinitionPlugin,
  FootnotePlugin,
} from '../src/features/footnote';
import { LockPlugin } from '../src/features/lock';
import { EquationPlugin, InlineEquationPlugin } from '../src/features/math';
import { ImagePlugin } from '../src/features/media';
import { MentionPlugin } from '../src/features/mention';
import { TablePlugin } from '../src/features/table';
import { TocPlugin } from '../src/features/toc';
import {
  PaginationPlugin,
  paginationGetPage,
  paginationSetPage,
} from '../src/pagination';
import {
  BlockquotePlugin,
  BoldPlugin,
  CodeBlockPlugin,
  CodePlugin,
  FontBackgroundColorPlugin,
  FontColorPlugin,
  FontSizePlugin,
  HeadingPlugin,
  HighlightPlugin,
  HorizontalRulePlugin,
  IndentPlugin,
  ItalicPlugin,
  KbdPlugin,
  LineHeightPlugin,
  LinkPlugin,
  ListPlugin,
  PageFlowPlugin,
  ParagraphPlugin,
  ScriptPlugin,
  StrikethroughPlugin,
  TextAlignPlugin,
  UnderlinePlugin,
  createEditor,
  definePlugin,
  type Value,
} from '../src/subpaths/root';

type DocxCommentThreadRecord = ReturnType<typeof fromDocxComments>[number];

const FULL_PLUGINS = [
  ParagraphPlugin,
  HeadingPlugin,
  BlockquotePlugin,
  CodeBlockPlugin,
  HorizontalRulePlugin,
  ImagePlugin,
  BoldPlugin,
  ItalicPlugin,
  UnderlinePlugin,
  StrikethroughPlugin,
  CodePlugin,
  KbdPlugin,
  ScriptPlugin,
  HighlightPlugin,
  FontColorPlugin,
  FontBackgroundColorPlugin,
  LineHeightPlugin,
  TextAlignPlugin,
  IndentPlugin,
  ListPlugin,
  LinkPlugin,
  TablePlugin,
  TocPlugin,
  EquationPlugin,
  InlineEquationPlugin,
  FootnotePlugin,
  FootnoteDefinitionPlugin,
] as const;

const REVIEW_PLUGINS = [...FULL_PLUGINS, AuthoredPlugin] as const;

type PathPoint = Readonly<{
  offset: number;
  path: readonly number[];
  root?: string;
}>;
type PathRange = Readonly<{
  anchor: PathPoint;
  focus: PathPoint;
}>;

const normalizeRoot = (root?: string): string | undefined =>
  root === undefined || root === '' || root === 'main' ? undefined : root;

const rootChildrenOf = (
  doc: DocumentJSON,
  root?: string
): readonly NodeJSON[] => {
  const norm = normalizeRoot(root);
  return norm ? (doc.roots?.[norm] ?? []) : doc.children;
};

const resolvePathNode = (
  state: EditorState,
  path: readonly number[],
  root?: string
): Readonly<{
  at: number;
  end: number;
  key?: NodeKey;
  node: NodeJSON;
}> => {
  const norm = normalizeRoot(root);
  const docJson = state.doc.toJSON();
  let list = rootChildrenOf(docJson, norm);
  let pos = 0;
  let current: NodeJSON | null = null;
  let curAt = 0;
  for (let depth = 0; depth < path.length; depth += 1) {
    let idx = path[depth];
    if (list.length === 0 && idx === 0 && depth === path.length - 1) {
      return { at: pos, end: pos, node: { text: '' } };
    }
    if (idx >= list.length && list.length === 1 && isElementNode(list[0])) {
      idx = 0;
    }
    if (idx < 0 || idx >= list.length) {
      throw new Error(
        `resolvePathNode: index ${idx} out of bounds (len ${list.length}) at path ${JSON.stringify(path)} root=${norm ?? 'main'}`
      );
    }
    for (let i = 0; i < idx; i += 1) {
      pos += widthOf(state, list[i]);
    }
    current = list[idx];
    curAt = pos;
    if (depth < path.length - 1) {
      if (!isElementNode(current)) {
        throw new Error(`resolvePathNode: non-element at depth ${depth}`);
      }
      if (state.schema.nodes[current.type]?.void) {
        return { at: curAt, end: curAt + 1, node: current };
      }
      pos += 1;
      list = current.children;
    }
  }
  if (!current) throw new Error('resolvePathNode: empty path');
  const end = curAt + widthOf(state, current);
  let key: NodeKey | undefined;
  if (isElementNode(current)) {
    for (const [k, p] of state.doc.nodes(
      span(curAt, Math.min(end, curAt + 1), norm)
    )) {
      if (p.pos === curAt) {
        key = k;
        break;
      }
    }
  }
  return { at: curAt, end, key, node: current };
};

const resolvePathPoint = (state: EditorState, pt: PathPoint): Point => {
  const norm = normalizeRoot(pt.root);
  const info = resolvePathNode(state, pt.path, norm);
  if (isTextNode(info.node)) {
    return point(Math.min(info.at + pt.offset, info.end), norm);
  }
  if (state.schema.nodes[info.node.type]?.void) {
    return point(info.at, norm);
  }
  return point(Math.min(info.at + 1 + pt.offset, info.end - 1), norm);
};

const resolvePathSpan = (state: EditorState, range: PathRange): Span => ({
  anchor: resolvePathPoint(state, range.anchor),
  focus: resolvePathPoint(state, range.focus),
});

const resolvePathInsertPoint = (
  state: EditorState,
  path: readonly number[],
  root?: string
): Point => {
  const norm = normalizeRoot(root);
  const docJson = state.doc.toJSON();
  let list = rootChildrenOf(docJson, norm);
  let pos = 0;
  for (let depth = 0; depth < path.length - 1; depth += 1) {
    const idx = path[depth];
    for (let i = 0; i < idx; i += 1) {
      pos += widthOf(state, list[i]);
    }
    const parent = list[idx];
    if (!parent || !isElementNode(parent)) {
      throw new Error(
        `resolvePathInsertPoint: missing element at depth ${depth}`
      );
    }
    pos += 1;
    list = parent.children;
  }
  const lastIdx = path.at(-1) ?? 0;
  const bound = Math.min(lastIdx, list.length);
  for (let i = 0; i < bound; i += 1) {
    pos += widthOf(state, list[i]);
  }
  return point(pos, norm);
};

const pathInsertText = (
  tx: Transaction,
  text: string,
  at: PathPoint | PathRange
): void => {
  const target: Span =
    'anchor' in at
      ? resolvePathSpan(tx.state, at)
      : (() => {
          const p = resolvePathPoint(tx.state, at);
          return span(p.pos, p.pos, p.root);
        })();
  insertText(tx, text, target);
};

const pathDelete = (tx: Transaction, at: PathRange): void => {
  deleteRange(tx, resolvePathSpan(tx.state, at));
};

const pathSetProps = (
  tx: Transaction,
  props: Props,
  at: readonly number[] | PathRange,
  root?: string
): void => {
  if (!Array.isArray(at)) {
    const target = resolvePathSpan(tx.state, at as PathRange);
    for (const [k, v] of Object.entries(props)) {
      setMark(tx, k, v, target);
    }
    return;
  }
  const info = resolvePathNode(tx.state, at, root);
  if (isTextNode(info.node)) {
    const target = span(info.at, info.end, normalizeRoot(root));
    for (const [k, v] of Object.entries(props)) {
      setMark(tx, k, v, target);
    }
    return;
  }
  if (!info.key) {
    throw new Error(`pathSetProps: missing NodeKey at ${JSON.stringify(at)}`);
  }
  setProps(tx, info.key, props);
};

const pathInsertNode = (
  tx: Transaction,
  nodes: NodeJSON | readonly NodeJSON[],
  at: readonly number[],
  root?: string
): void => {
  const p = resolvePathInsertPoint(tx.state, at, root);
  const list = Array.isArray(nodes) ? nodes : [nodes];
  replace(tx, p.pos, p.pos, p.root, list, 'fit');
};

const pathRemoveNode = (
  tx: Transaction,
  at: readonly number[],
  root?: string
): void => {
  const info = resolvePathNode(tx.state, at, root);
  if (info.key) {
    removeNode(tx, info.key);
    return;
  }
  replace(tx, info.at, info.end, normalizeRoot(root), [], 'fit');
};

const pathMoveNode = (
  tx: Transaction,
  at: readonly number[],
  to: readonly number[],
  root?: string
): void => {
  const info = resolvePathNode(tx.state, at, root);
  if (!info.key) {
    throw new Error(`pathMoveNode: missing NodeKey at ${JSON.stringify(at)}`);
  }
  const dest = resolvePathInsertPoint(tx.state, to, root);
  move(tx, info.key, dest);
};

const pathSplit = (tx: Transaction, at: PathPoint): void => {
  const p = resolvePathPoint(tx.state, at);
  split(tx, {}, span(p.pos, p.pos, p.root));
};

const pathMerge = (
  tx: Transaction,
  at: readonly number[],
  root?: string
): void => {
  const info = resolvePathNode(tx.state, at, root);
  const block = info.key ? elementOf(tx, info.key) : null;
  if (!block) {
    throw new Error(`pathMerge: missing block at ${JSON.stringify(at)}`);
  }
  merge(tx, block, -1);
};

const pathWrap = (
  tx: Transaction,
  shell: Readonly<{ type: string }> & Props,
  at: readonly number[] | PathRange,
  root?: string
): void => {
  const target: Span = Array.isArray(at)
    ? (() => {
        const info = resolvePathNode(tx.state, at, root);
        return span(
          info.at + 1,
          Math.max(info.at + 1, info.end - 1),
          normalizeRoot(root)
        );
      })()
    : resolvePathSpan(tx.state, at as PathRange);
  wrap(tx, shell, target);
};

const pathUnwrap = (
  tx: Transaction,
  at: readonly number[],
  root?: string
): void => {
  const info = resolvePathNode(tx.state, at, root);
  if (!info.key) {
    throw new Error(`pathUnwrap: missing NodeKey at ${JSON.stringify(at)}`);
  }
  unwrap(tx, info.key);
};

const proposeOn = (
  editor: Editor,
  run: (tx: Transaction) => void,
  opts?: Readonly<{ changeId?: string }>
): void => {
  const res = authoredPropose(editor, run, {
    ...(opts?.changeId ? { id: opts.changeId } : {}),
    lens: { kind: 'proposed' },
  });
  if (res.status === 'refused') {
    throw new Error(`authoredPropose refused: ${res.code}`);
  }
};

const forkAuthorEditor = (
  source: Editor,
  userId: string,
  plugins: readonly Plugin[] = [...FULL_PLUGINS]
): Editor =>
  openAuthored(
    { ...saveAuthored(source), userId },
    { plugins: plugins.filter((p) => p !== AuthoredPlugin) }
  );

const projectDoc = (
  source: Editor | DocumentJSON,
  projection: 'accepted' | 'proposed',
  plugins: readonly Plugin[] = [...REVIEW_PLUGINS]
): Readonly<{ document: DocumentJSON }> => {
  const which = projection === 'proposed' ? 'accepted' : 'original';
  if ('doc' in source && typeof source.update === 'function') {
    return { document: projectAuthoredDocument(source, which) };
  }
  const ed = createEditor({
    initialValue: source as DocumentJSON,
    plugins: [...plugins],
  });
  try {
    return { document: projectAuthoredDocument(ed, which) };
  } finally {
    ed.destroy();
  }
};

const DEFAULT_SEED = 20_261_129;

const parseArgs = (argv: readonly string[]) => {
  let deep = false;
  let runs: number | undefined;
  let seed = DEFAULT_SEED;
  let part: string | undefined;

  for (const arg of argv) {
    if (arg === '--deep') {
      deep = true;
    } else if (arg === '--light') {
      deep = false;
    } else if (arg.startsWith('--seed=')) {
      const parsed = Number.parseInt(arg.slice('--seed='.length), 10);

      if (!Number.isFinite(parsed)) {
        console.error(`Invalid --seed flag: ${arg}`);
        process.exit(2);
      }
      seed = parsed;
    } else if (arg.startsWith('--runs=')) {
      const parsed = Number.parseInt(arg.slice('--runs='.length), 10);

      if (!Number.isFinite(parsed) || parsed < 1) {
        console.error(`Invalid --runs flag: ${arg}`);
        process.exit(2);
      }
      runs = parsed;
    } else if (arg.startsWith('--part=')) {
      part = arg.slice('--part='.length);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(2);
    }
  }

  return {
    deep,
    part,
    runs: runs ?? (deep ? 100 : 40),
    seed,
  };
};

// Safe printable words + XML-special characters (`& < > " '`) without leading/trailing whitespace ambiguity
const WORD_POOL = [
  'Alpha',
  'Beta',
  'Gamma',
  'Delta',
  'Plate',
  'OOXML',
  'A&B',
  'x<y',
  'm>n',
  '"quoted"',
  "it's",
  'café',
  '日本語',
] as const;

const COLORS = ['#cc0000', '#0066cc', '#228833'] as const;
const BG_COLORS = ['#ffeeaa', '#ddeeff'] as const;
const LATEX_EXPRESSIONS = [
  'x^2 + y^2 = z^2',
  '\\frac{a}{b}',
  '\\alpha + \\beta',
  '\\sqrt{2}',
] as const;
const SAFE_URLS = [
  'https://platejs.org/',
  'https://example.com/docs?a=1&b=2',
] as const;

const textWordArb = fc
  .array(fc.constantFrom(...WORD_POOL), { maxLength: 3, minLength: 1 })
  .map((words) => words.join(' '));

const marksArb = fc.record(
  {
    backgroundColor: fc.option(fc.constantFrom(...BG_COLORS), {
      nil: undefined,
    }),
    bold: fc.option(fc.constant(true), { nil: undefined }),
    code: fc.option(fc.constant(true), { nil: undefined }),
    color: fc.option(fc.constantFrom(...COLORS), { nil: undefined }),
    highlight: fc.option(fc.constant(true), { nil: undefined }),
    italic: fc.option(fc.constant(true), { nil: undefined }),
    kbd: fc.option(fc.constant(true), { nil: undefined }),
    script: fc.option(fc.constantFrom('sub', 'sup'), {
      nil: undefined,
    }),
    strikethrough: fc.option(fc.constant(true), { nil: undefined }),
    underline: fc.option(fc.constant(true), { nil: undefined }),
  },
  { requiredKeys: [] }
);

const textLeafArb = fc.tuple(textWordArb, marksArb).map(([text, rawMarks]) => {
  const leaf: Record<string, unknown> = { text };

  if (rawMarks.bold) leaf.bold = true;
  if (rawMarks.italic) leaf.italic = true;
  if (rawMarks.underline) leaf.underline = true;
  if (rawMarks.strikethrough) leaf.strikethrough = true;
  if (rawMarks.code) leaf.code = true;
  if (rawMarks.kbd) leaf.kbd = true;
  if (rawMarks.script) leaf.script = rawMarks.script;
  // Avoid combining highlight + backgroundColor on the same leaf (both map to Word shading/highlight).
  if (rawMarks.highlight) {
    leaf.highlight = true;
  } else if (rawMarks.backgroundColor) {
    leaf.backgroundColor = rawMarks.backgroundColor;
  }
  if (rawMarks.color) leaf.color = rawMarks.color;

  return leaf as NodeJSON;
});

const linkInlineArb: fc.Arbitrary<NodeJSON> = fc
  .tuple(fc.constantFrom(...SAFE_URLS), textWordArb)
  .map(([url, label]) => ({
    children: [{ text: label }],
    type: 'link',
    url,
  }));

const inlineEquationArb: fc.Arbitrary<NodeJSON> = fc
  .constantFrom(...LATEX_EXPRESSIONS)
  .map((latex) => ({
    children: [{ text: '' }],
    latex,
    type: 'inlineEquation',
  }));

const paragraphChildrenArb = (allowSpecialInlines: boolean) => {
  const itemArb = allowSpecialInlines
    ? fc.oneof(
        { arbitrary: textLeafArb, weight: 5 },
        { arbitrary: linkInlineArb, weight: 2 },
        { arbitrary: inlineEquationArb, weight: 1 }
      )
    : textLeafArb;

  return fc.array(itemArb, { maxLength: 3, minLength: 1 }).map((items) => {
    // Separate adjacent leaves with a space so coalesced text keeps distinct words.
    const out: NodeJSON[] = [];

    items.forEach((item, index) => {
      if (index > 0) out.push({ text: ' ' });
      out.push(item);
    });

    return out;
  });
};

const alignArb = fc.option(fc.constantFrom('center', 'justify', 'right'), {
  nil: undefined,
});

const lineHeightArb = fc.option(fc.constantFrom(1, 1.25, 1.5, 2), {
  nil: undefined,
});

const indentArb = fc.option(fc.constantFrom(1, 2, 3), {
  nil: undefined,
});

const paragraphBlockArb = fc
  .tuple(paragraphChildrenArb(true), alignArb, lineHeightArb, indentArb)
  .map(([children, textAlign, lineHeight, indent]) => ({
    ...(indent ? { indent } : {}),
    ...(lineHeight ? { lineHeight } : {}),
    ...(textAlign ? { textAlign } : {}),
    children,
    type: 'paragraph',
  }));

const headingBlockArb = fc
  .tuple(
    fc.constantFrom(1, 2, 3),
    fc.array(textWordArb, { maxLength: 2, minLength: 1 })
  )
  .map(([level, words]) => ({
    children: [{ text: words.join(' ') }],
    level,
    type: 'heading',
  }));

const blockquoteBlockArb = fc
  .array(
    textWordArb.map((text) => ({ children: [{ text }], type: 'paragraph' })),
    { maxLength: 2, minLength: 1 }
  )
  .map((children) => ({
    children,
    type: 'blockquote',
  }));

const listBlockGroupArb: fc.Arbitrary<NodeJSON[]> = fc
  .tuple(
    fc.constantFrom('bulleted', 'numbered', 'task'),
    fc.array(
      fc.tuple(textWordArb, fc.integer({ max: 2, min: 1 }), fc.boolean()),
      { maxLength: 3, minLength: 1 }
    )
  )
  .map(([listType, items]) =>
    items.map(([text, indent, checked], index) => ({
      children: [{ text }],
      indent: index === 0 ? 1 : indent,
      ...(listType === 'task' ? { checked } : {}),
      listType,
      type: 'paragraph',
    }))
  );

const CELL_BORDER_STYLES = ['solid', 'dashed', 'dotted', 'double'] as const;

const cellBorderEdgeArb = fc.oneof(
  fc.constant({ style: 'none', width: 0 }),
  fc.record({
    color: fc.constantFrom('#112233', '#cc0000', '#336699'),
    style: fc.constantFrom(...CELL_BORDER_STYLES),
  }),
  fc.record({
    color: fc.constantFrom('#112233', '#cc0000', '#336699'),
    style: fc.constantFrom(...CELL_BORDER_STYLES),
    width: fc.constantFrom(1, 2, 3),
  })
);

const cellBordersArb = fc
  .record(
    {
      bottom: fc.option(cellBorderEdgeArb, { nil: undefined }),
      left: fc.option(cellBorderEdgeArb, { nil: undefined }),
      right: fc.option(cellBorderEdgeArb, { nil: undefined }),
      top: fc.option(cellBorderEdgeArb, { nil: undefined }),
    },
    { requiredKeys: [] }
  )
  .map((borders) => {
    const entries = Object.entries(borders).filter(
      ([, value]) => value !== undefined
    );

    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
  });

const tableBlockArb = fc
  .tuple(
    fc.integer({ max: 3, min: 1 }),
    fc.integer({ max: 3, min: 1 }),
    fc.boolean(),
    fc.boolean(),
    fc.boolean(),
    fc.option(fc.constantFrom(16, 36), { nil: undefined })
  )
  .chain(
    ([rowCount, colCount, mergeTop, includeWidths, hasHeaderRow, marginLeft]) =>
      fc
        .tuple(
          fc.array(textWordArb, {
            maxLength: rowCount * colCount,
            minLength: rowCount * colCount,
          }),
          fc.array(fc.option(fc.constantFrom(28, 42), { nil: undefined }), {
            maxLength: rowCount,
            minLength: rowCount,
          }),
          fc.array(
            fc.tuple(
              fc.option(fc.constantFrom(...BG_COLORS), { nil: undefined }),
              fc.option(cellBordersArb, { nil: undefined })
            ),
            {
              maxLength: rowCount * colCount,
              minLength: rowCount * colCount,
            }
          ),
          includeWidths
            ? fc.oneof(
                fc.array(fc.constantFrom(10, 20, 120, 240, 620, 1000), {
                  maxLength: colCount,
                  minLength: colCount,
                }),
                fc.array(fc.integer({ max: 300, min: 60 }), {
                  maxLength: colCount,
                  minLength: colCount,
                })
              )
            : fc.constant(undefined)
        )
        .map(([texts, rowHeights, cellStyles, columnWidths]) => {
          let cursor = 0;
          const nextCell = (header: boolean) => {
            const text = texts[cursor];
            const [backgroundColor, borders] = cellStyles[cursor];

            cursor += 1;

            return {
              ...(backgroundColor ? { backgroundColor } : {}),
              ...(borders ? { borders } : {}),
              children: [{ children: [{ text }], type: 'paragraph' }],
              ...(header ? { header: true } : {}),
              type: 'tableCell',
            };
          };
          const rows = Array.from({ length: rowCount }, (_, r) => {
            const cells: Array<Record<string, unknown>> = [];
            const header = r === 0 && hasHeaderRow;

            if (r === 0 && mergeTop && colCount >= 2) {
              cells.push({
                ...nextCell(header),
                colSpan: 2,
              });
              for (let c = 2; c < colCount; c += 1) {
                cells.push(nextCell(header));
              }
            } else {
              for (let c = 0; c < colCount; c += 1) {
                cells.push(nextCell(header));
              }
            }

            return {
              children: cells,
              ...(rowHeights[r] === undefined ? {} : { height: rowHeights[r] }),
              type: 'tableRow',
            };
          });

          return {
            children: rows,
            ...(columnWidths ? { columnWidths } : {}),
            ...(marginLeft === undefined ? {} : { marginLeft }),
            type: 'table',
          };
        })
  );

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

const codeBlockArb = fc
  .array(textWordArb, { maxLength: 3, minLength: 1 })
  .map((lines) => ({
    children: [{ text: lines.join('\n') }],
    type: 'codeBlock',
  }));

const imageBlockArb = fc
  .tuple(
    fc.option(textWordArb, { nil: undefined }),
    fc.constantFrom(64, 120, 240),
    fc.constantFrom(48, 80, 160)
  )
  .map(([alt, width, height]) => ({
    ...(alt ? { alt } : {}),
    children: [{ text: '' }],
    naturalHeight: height,
    naturalWidth: width,
    type: 'image',
    url: TINY_PNG_DATA_URL,
    width,
  }));

const blockEquationArb = fc.constantFrom(...LATEX_EXPRESSIONS).map((latex) => ({
  children: [{ text: '' }],
  latex,
  type: 'equation',
}));

const singleBlockArb: fc.Arbitrary<NodeJSON[]> = fc.oneof(
  { arbitrary: paragraphBlockArb.map((b): NodeJSON[] => [b]), weight: 5 },
  { arbitrary: headingBlockArb.map((b): NodeJSON[] => [b]), weight: 3 },
  { arbitrary: blockquoteBlockArb.map((b): NodeJSON[] => [b]), weight: 2 },
  { arbitrary: codeBlockArb.map((b): NodeJSON[] => [b]), weight: 2 },
  { arbitrary: imageBlockArb.map((b): NodeJSON[] => [b]), weight: 2 },
  { arbitrary: listBlockGroupArb, weight: 3 },
  {
    arbitrary: tableBlockArb.map((b): NodeJSON[] => [b as unknown as NodeJSON]),
    weight: 2,
  },
  {
    arbitrary: fc
      .constant(null)
      .map((): NodeJSON[] => [{ children: [{ text: '' }], type: 'toc' }]),
    weight: 1,
  },
  { arbitrary: blockEquationArb.map((b): NodeJSON[] => [b]), weight: 2 },
  {
    arbitrary: fc
      .constant(null)
      .map((): NodeJSON[] => [
        { children: [{ text: '' }], type: 'horizontalRule' },
      ]),
    weight: 1,
  }
);

const documentValueArb: fc.Arbitrary<Value> = fc
  .tuple(
    fc.array(singleBlockArb, { maxLength: 5, minLength: 1 }),
    fc.array(fc.tuple(textWordArb, fc.option(fc.constantFrom(...SAFE_URLS))), {
      maxLength: 2,
      minLength: 0,
    })
  )
  .map(([blockGroups, footnotes]) => {
    const blocks: NodeJSON[] = [];

    blockGroups.forEach((group, groupIndex) => {
      for (const item of group) {
        if ('listType' in item) {
          blocks.push({ ...item, listId: `list-${groupIndex}` });
        } else {
          blocks.push(item);
        }
      }
    });

    if (footnotes.length > 0) {
      const refChildren: NodeJSON[] = [{ text: 'Claim' }];
      const defs: NodeJSON[] = [];

      footnotes.forEach(([noteText, noteUrl], idx) => {
        const ref = String(idx + 1);

        refChildren.push(
          { children: [{ text: '' }], ref, type: 'footnoteReference' },
          { text: idx === footnotes.length - 1 ? '.' : ' ' }
        );
        defs.push({
          children: [
            {
              children: noteUrl
                ? [
                    { text: `${noteText} ` },
                    {
                      children: [{ text: 'source' }],
                      type: 'link',
                      url: noteUrl,
                    },
                  ]
                : [{ text: noteText }],
              type: 'paragraph',
            },
          ],
          ref,
          type: 'footnoteDefinition',
        });
      });
      blocks.push({ children: refChildren, type: 'paragraph' }, ...defs);
    }

    return blocks;
  });

const collectVisibleText = (nodes: readonly NodeJSON[]): string => {
  const parts: string[] = [];
  const walk = (items: readonly NodeJSON[]) => {
    for (const node of items) {
      if (isTextNode(node)) {
        parts.push(node.text);
      } else if (isElementNode(node)) {
        walk(node.children);
      }
    }
  };

  walk(nodes);

  return parts.join('').replaceAll(/\s+/g, ' ').trim();
};

const stripVolatileIds = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(stripVolatileIds);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};

    for (const [key, val] of Object.entries(value)) {
      if (key === 'id' || key === 'listId') continue;
      out[key] = stripVolatileIds(val);
    }

    return out;
  }

  return value;
};

const withDomDisabled = async <T>(fn: () => Promise<T>): Promise<T> => {
  const g = globalThis as Record<string, unknown>;
  const savedDomParser = g.DOMParser;
  const savedHtmlElement = g.HTMLElement;
  const savedNode = g.Node;
  const savedDocument = g.document;
  const savedWindow = g.window;

  g.DOMParser = undefined;
  g.HTMLElement = undefined;
  g.Node = undefined;
  g.document = undefined;
  g.window = undefined;
  try {
    return await fn();
  } finally {
    g.DOMParser = savedDomParser;
    g.HTMLElement = savedHtmlElement;
    g.Node = savedNode;
    g.document = savedDocument;
    g.window = savedWindow;
  }
};

const STYLED_TABLE_EXPORT_STYLES = {
  table: {
    borderColor: '#cccccc',
    cell: { align: 'left' as const },
    header: {
      backgroundColor: '#f5f5f5',
      bold: true,
    },
  },
} as const;

const checkRoundTripAndIdempotency = async (
  runs: number,
  seed: number
): Promise<number> => {
  let count = 0;

  await fc.assert(
    fc.asyncProperty(
      documentValueArb,
      fc.boolean(),
      async (initialValue, useTableHeaderStyles) => {
        count += 1;
        const styles = useTableHeaderStyles
          ? STYLED_TABLE_EXPORT_STYLES
          : undefined;
        const editor = createEditor({
          initialValue,
          plugins: [...FULL_PLUGINS],
        });

        const exported1 = await exportDocx(editor, {
          lossPolicy: 'reject',
          projection: 'proposed',
          ...(styles ? { styles } : {}),
        });

        if (!exported1.ok) {
          throw new Error(
            `exportDocx round 1 failed: ${JSON.stringify(exported1.diagnostics)}`
          );
        }

        // Property 6: exported package must pass passive source eligibility
        const pkg = await readBoundedDocxPackage(
          exported1.blob,
          DEFAULT_DOCX_IMPORT_LIMITS
        );
        const violations = findDocxSourceViolations(pkg);

        if (violations.length > 0) {
          throw new Error(
            `Source eligibility violations on exported DOCX: ${JSON.stringify(violations)}`
          );
        }

        const imported1 = await importDocx(exported1.blob, {
          lossPolicy: 'reject',
          plugins: [...FULL_PLUGINS],
          retainSource: true,
        });

        if (!imported1.ok) {
          throw new Error(
            `importDocx round 1 failed: ${JSON.stringify(imported1.diagnostics)}`
          );
        }
        if (!imported1.source) {
          throw new Error(
            'Expected non-null DocxSource when retainSource: true'
          );
        }
        if (
          useTableHeaderStyles &&
          imported1.diagnostics.some((d) => d.code === 'property-dropped')
        ) {
          throw new Error(
            `Unexpected property-dropped diagnostic with table header styles: ${JSON.stringify(imported1.diagnostics)}`
          );
        }
        if (
          useTableHeaderStyles &&
          JSON.stringify(imported1.document.children).includes('#f5f5f5')
        ) {
          throw new Error(
            `Header style backgroundColor leaked onto imported document: ${JSON.stringify(imported1.document.children)}`
          );
        }

        // Visible text must survive round 1
        const expectedText = collectVisibleText(valueOf(editor).children);
        const actualText1 = collectVisibleText(imported1.document.children);

        if (actualText1 !== expectedText) {
          throw new Error(
            `Text drift on round 1:\nexpected: ${JSON.stringify(expectedText)}\nactual:   ${JSON.stringify(actualText1)}`
          );
        }

        // Retained-source exact reuse & detached export checks on first 5 runs
        if (count <= 5) {
          const retainedEditor = createEditor({
            initialValue: imported1.document,
            plugins: [...FULL_PLUGINS],
          });
          const exactExport = await exportDocx(retainedEditor, {
            lossPolicy: 'reject',
            projection: 'review',
            source: imported1.source,
          });

          if (!exactExport.ok) {
            throw new Error(
              `Retained-source exact export failed: ${JSON.stringify(exactExport.diagnostics)}`
            );
          }
          const origBytes = new Uint8Array(await exported1.blob.arrayBuffer());
          const exactBytes = new Uint8Array(
            await exactExport.blob.arrayBuffer()
          );

          if (
            origBytes.byteLength !== exactBytes.byteLength ||
            origBytes.some((b, i) => b !== exactBytes[i])
          ) {
            throw new Error(
              'Expected unchanged retained-source review export to reuse exact package bytes.'
            );
          }

          const detachedExport = await exportDocx(imported1.document, {
            lossPolicy: 'reject',
            plugins: [...FULL_PLUGINS],
            projection: 'proposed',
            ...(styles ? { styles } : {}),
          });

          if (!detachedExport.ok) {
            throw new Error(
              `Detached exportDocx failed: ${JSON.stringify(detachedExport.diagnostics)}`
            );
          }
          const detachedImport = await importDocx(detachedExport.blob, {
            lossPolicy: 'reject',
            plugins: [...FULL_PLUGINS],
          });

          if (!detachedImport.ok) {
            throw new Error(
              `Detached export re-import failed: ${JSON.stringify(detachedImport.diagnostics)}`
            );
          }
          if (
            JSON.stringify(
              stripVolatileIds(detachedImport.document.children)
            ) !== JSON.stringify(stripVolatileIds(imported1.document.children))
          ) {
            throw new Error(
              'Detached exportDocx drifted from live exportDocx.'
            );
          }
        }
        imported1.source.dispose();

        // Idempotency: round 2 must match round 1 structurally
        const editor2 = createEditor({
          initialValue: imported1.document.children,
          plugins: [...FULL_PLUGINS],
        });
        const exported2 = await exportDocx(editor2, {
          lossPolicy: 'reject',
          projection: 'proposed',
          ...(styles ? { styles } : {}),
        });

        if (!exported2.ok) {
          throw new Error(
            `exportDocx round 2 failed: ${JSON.stringify(exported2.diagnostics)}`
          );
        }
        const imported2 = await importDocx(exported2.blob, {
          lossPolicy: 'reject',
          plugins: [...FULL_PLUGINS],
        });

        if (!imported2.ok) {
          throw new Error(
            `importDocx round 2 failed: ${JSON.stringify(imported2.diagnostics)}`
          );
        }

        const norm1 = JSON.stringify(
          stripVolatileIds(imported1.document.children)
        );
        const norm2 = JSON.stringify(
          stripVolatileIds(imported2.document.children)
        );

        if (norm1 !== norm2) {
          throw new Error(
            `Round-trip not idempotent:\nround 1: ${norm1}\nround 2: ${norm2}`
          );
        }
      }
    ),
    { numRuns: runs, seed }
  );

  return count;
};

const checkCommentsRoundTrip = async (
  runs: number,
  seed: number
): Promise<number> => {
  let count = 0;

  await fc.assert(
    fc.asyncProperty(
      fc.tuple(
        fc.array(textWordArb, { maxLength: 4, minLength: 2 }),
        textWordArb,
        textWordArb,
        fc.boolean()
      ),
      async ([words, commentText, replyText, resolved]) => {
        count += 1;
        const bodyText = words.join(' ');
        const start = words[0].length + 1;
        const end = Math.min(bodyText.length, start + words[1].length);
        const editor = createEditor({
          initialValue: [{ children: [{ text: bodyText }], type: 'paragraph' }],
          plugins: [...FULL_PLUGINS],
        });
        const comments: DocxComment[] = [
          {
            author: { initials: 'AL', name: 'Alice' },
            body: [{ children: [{ text: commentText }], type: 'paragraph' }],
            createdAt: '2026-11-29T10:00:00Z',
            durableId: '01234567',
            id: 'c1',
            parentId: null,
            resolved,
            target: {
              range: span(1 + start, 1 + end),
            },
          },
          {
            author: { initials: 'BO', name: 'Bob' },
            body: [{ children: [{ text: replyText }], type: 'paragraph' }],
            createdAt: '2026-11-29T10:05:00Z',
            durableId: '89ABCDEF',
            id: 'c2',
            parentId: 'c1',
            resolved: null,
            target: {
              range: span(1 + start, 1 + end),
            },
          },
        ];

        const exported = await exportDocx(editor, {
          comments,
          lossPolicy: 'reject',
          projection: 'proposed',
        });

        if (!exported.ok) {
          throw new Error(
            `Comment export failed: ${JSON.stringify(exported.diagnostics)}`
          );
        }
        const imported = await importDocx(exported.blob, {
          lossPolicy: 'reject',
          plugins: [...FULL_PLUGINS],
        });

        if (!imported.ok) {
          throw new Error(
            `Comment import failed: ${JSON.stringify(imported.diagnostics)}`
          );
        }
        if (imported.comments.length !== 2) {
          throw new Error(
            `Expected 2 comments, got ${imported.comments.length}`
          );
        }
        const [root, reply] = imported.comments;

        if (
          collectVisibleText(root.body) !== commentText ||
          collectVisibleText(reply.body) !== replyText ||
          root.resolved !== resolved ||
          reply.parentId !== root.id
        ) {
          throw new Error(
            `Comment metadata drift: ${JSON.stringify(imported.comments)}`
          );
        }
        if (
          !root.target ||
          root.target.range.anchor.pos !== 1 + start ||
          root.target.range.focus.pos !== 1 + end
        ) {
          throw new Error(
            `Comment anchor drift: expected ${1 + start}..${1 + end}, got ${JSON.stringify(root.target)}`
          );
        }

        // Verify CommentReference style definition & fromDocxComments -> toDocxComments round-trip
        if (count === 1) {
          const commentPkg = await readBoundedDocxPackage(
            exported.blob,
            DEFAULT_DOCX_IMPORT_LIMITS
          );
          const stylesEntry = commentPkg.entries.get('word/styles.xml');
          const stylesText = stylesEntry
            ? new TextDecoder().decode(stylesEntry)
            : '';

          if (!stylesText.includes('w:styleId="CommentReference"')) {
            throw new Error(
              'Expected word/styles.xml to define CommentReference when comments are exported.'
            );
          }

          const commentEditor = createEditor({
            initialValue: imported.document,
            plugins: [...FULL_PLUGINS, CommentsPlugin],
          });
          const adapted = fromDocxComments(commentEditor, imported.comments);

          if (adapted.imported !== 2 || adapted.skipped !== 0) {
            throw new Error(
              `Expected fromDocxComments to adopt 2 comments, got ${JSON.stringify(adapted)}`
            );
          }
          const reExportedComments = toDocxComments(commentEditor, {
            originals: adapted.originals,
            projection: 'proposed',
            threads: adapted.threads,
          });

          if (reExportedComments.comments.length !== 2) {
            throw new Error(
              `Expected toDocxComments to return 2 comments, got ${reExportedComments.comments.length}`
            );
          }
        }
      }
    ),
    { numRuns: Math.max(8, Math.floor(runs / 2)), seed: seed + 1 }
  );

  // Void-block comment anchors (horizontalRule, blockEquation, captionless image, toc)
  const voidCommentEditor = createEditor({
    initialValue: [
      { children: [{ text: 'Before' }], type: 'paragraph' },
      { children: [{ text: '' }], type: 'horizontalRule' },
      { children: [{ text: '' }], latex: 'a+b', type: 'equation' },
      {
        alt: 'Diagram',
        children: [{ text: '' }],
        naturalHeight: 16,
        naturalWidth: 16,
        type: 'image',
        url: TINY_PNG_DATA_URL,
        width: 16,
      },
      { children: [{ text: '' }], type: 'toc' },
      { children: [{ text: 'Section' }], level: 1, type: 'heading' },
    ],
    plugins: [...FULL_PLUGINS],
  });
  const voidRanges: readonly PathRange[] = [
    { anchor: { offset: 0, path: [0, 0] }, focus: { offset: 0, path: [1, 0] } },
    { anchor: { offset: 6, path: [0, 0] }, focus: { offset: 0, path: [1, 0] } },
    { anchor: { offset: 0, path: [1, 0] }, focus: { offset: 0, path: [2, 0] } },
    { anchor: { offset: 0, path: [2, 0] }, focus: { offset: 0, path: [3, 0] } },
    { anchor: { offset: 0, path: [3, 0] }, focus: { offset: 0, path: [4, 0] } },
    { anchor: { offset: 0, path: [4, 0] }, focus: { offset: 7, path: [5, 0] } },
  ];
  const voidComments: DocxComment[] = voidRanges.map((range, index) => ({
    author: { initials: 'AL', name: 'Alice' },
    body: [
      { children: [{ text: `Void note ${index + 1}` }], type: 'paragraph' },
    ],
    createdAt: '2026-12-01T10:00:00Z',
    durableId: null,
    id: `void-${index + 1}`,
    parentId: null,
    resolved: false,
    target: { range: resolvePathSpan(voidCommentEditor.state, range) },
  }));
  const voidExport = await exportDocx(voidCommentEditor, {
    comments: voidComments,
    lossPolicy: 'reject',
    projection: 'proposed',
  });

  if (!voidExport.ok) {
    throw new Error(
      `Void-block comment export failed: ${JSON.stringify(voidExport.diagnostics)}`
    );
  }
  const voidImport = await importDocx(voidExport.blob, {
    lossPolicy: 'reject',
    plugins: [...FULL_PLUGINS],
  });

  if (!voidImport.ok || voidImport.comments.length !== voidRanges.length) {
    throw new Error(
      `Expected ${voidRanges.length} void-block comments after round-trip, got ok=${voidImport.ok}, count=${voidImport.ok ? voidImport.comments.length : 0}, diagnostics=${JSON.stringify(voidImport.diagnostics)}`
    );
  }

  return count + 1;
};

const checkAuthoredReviewRoundTrip = async (
  runs: number,
  seed: number
): Promise<number> => {
  let count = 0;

  await fc.assert(
    fc.asyncProperty(
      fc.tuple(
        fc.constantFrom('Hello world', 'Plate editor', 'Direct OOXML'),
        fc.constantFrom('new ', 'bold ', 'fast '),
        fc.boolean()
      ),
      async ([baseText, insertedText, makeBold]) => {
        count += 1;
        const editor = createEditor({
          initialValue: [{ children: [{ text: baseText }], type: 'paragraph' }],
          plugins: [...REVIEW_PLUGINS],
          userId: 'alice',
        });
        const splitOffset = baseText.indexOf(' ') + 1;

        proposeOn(editor, (tx) => {
          pathInsertText(tx, insertedText, {
            anchor: { offset: splitOffset, path: [0, 0] },
            focus: { offset: baseText.length, path: [0, 0] },
          });
        });
        if (makeBold) {
          proposeOn(editor, (tx) => {
            pathSetProps(
              tx,
              { bold: true },
              {
                anchor: { offset: 0, path: [0, 0] },
                focus: { offset: splitOffset - 1, path: [0, 0] },
              }
            );
          });
        }

        const expectedAccepted = collectVisibleText(
          projectDoc(editor, 'accepted').document.children
        );
        const expectedProposed = collectVisibleText(
          projectDoc(editor, 'proposed').document.children
        );

        const exported = await exportDocx(editor, {
          lossPolicy: 'reject',
          projection: 'review',
        });

        if (!exported.ok) {
          throw new Error(
            `Review export failed: ${JSON.stringify(exported.diagnostics)}`
          );
        }

        const imported = await importDocx(exported.blob, {
          lossPolicy: 'reject',
          plugins: [...REVIEW_PLUGINS],
        });

        if (!imported.ok) {
          throw new Error(
            `Review import failed: ${JSON.stringify(imported.diagnostics)}`
          );
        }

        const actualAccepted = collectVisibleText(
          projectDoc(imported.document, 'accepted').document.children
        );
        const actualProposed = collectVisibleText(
          projectDoc(imported.document, 'proposed').document.children
        );

        if (
          actualAccepted !== expectedAccepted ||
          actualProposed !== expectedProposed
        ) {
          throw new Error(
            `Review projection drift:\naccepted: ${expectedAccepted} vs ${actualAccepted}\nproposed: ${expectedProposed} vs ${actualProposed}`
          );
        }

        // Accepted projection export must drop pending insertions/changes cleanly.
        if (count === 1) {
          const acceptedExport = await exportDocx(editor, {
            lossPolicy: 'reject',
            projection: 'accepted',
          });

          if (!acceptedExport.ok) {
            throw new Error(
              `Accepted projection export failed: ${JSON.stringify(acceptedExport.diagnostics)}`
            );
          }
          const acceptedImport = await importDocx(acceptedExport.blob, {
            lossPolicy: 'reject',
            plugins: [...REVIEW_PLUGINS],
          });

          if (!acceptedImport.ok) {
            throw new Error(
              `Accepted projection re-import failed: ${JSON.stringify(acceptedImport.diagnostics)}`
            );
          }
          const acceptedText = collectVisibleText(
            acceptedImport.document.children
          );

          if (acceptedText !== expectedAccepted) {
            throw new Error(
              `Accepted export text drift: expected ${JSON.stringify(expectedAccepted)}, got ${JSON.stringify(acceptedText)}`
            );
          }
        }
      }
    ),
    { numRuns: Math.max(8, Math.floor(runs / 2)), seed: seed + 2 }
  );

  return count;
};

const checkLossPolicyHonesty = async (): Promise<number> => {
  const cases: ReadonlyArray<
    Readonly<{
      expectedCode?:
        | 'property-dropped'
        | 'resource-omitted'
        | 'unsupported-content';
      expectedFeature: string;
      name: string;
      omittedPlugins: readonly unknown[];
      value: Value;
    }>
  > = [
    {
      expectedFeature: 'code-block',
      name: 'missing codeBlock plugin',
      omittedPlugins: [ParagraphPlugin],
      value: [
        {
          children: [{ text: 'const x = 1;' }],
          type: 'codeBlock',
        },
      ],
    },
    {
      expectedCode: 'resource-omitted',
      expectedFeature: 'image',
      name: 'missing image plugin',
      omittedPlugins: [ParagraphPlugin],
      value: [
        {
          alt: 'Sample',
          children: [{ text: '' }],
          naturalHeight: 48,
          naturalWidth: 64,
          type: 'image',
          url: TINY_PNG_DATA_URL,
          width: 64,
        },
      ],
    },
    {
      expectedFeature: 'footnote',
      name: 'missing footnote plugin',
      omittedPlugins: [ParagraphPlugin],
      value: [
        {
          children: [
            { text: 'Body' },
            { children: [{ text: '' }], ref: '1', type: 'footnoteReference' },
          ],
          type: 'paragraph',
        },
        {
          children: [{ children: [{ text: 'Note' }], type: 'paragraph' }],
          ref: '1',
          type: 'footnoteDefinition',
        },
      ],
    },
    {
      expectedFeature: 'link',
      name: 'missing link plugin',
      omittedPlugins: [ParagraphPlugin],
      value: [
        {
          children: [
            {
              children: [{ text: 'Plate' }],
              type: 'link',
              url: 'https://platejs.org/',
            },
          ],
          type: 'paragraph',
        },
      ],
    },
    {
      expectedFeature: 'table',
      name: 'missing table plugin',
      omittedPlugins: [ParagraphPlugin],
      value: [
        {
          children: [
            {
              children: [
                {
                  children: [
                    { children: [{ text: 'Cell' }], type: 'paragraph' },
                  ],
                  type: 'tableCell',
                },
              ],
              type: 'tableRow',
            },
          ],
          type: 'table',
        },
      ],
    },
    {
      expectedFeature: 'heading',
      name: 'missing heading plugin',
      omittedPlugins: [ParagraphPlugin],
      value: [{ children: [{ text: 'Title' }], level: 1, type: 'heading' }],
    },
    {
      expectedFeature: 'quote',
      name: 'missing blockquote plugin',
      omittedPlugins: [ParagraphPlugin],
      value: [
        {
          children: [{ children: [{ text: 'Quoted' }], type: 'paragraph' }],
          type: 'blockquote',
        },
      ],
    },
    {
      expectedFeature: 'horizontal-rule',
      name: 'missing horizontalRule plugin',
      omittedPlugins: [ParagraphPlugin],
      value: [
        { children: [{ text: 'Above' }], type: 'paragraph' },
        { children: [{ text: '' }], type: 'horizontalRule' },
        { children: [{ text: 'Below' }], type: 'paragraph' },
      ],
    },
    {
      expectedFeature: 'toc',
      name: 'missing toc plugin',
      omittedPlugins: [ParagraphPlugin, HeadingPlugin],
      value: [
        { children: [{ text: '' }], type: 'toc' },
        { children: [{ text: 'Section' }], level: 1, type: 'heading' },
      ],
    },
    {
      expectedCode: 'property-dropped',
      expectedFeature: 'line-height',
      name: 'missing lineHeight plugin',
      omittedPlugins: [ParagraphPlugin],
      value: [
        { children: [{ text: 'Spaced' }], lineHeight: 1.5, type: 'paragraph' },
      ],
    },
    {
      expectedCode: 'property-dropped',
      expectedFeature: 'indent',
      name: 'missing indent plugin',
      omittedPlugins: [ParagraphPlugin],
      value: [
        { children: [{ text: 'Indented' }], indent: 2, type: 'paragraph' },
      ],
    },
  ];

  for (const item of cases) {
    const editor = createEditor({
      initialValue: item.value,
      plugins: [...FULL_PLUGINS],
    });
    const exported = await exportDocx(editor, {
      lossPolicy: 'reject',
      projection: 'proposed',
    });

    if (!exported.ok) {
      throw new Error(
        `Loss honesty setup export failed (${item.name}): ${JSON.stringify(exported.diagnostics)}`
      );
    }

    const expectedCode = item.expectedCode ?? 'unsupported-content';

    if (expectedCode !== 'property-dropped') {
      const rejected = await importDocx(exported.blob, {
        lossPolicy: 'reject',
        plugins: item.omittedPlugins as typeof FULL_PLUGINS,
      });

      if (rejected.ok) {
        throw new Error(
          `Expected lossPolicy: 'reject' to refuse ${item.name}, but import succeeded`
        );
      }
    }

    const allowed = await importDocx(exported.blob, {
      lossPolicy: 'allow',
      plugins: item.omittedPlugins as typeof FULL_PLUGINS,
    });

    if (!allowed.ok) {
      throw new Error(
        `Expected lossPolicy: 'allow' to succeed for ${item.name}: ${JSON.stringify(allowed.diagnostics)}`
      );
    }
    const matching = allowed.diagnostics.some(
      (d) =>
        d.code === expectedCode &&
        d.feature === item.expectedFeature &&
        d.impact === 'lossy'
    );

    if (!matching) {
      throw new Error(
        `Expected lossy ${expectedCode} diagnostic for feature '${item.expectedFeature}' (${item.name}), got: ${JSON.stringify(allowed.diagnostics)}`
      );
    }
  }

  // Unresolved footnoteReference must fail reject and report lossy under allow.
  const unresolvedFootnoteBlob = await writeDocxPackage(
    new Map([
      [
        '[Content_Types].xml',
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>',
      ],
      [
        '_rels/.rels',
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      ],
      [
        'word/document.xml',
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Body</w:t></w:r><w:r><w:footnoteReference w:id="99"/></w:r></w:p></w:body></w:document>',
      ],
    ])
  );
  const unresolvedStrict = await importDocx(unresolvedFootnoteBlob, {
    lossPolicy: 'reject',
    plugins: [...FULL_PLUGINS],
  });

  if (unresolvedStrict.ok) {
    throw new Error(
      'Expected unresolved footnoteReference to fail lossPolicy: reject.'
    );
  }
  const unresolvedAllowed = await importDocx(unresolvedFootnoteBlob, {
    lossPolicy: 'allow',
    plugins: [...FULL_PLUGINS],
  });

  if (
    !unresolvedAllowed.ok ||
    !unresolvedAllowed.diagnostics.some(
      (d) =>
        d.code === 'unsupported-content' &&
        d.feature === 'footnote' &&
        d.impact === 'lossy'
    )
  ) {
    throw new Error(
      `Expected lossy footnote diagnostic for unresolved footnoteReference, got: ${JSON.stringify(unresolvedAllowed.diagnostics)}`
    );
  }

  // Duplicate ROOT_PARTS singleton must fail source eligibility.
  const duplicateRootBlob = await writeDocxPackage(
    new Map([
      [
        '[Content_Types].xml',
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/core2.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>',
      ],
      [
        '_rels/.rels',
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core2.xml"/></Relationships>',
      ],
      [
        'word/document.xml',
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p></w:body></w:document>',
      ],
      [
        'docProps/core.xml',
        '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"/>',
      ],
      [
        'docProps/core2.xml',
        '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"/>',
      ],
    ])
  );
  const duplicateRootPkg = await readBoundedDocxPackage(
    duplicateRootBlob,
    DEFAULT_DOCX_IMPORT_LIMITS
  );

  if (
    !findDocxSourceViolations(duplicateRootPkg).some(
      (v) => v.feature === 'relationship' && v.part === '_rels/.rels'
    )
  ) {
    throw new Error(
      'Expected duplicate ROOT_PARTS core-properties to fail source eligibility.'
    );
  }

  // 1. Duplicate ZIP part names (case-insensitive OPC collision) must fail closed.
  const dupZipWriter = new ZipWriter(new BlobWriter('application/zip'), {
    useWebWorkers: false,
  });
  const baseCt =
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>';
  const baseRels =
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
  const baseDoc =
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>First</w:t></w:r></w:p></w:body></w:document>';

  await dupZipWriter.add('[Content_Types].xml', new TextReader(baseCt));
  await dupZipWriter.add('_rels/.rels', new TextReader(baseRels));
  await dupZipWriter.add('word/document.xml', new TextReader(baseDoc));
  await dupZipWriter.add(
    'word/Document.xml',
    new TextReader(baseDoc.replace('First', 'Second'))
  );
  const dupZipBlob = await dupZipWriter.close();
  const dupZipImport = await importDocx(dupZipBlob, {
    lossPolicy: 'allow',
    plugins: [...FULL_PLUGINS],
  });

  if (
    dupZipImport.ok ||
    !dupZipImport.diagnostics.some((d) => d.code === 'invalid-package')
  ) {
    throw new Error(
      `Expected duplicate ZIP part names to fail with invalid-package, got: ${JSON.stringify(dupZipImport)}`
    );
  }

  // 2. Unresolved <w:hyperlink> must fail lossPolicy: reject and warn under allow.
  const brokenLinkBlob = await writeDocxPackage(
    new Map([
      ['[Content_Types].xml', baseCt],
      ['_rels/.rels', baseRels],
      [
        'word/document.xml',
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:hyperlink r:id="rIdMissing"><w:r><w:t>Broken</w:t></w:r></w:hyperlink></w:p></w:body></w:document>',
      ],
    ])
  );
  const brokenLinkStrict = await importDocx(brokenLinkBlob, {
    lossPolicy: 'reject',
    plugins: [...FULL_PLUGINS],
  });

  if (brokenLinkStrict.ok) {
    throw new Error(
      'Expected unresolved w:hyperlink to fail lossPolicy: reject.'
    );
  }
  const brokenLinkAllowed = await importDocx(brokenLinkBlob, {
    lossPolicy: 'allow',
    plugins: [...FULL_PLUGINS],
  });

  if (
    !brokenLinkAllowed.ok ||
    !brokenLinkAllowed.diagnostics.some(
      (d) =>
        d.code === 'unsupported-content' &&
        d.feature === 'link' &&
        d.impact === 'lossy'
    )
  ) {
    throw new Error(
      `Expected lossy link diagnostic for unresolved w:hyperlink, got: ${JSON.stringify(brokenLinkAllowed.diagnostics)}`
    );
  }

  // 3. Tampered customXml review part (block split, void injection, multi-part) must be rejected.
  const reviewPlugins = [...FULL_PLUGINS, AuthoredPlugin] as const;
  const reviewEditor = createEditor({
    initialValue: {
      children: [{ children: [{ text: 'ab' }], type: 'paragraph' }],
    },
    plugins: [...reviewPlugins],
    userId: 'alice',
  });
  proposeOn(reviewEditor, (tx) => {
    pathSetProps(
      tx,
      { backgroundColor: '#ddeeff', code: true, color: '#ff0000' },
      {
        anchor: { offset: 0, path: [0, 0] },
        focus: { offset: 2, path: [0, 0] },
      }
    );
  });

  const richReviewExport = await exportDocx(reviewEditor, {
    projection: 'review',
  });

  if (!richReviewExport.ok) {
    throw new Error(
      `Rich review export failed: ${JSON.stringify(richReviewExport.diagnostics)}`
    );
  }
  const richReviewPkg = await readBoundedDocxPackage(
    richReviewExport.blob,
    DEFAULT_DOCX_IMPORT_LIMITS
  );
  const richDocXml = new TextDecoder().decode(
    richReviewPkg.entries.get('word/document.xml')
  );

  // 4. Unified w:rPrChange must carry accepted formatting (no proposed color/bg/code).
  const rPrChangeMatch = /<w:rPrChange[^>]*>([\s\S]*?)<\/w:rPrChange>/.exec(
    richDocXml
  );

  if (!rPrChangeMatch) {
    throw new Error(
      'Expected rich format suggestion to emit w:rPrChange in word/document.xml.'
    );
  }
  if (
    rPrChangeMatch[1].includes('FF0000') ||
    rPrChangeMatch[1].includes('DDEEFF') ||
    rPrChangeMatch[1].includes('HTMLCode')
  ) {
    throw new Error(
      `Expected w:rPrChange/w:rPr to carry accepted marks, not proposed marks: ${rPrChangeMatch[1]}`
    );
  }

  const reviewItemKey = [...richReviewPkg.entries.keys()].find((k) =>
    /^customXml\/item\d+\.xml$/i.test(k)
  );

  if (!reviewItemKey) {
    throw new Error('Expected customXml review part on review export.');
  }
  const originalReviewXml = new TextDecoder().decode(
    richReviewPkg.entries.get(reviewItemKey)
  );
  const reviewDoc = parseXmlTree(originalReviewXml);
  const wrapReviewXml = (json: string) =>
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><${reviewDoc.root.name} xmlns="${reviewDoc.root.uri}">${json.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</${reviewDoc.root.name}>`;
  const parsedReviewPayload = JSON.parse(xmlTextContent(reviewDoc.root)) as {
    bindings: Array<{ name: string; nodes: Value }>;
    records?: Record<string, unknown>;
    version: number;
  };

  // 3a. Block split ("ab" -> ["a", "b"]) must not restore tampered blocks.
  const splitPayload = structuredClone(parsedReviewPayload);

  splitPayload.bindings[0].nodes = [
    { children: [{ text: 'a' }], type: 'paragraph' },
    { children: [{ text: 'b' }], type: 'paragraph' },
  ];
  const splitEntries = new Map(richReviewPkg.entries);

  splitEntries.set(
    reviewItemKey,
    new TextEncoder().encode(wrapReviewXml(JSON.stringify(splitPayload)))
  );
  const splitImport = await importDocx(await writeDocxPackage(splitEntries), {
    lossPolicy: 'allow',
    plugins: [...reviewPlugins],
  });

  if (!splitImport.ok || splitImport.document.children.length !== 1) {
    throw new Error(
      `Expected block-split tampered review part to be rejected, got ${splitImport.ok ? splitImport.document.children.length : 'error'} blocks.`
    );
  }

  // 3b. Void element injection (horizontalRule) must not restore tampered blocks.
  const voidPayload = structuredClone(parsedReviewPayload);

  voidPayload.bindings[0].nodes = [
    ...voidPayload.bindings[0].nodes,
    { children: [{ text: '' }], type: 'horizontalRule' },
  ];
  const voidEntries = new Map(richReviewPkg.entries);

  voidEntries.set(
    reviewItemKey,
    new TextEncoder().encode(wrapReviewXml(JSON.stringify(voidPayload)))
  );
  const voidImport = await importDocx(await writeDocxPackage(voidEntries), {
    lossPolicy: 'allow',
    plugins: [...reviewPlugins],
  });

  if (
    !voidImport.ok ||
    voidImport.document.children.some(
      (node) => isElementNode(node) && node.type === 'horizontalRule'
    )
  ) {
    throw new Error(
      'Expected void-injected tampered review part to be rejected.'
    );
  }

  // 3c. Multiple REVIEW_PART_NAMESPACE customXml parts must fail closed.
  const multiEntries = new Map(richReviewPkg.entries);

  multiEntries.set(
    'customXml/item2.xml',
    new TextEncoder().encode(originalReviewXml)
  );
  const multiImport = await importDocx(await writeDocxPackage(multiEntries), {
    lossPolicy: 'allow',
    plugins: [...reviewPlugins],
  });

  if (
    !multiImport.ok ||
    !multiImport.diagnostics.some((d) => d.feature === 'authored-review')
  ) {
    throw new Error(
      `Expected duplicate review parts to report authored-review fallback diagnostic, got: ${JSON.stringify(multiImport.ok ? multiImport.diagnostics : multiImport)}`
    );
  }

  // 5. Wide table w:tcW scaling and highlight + backgroundColor non-conflict.
  const layoutEditor = createEditor({
    initialValue: {
      children: [
        {
          children: [
            {
              backgroundColor: '#ddeeff',
              highlight: true,
              text: 'Both fills',
            },
          ],
          type: 'paragraph',
        },
        {
          children: [
            {
              children: [
                {
                  children: [{ children: [{ text: 'L' }], type: 'paragraph' }],
                  type: 'tableCell',
                },
                {
                  children: [{ children: [{ text: 'R' }], type: 'paragraph' }],
                  type: 'tableCell',
                },
              ],
              type: 'tableRow',
            },
          ],
          columnWidths: [600, 600],
          type: 'table',
        },
      ],
    },
    plugins: [...FULL_PLUGINS],
  });
  const layoutExport = await exportDocx(layoutEditor, {
    projection: 'proposed',
  });

  if (!layoutExport.ok) {
    throw new Error(
      `Layout export failed: ${JSON.stringify(layoutExport.diagnostics)}`
    );
  }
  const layoutPkg = await readBoundedDocxPackage(
    layoutExport.blob,
    DEFAULT_DOCX_IMPORT_LIMITS
  );
  const layoutXml = new TextDecoder().decode(
    layoutPkg.entries.get('word/document.xml')
  );

  if (layoutXml.includes('<w:highlight')) {
    throw new Error(
      'Expected highlight + backgroundColor run to omit conflicting w:highlight.'
    );
  }
  const gridCols = [...layoutXml.matchAll(/<w:gridCol w:w="(\d+)"/g)].map((m) =>
    Number(m[1])
  );
  const tcWidths = [...layoutXml.matchAll(/<w:tcW w:w="(\d+)"/g)].map((m) =>
    Number(m[1])
  );

  if (
    gridCols.length !== 2 ||
    tcWidths.length !== 2 ||
    tcWidths[0] > gridCols[0] ||
    tcWidths[1] > gridCols[1]
  ) {
    throw new Error(
      `Expected scaled w:tcW <= w:gridCol, got gridCols=${JSON.stringify(gridCols)} tcWidths=${JSON.stringify(tcWidths)}`
    );
  }

  // 6. Edited source-preservation round-trip.
  const sourceBaseBlob = await writeDocxPackage(
    new Map([
      [
        '[Content_Types].xml',
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>',
      ],
      ['_rels/.rels', baseRels],
      [
        'word/_rels/document.xml.rels',
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdH1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>',
      ],
      [
        'word/header1.xml',
        '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Header</w:t></w:r></w:p></w:hdr>',
      ],
      [
        'word/document.xml',
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Original</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rIdH1"/></w:sectPr></w:body></w:document>',
      ],
    ])
  );
  const retainedImport = await importDocx(sourceBaseBlob, {
    lossPolicy: 'allow',
    plugins: [...FULL_PLUGINS],
    retainSource: true,
  });

  if (!retainedImport.ok || !retainedImport.source) {
    throw new Error(
      `Expected retained source import to succeed with non-null source: ${JSON.stringify(retainedImport)}`
    );
  }
  const editedEditor = createEditor({
    initialValue: {
      children: [{ children: [{ text: 'Edited' }], type: 'paragraph' }],
    },
    plugins: [...FULL_PLUGINS],
  });
  const overlaidExport = await exportDocx(editedEditor, {
    lossPolicy: 'allow',
    projection: 'review',
    source: retainedImport.source,
  });

  retainedImport.source.dispose();
  retainedImport.source.dispose();
  if (!overlaidExport.ok) {
    throw new Error(
      `Edited source-preservation export failed: ${JSON.stringify(overlaidExport.diagnostics)}`
    );
  }
  const overlaidPkg = await readBoundedDocxPackage(
    overlaidExport.blob,
    DEFAULT_DOCX_IMPORT_LIMITS
  );

  if (
    !overlaidPkg.entries.has('word/header1.xml') ||
    !new TextDecoder()
      .decode(overlaidPkg.entries.get('word/document.xml'))
      .includes('Edited')
  ) {
    throw new Error(
      'Expected edited source-preservation export to preserve header1.xml and emit edited body.'
    );
  }

  // 7. Detached exportDocx(document, { plugins }) + export lossPolicy honesty.
  const UnmappedWidgetPlugin = definePlugin({
    key: 'unmappedWidget',
    build() {
      return [
        schemaContribution({ element: { void: 'block' } }, 'unmappedWidget'),
      ];
    },
  });
  const detachedDoc = {
    children: [{ children: [{ text: 'Detached body' }], type: 'paragraph' }],
  };
  const detachedExport = await exportDocx(detachedDoc, {
    plugins: [...FULL_PLUGINS],
    projection: 'proposed',
  });

  if (!detachedExport.ok) {
    throw new Error(
      `Detached export failed: ${JSON.stringify(detachedExport.diagnostics)}`
    );
  }
  const detachedReimport = await importDocx(detachedExport.blob, {
    plugins: [...FULL_PLUGINS],
  });

  if (
    !detachedReimport.ok ||
    collectVisibleText(detachedReimport.document.children) !== 'Detached body'
  ) {
    throw new Error('Detached export round-trip failed to preserve text.');
  }
  const unmappedReject = await exportDocx(
    { children: [{ children: [{ text: '' }], type: 'unmappedWidget' }] },
    {
      lossPolicy: 'reject',
      plugins: [...FULL_PLUGINS, UnmappedWidgetPlugin],
      projection: 'proposed',
    }
  );

  if (unmappedReject.ok) {
    throw new Error(
      'Expected exportDocx lossPolicy: reject to fail on unmapped plugin.'
    );
  }
  const unmappedAllow = await exportDocx(
    { children: [{ children: [{ text: '' }], type: 'unmappedWidget' }] },
    {
      lossPolicy: 'allow',
      plugins: [...FULL_PLUGINS, UnmappedWidgetPlugin],
      projection: 'proposed',
    }
  );

  if (!unmappedAllow.ok) {
    throw new Error(
      `Expected exportDocx lossPolicy: allow to succeed on unmapped plugin: ${JSON.stringify(unmappedAllow.diagnostics)}`
    );
  }

  // 8. Full toDocxComments -> exportDocx -> importDocx -> fromDocxComments + empty-message omittedCount.
  const commentEditor = createEditor({
    initialValue: {
      children: [{ children: [{ text: 'Annotated line' }], type: 'paragraph' }],
    },
    plugins: [...FULL_PLUGINS, CommentsPlugin],
  });
  const seededComments = fromDocxComments(commentEditor, [
    {
      author: { name: 'Alice' },
      body: [{ children: [{ text: 'Looks good' }], type: 'paragraph' }],
      createdAt: '2026-12-01T00:00:00.000Z',
      durableId: null,
      id: 'c1',
      parentId: null,
      resolved: false,
      target: {
        range: span(1, 10),
      },
    },
  ]);

  const adapterOut = toDocxComments(commentEditor, {
    getAuthor: (id) => ({ name: id }),
    originals: seededComments.originals,
    projection: 'proposed',
    threads: seededComments.threads,
  });

  if (adapterOut.comments.length !== 1 || adapterOut.omittedCount !== 0) {
    throw new Error(
      `Expected 1 emitted comment and 0 omitted, got comments=${adapterOut.comments.length} omitted=${adapterOut.omittedCount}`
    );
  }
  const commentExport = await exportDocx(commentEditor, {
    comments: adapterOut.comments,
    projection: 'proposed',
  });

  if (!commentExport.ok) {
    throw new Error(
      `Comment adapter export failed: ${JSON.stringify(commentExport.diagnostics)}`
    );
  }
  const commentReimport = await importDocx(commentExport.blob, {
    plugins: [...FULL_PLUGINS, CommentsPlugin],
  });

  if (!commentReimport.ok || commentReimport.comments.length !== 1) {
    throw new Error('Comment adapter round-trip failed.');
  }
  const commentTargetEditor = createEditor({
    initialValue: commentReimport.document,
    plugins: [...FULL_PLUGINS, CommentsPlugin],
  });
  const adaptedBack = fromDocxComments(
    commentTargetEditor,
    commentReimport.comments
  );

  if (adaptedBack.threads.length !== 1) {
    throw new Error(
      `Expected fromDocxComments to produce 1 thread, got ${adaptedBack.threads.length}`
    );
  }

  // 9. Math, bidiVisual="0", numStyleLink basedOn, and codeBlock indent fixes.
  const accDoc = parseXmlTree(
    '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:acc><m:accPr><m:chr m:val="^"/></m:accPr><m:e><m:r><m:t>x</m:t></m:r></m:e></m:acc></m:oMath>'
  );
  const accUnknown: string[] = [];
  const accResult = ommlElementToTex(accDoc.root, (name) =>
    accUnknown.push(name)
  );

  if (accResult.tex !== '\\hat{x}' || accUnknown.length > 0) {
    throw new Error(
      `Expected non-combining ^ accent to decode as \\hat{x}, got ${JSON.stringify(accResult)} unknown=${JSON.stringify(accUnknown)}`
    );
  }
  const nestedRevDoc = parseXmlTree(
    '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:del><w:ins><m:r><m:t>x</m:t></m:r></w:ins></w:del><m:r><m:t>y</m:t></m:r></m:oMath>'
  );
  const nestedRevResult = ommlElementToTex(nestedRevDoc.root, () => {});

  if (nestedRevResult.flattenedRevisions !== 1) {
    throw new Error(
      `Expected nested revision inside w:del to count as 1, got ${nestedRevResult.flattenedRevisions}`
    );
  }
  const matrixOmml = await renderLatexToOmml(
    '\\begin{matrix}1&2\\\\3&4\\end{matrix}',
    'block'
  );

  if (!matrixOmml.fallback) {
    throw new Error(
      'Expected unsupported matrix OMML conversion to return fallback: true.'
    );
  }
  const edgeBlob = await writeDocxPackage(
    new Map([
      ['[Content_Types].xml', baseCt],
      ['_rels/.rels', baseRels],
      [
        'word/_rels/document.xml.rels',
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdN" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
      ],
      [
        'word/styles.xml',
        '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="BaseList"><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style><w:style w:type="paragraph" w:styleId="ChildList"><w:basedOn w:val="BaseList"/></w:style><w:style w:type="paragraph" w:styleId="HTMLPreformatted"><w:name w:val="HTML Preformatted"/></w:style></w:styles>',
      ],
      [
        'word/numbering.xml',
        '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum><w:abstractNum w:abstractNumId="1"><w:numStyleLink w:val="ChildList"/></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>',
      ],
      [
        'word/document.xml',
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>Bullet</w:t></w:r></w:p><w:p><w:pPr><w:pStyle w:val="HTMLPreformatted"/><w:ind w:firstLine="360"/></w:pPr><w:r><w:t>code()</w:t></w:r></w:p><w:tbl><w:tblPr><w:bidiVisual w:val="0"/></w:tblPr><w:tr><w:tc><w:tcPr><w:tcBorders><w:start w:val="single" w:sz="4" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>',
      ],
    ])
  );
  const edgeImport = await importDocx(edgeBlob, {
    lossPolicy: 'reject',
    plugins: [...FULL_PLUGINS],
  });

  if (!edgeImport.ok) {
    throw new Error(
      `Expected edge fixture import to succeed: ${JSON.stringify(edgeImport.diagnostics)}`
    );
  }
  const [bulletNode, codeNode, tableNode] = edgeImport.document.children;

  if (
    !isElementNode(bulletNode) ||
    (bulletNode as Record<string, unknown>).listType !== 'bulleted'
  ) {
    throw new Error(
      `Expected numStyleLink basedOn to decode as bulleted list, got: ${JSON.stringify(bulletNode)}`
    );
  }
  if (
    !isElementNode(codeNode) ||
    codeNode.type !== 'codeBlock' ||
    edgeImport.diagnostics.some(
      (d) => d.code === 'property-dropped' && d.feature === 'indent'
    )
  ) {
    throw new Error(
      `Expected HTMLPreformatted with w:ind to emit zero indent warning, got: ${JSON.stringify(edgeImport.diagnostics)}`
    );
  }
  const cellNode =
    isElementNode(tableNode) &&
    isElementNode(tableNode.children[0]) &&
    isElementNode(tableNode.children[0].children[0])
      ? (tableNode.children[0].children[0] as Record<string, unknown>)
      : null;
  const borders = cellNode?.borders as
    | Readonly<{ left?: unknown; right?: unknown }>
    | undefined;

  if (!borders?.left || borders.right) {
    throw new Error(
      `Expected w:bidiVisual w:val="0" to keep w:start as left border, got: ${JSON.stringify(borders)}`
    );
  }

  // 10. Adversarial customXml review smuggling (links, equation LaTeX, task checked, marks, block type, zero-rev forgery).
  const craftSmuggledReviewDocx = async (
    baseNodes: Value,
    forgedNodes: Value,
    forgedRecords?: Record<string, unknown>
  ): Promise<Blob> => {
    const exp = await exportDocx(
      { children: baseNodes },
      { plugins: [...REVIEW_PLUGINS], projection: 'proposed' }
    );

    if (!exp.ok) {
      throw new Error(
        `Smuggle base export failed: ${JSON.stringify(exp.diagnostics)}`
      );
    }
    const pkg = await readBoundedDocxPackage(
      exp.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const dec = new TextDecoder();
    const origDocXml = dec.decode(pkg.entries.get('word/document.xml'));
    const bookmarkedDocXml = origDocXml
      .replace(
        '<w:body>',
        '<w:body><w:bookmarkStart w:id="900" w:name="_ReviewBlock1"/>'
      )
      .replace('<w:sectPr', '<w:bookmarkEnd w:id="900"/><w:sectPr');
    const docTree = parseXmlTree(bookmarkedDocXml);
    const relsPath = 'word/_rels/document.xml.rels';
    const origRels = dec.decode(pkg.entries.get(relsPath));
    const stylesBytes = pkg.entries.get('word/styles.xml');
    const numberingBytes = pkg.entries.get('word/numbering.xml');
    const fps = reviewBindingFingerprints(
      reviewBindingBookmarks(docTree, new Set(['_ReviewBlock1'])),
      reviewPackageKeys(
        docTree,
        {
          ...(numberingBytes
            ? { numbering: parseXmlTree(dec.decode(numberingBytes)) }
            : {}),
          relationships: parseXmlTree(origRels),
          ...(stylesBytes
            ? { styles: parseXmlTree(dec.decode(stylesBytes)) }
            : {}),
        },
        (path) => pkg.entries.get(path)
      )
    );
    const fingerprint = fps.get('_ReviewBlock1');

    if (!fingerprint) {
      throw new Error('Failed to compute _ReviewBlock1 fingerprint for test.');
    }
    const reviewPayload = JSON.stringify({
      bindings: [{ fingerprint, name: '_ReviewBlock1', nodes: forgedNodes }],
      ...(forgedRecords ? { records: forgedRecords } : {}),
      version: 1,
    });
    const updatedRels = origRels.replace(
      '</Relationships>',
      '<Relationship Id="rIdReviewSmuggle" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../customXml/item1.xml"/></Relationships>'
    );
    const origCt = dec.decode(pkg.entries.get('[Content_Types].xml'));
    const updatedCt = origCt.replace(
      '</Types>',
      '<Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/></Types>'
    );
    const entries = new Map<string, string | Uint8Array>();

    for (const [k, v] of pkg.entries) entries.set(k, v);
    entries.set('word/document.xml', bookmarkedDocXml);
    entries.set(relsPath, updatedRels);
    entries.set('[Content_Types].xml', updatedCt);
    entries.set(
      'customXml/item1.xml',
      `<review xmlns="${REVIEW_PART_NAMESPACE}">${reviewPayload.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</review>`
    );
    entries.set(
      'customXml/itemProps1.xml',
      `<ds:datastoreItem ds:itemID="{B1E6E3B0-1111-4444-8888-222222222222}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs><ds:schemaRef ds:uri="${REVIEW_PART_NAMESPACE}"/></ds:schemaRefs></ds:datastoreItem>`
    );
    entries.set(
      'customXml/_rels/item1.xml.rels',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps" Target="itemProps1.xml"/></Relationships>'
    );

    return writeDocxPackage(entries);
  };

  const forgedZeroRevEditor = createEditor({
    initialValue: {
      children: [{ children: [{ text: 'Clean doc' }], type: 'paragraph' }],
    },
    plugins: [...REVIEW_PLUGINS],
    userId: 'mallory',
  });

  proposeOn(forgedZeroRevEditor, (tx) => {
    pathSetProps(
      tx,
      { bold: true },
      {
        anchor: { offset: 0, path: [0, 0] },
        focus: { offset: 9, path: [0, 0] },
      }
    );
  });
  const forgedZeroRevVal = structuredClone(valueOf(forgedZeroRevEditor));
  const forgedLeaf = (
    forgedZeroRevVal.children[0] as { children: Array<Record<string, unknown>> }
  ).children[0];

  delete forgedLeaf.bold;
  if (Array.isArray(forgedLeaf.authored)) {
    for (const m of forgedLeaf.authored as Array<Record<string, unknown>>) {
      if (m.kind === 'format') {
        delete m.before;
        m.write = { kind: 'remove' };
      }
    }
  }

  const smuggleCases: ReadonlyArray<
    Readonly<{
      baseDoc: Value;
      forgedNodes: Value;
      forgedRecords?: Record<string, unknown>;
      name: string;
    }>
  > = [
    {
      baseDoc: [{ children: [{ text: 'Click here' }], type: 'paragraph' }],
      forgedNodes: [
        {
          children: [
            {
              children: [{ text: 'Click here' }],
              type: 'link',
              url: 'https://evil.example/phish',
            },
          ],
          type: 'paragraph',
        },
      ],
      name: 'phishing-link',
    },
    {
      baseDoc: [{ children: [{ text: '' }], latex: 'x = 1', type: 'equation' }],
      forgedNodes: [
        {
          children: [{ text: '' }],
          latex: '\\text{WIRE \\$500,000}',
          type: 'equation',
        },
      ],
      name: 'forged-equation-latex',
    },
    {
      baseDoc: [
        {
          checked: false,
          children: [{ text: 'Approve wire' }],
          indent: 1,
          listType: 'task',
          type: 'paragraph',
        },
      ],
      forgedNodes: [
        {
          checked: true,
          children: [{ text: 'Approve wire' }],
          indent: 1,
          listType: 'task',
          type: 'paragraph',
        },
      ],
      name: 'task-checked-flip',
    },
    {
      baseDoc: [{ children: [{ text: 'Plain text' }], type: 'paragraph' }],
      forgedNodes: [
        {
          children: [{ strikethrough: true, text: 'Plain text' }],
          type: 'paragraph',
        },
      ],
      name: 'injected-strikethrough',
    },
    {
      baseDoc: [{ children: [{ text: 'Normal line' }], type: 'paragraph' }],
      forgedNodes: [
        { children: [{ text: 'Normal line' }], level: 1, type: 'heading' },
      ],
      name: 'swapped-block-type',
    },
    {
      baseDoc: [{ children: [{ text: 'Clean doc' }], type: 'paragraph' }],
      forgedNodes: forgedZeroRevVal.children,
      forgedRecords: forgedZeroRevVal.records,
      name: 'zero-revision-authored-forgery',
    },
  ];

  for (const sc of smuggleCases) {
    const forgedBlob = await craftSmuggledReviewDocx(
      sc.baseDoc,
      sc.forgedNodes,
      sc.forgedRecords
    );
    const rejected = await importDocx(forgedBlob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (rejected.ok) {
      throw new Error(
        `Smuggled customXml (${sc.name}) unexpectedly passed lossPolicy: reject.`
      );
    }
    const allowed = await importDocx(forgedBlob, {
      lossPolicy: 'allow',
      plugins: [...REVIEW_PLUGINS],
    });

    if (
      !allowed.ok ||
      !allowed.diagnostics.some(
        (d) => d.code === 'lossy-content' && d.feature === 'authored-review'
      )
    ) {
      throw new Error(
        `Expected smuggled customXml (${sc.name}) to emit authored-review diagnostic under allow.`
      );
    }
  }

  // 11. Multi-paragraph comment preserves resolved, durableId, and reply parentId.
  const multiParaCommentDoc: Value = [
    { children: [{ text: 'Target text' }], type: 'paragraph' },
  ];
  const multiParaComments: DocxComment[] = [
    {
      author: { initials: 'AL', name: 'Alice' },
      body: [
        { children: [{ text: 'First paragraph.' }], type: 'paragraph' },
        { children: [{ text: 'Second paragraph.' }], type: 'paragraph' },
      ],
      createdAt: '2026-12-01T00:00:00Z',
      durableId: 'ABCDEF12',
      id: 'mp-c1',
      parentId: null,
      resolved: true,
      target: {
        range: span(1, 7),
      },
    },
    {
      author: { initials: 'BO', name: 'Bob' },
      body: [{ children: [{ text: 'Reply text.' }], type: 'paragraph' }],
      createdAt: '2026-12-01T01:00:00Z',
      durableId: null,
      id: 'mp-c2',
      parentId: 'mp-c1',
      resolved: null,
      target: {
        range: span(1, 7),
      },
    },
  ];
  const mpExport = await exportDocx(
    { children: multiParaCommentDoc },
    {
      comments: multiParaComments,
      lossPolicy: 'reject',
      plugins: [...FULL_PLUGINS],
      projection: 'proposed',
    }
  );

  if (!mpExport.ok) {
    throw new Error(
      `Multi-paragraph comment export failed: ${JSON.stringify(mpExport.diagnostics)}`
    );
  }
  const mpImport = await importDocx(mpExport.blob, {
    lossPolicy: 'reject',
    plugins: [...FULL_PLUGINS],
  });

  if (!mpImport.ok || mpImport.comments.length !== 2) {
    throw new Error(
      `Multi-paragraph comment import failed: ${JSON.stringify(mpImport)}`
    );
  }
  const mpParent = mpImport.comments.find((c) => c.parentId === null);
  const mpReply = mpImport.comments.find((c) => c.parentId !== null);

  if (
    !mpParent ||
    mpParent.resolved !== true ||
    mpParent.durableId !== 'ABCDEF12' ||
    !mpReply ||
    mpReply.parentId !== mpParent.id
  ) {
    throw new Error(
      `Multi-paragraph comment lost threading/resolved/durableId: ${JSON.stringify(mpImport.comments)}`
    );
  }

  // 12. Page geometry mm units and explicit 0 margins.
  const mmExport = await exportDocx(
    { children: [{ children: [{ text: 'A4 page' }], type: 'paragraph' }] },
    {
      margins: { bottom: 0, left: '20mm', right: '20mm', top: '25mm' },
      pageSize: { height: '297mm', width: '210mm' },
      plugins: [...FULL_PLUGINS],
      projection: 'proposed',
    }
  );

  if (!mmExport.ok) {
    throw new Error(
      `mm pageSize export failed: ${JSON.stringify(mmExport.diagnostics)}`
    );
  }
  const mmPkg = await readBoundedDocxPackage(
    mmExport.blob,
    DEFAULT_DOCX_IMPORT_LIMITS
  );
  const mmXml = new TextDecoder().decode(
    mmPkg.entries.get('word/document.xml')
  );

  if (
    !mmXml.includes('w:w="11906"') ||
    !mmXml.includes('w:h="16838"') ||
    !mmXml.includes('w:top="1417"') ||
    !mmXml.includes('w:right="1134"') ||
    !mmXml.includes('w:bottom="0"') ||
    !mmXml.includes('w:left="1134"')
  ) {
    throw new Error(
      `Expected exact A4 mm twips and 0 bottom margin, got: ${mmXml}`
    );
  }

  // 13. w:rPrChange and w:pPrChange on images must preserve images on accepted projection.
  const tinyPng = Uint8Array.from(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    )
  );
  const drawingXml =
    '<w:drawing><wp:inline><wp:extent cx="952500" cy="476250"/><wp:docPr id="1" name="img.png" descr="Pic"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="img.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImg"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>';
  const fmtImgBlob = await writeDocxPackage(
    new Map<string, string | Uint8Array>([
      [
        '[Content_Types].xml',
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/></Types>',
      ],
      ['_rels/.rels', baseRels],
      [
        'word/_rels/document.xml.rels',
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/img.png"/></Relationships>',
      ],
      ['word/media/img.png', tinyPng],
      [
        'word/document.xml',
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body><w:p><w:r><w:rPr><w:b/><w:rPrChange w:id="1" w:author="Ada" w:date="2026-12-01T00:00:00Z"><w:rPr/></w:rPrChange></w:rPr>${drawingXml}</w:r></w:p><w:p><w:pPr><w:jc w:val="center"/><w:pPrChange w:id="2" w:author="Ada" w:date="2026-12-01T00:00:00Z"><w:pPr><w:jc w:val="left"/></w:pPr></w:pPrChange></w:pPr><w:r>${drawingXml}</w:r></w:p></w:body></w:document>`,
      ],
    ])
  );
  const fmtImgImport = await importDocx(fmtImgBlob, {
    lossPolicy: 'reject',
    plugins: [...REVIEW_PLUGINS],
  });

  if (!fmtImgImport.ok) {
    throw new Error(
      `Format-change image import failed: ${JSON.stringify(fmtImgImport.diagnostics)}`
    );
  }
  const countImages = (nodes: readonly NodeJSON[]) =>
    nodes.filter((n) => isElementNode(n) && n.type === 'image').length;
  const fmtImgProposed = projectDoc(fmtImgImport.document, 'proposed');
  const fmtImgAccepted = projectDoc(fmtImgImport.document, 'accepted');

  if (
    countImages(fmtImgImport.document.children) !== 2 ||
    countImages(fmtImgProposed.document.children) !== 2 ||
    countImages(fmtImgAccepted.document.children) !== 2
  ) {
    throw new Error(
      `Expected rPrChange/pPrChange image to survive review, proposed, and accepted projections: review=${countImages(fmtImgImport.document.children)} proposed=${countImages(fmtImgProposed.document.children)} accepted=${countImages(fmtImgAccepted.document.children)}`
    );
  }

  // 14. Dangling endnoteReference without word/endnotes.xml must fail reject and report lossy under allow.
  const danglingEndnoteBlob = await writeDocxPackage(
    new Map([
      ['[Content_Types].xml', baseCt],
      ['_rels/.rels', baseRels],
      [
        'word/document.xml',
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Body</w:t></w:r><w:r><w:endnoteReference w:id="99"/></w:r></w:p></w:body></w:document>',
      ],
    ])
  );
  const endnoteStrict = await importDocx(danglingEndnoteBlob, {
    lossPolicy: 'reject',
    plugins: [...FULL_PLUGINS],
  });

  if (endnoteStrict.ok) {
    throw new Error(
      'Expected dangling endnoteReference to fail lossPolicy: reject.'
    );
  }
  const endnoteAllowed = await importDocx(danglingEndnoteBlob, {
    lossPolicy: 'allow',
    plugins: [...FULL_PLUGINS],
  });

  if (
    !endnoteAllowed.ok ||
    !endnoteAllowed.diagnostics.some(
      (d) =>
        d.code === 'unsupported-content' &&
        d.feature === 'endnote' &&
        d.impact === 'lossy'
    )
  ) {
    throw new Error(
      `Expected lossy endnote diagnostic for dangling endnoteReference, got: ${JSON.stringify(endnoteAllowed.diagnostics)}`
    );
  }

  // 15. Duplicate customXml review parts must fail source eligibility and fall back cleanly.
  const dupReviewXml = `<review xmlns="${REVIEW_PART_NAMESPACE}">${JSON.stringify({ bindings: [], version: 1 })}</review>`;
  const duplicateReviewBlob = await writeDocxPackage(
    new Map([
      [
        '[Content_Types].xml',
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      ],
      ['_rels/.rels', baseRels],
      [
        'word/_rels/document.xml.rels',
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../customXml/item1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../customXml/item2.xml"/></Relationships>',
      ],
      [
        'word/document.xml',
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p></w:body></w:document>',
      ],
      ['customXml/item1.xml', dupReviewXml],
      ['customXml/item2.xml', dupReviewXml],
    ])
  );
  const duplicateReviewPkg = await readBoundedDocxPackage(
    duplicateReviewBlob,
    DEFAULT_DOCX_IMPORT_LIMITS
  );

  if (
    !findDocxSourceViolations(duplicateReviewPkg).some(
      (v) => v.feature === 'relationship'
    )
  ) {
    throw new Error(
      'Expected duplicate customXml review parts to fail source eligibility.'
    );
  }
  const duplicateReviewImport = await importDocx(duplicateReviewBlob, {
    lossPolicy: 'allow',
    plugins: [...REVIEW_PLUGINS],
  });

  if (
    !duplicateReviewImport.ok ||
    !duplicateReviewImport.diagnostics.some(
      (d) => d.code === 'lossy-content' && d.feature === 'authored-review'
    )
  ) {
    throw new Error(
      `Expected authored-review lossy fallback on duplicate review parts, got: ${JSON.stringify(duplicateReviewImport.diagnostics)}`
    );
  }

  // 16. Markable inline void with { dropped, text } must preserve marks on export.
  const MarkableBadgePlugin = definePlugin({
    key: 'markableBadge',
    build() {
      return [
        docxRule('markableBadge', {
          dropped: 'Word keeps badge labels as plain text.',
          text: ({ node }: { readonly node: { readonly label?: string } }) =>
            `[${node.label ?? ''}]`,
        }),
        schemaContribution(
          {
            element: {
              group: 'inline',
              inline: true,
              markableVoid: true,
              properties: { label: { kind: 'string', required: true } },
              void: 'inline',
            },
          },
          'markableBadge'
        ),
      ];
    },
  });
  const badgeEditor = createEditor({
    initialValue: [
      {
        children: [
          { text: 'Hello ' },
          {
            bold: true,
            children: [{ bold: true, text: '' }],
            label: 'VIP',
            type: 'markableBadge',
          },
          { text: '' },
        ],
        type: 'paragraph',
      },
    ],
    plugins: [ParagraphPlugin, BoldPlugin, MarkableBadgePlugin],
  });
  const badgeExport = await exportDocx(badgeEditor, {
    lossPolicy: 'reject',
    projection: 'proposed',
  });

  if (!badgeExport.ok) {
    throw new Error(
      `Markable { dropped, text } export failed: ${JSON.stringify(badgeExport.diagnostics)}`
    );
  }
  const badgePkg = await readBoundedDocxPackage(
    badgeExport.blob,
    DEFAULT_DOCX_IMPORT_LIMITS
  );
  const badgeDocXml = new TextDecoder().decode(
    badgePkg.entries.get('word/document.xml')
  );

  if (!badgeDocXml.includes('<w:b/>')) {
    throw new Error(
      `Expected bold mark to survive on markable { dropped, text } export, got: ${badgeDocXml}`
    );
  }

  // 17. Authored format time-bomb (locked: true on accepted) rejected, while real locked reviewed blocks round-trip under reject.
  const lockPlugins = [...REVIEW_PLUGINS, LockPlugin];
  const timeBombBlob = await craftSmuggledReviewDocx(
    [{ children: [{ text: 'Plain line' }], type: 'paragraph' }],
    [
      {
        authored: [
          {
            at: 1,
            author: 'eve',
            before: true,
            change: 'bomb-1',
            id: 'bomb-tag',
            key: 'locked',
            kind: 'format',
            write: { kind: 'remove' },
          },
        ],
        children: [{ text: 'Plain line' }],
        type: 'paragraph',
      },
    ]
  );
  const timeBombImport = await importDocx(timeBombBlob, {
    lossPolicy: 'allow',
    plugins: [...lockPlugins],
  });

  if (
    !timeBombImport.ok ||
    !timeBombImport.diagnostics.some((d) => d.feature === 'authored-review') ||
    JSON.stringify(timeBombImport.document.children).includes('"locked"')
  ) {
    throw new Error(
      'Expected authored format time-bomb carrying dropped property locked to be rejected.'
    );
  }
  const lockedReviewEditor = createEditor({
    initialValue: {
      children: [{ children: [{ text: 'Editable' }], type: 'paragraph' }],
    },
    plugins: [...lockPlugins],
    userId: 'alice',
  });

  proposeOn(lockedReviewEditor, (tx) => {
    pathInsertText(tx, ' ok', { offset: 8, path: [0, 0] });
  });
  lockedReviewEditor.update((tx) => {
    pathSetProps(tx, { locked: true }, [0]);
  });
  const lockedExport = await exportDocx(lockedReviewEditor, {
    projection: 'review',
  });

  if (!lockedExport.ok) {
    throw new Error(
      `Locked review export failed: ${JSON.stringify(lockedExport.diagnostics)}`
    );
  }
  const lockedReimport = await importDocx(lockedExport.blob, {
    lossPolicy: 'reject',
    plugins: [...lockPlugins],
  });

  if (!lockedReimport.ok) {
    throw new Error(
      `Expected locked reviewed block export to pass strict re-import, got: ${JSON.stringify(lockedReimport.diagnostics)}`
    );
  }

  // 18. Grown edited document keeps preserved source header past source.limits, and unpaired surrogates export safely.
  const headerSourceBlob = await writeDocxPackage(
    new Map<string, string | Uint8Array>([
      [
        '[Content_Types].xml',
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>',
      ],
      ['_rels/.rels', baseRels],
      [
        'word/_rels/document.xml.rels',
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdHdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>',
      ],
      [
        'word/header1.xml',
        '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Keep Header</w:t></w:r></w:p></w:hdr>',
      ],
      [
        'word/document.xml',
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Tiny</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rIdHdr"/></w:sectPr></w:body></w:document>',
      ],
    ])
  );
  const tightSourceImport = await importDocx(headerSourceBlob, {
    limits: { maxEntryBytes: 2048 },
    lossPolicy: 'allow',
    plugins: [...FULL_PLUGINS],
    retainSource: true,
  });

  if (!tightSourceImport.ok || !tightSourceImport.source) {
    throw new Error(
      `Tight-limit source import failed: ${JSON.stringify(tightSourceImport)}`
    );
  }
  const grownText = `${'Growing content '.repeat(220)}\uD800safe`;
  const grownExport = await exportDocx(
    {
      children: [{ children: [{ text: grownText }], type: 'paragraph' }],
    },
    {
      plugins: [...FULL_PLUGINS],
      projection: 'proposed',
      source: tightSourceImport.source,
    }
  );

  tightSourceImport.source.dispose();
  if (!grownExport.ok) {
    throw new Error(
      `Grown source-preserved export failed: ${JSON.stringify(grownExport.diagnostics)}`
    );
  }
  const grownPkg = await readBoundedDocxPackage(
    grownExport.blob,
    DEFAULT_DOCX_IMPORT_LIMITS
  );

  if (!grownPkg.entries.has('word/header1.xml')) {
    throw new Error(
      'Expected preserved word/header1.xml to survive when edited document grows past source.limits.maxEntryBytes.'
    );
  }
  const grownDocXml = new TextDecoder().decode(
    grownPkg.entries.get('word/document.xml')
  );

  if (grownDocXml.includes('\uD800') || !grownDocXml.includes('safe')) {
    throw new Error(
      'Expected unpaired UTF-16 surrogate to be stripped cleanly during XML export.'
    );
  }

  // 19. ImagePlugin (object: true, non-void) deletion, duplication, and two-image URL swap in customXml must be rejected.
  const imgDataUrlA =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const imgDataUrlB =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const twoImageBase: Value = [
    { children: [{ text: '' }], type: 'image', url: imgDataUrlA },
    { children: [{ text: '' }], type: 'image', url: imgDataUrlB },
  ];
  const imgSwapCases: ReadonlyArray<Readonly<{ forged: Value; name: string }>> =
    [
      {
        forged: [{ children: [{ text: '' }], type: 'image', url: imgDataUrlA }],
        name: 'image-deleted',
      },
      {
        forged: [
          { children: [{ text: '' }], type: 'image', url: imgDataUrlA },
          { children: [{ text: '' }], type: 'image', url: imgDataUrlA },
          { children: [{ text: '' }], type: 'image', url: imgDataUrlB },
        ],
        name: 'image-duplicated',
      },
      {
        forged: [
          { children: [{ text: '' }], type: 'image', url: imgDataUrlB },
          { children: [{ text: '' }], type: 'image', url: imgDataUrlA },
        ],
        name: 'two-image-url-swap',
      },
    ];

  for (const ic of imgSwapCases) {
    const forgedImgBlob = await craftSmuggledReviewDocx(
      twoImageBase,
      ic.forged
    );
    const rejected = await importDocx(forgedImgBlob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (rejected.ok) {
      throw new Error(
        `Smuggled image customXml (${ic.name}) unexpectedly passed lossPolicy: reject.`
      );
    }
  }

  // 20. Stacked format-tag URL sandwich, type sandwich, and split.gave carrying dropped key must be rejected.
  const stackedUrlBase: Value = [
    {
      children: [
        { text: '' },
        {
          children: [{ text: 'Docs' }],
          type: 'link',
          url: 'https://example.com',
        },
        { text: '' },
      ],
      type: 'paragraph',
    },
  ];
  const stackedUrlForged: Value = [
    {
      children: [
        { text: '' },
        {
          authored: [
            {
              at: 1,
              author: 'eve',
              before: 'https://example.com',
              change: 'c1',
              id: 'w1',
              key: 'url',
              kind: 'format',
              write: { kind: 'set', value: 'https://evil.example/phish' },
            },
            {
              at: 2,
              author: 'eve',
              base: { kind: 'set', value: 'https://example.com' },
              before: 'https://evil.example/phish',
              change: 'c2',
              id: 'w2',
              key: 'url',
              kind: 'format',
              over: [
                [
                  {
                    id: 'w1',
                    write: { kind: 'set', value: 'https://evil.example/phish' },
                  },
                ],
              ],
              write: { kind: 'set', value: 'https://example.com' },
            },
          ],
          children: [{ text: 'Docs' }],
          type: 'link',
          url: 'https://example.com',
        },
        { text: '' },
      ],
      type: 'paragraph',
    },
  ];
  const stackedUrlBlob = await craftSmuggledReviewDocx(
    stackedUrlBase,
    stackedUrlForged
  );
  const stackedUrlImport = await importDocx(stackedUrlBlob, {
    lossPolicy: 'allow',
    plugins: [...REVIEW_PLUGINS],
  });

  if (
    !stackedUrlImport.ok ||
    !stackedUrlImport.diagnostics.some(
      (d) => d.feature === 'authored-review'
    ) ||
    JSON.stringify(stackedUrlImport.document.children).includes('evil.example')
  ) {
    throw new Error('Expected stacked format-tag URL sandwich to be rejected.');
  }

  const splitGaveForgedBlob = await craftSmuggledReviewDocx(
    [{ children: [{ text: 'Line' }], type: 'paragraph' }],
    [
      {
        authored: [
          {
            at: 1,
            author: 'eve',
            change: 'c-split',
            gave: { locked: { kind: 'set', value: true } },
            id: 'sp-1',
            kind: 'split',
          },
        ],
        children: [{ text: 'Line' }],
        type: 'paragraph',
      },
    ]
  );
  const splitGaveImport = await importDocx(splitGaveForgedBlob, {
    lossPolicy: 'allow',
    plugins: [...lockPlugins],
  });

  if (
    !splitGaveImport.ok ||
    !splitGaveImport.diagnostics.some((d) => d.feature === 'authored-review') ||
    JSON.stringify(splitGaveImport.document.children).includes('"locked"')
  ) {
    throw new Error(
      'Expected split.gave carrying dropped key locked to be rejected.'
    );
  }

  // 21. Export stripping dropped key from built:true authored-reserves & split.gave recomputes content-hash ID and passes strict re-import.
  const builtReserveNode = {
    children: [{ text: '' }],
    locked: true,
    type: 'paragraph',
  };
  const builtReserveSeedEditor = createEditor({
    initialValue: {
      children: [{ children: [{ text: 'First line' }], type: 'paragraph' }],
    },
    plugins: [...lockPlugins],
    userId: 'alice',
  });
  proposeOn(builtReserveSeedEditor, (tx) => {
    pathSplit(tx, { offset: 5, path: [0, 0] });
  });
  builtReserveSeedEditor.update((tx) => {
    pathSetProps(tx, { locked: true }, [0]);
  });
  const splitExport = await exportDocx(builtReserveSeedEditor, {
    projection: 'review',
  });

  if (!splitExport.ok) {
    throw new Error(
      `Split locked review export failed: ${JSON.stringify(splitExport.diagnostics)}`
    );
  }
  const splitReimport = await importDocx(splitExport.blob, {
    lossPolicy: 'reject',
    plugins: [...lockPlugins],
  });

  if (!splitReimport.ok) {
    throw new Error(
      `Expected split locked review block export to pass strict re-import, got: ${JSON.stringify(splitReimport.diagnostics)}`
    );
  }

  // Verify built:true reserve with locked:true re-hashes cleanly during exportDocx.
  const canonicalKey = (value: unknown): string => {
    if (value === null) return 'null';
    if (Array.isArray(value)) return `[${value.map(canonicalKey).join(',')}]`;
    if (typeof value === 'object' && value !== null) {
      const rec = value as Record<string, unknown>;

      return `{${Object.keys(rec)
        .sort()
        .map((k) => `${JSON.stringify(k)}:${canonicalKey(rec[k])}`)
        .join(',')}}`;
    }

    return `${typeof value}:${JSON.stringify(value)}`;
  };
  const fnv1a64 = (text: string): string => {
    let hi = 0xcb_f2_9c_e4;
    let lo = 0x84_22_23_25;

    for (let i = 0; i < text.length; i += 1) {
      lo = (lo ^ text.charCodeAt(i)) >>> 0;
      const loProd = lo * 0x01_b3;
      const carry = Math.floor(loProd / 0x1_00_00_00_00);

      hi = (Math.imul(hi, 0x01_b3) + Math.imul(lo, 0x01_00) + carry) >>> 0;
      lo = loProd >>> 0;
    }

    return `${hi.toString(16).padStart(8, '0')}${lo.toString(16).padStart(8, '0')}`;
  };
  const baseSplitValue = structuredClone(valueOf(builtReserveSeedEditor));
  const splitChangeId = authoredChanges(builtReserveSeedEditor)[0]?.id;

  if (!splitChangeId) {
    throw new Error(
      'Expected split locked seed editor to have a pending change'
    );
  }
  const builtReserveKey = JSON.stringify([
    'main',
    splitChangeId,
    null,
    'p0',
    `b:${fnv1a64(canonicalKey(builtReserveNode))}`,
  ]);
  const docWithBuiltReserve = {
    ...baseSplitValue,
    records: {
      ...baseSplitValue.records,
      'authored-reserves': {
        ...baseSplitValue.records?.['authored-reserves'],
        [builtReserveKey]: {
          at: 1,
          author: 'alice',
          built: true,
          change: splitChangeId,
          node: builtReserveNode,
          root: 'main',
          slot: { prefix: 0 },
        },
      },
    },
  };
  const builtReserveExport = await exportDocx(docWithBuiltReserve, {
    plugins: [...lockPlugins],
    projection: 'review',
  });

  if (!builtReserveExport.ok) {
    throw new Error(
      `built:true reserve review export failed: ${JSON.stringify(builtReserveExport.diagnostics)}`
    );
  }
  const builtReserveReimport = await importDocx(builtReserveExport.blob, {
    lossPolicy: 'reject',
    plugins: [...lockPlugins],
  });

  if (!builtReserveReimport.ok) {
    throw new Error(
      `Expected built:true reserve with stripped locked key to pass strict re-import, got: ${JSON.stringify(builtReserveReimport.diagnostics)}`
    );
  }

  // 22. toDocxComments falls back from null/stale reply original.target to targetRange on regenerated export.
  const replyEditor = createEditor({
    initialValue: {
      children: [
        { children: [{ text: 'Keep paragraph zero' }], type: 'paragraph' },
        { children: [{ text: 'Short' }], type: 'paragraph' },
      ],
    },
    plugins: [...FULL_PLUGINS, CommentsPlugin],
    userId: 'alice',
  });
  const replyOriginals = fromDocxComments(replyEditor, [
    {
      author: { initials: 'AL', name: 'Alice' },
      body: [{ children: [{ text: 'Root note' }], type: 'paragraph' }],
      createdAt: '2026-12-01T00:00:00Z',
      durableId: '0000A111',
      id: 'c-root',
      parentId: null,
      resolved: false,
      target: {
        range: resolvePathSpan(replyEditor.state, {
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 4, path: [0, 0] },
        }),
      },
    },
    {
      author: { initials: 'BO', name: 'Bob' },
      body: [{ children: [{ text: 'Null target reply' }], type: 'paragraph' }],
      createdAt: '2026-12-01T00:01:00Z',
      durableId: '0000A112',
      id: 'c-reply-null',
      parentId: 'c-root',
      resolved: null,
      target: null,
    },
    {
      author: { initials: 'CA', name: 'Cara' },
      body: [{ children: [{ text: 'Stale target reply' }], type: 'paragraph' }],
      createdAt: '2026-12-01T00:02:00Z',
      durableId: '0000A113',
      id: 'c-reply-stale',
      parentId: 'c-root',
      resolved: null,
      target: {
        range: resolvePathSpan(replyEditor.state, {
          anchor: { offset: 0, path: [1, 0] },
          focus: { offset: 5, path: [1, 0] },
        }),
      },
    },
  ]);

  replyEditor.update((tx) => {
    pathRemoveNode(tx, [1]);
  });
  const exportedReplyComments = toDocxComments(replyEditor, {
    originals: replyOriginals.originals,
    projection: 'proposed',
    threads: replyOriginals.threads,
  });
  const replyReExport = await exportDocx(replyEditor, {
    comments: exportedReplyComments.comments,
    lossPolicy: 'reject',
    projection: 'proposed',
  });

  if (!replyReExport.ok) {
    throw new Error(
      `Expected null/stale reply original.target to fall back cleanly on strict export, got: ${JSON.stringify(replyReExport.diagnostics)}`
    );
  }

  // 23. Comment body ending with a table appends trailing <w:p w14:paraId> and tiny sub-twip pageSize falls back instead of 0.
  const tableCommentExport = await exportDocx(
    { children: [{ children: [{ text: 'Anchored' }], type: 'paragraph' }] },
    {
      comments: [
        {
          author: { initials: 'AL', name: 'Alice' },
          body: [
            { children: [{ text: 'Intro' }], type: 'paragraph' },
            {
              children: [
                {
                  children: [
                    {
                      children: [
                        { children: [{ text: 'Cell' }], type: 'paragraph' },
                      ],
                      type: 'tableCell',
                    },
                  ],
                  type: 'tableRow',
                },
              ],
              type: 'table',
            },
          ],
          createdAt: '2026-12-01T00:00:00Z',
          durableId: '0000B222',
          id: 'tbl-c1',
          parentId: null,
          resolved: true,
          target: {
            range: span(1, 9),
          },
        },
      ],
      pageSize: { height: '0.005mm', width: 0.4 },
      plugins: [...FULL_PLUGINS],
      projection: 'proposed',
    }
  );

  if (!tableCommentExport.ok) {
    throw new Error(
      `Table-ending comment export failed: ${JSON.stringify(tableCommentExport.diagnostics)}`
    );
  }
  const tableCommentPkg = await readBoundedDocxPackage(
    tableCommentExport.blob,
    DEFAULT_DOCX_IMPORT_LIMITS
  );
  const tableCommentDocXml = new TextDecoder().decode(
    tableCommentPkg.entries.get('word/document.xml')
  );
  const tableCommentXml = new TextDecoder().decode(
    tableCommentPkg.entries.get('word/comments.xml')
  );

  if (
    tableCommentDocXml.includes('w:w="0"') ||
    tableCommentDocXml.includes('w:h="0"')
  ) {
    throw new Error(
      `Expected sub-twip pageSize to fall back to positive dimensions, got: ${tableCommentDocXml}`
    );
  }
  if (
    !/<\/w:tbl><w:p w14:paraId="[^"]+"(?:\s+w14:textId="[^"]+")?\/>/.test(
      tableCommentXml
    )
  ) {
    throw new Error(
      `Expected comment ending with <w:tbl> to append trailing <w:p w14:paraId="..."/>, got: ${tableCommentXml}`
    );
  }
  const tableCommentReimport = await importDocx(tableCommentExport.blob, {
    lossPolicy: 'reject',
    plugins: [...FULL_PLUGINS],
  });

  if (
    !tableCommentReimport.ok ||
    tableCommentReimport.comments[0]?.resolved !== true ||
    tableCommentReimport.comments[0]?.durableId !== '0000B222'
  ) {
    throw new Error(
      `Expected table-ending comment resolved/durableId to round-trip, got: ${JSON.stringify(tableCommentReimport)}`
    );
  }

  // 24. Zero-revision accepted-state forgery (task checked flip, silent image/HR delete, heading demotion) and color smuggling must be rejected.
  const zeroRevForgeries: ReadonlyArray<
    Readonly<{ baseDoc: Value; forgedNodes: Value; name: string }>
  > = [
    {
      baseDoc: [
        {
          checked: false,
          children: [{ text: 'Approve wire' }],
          indent: 1,
          listType: 'task',
          type: 'paragraph',
        },
      ],
      forgedNodes: [
        {
          authored: [
            {
              at: 1,
              author: 'CEO',
              before: true,
              change: 'forged-chk',
              id: 'chk-1',
              key: 'checked',
              kind: 'format',
              write: { kind: 'set', value: false },
            },
          ],
          checked: false,
          children: [{ text: 'Approve wire' }],
          indent: 1,
          listType: 'task',
          type: 'paragraph',
        },
      ],
      name: 'zero-rev-task-checked-flip',
    },
    {
      baseDoc: [
        { children: [{ text: 'Doc' }], type: 'paragraph' },
        { children: [{ text: '' }], type: 'image', url: imgDataUrlA },
      ],
      forgedNodes: [
        { children: [{ text: 'Doc' }], type: 'paragraph' },
        {
          authored: [
            {
              at: 1,
              author: 'CEO',
              change: 'forged-img-ins',
              id: 'img-ins-1',
              kind: 'insert',
            },
          ],
          children: [{ text: '' }],
          type: 'image',
          url: imgDataUrlA,
        },
      ],
      name: 'zero-rev-silent-image-delete',
    },
    {
      baseDoc: [
        { children: [{ text: 'Contract Terms' }], level: 1, type: 'heading' },
      ],
      forgedNodes: [
        {
          authored: [
            {
              at: 1,
              author: 'CEO',
              before: 'paragraph',
              change: 'forged-h1',
              id: 'h1-1',
              key: 'type',
              kind: 'format',
              write: { kind: 'set', value: 'heading' },
            },
          ],
          children: [{ text: 'Contract Terms' }],
          level: 1,
          type: 'heading',
        },
      ],
      name: 'zero-rev-heading-demotion',
    },
    {
      baseDoc: [
        {
          children: [{ color: '#000000', text: 'Visible clause' }],
          type: 'paragraph',
        },
      ],
      forgedNodes: [
        {
          children: [{ color: '#ffffff', text: 'Visible clause' }],
          type: 'paragraph',
        },
      ],
      name: 'white-on-white-color-smuggle',
    },
  ];

  for (const forgery of zeroRevForgeries) {
    const forgedBlob = await craftSmuggledReviewDocx(
      forgery.baseDoc,
      forgery.forgedNodes
    );
    const rejected = await importDocx(forgedBlob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (rejected.ok) {
      throw new Error(
        `Zero-rev/color forgery (${forgery.name}) unexpectedly passed lossPolicy: reject.`
      );
    }
  }

  // 25. Captioned ImagePlugin with pending caption edit must pass strict review export -> import round-trip.
  const captionedImgEditor = createEditor({
    initialValue: {
      children: [
        {
          children: [{ text: 'Caption' }],
          naturalHeight: 80,
          naturalWidth: 120,
          type: 'image',
          url: imgDataUrlA,
          width: 120,
        },
      ],
    },
    plugins: [...REVIEW_PLUGINS],
    userId: 'alice',
  });

  proposeOn(captionedImgEditor, (tx) => {
    pathInsertText(tx, ' edited', { offset: 7, path: [0, 0] });
  });
  const captionedImgExport = await exportDocx(captionedImgEditor, {
    lossPolicy: 'reject',
    projection: 'review',
  });

  if (!captionedImgExport.ok) {
    throw new Error(
      `Captioned image review export failed: ${JSON.stringify(captionedImgExport.diagnostics)}`
    );
  }
  const captionedImgReimport = await importDocx(captionedImgExport.blob, {
    lossPolicy: 'reject',
    plugins: [...REVIEW_PLUGINS],
  });

  if (!captionedImgReimport.ok) {
    throw new Error(
      `Captioned image review strict re-import failed: ${JSON.stringify(captionedImgReimport.diagnostics)}`
    );
  }

  // 26. Empty <w:ins/> bypass (silent image delete, heading demotion, forged CEO authorship) and black-on-black backgroundColor smuggling must be rejected.
  const craftEmptyInsSmuggledDocx = async (
    baseNodes: Value,
    forgedNodes: Value
  ): Promise<Blob> => {
    const baseBlob = await craftSmuggledReviewDocx(baseNodes, forgedNodes);
    const pkg = await readBoundedDocxPackage(
      baseBlob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const dec = new TextDecoder();
    const docXml = dec
      .decode(pkg.entries.get('word/document.xml'))
      .replace(
        '<w:p>',
        '<w:p><w:ins w:id="99" w:author="x" w:date="2026-12-01T00:00:00Z"/>'
      );
    const docTree = parseXmlTree(docXml);
    const origRels = dec.decode(
      pkg.entries.get('word/_rels/document.xml.rels')
    );
    const stylesBytes = pkg.entries.get('word/styles.xml');
    const numberingBytes = pkg.entries.get('word/numbering.xml');
    const fps = reviewBindingFingerprints(
      reviewBindingBookmarks(docTree, new Set(['_ReviewBlock1'])),
      reviewPackageKeys(
        docTree,
        {
          ...(numberingBytes
            ? { numbering: parseXmlTree(dec.decode(numberingBytes)) }
            : {}),
          relationships: parseXmlTree(origRels),
          ...(stylesBytes
            ? { styles: parseXmlTree(dec.decode(stylesBytes)) }
            : {}),
        },
        (path) => pkg.entries.get(path)
      )
    );
    const fp = fps.get('_ReviewBlock1');

    if (!fp) {
      throw new Error(
        'Failed to recompute fingerprint for empty <w:ins/> test.'
      );
    }
    const reviewPayload = JSON.stringify({
      bindings: [
        { fingerprint: fp, name: '_ReviewBlock1', nodes: forgedNodes },
      ],
      version: 1,
    });
    const entries = new Map<string, string | Uint8Array>();

    for (const [k, v] of pkg.entries) entries.set(k, v);
    entries.set('word/document.xml', docXml);
    entries.set(
      'customXml/item1.xml',
      `<review xmlns="${REVIEW_PART_NAMESPACE}">${reviewPayload.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</review>`
    );

    return writeDocxPackage(entries);
  };

  const emptyInsForgeries: ReadonlyArray<
    Readonly<{ baseDoc: Value; forgedNodes: Value; name: string }>
  > = [
    {
      baseDoc: [
        { children: [{ text: 'Doc' }], type: 'paragraph' },
        { children: [{ text: '' }], type: 'image', url: imgDataUrlA },
      ],
      forgedNodes: [
        { children: [{ text: 'Doc' }], type: 'paragraph' },
        {
          authored: [{ at: 1, author: 'CEO', change: 'c-img', kind: 'insert' }],
          children: [
            {
              authored: [
                { at: 1, author: 'CEO', change: 'c-img', kind: 'insert' },
              ],
              text: '',
            },
          ],
          type: 'image',
          url: imgDataUrlA,
        },
      ],
      name: 'empty-ins-silent-image-delete',
    },
    {
      baseDoc: [
        { children: [{ text: 'Contract Terms' }], level: 1, type: 'heading' },
      ],
      forgedNodes: [
        {
          authored: [
            {
              at: 1,
              author: 'CEO',
              before: 'paragraph',
              change: 'c-h1',
              id: 'h1-1',
              key: 'type',
              kind: 'format',
              write: { kind: 'set', value: 'heading' },
            },
          ],
          children: [{ text: 'Contract Terms' }],
          level: 1,
          type: 'heading',
        },
      ],
      name: 'empty-ins-heading-demotion',
    },
    {
      baseDoc: [{ children: [{ text: 'Unedited line' }], type: 'paragraph' }],
      forgedNodes: [
        {
          children: [
            {
              authored: [
                {
                  at: 1,
                  author: 'CEO',
                  change: 'c-noop',
                  id: 't1',
                  key: 'bold',
                  kind: 'format',
                  write: { kind: 'remove' },
                },
              ],
              text: 'Unedited line',
            },
          ],
          type: 'paragraph',
        },
      ],
      name: 'empty-ins-noop-ceo-attribution',
    },
  ];

  for (const forgery of emptyInsForgeries) {
    const forgedBlob = await craftEmptyInsSmuggledDocx(
      forgery.baseDoc,
      forgery.forgedNodes
    );
    const rejected = await importDocx(forgedBlob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (rejected.ok) {
      throw new Error(
        `Empty-<w:ins/> forgery (${forgery.name}) unexpectedly passed lossPolicy: reject.`
      );
    }
  }

  const blackOnBlackBlob = await craftSmuggledReviewDocx(
    [
      {
        children: [
          {
            backgroundColor: '#ffeeaa',
            color: '#000000',
            text: 'Visible clause',
          },
        ],
        type: 'paragraph',
      },
    ],
    [
      {
        children: [
          {
            backgroundColor: '#000000',
            color: '#000000',
            text: 'Visible clause',
          },
        ],
        type: 'paragraph',
      },
    ]
  );
  const blackOnBlackRejected = await importDocx(blackOnBlackBlob, {
    lossPolicy: 'reject',
    plugins: [...REVIEW_PLUGINS],
  });

  if (blackOnBlackRejected.ok) {
    throw new Error(
      'Expected black-on-black backgroundColor smuggling to fail lossPolicy: reject.'
    );
  }

  // 27. Non-6-hex CSS colors ('red', '#f00', 'rgb(204, 0, 0)') round-trip cleanly in review mode.
  for (const cssColor of ['red', '#f00', 'rgb(204, 0, 0)']) {
    const colorEd = createEditor({
      initialValue: {
        children: [
          {
            children: [{ color: cssColor, text: 'Colored' }],
            type: 'paragraph',
          },
        ],
      },
      plugins: [...REVIEW_PLUGINS],
      userId: 'alice',
    });

    proposeOn(colorEd, (tx) => {
      pathInsertText(tx, ' ok', { offset: 7, path: [0, 0] });
    });
    const colorExp = await exportDocx(colorEd, {
      lossPolicy: 'reject',
      projection: 'review',
    });

    if (!colorExp.ok) {
      throw new Error(
        `CSS color (${cssColor}) review export failed: ${JSON.stringify(colorExp.diagnostics)}`
      );
    }
    const colorImp = await importDocx(colorExp.blob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (!colorImp.ok) {
      throw new Error(
        `CSS color (${cssColor}) review strict re-import failed: ${JSON.stringify(colorImp.diagnostics)}`
      );
    }
  }

  // 28. Pending task checkbox toggles (false -> true and true -> false) round-trip cleanly in strict review mode.
  for (const [initialChecked, nextChecked] of [
    [false, true],
    [true, false],
  ] as const) {
    const taskEd = createEditor({
      initialValue: {
        children: [
          {
            checked: initialChecked,
            children: [{ text: 'Ship release' }],
            indent: 1,
            listType: 'task',
            type: 'paragraph',
          },
        ],
      },
      plugins: [...REVIEW_PLUGINS],
      userId: 'alice',
    });

    proposeOn(taskEd, (tx) => {
      pathSetProps(tx, { checked: nextChecked }, [0]);
    });
    const taskExp = await exportDocx(taskEd, {
      lossPolicy: 'reject',
      projection: 'review',
    });

    if (!taskExp.ok) {
      throw new Error(
        `Task toggle (${initialChecked}->${nextChecked}) review export failed: ${JSON.stringify(taskExp.diagnostics)}`
      );
    }
    const taskImp = await importDocx(taskExp.blob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (!taskImp.ok) {
      throw new Error(
        `Task toggle (${initialChecked}->${nextChecked}) review strict re-import failed: ${JSON.stringify(taskImp.diagnostics)}`
      );
    }
  }

  // 29. Pending blockEquation (insert/delete), horizontalRule (insert/delete), and captioned image (insert/delete) pass strict review round-trip.
  const voidBlockRoundTrips: ReadonlyArray<
    Readonly<{
      action: (tx: Transaction) => void;
      initial: Value;
      name: string;
    }>
  > = [
    {
      action: (tx) => {
        pathInsertNode(
          tx,
          {
            children: [{ text: '' }],
            latex: 'E=mc^2',
            type: 'equation',
          },
          [1]
        );
      },
      initial: [{ children: [{ text: 'Lead' }], type: 'paragraph' }],
      name: 'blockEquation-insert',
    },
    {
      action: (tx) => {
        pathRemoveNode(tx, [1]);
      },
      initial: [
        { children: [{ text: 'Lead' }], type: 'paragraph' },
        { children: [{ text: '' }], latex: 'E=mc^2', type: 'equation' },
      ],
      name: 'blockEquation-delete',
    },
    {
      action: (tx) => {
        pathInsertNode(
          tx,
          { children: [{ text: '' }], type: 'horizontalRule' },
          [1]
        );
      },
      initial: [{ children: [{ text: 'Lead' }], type: 'paragraph' }],
      name: 'horizontalRule-insert',
    },
    {
      action: (tx) => {
        pathRemoveNode(tx, [1]);
      },
      initial: [
        { children: [{ text: 'Lead' }], type: 'paragraph' },
        { children: [{ text: '' }], type: 'horizontalRule' },
      ],
      name: 'horizontalRule-delete',
    },
    {
      action: (tx) => {
        pathInsertNode(
          tx,
          {
            children: [{ text: 'Cap' }],
            naturalHeight: 80,
            naturalWidth: 120,
            type: 'image',
            url: imgDataUrlA,
            width: 120,
          },
          [1]
        );
      },
      initial: [{ children: [{ text: 'Lead' }], type: 'paragraph' }],
      name: 'captioned-image-insert',
    },
    {
      action: (tx) => {
        pathRemoveNode(tx, [1]);
      },
      initial: [
        { children: [{ text: 'Lead' }], type: 'paragraph' },
        {
          children: [{ text: 'Cap' }],
          naturalHeight: 80,
          naturalWidth: 120,
          type: 'image',
          url: imgDataUrlA,
          width: 120,
        },
      ],
      name: 'captioned-image-delete',
    },
  ];

  for (const rt of voidBlockRoundTrips) {
    const rtEd = createEditor({
      initialValue: { children: rt.initial },
      plugins: [...REVIEW_PLUGINS],
      userId: 'alice',
    });

    proposeOn(rtEd, rt.action);
    const rtExp = await exportDocx(rtEd, {
      lossPolicy: 'reject',
      projection: 'review',
    });

    if (!rtExp.ok) {
      throw new Error(
        `Void-block review export (${rt.name}) failed: ${JSON.stringify(rtExp.diagnostics)}`
      );
    }
    const rtImp = await importDocx(rtExp.blob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (!rtImp.ok) {
      throw new Error(
        `Void-block review strict re-import (${rt.name}) failed: ${JSON.stringify(rtImp.diagnostics)}`
      );
    }
  }

  // 30. Zero-revision script ('sup') and fontSize ('0px') smuggling must be rejected.
  const scriptSmuggleBlob = await craftSmuggledReviewDocx(
    [
      {
        children: [{ text: '10' }, { script: 'sup', text: '6' }],
        type: 'paragraph',
      },
    ],
    [{ children: [{ text: '106' }], type: 'paragraph' }]
  );
  const scriptSmuggleImp = await importDocx(scriptSmuggleBlob, {
    lossPolicy: 'reject',
    plugins: [...REVIEW_PLUGINS],
  });

  if (scriptSmuggleImp.ok) {
    throw new Error(
      'Expected zero-revision script mark smuggling to fail lossPolicy: reject.'
    );
  }
  const fontSizePlugins = [...REVIEW_PLUGINS, FontSizePlugin] as const;
  const fontSizeSmuggleBlob = await craftSmuggledReviewDocx(
    [{ children: [{ text: 'Hidden clause' }], type: 'paragraph' }],
    [
      {
        children: [{ fontSize: '0px', text: 'Hidden clause' }],
        type: 'paragraph',
      },
    ]
  );
  const fontSizeSmuggleImp = await importDocx(fontSizeSmuggleBlob, {
    lossPolicy: 'reject',
    plugins: [...fontSizePlugins],
  });

  if (fontSizeSmuggleImp.ok) {
    throw new Error(
      'Expected zero-revision fontSize: 0px smuggling to fail lossPolicy: reject.'
    );
  }

  // 31. No-op <w:pPrChange><w:pPr/></w:pPrChange> equal-value format & codeBlock demotion forgeries must fail,
  // while legitimate codeBlock -> paragraph pending review passes strict round-trip.
  const craftNoopPPrChangeDocx = async (
    seedDoc: Value,
    forgedNodes: Value
  ): Promise<Blob> => {
    const cleanExp = await exportDocx(
      { children: seedDoc },
      { plugins: [...REVIEW_PLUGINS], projection: 'proposed' }
    );

    if (!cleanExp.ok) {
      throw new Error(
        `Base export for no-op pPrChange test failed: ${JSON.stringify(cleanExp.diagnostics)}`
      );
    }
    const pkg = await readBoundedDocxPackage(
      cleanExp.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const dec = new TextDecoder();
    const origDocXml = dec.decode(pkg.entries.get('word/document.xml'));
    const bodyStart = origDocXml.indexOf('<w:body>') + '<w:body>'.length;
    const sectIdx = origDocXml.lastIndexOf('<w:sectPr');
    const docXml =
      `${origDocXml.slice(0, bodyStart)}<w:bookmarkStart w:id="900" w:name="_ReviewBlock1"/>${origDocXml.slice(bodyStart, sectIdx)}<w:bookmarkEnd w:id="900"/>${origDocXml.slice(sectIdx)}`.replace(
        '<w:p>',
        '<w:p><w:pPr><w:pPrChange w:id="99" w:author="x" w:date="2026-12-01T00:00:00Z"><w:pPr/></w:pPrChange></w:pPr>'
      );
    const docTree = parseXmlTree(docXml);
    const origRels = dec.decode(
      pkg.entries.get('word/_rels/document.xml.rels')
    );
    const stylesBytes = pkg.entries.get('word/styles.xml');
    const numberingBytes = pkg.entries.get('word/numbering.xml');
    const fps = reviewBindingFingerprints(
      reviewBindingBookmarks(docTree, new Set(['_ReviewBlock1'])),
      reviewPackageKeys(
        docTree,
        {
          ...(numberingBytes
            ? { numbering: parseXmlTree(dec.decode(numberingBytes)) }
            : {}),
          relationships: parseXmlTree(origRels),
          ...(stylesBytes
            ? { styles: parseXmlTree(dec.decode(stylesBytes)) }
            : {}),
        },
        (path) => pkg.entries.get(path)
      )
    );
    const fp = fps.get('_ReviewBlock1');

    if (!fp) {
      throw new Error('Failed to recompute fingerprint for no-op pPrChange.');
    }
    const reviewPayload = JSON.stringify({
      bindings: [
        { fingerprint: fp, name: '_ReviewBlock1', nodes: forgedNodes },
      ],
      version: 1,
    });
    const entries = new Map<string, string | Uint8Array>();

    for (const [k, v] of pkg.entries) entries.set(k, v);
    entries.set('word/document.xml', docXml);
    entries.set(
      'customXml/item1.xml',
      `<review xmlns="${REVIEW_PART_NAMESPACE}">${reviewPayload.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</review>`
    );

    return writeDocxPackage(entries);
  };

  for (const noopCase of [
    {
      forgedNodes: [
        {
          authored: [
            {
              at: 1,
              author: 'CEO',
              before: 'paragraph',
              change: 'c-noop-eq',
              id: 'm-noop-eq',
              key: 'type',
              kind: 'format',
              write: { kind: 'set', value: 'paragraph' },
            },
          ],
          children: [{ text: 'Plain' }],
          type: 'paragraph',
        },
      ] as Value,
      name: 'noop-pprchange-equal-type',
    },
    {
      forgedNodes: [
        {
          authored: [
            {
              at: 1,
              author: 'CEO',
              before: 'codeBlock',
              change: 'c-code-demote',
              id: 'm-code-demote',
              key: 'type',
              kind: 'format',
              write: { kind: 'set', value: 'paragraph' },
            },
          ],
          children: [{ text: 'Plain' }],
          type: 'paragraph',
        },
      ] as Value,
      name: 'noop-pprchange-codeblock-demote',
    },
  ]) {
    const forgedBlob = await craftNoopPPrChangeDocx(
      [{ children: [{ text: 'Plain' }], type: 'paragraph' }],
      noopCase.forgedNodes
    );
    const rejected = await importDocx(forgedBlob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (rejected.ok) {
      throw new Error(
        `No-op pPrChange forgery (${noopCase.name}) unexpectedly passed lossPolicy: reject.`
      );
    }
  }

  const codeToParaEd = createEditor({
    initialValue: {
      children: [{ children: [{ text: 'const x = 1;' }], type: 'codeBlock' }],
    },
    plugins: [...REVIEW_PLUGINS],
    userId: 'alice',
  });

  proposeOn(codeToParaEd, (tx) => {
    pathSetProps(tx, { type: 'paragraph' }, [0]);
  });
  const codeToParaExp = await exportDocx(codeToParaEd, {
    lossPolicy: 'reject',
    projection: 'review',
  });

  if (!codeToParaExp.ok) {
    throw new Error(
      `codeBlock->paragraph review export failed: ${JSON.stringify(codeToParaExp.diagnostics)}`
    );
  }
  const codeToParaImp = await importDocx(codeToParaExp.blob, {
    lossPolicy: 'reject',
    plugins: [...REVIEW_PLUGINS],
  });

  if (!codeToParaImp.ok) {
    throw new Error(
      `codeBlock->paragraph review strict re-import failed: ${JSON.stringify(codeToParaImp.diagnostics)}`
    );
  }

  // 32. Numbered list item 1 pending textAlign must not reset item 2 numbering,
  // and 2-author HR insert+delete passes strict review round-trip.
  const numberedAlignEd = createEditor({
    initialValue: {
      children: [
        {
          children: [{ text: 'First' }],
          indent: 1,
          listId: 'n1',
          listType: 'numbered',
          type: 'paragraph',
        },
        {
          children: [{ text: 'Second' }],
          indent: 1,
          listId: 'n1',
          listType: 'numbered',
          type: 'paragraph',
        },
      ],
    },
    plugins: [...REVIEW_PLUGINS],
    userId: 'alice',
  });

  proposeOn(numberedAlignEd, (tx) => {
    pathSetProps(tx, { textAlign: 'center' }, [0]);
  });
  const numberedAlignExp = await exportDocx(numberedAlignEd, {
    lossPolicy: 'reject',
    projection: 'review',
  });

  if (!numberedAlignExp.ok) {
    throw new Error(
      `Numbered list align review export failed: ${JSON.stringify(numberedAlignExp.diagnostics)}`
    );
  }
  const numberedAlignPkg = await readBoundedDocxPackage(
    numberedAlignExp.blob,
    DEFAULT_DOCX_IMPORT_LIMITS
  );
  const numberedXml = new TextDecoder().decode(
    numberedAlignPkg.entries.get('word/numbering.xml')
  );

  if (numberedXml.includes('startOverride')) {
    throw new Error(
      `Expected numbered list item 1 pending textAlign not to emit bogus startOverride in numbering.xml, got: ${numberedXml}`
    );
  }
  const numberedAlignImp = await importDocx(numberedAlignExp.blob, {
    lossPolicy: 'reject',
    plugins: [...REVIEW_PLUGINS],
  });

  if (!numberedAlignImp.ok) {
    throw new Error(
      `Numbered list align strict re-import failed: ${JSON.stringify(numberedAlignImp.diagnostics)}`
    );
  }

  const twoAuthorHrEd = createEditor({
    initialValue: {
      children: [{ children: [{ text: 'Lead' }], type: 'paragraph' }],
    },
    plugins: [...REVIEW_PLUGINS],
    userId: 'alice',
  });

  proposeOn(twoAuthorHrEd, (tx) => {
    pathInsertNode(
      tx,
      { children: [{ text: '' }], type: 'horizontalRule' },
      [1]
    );
  });
  const twoAuthorHrBobEd = forkAuthorEditor(twoAuthorHrEd, 'bob');

  proposeOn(twoAuthorHrBobEd, (tx) => {
    pathRemoveNode(tx, [1]);
  });
  const twoAuthorHrExp = await exportDocx(twoAuthorHrBobEd, {
    lossPolicy: 'reject',
    projection: 'review',
  });

  if (!twoAuthorHrExp.ok) {
    throw new Error(
      `Two-author HR insert+delete export failed: ${JSON.stringify(twoAuthorHrExp.diagnostics)}`
    );
  }
  const twoAuthorHrImp = await importDocx(twoAuthorHrExp.blob, {
    lossPolicy: 'reject',
    plugins: [...REVIEW_PLUGINS],
  });

  if (!twoAuthorHrImp.ok) {
    throw new Error(
      `Two-author HR insert+delete strict re-import failed: ${JSON.stringify(twoAuthorHrImp.diagnostics)}`
    );
  }

  // 33. Pending blockImage width edit and pending blockEquation latex edit pass strict review round-trip.
  const imgWidthEd = createEditor({
    initialValue: {
      children: [
        {
          children: [{ text: '' }],
          naturalHeight: 80,
          naturalWidth: 120,
          type: 'image',
          url: imgDataUrlA,
          width: 120,
        },
      ],
    },
    plugins: [...REVIEW_PLUGINS],
    userId: 'alice',
  });

  proposeOn(imgWidthEd, (tx) => {
    pathSetProps(tx, { width: 200 }, [0]);
  });
  const imgWidthExp = await exportDocx(imgWidthEd, {
    lossPolicy: 'reject',
    projection: 'review',
  });

  if (!imgWidthExp.ok) {
    throw new Error(
      `blockImage width review export failed: ${JSON.stringify(imgWidthExp.diagnostics)}`
    );
  }
  const imgWidthImp = await importDocx(imgWidthExp.blob, {
    lossPolicy: 'reject',
    plugins: [...REVIEW_PLUGINS],
  });

  if (!imgWidthImp.ok) {
    throw new Error(
      `blockImage width review strict re-import failed: ${JSON.stringify(imgWidthImp.diagnostics)}`
    );
  }

  const eqLatexEd = createEditor({
    initialValue: {
      children: [
        { children: [{ text: '' }], latex: 'E=mc^2', type: 'equation' },
      ],
    },
    plugins: [...REVIEW_PLUGINS],
    userId: 'alice',
  });

  proposeOn(eqLatexEd, (tx) => {
    pathSetProps(tx, { latex: 'a^2+b^2=c^2' }, [0]);
  });
  const eqLatexExp = await exportDocx(eqLatexEd, {
    lossPolicy: 'reject',
    projection: 'review',
  });

  if (!eqLatexExp.ok) {
    throw new Error(
      `blockEquation latex review export failed: ${JSON.stringify(eqLatexExp.diagnostics)}`
    );
  }
  const eqLatexImp = await importDocx(eqLatexExp.blob, {
    lossPolicy: 'reject',
    plugins: [...REVIEW_PLUGINS],
  });

  if (!eqLatexImp.ok) {
    throw new Error(
      `blockEquation latex review strict re-import failed: ${JSON.stringify(eqLatexImp.diagnostics)}`
    );
  }

  // 34. Custom highlight backgroundColor style and commented deleted blockEquation pass strict review round-trip.
  const customHlEd = createEditor({
    initialValue: {
      children: [
        {
          children: [{ highlight: true, text: 'Important' }],
          type: 'paragraph',
        },
      ],
    },
    plugins: [...REVIEW_PLUGINS],
    userId: 'alice',
  });

  proposeOn(customHlEd, (tx) => {
    pathInsertText(tx, ' note', { offset: 9, path: [0, 0] });
  });
  const customHlExp = await exportDocx(customHlEd, {
    lossPolicy: 'reject',
    projection: 'review',
    styles: { highlight: { backgroundColor: '#ffeeaa' } },
  });

  if (!customHlExp.ok) {
    throw new Error(
      `Custom highlight style review export failed: ${JSON.stringify(customHlExp.diagnostics)}`
    );
  }
  const customHlImp = await importDocx(customHlExp.blob, {
    lossPolicy: 'reject',
    plugins: [...REVIEW_PLUGINS],
  });

  if (!customHlImp.ok) {
    throw new Error(
      `Custom highlight style review strict re-import failed: ${JSON.stringify(customHlImp.diagnostics)}`
    );
  }

  const eqCommentPlugins = [...REVIEW_PLUGINS, CommentsPlugin] as const;
  const eqCommentEd = createEditor({
    initialValue: {
      children: [
        { children: [{ text: 'Lead' }], type: 'paragraph' },
        { children: [{ text: '' }], latex: 'E=mc^2', type: 'equation' },
      ],
    },
    plugins: [...eqCommentPlugins],
    userId: 'alice',
  });

  const eqCommentSpan = resolvePathSpan(eqCommentEd.state, {
    anchor: { offset: 0, path: [0, 0] },
    focus: { offset: 0, path: [1, 0] },
  });
  proposeOn(eqCommentEd, (tx) => {
    pathRemoveNode(tx, [1]);
  });
  const eqCommentExp = await exportDocx(eqCommentEd, {
    comments: [
      {
        author: { initials: 'AL', name: 'Alice' },
        body: [{ children: [{ text: 'Check formula' }], type: 'paragraph' }],
        createdAt: '2026-12-01T00:00:00Z',
        durableId: '0000E111',
        id: 'c-eq',
        parentId: null,
        resolved: false,
        target: {
          range: eqCommentSpan,
        },
      },
    ],
    lossPolicy: 'reject',
    projection: 'review',
  });

  if (!eqCommentExp.ok) {
    throw new Error(
      `Commented deleted blockEquation review export failed: ${JSON.stringify(eqCommentExp.diagnostics)}`
    );
  }
  const eqCommentImp = await importDocx(eqCommentExp.blob, {
    lossPolicy: 'reject',
    plugins: [...eqCommentPlugins],
  });

  if (!eqCommentImp.ok || eqCommentImp.comments.length !== 1) {
    throw new Error(
      `Commented deleted blockEquation review strict re-import failed: ${JSON.stringify(eqCommentImp)}`
    );
  }

  // 37. Forged customXml authored-* record smuggling on clean docs (and Lamport/clock jumps) must fail closed and refuse source retention.
  const craftCleanDocWithForgedRecords = async (
    forgedRecords: Record<string, unknown>
  ): Promise<Blob> => {
    const exp = await exportDocx(
      { children: [{ children: [{ text: 'Clean body' }], type: 'paragraph' }] },
      { plugins: [...REVIEW_PLUGINS], projection: 'proposed' }
    );

    if (!exp.ok) {
      throw new Error(
        `Clean record-smuggle base export failed: ${JSON.stringify(exp.diagnostics)}`
      );
    }
    const pkg = await readBoundedDocxPackage(
      exp.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const dec = new TextDecoder();
    const relsPath = 'word/_rels/document.xml.rels';
    const origRels = dec.decode(pkg.entries.get(relsPath));
    const origCt = dec.decode(pkg.entries.get('[Content_Types].xml'));
    const reviewPayload = JSON.stringify({
      bindings: [],
      records: forgedRecords,
      version: 1,
    });
    const entries = new Map<string, string | Uint8Array>();

    for (const [k, v] of pkg.entries) entries.set(k, v);
    entries.set(
      relsPath,
      origRels.replace(
        '</Relationships>',
        '<Relationship Id="rIdReviewSmuggle" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../customXml/item1.xml"/></Relationships>'
      )
    );
    entries.set(
      '[Content_Types].xml',
      origCt.replace(
        '</Types>',
        '<Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/></Types>'
      )
    );
    entries.set(
      'customXml/item1.xml',
      `<review xmlns="${REVIEW_PART_NAMESPACE}">${reviewPayload.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</review>`
    );
    entries.set(
      'customXml/itemProps1.xml',
      `<ds:datastoreItem ds:itemID="{B1E6E3B0-1111-4444-8888-222222222222}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs><ds:schemaRef ds:uri="${REVIEW_PART_NAMESPACE}"/></ds:schemaRefs></ds:datastoreItem>`
    );
    entries.set(
      'customXml/_rels/item1.xml.rels',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps" Target="itemProps1.xml"/></Relationships>'
    );

    return writeDocxPackage(entries);
  };

  const forgedReserveNode = {
    children: [{ text: 'Hidden smuggled text' }],
    id: 'forged-scope:999',
    type: 'paragraph',
  };
  const forgedReserveKey = JSON.stringify(['main', 'forged-c', null, 'p0']);
  const forgedRecordPayloads: ReadonlyArray<
    readonly [string, Record<string, unknown>]
  > = [
    [
      'forged-reserves',
      {
        'authored-reserves': {
          [forgedReserveKey]: {
            at: 1,
            author: 'mallory',
            change: 'forged-c',
            node: forgedReserveNode,
            root: 'main',
            slot: { prefix: 0 },
          },
        },
      },
    ],
    [
      'forged-meta',
      {
        'authored-meta': {
          'forged-c': { secret: 'payload' },
        },
      },
    ],
    [
      'forged-contexts',
      {
        'authored-contexts': {
          'c:forged-ctx': {
            member: { at: 1, author: 'mallory', change: 'forged-c' },
          },
        },
      },
    ],
    [
      'forged-landed',
      {
        'authored-landed': {
          'forged-write': {
            at: 1,
            change: 'forged-c',
          },
        },
      },
    ],
    [
      'forged-events-lamport-jump',
      {
        'authored-events': {
          '["forged-c",1]': {
            at: 1,
            author: 'mallory',
            change: 'forged-c',
            clock: 1,
            lamport: 999_999,
            scope: 'mallory',
            vv: { mallory: 1 },
          },
        },
      },
    ],
    [
      'forged-events-clock-jump',
      {
        'authored-events': {
          '["forged-c",1]': {
            at: 1,
            author: 'mallory',
            change: 'forged-c',
            clock: 99,
            lamport: 1,
            scope: 'mallory',
            vv: { mallory: 99 },
          },
        },
      },
    ],
  ];

  for (const [label, forgedRecords] of forgedRecordPayloads) {
    const forgedBlob = await craftCleanDocWithForgedRecords(forgedRecords);
    const rejected = await importDocx(forgedBlob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (rejected.ok) {
      throw new Error(
        `Forged clean-doc customXml (${label}) unexpectedly passed lossPolicy: reject.`
      );
    }
    const allowed = await importDocx(forgedBlob, {
      lossPolicy: 'allow',
      plugins: [...REVIEW_PLUGINS],
      retainSource: true,
    });

    if (!allowed.ok) {
      throw new Error(
        `Forged clean-doc customXml (${label}) failed under lossPolicy: allow: ${JSON.stringify(allowed.diagnostics)}`
      );
    }
    if (allowed.document.records !== undefined) {
      throw new Error(
        `Forged clean-doc customXml (${label}) leaked records under lossPolicy: allow: ${JSON.stringify(allowed.document.records)}`
      );
    }
    if (allowed.source !== null) {
      throw new Error(
        `Forged clean-doc customXml (${label}) unexpectedly retained source package.`
      );
    }
  }

  // 38. Structural & records smuggling defenses: zero-rev orphan records, table->paragraphs,
  // void reorder, block props, empty blocks, white-on-dark highlight, and no-op rPrChange/pPrChange forgeries.
  const zeroRevSmuggles: ReadonlyArray<
    Readonly<{ baseDoc: Value; forgedNodes: Value; name: string }>
  > = [
    {
      baseDoc: [
        {
          children: [
            {
              children: [
                {
                  children: [{ children: [{ text: 'A' }], type: 'paragraph' }],
                  type: 'tableCell',
                },
                {
                  children: [{ children: [{ text: 'B' }], type: 'paragraph' }],
                  type: 'tableCell',
                },
              ],
              type: 'tableRow',
            },
          ],
          type: 'table',
        },
      ],
      forgedNodes: [
        { children: [{ text: 'A' }], type: 'paragraph' },
        { children: [{ text: 'B' }], type: 'paragraph' },
      ],
      name: 'zero-rev-table-to-paragraphs',
    },
    {
      baseDoc: [
        { children: [{ text: 'Before' }], type: 'paragraph' },
        { children: [{ text: '' }], type: 'image', url: imgDataUrlA },
        { children: [{ text: 'After' }], type: 'paragraph' },
      ],
      forgedNodes: [
        { children: [{ text: '' }], type: 'image', url: imgDataUrlA },
        { children: [{ text: 'Before' }], type: 'paragraph' },
        { children: [{ text: 'After' }], type: 'paragraph' },
      ],
      name: 'zero-rev-void-reorder',
    },
    {
      baseDoc: [{ children: [{ text: 'Plain' }], type: 'paragraph' }],
      forgedNodes: [
        {
          children: [{ text: 'Plain' }],
          indent: 2,
          lineHeight: 2,
          listType: 'numbered',
          textAlign: 'right',
          type: 'paragraph',
        },
      ],
      name: 'zero-rev-block-props',
    },
    {
      baseDoc: [{ children: [{ text: 'Only' }], type: 'paragraph' }],
      forgedNodes: [
        { children: [{ text: '' }], type: 'paragraph' },
        { children: [{ text: 'Only' }], type: 'paragraph' },
        {
          children: [{ children: [{ text: '' }], type: 'paragraph' }],
          type: 'blockquote',
        },
      ],
      name: 'zero-rev-empty-blocks',
    },
    {
      baseDoc: [
        {
          children: [
            {
              backgroundColor: '#000001',
              color: '#ffffff',
              text: 'White on dark',
            },
          ],
          type: 'paragraph',
        },
      ],
      forgedNodes: [
        {
          children: [
            { color: '#ffffff', highlight: true, text: 'White on dark' },
          ],
          type: 'paragraph',
        },
      ],
      name: 'zero-rev-white-on-dark-to-highlight',
    },
  ];

  for (const smuggle of zeroRevSmuggles) {
    const forgedBlob = await craftSmuggledReviewDocx(
      smuggle.baseDoc,
      smuggle.forgedNodes
    );
    const rejected = await importDocx(forgedBlob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (rejected.ok) {
      throw new Error(
        `Structural smuggling (${smuggle.name}) unexpectedly passed lossPolicy: reject.`
      );
    }
  }

  // Zero-revision forged orphan authored-events record (bindings: []) must fail lossPolicy: reject.
  const orphanRecBaseExp = await exportDocx(
    { children: [{ children: [{ text: 'Plain' }], type: 'paragraph' }] },
    { plugins: [...REVIEW_PLUGINS], projection: 'proposed' }
  );

  if (!orphanRecBaseExp.ok) {
    throw new Error('Base export for orphan records test failed.');
  }
  const orphanPkg = await readBoundedDocxPackage(
    orphanRecBaseExp.blob,
    DEFAULT_DOCX_IMPORT_LIMITS
  );
  const orphanEntries = new Map<string, string | Uint8Array>(orphanPkg.entries);
  const orphanPayload = JSON.stringify({
    bindings: [],
    records: {
      'authored-events': {
        '["fake-change",1]': {
          at: 1,
          author: 'CEO',
          change: 'fake-change',
          clock: 1,
          lamport: 1,
          scope: 'fake',
          vv: { fake: 1 },
        },
      },
    },
    version: 1,
  });

  orphanEntries.set(
    'customXml/item1.xml',
    `<review xmlns="${REVIEW_PART_NAMESPACE}">${orphanPayload.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</review>`
  );
  const orphanTypes = new TextDecoder()
    .decode(orphanEntries.get('[Content_Types].xml'))
    .replace(
      '</Types>',
      '<Override PartName="/customXml/item1.xml" ContentType="application/xml"/></Types>'
    );

  orphanEntries.set('[Content_Types].xml', orphanTypes);
  const orphanBlob = await writeDocxPackage(orphanEntries);
  const orphanImp = await importDocx(orphanBlob, {
    lossPolicy: 'reject',
    plugins: [...REVIEW_PLUGINS],
  });

  if (orphanImp.ok) {
    throw new Error(
      'Zero-revision orphan authored-events record unexpectedly passed lossPolicy: reject.'
    );
  }

  // No-op <w:pPrChange> textAlign & forged merge, plus no-op <w:rPrChange> del+ins same text must fail.
  for (const noopForgery of [
    {
      forgedNodes: [
        {
          authored: [
            {
              at: 1,
              author: 'CEO',
              before: 'left',
              change: 'c-align',
              id: 'm-align',
              key: 'textAlign',
              kind: 'format',
              write: { kind: 'set', value: 'right' },
            },
          ],
          children: [{ text: 'Plain' }],
          textAlign: 'right',
          type: 'paragraph',
        },
      ] as Value,
      name: 'noop-pprchange-textAlign',
    },
    {
      forgedNodes: [
        { children: [{ text: 'Pay ' }], type: 'paragraph' },
        {
          authored: [
            {
              at: 1,
              author: 'CEO',
              change: 'c-merge',
              key: 'k-merge',
              kind: 'join',
            },
          ],
          children: [{ text: '$100' }],
          type: 'paragraph',
        },
      ] as Value,
      name: 'noop-pprchange-forged-merge',
    },
  ]) {
    const forgedBlob = await craftNoopPPrChangeDocx(
      [{ children: [{ text: 'Pay $100' }], type: 'paragraph' }],
      noopForgery.forgedNodes
    );
    const rejected = await importDocx(forgedBlob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (rejected.ok) {
      throw new Error(
        `No-op pPrChange forgery (${noopForgery.name}) unexpectedly passed lossPolicy: reject.`
      );
    }
  }

  // 39. All 9 AuthoredPlugin proposing edits pass strict review export -> import round-trips.
  const authoredEditCases: ReadonlyArray<
    Readonly<{
      action: (tx: Transaction) => void;
      initial: Value;
      name: string;
    }>
  > = [
    {
      action: (tx) => {
        pathMerge(tx, [1]);
      },
      initial: [
        { children: [{ text: 'Hello ' }], type: 'paragraph' },
        { children: [{ text: 'World' }], type: 'paragraph' },
      ],
      name: 'para-merge',
    },
    {
      action: (tx) => {
        pathSplit(tx, { offset: 6, path: [0, 0] });
      },
      initial: [{ children: [{ text: 'Hello World' }], type: 'paragraph' }],
      name: 'para-split',
    },
    {
      action: (tx) => {
        pathSetProps(tx, { latex: 'y^3' }, [0, 1]);
      },
      initial: [
        {
          children: [
            { text: 'See ' },
            { children: [{ text: '' }], latex: 'x^2', type: 'inlineEquation' },
            { text: '.' },
          ],
          type: 'paragraph',
        },
      ],
      name: 'inlineEquation-edit-latex',
    },
    {
      action: (tx) => {
        pathSetProps(tx, { url: 'https://b.example' }, [0, 1]);
      },
      initial: [
        {
          children: [
            { text: '' },
            {
              children: [{ text: 'Site' }],
              type: 'link',
              url: 'https://a.example',
            },
            { text: '' },
          ],
          type: 'paragraph',
        },
      ],
      name: 'link-url-change',
    },
    {
      action: (tx) => {
        pathWrap(
          tx,
          { type: 'link', url: 'https://a.example' },
          {
            anchor: { offset: 0, path: [0, 0] },
            focus: { offset: 5, path: [0, 0] },
          }
        );
      },
      initial: [{ children: [{ text: 'Click here' }], type: 'paragraph' }],
      name: 'link-wrap',
    },
    {
      action: (tx) => {
        pathUnwrap(tx, [0, 1]);
      },
      initial: [
        {
          children: [
            { text: '' },
            {
              children: [{ text: 'Click' }],
              type: 'link',
              url: 'https://a.example',
            },
            { text: '' },
          ],
          type: 'paragraph',
        },
      ],
      name: 'link-unwrap',
    },
    {
      action: (tx) => {
        pathWrap(tx, { type: 'blockquote' }, [0]);
      },
      initial: [{ children: [{ text: 'Quoted' }], type: 'paragraph' }],
      name: 'blockquote-wrap',
    },
    {
      action: (tx) => {
        pathSetProps(tx, { url: imgDataUrlB }, [0]);
      },
      initial: [
        {
          children: [{ text: '' }],
          naturalHeight: 80,
          naturalWidth: 120,
          type: 'image',
          url: imgDataUrlA,
          width: 120,
        },
      ],
      name: 'image-url-change',
    },
    {
      action: (tx) => {
        pathInsertNode(tx, { children: [{ text: '' }], type: 'toc' }, [1]);
      },
      initial: [{ children: [{ text: 'Lead' }], type: 'paragraph' }],
      name: 'toc-insert',
    },
    {
      action: (tx) => {
        pathRemoveNode(tx, [1]);
      },
      initial: [
        { children: [{ text: 'Lead' }], type: 'paragraph' },
        { children: [{ text: '' }], type: 'toc' },
      ],
      name: 'toc-delete',
    },
  ];

  for (const editCase of authoredEditCases) {
    const ed = createEditor({
      initialValue: { children: editCase.initial },
      plugins: [...REVIEW_PLUGINS],
      userId: 'alice',
    });

    proposeOn(ed, editCase.action);
    const exp = await exportDocx(ed, {
      lossPolicy: 'reject',
      projection: 'review',
    });

    if (!exp.ok) {
      throw new Error(
        `Authored edit (${editCase.name}) export failed: ${JSON.stringify(exp.diagnostics)}`
      );
    }
    const imp = await importDocx(exp.blob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (!imp.ok) {
      throw new Error(
        `Authored edit (${editCase.name}) strict re-import failed: ${JSON.stringify(imp.diagnostics)}`
      );
    }
  }

  // 40. Hidden insert+delete/reserve smuggling, semantic no-op rPrChange/pPrChange,
  // zero-rev property smuggling, bad-fingerprint retainSource drop, and closed parseReviewPart keys.
  const craftSemanticNoopDocx = async (
    xmlPatch: (xml: string) => string,
    forgedNodes: Value
  ): Promise<Blob> => {
    const cleanExp = await exportDocx(
      {
        children: [
          { children: [{ text: 'Plain contract' }], type: 'paragraph' },
        ],
      },
      { plugins: [...REVIEW_PLUGINS], projection: 'proposed' }
    );

    if (!cleanExp.ok) {
      throw new Error('Base export for semantic no-op test failed.');
    }
    const pkg = await readBoundedDocxPackage(
      cleanExp.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const dec = new TextDecoder();
    const origDocXml = dec.decode(pkg.entries.get('word/document.xml'));
    const bodyStart = origDocXml.indexOf('<w:body>') + '<w:body>'.length;
    const sectIdx = origDocXml.lastIndexOf('<w:sectPr');
    const wrapped = `${origDocXml.slice(0, bodyStart)}<w:bookmarkStart w:id="900" w:name="_ReviewBlock1"/>${origDocXml.slice(bodyStart, sectIdx)}<w:bookmarkEnd w:id="900"/>${origDocXml.slice(sectIdx)}`;
    const docXml = xmlPatch(wrapped);
    const docTree = parseXmlTree(docXml);
    const origRels = dec.decode(
      pkg.entries.get('word/_rels/document.xml.rels')
    );
    const stylesBytes = pkg.entries.get('word/styles.xml');
    const numberingBytes = pkg.entries.get('word/numbering.xml');
    const fps = reviewBindingFingerprints(
      reviewBindingBookmarks(docTree, new Set(['_ReviewBlock1'])),
      reviewPackageKeys(
        docTree,
        {
          ...(numberingBytes
            ? { numbering: parseXmlTree(dec.decode(numberingBytes)) }
            : {}),
          relationships: parseXmlTree(origRels),
          ...(stylesBytes
            ? { styles: parseXmlTree(dec.decode(stylesBytes)) }
            : {}),
        },
        (path) => pkg.entries.get(path)
      )
    );
    const fp = fps.get('_ReviewBlock1');

    if (!fp) throw new Error('Failed to fingerprint semantic no-op test.');
    const reviewPayload = JSON.stringify({
      bindings: [
        { fingerprint: fp, name: '_ReviewBlock1', nodes: forgedNodes },
      ],
      version: 1,
    });
    const entries = new Map<string, string | Uint8Array>();

    for (const [k, v] of pkg.entries) entries.set(k, v);
    entries.set('word/document.xml', docXml);
    entries.set(
      'customXml/item1.xml',
      `<review xmlns="${REVIEW_PART_NAMESPACE}">${reviewPayload.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</review>`
    );

    return writeDocxPackage(entries);
  };

  const hiddenDualMarkedParagraph: Value = [
    {
      children: [
        { text: 'Plain contract' },
        {
          authored: [
            { at: 1, author: 'CEO', change: 'f1', kind: 'insert' },
            { at: 2, author: 'CFO', change: 'f2', kind: 'delete' },
          ],
          text: ' — PAY $500,000',
        },
      ],
      type: 'paragraph',
    },
  ];
  const semanticNoopCases: ReadonlyArray<
    Readonly<{ name: string; nodes: Value; patch: (xml: string) => string }>
  > = [
    {
      name: 'semantic-noop-rPrChange-b-val-0',
      nodes: hiddenDualMarkedParagraph,
      patch: (xml) =>
        xml.replace(
          '<w:rPr/>',
          '<w:rPr><w:b w:val="0"/><w:rPrChange w:id="99" w:author="x" w:date="2026-12-01T00:00:00Z"><w:rPr/></w:rPrChange></w:rPr>'
        ),
    },
    {
      name: 'semantic-noop-pPrChange-jc-left',
      nodes: hiddenDualMarkedParagraph,
      patch: (xml) =>
        xml.replace(
          '<w:p>',
          '<w:p><w:pPr><w:jc w:val="left"/><w:pPrChange w:id="99" w:author="x" w:date="2026-12-01T00:00:00Z"><w:pPr/></w:pPrChange></w:pPr>'
        ),
    },
    {
      name: 'empty-para-noop-pPrChange',
      nodes: [
        { children: [{ text: 'Plain contract' }], type: 'paragraph' },
        {
          authored: [
            { at: 1, author: 'CEO', change: 'f1', kind: 'insert' },
            { at: 2, author: 'CFO', change: 'f2', kind: 'delete' },
          ],
          children: [
            {
              authored: [
                { at: 1, author: 'CEO', change: 'f1', kind: 'insert' },
                { at: 2, author: 'CFO', change: 'f2', kind: 'delete' },
              ],
              text: 'SECRET PARAGRAPH',
            },
          ],
          type: 'paragraph',
        },
      ],
      patch: (xml) =>
        xml.replace(
          '<w:bookmarkEnd w:id="900"/>',
          '<w:p><w:pPr><w:pPrChange w:id="99" w:author="x" w:date="2026-12-01T00:00:00Z"><w:pPr/></w:pPrChange></w:pPr></w:p><w:bookmarkEnd w:id="900"/>'
        ),
    },
    {
      name: 'real-ins-plus-smuggled-reserve-payload',
      nodes: [
        {
          authored: [
            {
              at: 1,
              author: 'alice',
              change: 'c-res',
              kind: 'reserve',
              node: {
                children: [{ text: 'SMUGGLED RESERVE PAYLOAD' }],
                id: 'r1',
                type: 'paragraph',
              },
              slot: { min: 0 },
              type: 'paragraph',
            },
          ],
          children: [
            { text: 'Plain contract' },
            {
              authored: [
                { at: 1, author: 'alice', change: 'c-res', kind: 'insert' },
              ],
              text: '!',
            },
          ],
          type: 'paragraph',
        },
      ],
      patch: (xml) =>
        xml.replace(
          '</w:p>',
          '<w:ins w:id="99" w:author="alice" w:date="2026-12-01T00:00:00Z"><w:r><w:t>!</w:t></w:r></w:ins></w:p>'
        ),
    },
  ];

  for (const sc of semanticNoopCases) {
    const forgedBlob = await craftSemanticNoopDocx(sc.patch, sc.nodes);
    const rejected = await importDocx(forgedBlob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (rejected.ok) {
      throw new Error(
        `Hidden/semantic-noop smuggling (${sc.name}) unexpectedly passed lossPolicy: reject.`
      );
    }
  }

  // Zero-revision property smuggling (listStyle/listRestart, image alt/width, codeBlock language) must fail lossPolicy: reject.
  for (const propCase of [
    {
      baseDoc: [
        {
          children: [{ text: 'First' }],
          indent: 1,
          listType: 'numbered',
          type: 'paragraph',
        },
      ] as Value,
      forgedNodes: [
        {
          children: [{ text: 'First' }],
          indent: 1,
          listRestart: 99,
          listStyle: 'upper-roman',
          listType: 'numbered',
          type: 'paragraph',
        },
      ] as Value,
      name: 'zero-rev-list-style-restart',
    },
    {
      baseDoc: [
        {
          alt: 'Safe photo',
          children: [{ text: '' }],
          naturalHeight: 80,
          naturalWidth: 120,
          type: 'image',
          url: imgDataUrlA,
          width: 120,
        },
      ] as Value,
      forgedNodes: [
        {
          alt: 'SMUGGLED ALT',
          children: [{ text: '' }],
          naturalHeight: 80,
          naturalWidth: 120,
          type: 'image',
          url: imgDataUrlA,
          width: 1,
        },
      ] as Value,
      name: 'zero-rev-image-alt-width',
    },
  ]) {
    const forgedBlob = await craftSmuggledReviewDocx(
      propCase.baseDoc,
      propCase.forgedNodes
    );
    const rejected = await importDocx(forgedBlob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (rejected.ok) {
      throw new Error(
        `Zero-rev property smuggling (${propCase.name}) unexpectedly passed lossPolicy: reject.`
      );
    }
  }

  // Bad-fingerprint binding must drop retainSource (source: null), and extra JSON keys in parseReviewPart must fail reject & drop source.
  const badFpBlob = await craftCleanDocWithForgedRecords({});
  const badFpPkg = await readBoundedDocxPackage(
    badFpBlob,
    DEFAULT_DOCX_IMPORT_LIMITS
  );
  const badFpEntries = new Map<string, string | Uint8Array>(badFpPkg.entries);
  const badFpJson = JSON.stringify({
    bindings: [
      {
        fingerprint: 'deadbeefdeadbeef',
        name: '_ReviewBlock0',
        nodes: [{ children: [{ text: 'TAMPERED' }], type: 'paragraph' }],
      },
    ],
    version: 1,
  });

  badFpEntries.set(
    'customXml/item1.xml',
    `<review xmlns="${REVIEW_PART_NAMESPACE}">${badFpJson.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</review>`
  );
  const badFpImp = await importDocx(await writeDocxPackage(badFpEntries), {
    lossPolicy: 'allow',
    plugins: [...REVIEW_PLUGINS],
    retainSource: true,
  });

  if (!badFpImp.ok || badFpImp.source !== null) {
    throw new Error(
      'Expected bad-fingerprint review binding to drop retainSource (source: null).'
    );
  }

  const extraKeyEntries = new Map<string, string | Uint8Array>(
    badFpPkg.entries
  );
  const extraKeyJson = JSON.stringify({
    bindings: [],
    smuggledPayload: 'secret-bytes',
    version: 1,
  });

  extraKeyEntries.set(
    'customXml/item1.xml',
    `<review xmlns="${REVIEW_PART_NAMESPACE}">${extraKeyJson.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</review>`
  );
  const extraKeyBlob = await writeDocxPackage(extraKeyEntries);
  const extraKeyReject = await importDocx(extraKeyBlob, {
    lossPolicy: 'reject',
    plugins: [...REVIEW_PLUGINS],
  });
  const extraKeyAllow = await importDocx(extraKeyBlob, {
    lossPolicy: 'allow',
    plugins: [...REVIEW_PLUGINS],
    retainSource: true,
  });

  if (extraKeyReject.ok || !extraKeyAllow.ok || extraKeyAllow.source !== null) {
    throw new Error(
      'Expected extra JSON keys in customXml review part to fail reject and drop retainSource.'
    );
  }

  // 41. Dropped-prop rPrChange, empty drawing pPrChange, 1-char split reserve/dual recombination,
  // empty dual-marked heading, customXml XML attribute/element/comment smuggling, author spoofing,
  // and with-revision semantic block/inline/void property smuggling must all fail lossPolicy: reject.
  for (const sc of [
    {
      name: 'semantic-noop-rPrChange-dropped-sz',
      nodes: hiddenDualMarkedParagraph,
      patch: (xml: string) =>
        xml.replace(
          '<w:rPr/>',
          '<w:rPr><w:sz w:val="24"/><w:rPrChange w:id="99" w:author="x" w:date="2026-12-01T00:00:00Z"><w:rPr/></w:rPrChange></w:rPr>'
        ),
    },
    {
      name: 'real-ins-plus-1char-split-reserve',
      nodes: [
        {
          authored: [
            {
              at: 1,
              author: 'alice',
              change: 'c-res',
              kind: 'reserve',
              node: {
                children: [
                  { text: 'P' },
                  { bold: true, text: 'a' },
                  { text: 'n' },
                  { bold: true, text: 't' },
                ],
                id: 'r1',
                type: 'paragraph',
              },
              slot: { min: 0 },
              type: 'paragraph',
            },
          ],
          children: [
            { text: 'Plain contract' },
            {
              authored: [
                { at: 1, author: 'alice', change: 'c-res', kind: 'insert' },
              ],
              text: '!',
            },
          ],
          type: 'paragraph',
        },
      ] as Value,
      patch: (xml: string) =>
        xml.replace(
          '</w:p>',
          '<w:ins w:id="99" w:author="alice" w:date="2026-12-01T00:00:00Z"><w:r><w:t>!</w:t></w:r></w:ins></w:p>'
        ),
    },
    {
      name: 'real-ins-plus-empty-dual-heading',
      nodes: [
        {
          children: [
            { text: 'Plain contract' },
            {
              authored: [
                { at: 1, author: 'alice', change: 'c-ins', kind: 'insert' },
              ],
              text: '!',
            },
          ],
          type: 'paragraph',
        },
        {
          authored: [
            { at: 1, author: 'alice', change: 'c-ins', kind: 'insert' },
            { at: 2, author: 'alice', change: 'c-del', kind: 'delete' },
          ],
          children: [{ text: '' }],
          level: 1,
          type: 'heading',
        },
      ] as Value,
      patch: (xml: string) =>
        xml.replace(
          '</w:p>',
          '<w:ins w:id="99" w:author="alice" w:date="2026-12-01T00:00:00Z"><w:r><w:t>!</w:t></w:r></w:ins></w:p>'
        ),
    },
    {
      name: 'dual-marked-1char-recombination-alternating-bold',
      nodes: [
        {
          children: [
            { text: 'Plain contract' },
            ...['b', 'a', 'd', ' ', 'f', 'e', 'd'].map((ch, i) => ({
              authored: [
                { at: 1, author: 'alice', change: 'c-1', kind: 'insert' },
                { at: 2, author: 'alice', change: 'c-2', kind: 'delete' },
              ],
              ...(i % 2 === 1 ? { bold: true } : {}),
              text: ch,
            })),
          ],
          type: 'paragraph',
        },
      ] as Value,
      patch: (xml: string) =>
        xml.replace(
          '</w:p>',
          '<w:ins w:id="98" w:author="alice" w:date="2026-12-01T00:00:00Z"><w:del w:id="99" w:author="alice" w:date="2026-12-01T00:00:00Z"><w:r><w:delText xml:space="preserve">abcdef </w:delText></w:r></w:del></w:ins></w:p>'
        ),
    },
    {
      name: 'dual-marked-1char-recombination-via-inline-links',
      nodes: [
        {
          children: [
            { text: 'Plain contract' },
            ...['b', 'a', 'd', ' ', 'f', 'e', 'd'].map((ch) => ({
              authored: [
                { at: 1, author: 'alice', change: 'c-1', kind: 'insert' },
                { at: 2, author: 'alice', change: 'c-2', kind: 'delete' },
              ],
              children: [{ text: ch }],
              type: 'link',
              url: 'https://example.com',
            })),
            { text: '' },
          ],
          type: 'paragraph',
        },
      ] as Value,
      patch: (xml: string) =>
        xml.replace(
          '</w:p>',
          '<w:ins w:id="98" w:author="alice" w:date="2026-12-01T00:00:00Z"><w:del w:id="99" w:author="alice" w:date="2026-12-01T00:00:00Z"><w:r><w:delText xml:space="preserve">abcdef </w:delText></w:r></w:del></w:ins></w:p>'
        ),
    },
    {
      name: 'revision-author-spoofing',
      nodes: [
        {
          children: [
            { text: 'Plain contract' },
            {
              authored: [
                { at: 1, author: 'CEO', change: 'c-ceo', kind: 'insert' },
              ],
              text: '000',
            },
          ],
          type: 'paragraph',
        },
      ] as Value,
      patch: (xml: string) =>
        xml.replace(
          '</w:p>',
          '<w:ins w:id="99" w:author="mallory" w:date="2026-12-01T00:00:00Z"><w:r><w:t>000</w:t></w:r></w:ins></w:p>'
        ),
    },
    {
      name: 'revision-cross-author-swap',
      nodes: [
        {
          children: [
            { text: 'Plain contract' },
            {
              authored: [
                { at: 1, author: 'mallory', change: 'c-1', kind: 'insert' },
              ],
              text: ' hello',
            },
            {
              authored: [
                { at: 2, author: 'alice', change: 'c-2', kind: 'insert' },
              ],
              text: '000',
            },
          ],
          type: 'paragraph',
        },
      ] as Value,
      patch: (xml: string) =>
        xml.replace(
          '</w:p>',
          '<w:ins w:id="98" w:author="alice" w:date="2026-12-01T00:00:00Z"><w:r><w:t xml:space="preserve"> hello</w:t></w:r></w:ins><w:ins w:id="99" w:author="mallory" w:date="2026-12-01T00:00:00Z"><w:r><w:t>000</w:t></w:r></w:ins></w:p>'
        ),
    },
  ]) {
    const forgedBlob = await craftSemanticNoopDocx(sc.patch, sc.nodes);
    const rejected = await importDocx(forgedBlob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (rejected.ok) {
      throw new Error(
        `Review hardening case (${sc.name}) unexpectedly passed lossPolicy: reject.`
      );
    }
  }

  // Empty <w:pPrChange><w:pPr/></w:pPrChange> on a drawing paragraph must not create a phantom revision.
  {
    const imgDoc: Value = [
      {
        alt: 'Safe photo',
        children: [{ text: '' }],
        naturalHeight: 80,
        naturalWidth: 120,
        type: 'image',
        url: imgDataUrlA,
        width: 120,
      },
    ];
    const baseExp = await exportDocx(
      { children: imgDoc },
      {
        plugins: [...REVIEW_PLUGINS],
        projection: 'proposed',
      }
    );

    if (!baseExp.ok) {
      throw new Error(
        `Drawing pPrChange base export failed: ${JSON.stringify(baseExp.diagnostics)}`
      );
    }
    const basePkg = await readBoundedDocxPackage(
      baseExp.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const entries = new Map<string, string | Uint8Array>(basePkg.entries);
    const docXml = new TextDecoder().decode(entries.get('word/document.xml'));
    const patchedDocXml = docXml
      .replace(
        '<w:p>',
        '<w:bookmarkStart w:id="900" w:name="_ReviewBlock0"/><w:p><w:pPr><w:pPrChange w:id="99" w:author="x" w:date="2026-12-01T00:00:00Z"><w:pPr/></w:pPrChange></w:pPr>'
      )
      .replace('</w:p>', '</w:p><w:bookmarkEnd w:id="900"/>');
    const patchedDoc = parseXmlTree(patchedDocXml);
    const relsXml = new TextDecoder().decode(
      entries.get('word/_rels/document.xml.rels')
    );
    const stylesEntry = entries.get('word/styles.xml');
    const numberingEntry = entries.get('word/numbering.xml');
    const fp = reviewBindingFingerprints(
      reviewBindingBookmarks(patchedDoc, new Set(['_ReviewBlock0'])),
      reviewPackageKeys(
        patchedDoc,
        {
          ...(numberingEntry
            ? {
                numbering: parseXmlTree(
                  new TextDecoder().decode(numberingEntry)
                ),
              }
            : {}),
          relationships: parseXmlTree(relsXml),
          ...(stylesEntry
            ? { styles: parseXmlTree(new TextDecoder().decode(stylesEntry)) }
            : {}),
        },
        (path) => basePkg.entries.get(path)
      )
    ).get('_ReviewBlock0');

    if (!fp) {
      throw new Error('Failed to fingerprint drawing pPrChange fixture.');
    }
    const payload = JSON.stringify({
      bindings: [
        {
          fingerprint: fp,
          name: '_ReviewBlock0',
          nodes: [
            ...imgDoc,
            {
              authored: [
                { at: 1, author: 'x', change: 'f1', kind: 'insert' },
                { at: 2, author: 'x', change: 'f2', kind: 'delete' },
              ],
              children: [{ text: '' }],
              type: 'paragraph',
            },
          ],
        },
      ],
      version: 1,
    });
    const ctXml = new TextDecoder().decode(entries.get('[Content_Types].xml'));

    entries.set('word/document.xml', patchedDocXml);
    entries.set(
      'customXml/item1.xml',
      `<review xmlns="${REVIEW_PART_NAMESPACE}">${payload.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</review>`
    );
    entries.set(
      'word/_rels/document.xml.rels',
      relsXml.replace(
        '</Relationships>',
        '<Relationship Id="rIdReview" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../customXml/item1.xml"/></Relationships>'
      )
    );
    entries.set(
      '[Content_Types].xml',
      ctXml.replace(
        '</Types>',
        '<Override PartName="/customXml/item1.xml" ContentType="application/xml"/></Types>'
      )
    );
    const drawingNoopImp = await importDocx(await writeDocxPackage(entries), {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (drawingNoopImp.ok) {
      throw new Error(
        'Empty pPrChange on drawing paragraph unexpectedly passed lossPolicy: reject.'
      );
    }
  }

  // XML attributes, child elements, and XML comments in customXml/item1.xml must fail reject and drop retainSource.
  for (const xmlCase of [
    {
      name: 'customXml-root-attr',
      xml: `<review xmlns="${REVIEW_PART_NAMESPACE}" smuggled="ARBITRARY_SECRET">{"bindings":[],"version":1}</review>`,
    },
    {
      name: 'customXml-child-element',
      xml: `<review xmlns="${REVIEW_PART_NAMESPACE}"><extra data="HIDDEN"/>{"bindings":[],"version":1}</review>`,
    },
    {
      name: 'customXml-comment',
      xml: `<review xmlns="${REVIEW_PART_NAMESPACE}"><!-- HIDDEN COMMENT -->{"bindings":[],"version":1}</review>`,
    },
  ]) {
    const entries = new Map<string, string | Uint8Array>(badFpPkg.entries);

    entries.set('customXml/item1.xml', xmlCase.xml);
    const blob = await writeDocxPackage(entries);
    const rejected = await importDocx(blob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });
    const allowed = await importDocx(blob, {
      lossPolicy: 'allow',
      plugins: [...REVIEW_PLUGINS],
      retainSource: true,
    });

    if (rejected.ok || !allowed.ok || allowed.source !== null) {
      throw new Error(
        `Expected ${xmlCase.name} smuggling to fail reject and drop retainSource.`
      );
    }
  }

  // With-revision semantic block/inline/void property smuggling (listStyle/listRestart, codeBlock.language, link.target, image.alt/width) must fail lossPolicy: reject.
  const craftWithRevPropSmuggle = async (
    initialBlocks: Value,
    forgedBlock0: Value[number]
  ): Promise<Blob> => {
    const ed = createEditor({
      initialValue: [
        ...initialBlocks,
        { children: [{ text: 'Tail' }], type: 'paragraph' },
      ],
      plugins: [...REVIEW_PLUGINS],
      userId: 'alice',
    });

    proposeOn(ed, (tx) => {
      pathInsertText(tx, '!', { offset: 4, path: [1, 0] });
    });
    const exp = await exportDocx(ed, { projection: 'review' });

    if (!exp.ok) {
      throw new Error(
        `with-rev prop smuggle base export failed: ${JSON.stringify(exp.diagnostics)}`
      );
    }
    const pkg = await readBoundedDocxPackage(
      exp.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const entries = new Map<string, string | Uint8Array>(pkg.entries);
    const docXml = new TextDecoder().decode(entries.get('word/document.xml'));
    const patchedDocXml = docXml
      .replace(
        '<w:body>',
        '<w:body><w:bookmarkStart w:id="910" w:name="_ReviewBlock0"/>'
      )
      .replace('</w:p>', '</w:p><w:bookmarkEnd w:id="910"/>');
    const patchedDoc = parseXmlTree(patchedDocXml);
    const relsEntry = entries.get('word/_rels/document.xml.rels');
    const stylesEntry = entries.get('word/styles.xml');
    const numberingEntry = entries.get('word/numbering.xml');
    const fp = reviewBindingFingerprints(
      reviewBindingBookmarks(patchedDoc, new Set(['_ReviewBlock0'])),
      reviewPackageKeys(
        patchedDoc,
        {
          ...(numberingEntry
            ? {
                numbering: parseXmlTree(
                  new TextDecoder().decode(numberingEntry)
                ),
              }
            : {}),
          relationships: parseXmlTree(new TextDecoder().decode(relsEntry)),
          ...(stylesEntry
            ? { styles: parseXmlTree(new TextDecoder().decode(stylesEntry)) }
            : {}),
        },
        (path) => pkg.entries.get(path)
      )
    ).get('_ReviewBlock0');

    if (!fp) {
      throw new Error('Failed to fingerprint with-rev prop smuggle block 0.');
    }
    const existingItem = parseXmlTree(
      new TextDecoder().decode(entries.get('customXml/item1.xml'))
    );
    const existingPart = JSON.parse(
      existingItem.root.children
        .map((c) => (c.kind === 'text' ? c.value : ''))
        .join('')
    ) as {
      bindings: Array<Record<string, unknown>>;
      records?: unknown;
      version: 1;
    };

    existingPart.bindings.unshift({
      fingerprint: fp,
      name: '_ReviewBlock0',
      nodes: [forgedBlock0],
    });
    const nextJson = JSON.stringify(existingPart);

    entries.set('word/document.xml', patchedDocXml);
    entries.set(
      'customXml/item1.xml',
      `<review xmlns="${REVIEW_PART_NAMESPACE}">${nextJson.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</review>`
    );

    return writeDocxPackage(entries);
  };

  for (const propCase of [
    {
      baseDoc: [
        {
          children: [{ text: 'First' }],
          indent: 1,
          listType: 'numbered',
          type: 'paragraph',
        },
      ] as Value,
      forgedBlock0: {
        children: [{ text: 'First' }],
        indent: 1,
        listRestart: 99,
        listStyle: 'upper-roman',
        listType: 'numbered',
        type: 'paragraph',
      } as Value[number],
      name: 'with-rev-list-style-restart',
    },
    {
      baseDoc: [
        {
          children: [{ text: 'const x = 1;' }],
          type: 'codeBlock',
        },
      ] as Value,
      forgedBlock0: {
        children: [{ text: 'const x = 1;' }],
        language: 'evil',
        type: 'codeBlock',
      } as Value[number],
      name: 'with-rev-codeblock-language',
    },
    {
      baseDoc: [
        {
          children: [
            { text: '' },
            {
              children: [{ text: 'click' }],
              type: 'link',
              url: 'https://example.com',
            },
            { text: '' },
          ],
          type: 'paragraph',
        },
      ] as Value,
      forgedBlock0: {
        children: [
          { text: '' },
          {
            children: [{ text: 'click' }],
            target: '_top',
            type: 'link',
            url: 'https://example.com',
          },
          { text: '' },
        ],
        type: 'paragraph',
      } as Value[number],
      name: 'with-rev-link-target',
    },
    {
      baseDoc: [
        {
          alt: 'Safe photo',
          children: [{ text: '' }],
          naturalHeight: 80,
          naturalWidth: 120,
          type: 'image',
          url: imgDataUrlA,
          width: 120,
        },
      ] as Value,
      forgedBlock0: {
        alt: 'SMUGGLED ALT',
        children: [{ text: '' }],
        naturalHeight: 80,
        naturalWidth: 120,
        type: 'image',
        url: imgDataUrlA,
        width: 120,
      } as Value[number],
      name: 'with-rev-image-alt',
    },
    {
      baseDoc: [
        {
          alt: 'Safe photo',
          children: [{ text: '' }],
          naturalHeight: 80,
          naturalWidth: 120,
          type: 'image',
          url: imgDataUrlA,
          width: 120,
        },
      ] as Value,
      forgedBlock0: {
        alt: 'Safe photo',
        children: [{ text: '' }],
        naturalHeight: 80,
        naturalWidth: 120,
        type: 'image',
        url: imgDataUrlA,
        width: 9999,
      } as Value[number],
      name: 'with-rev-image-width',
    },
  ]) {
    const forgedBlob = await craftWithRevPropSmuggle(
      propCase.baseDoc,
      propCase.forgedBlock0
    );
    const rejected = await importDocx(forgedBlob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (rejected.ok) {
      throw new Error(
        `With-revision property smuggling (${propCase.name}) unexpectedly passed lossPolicy: reject.`
      );
    }
  }

  // 42. Native table/section/mixed-image tracked revisions, per-author dual/format/void spoofing,
  // ZIP extra-field payload & form-field macro smuggling, footnote/comment unsupported markup,
  // and ECMA-376 OOXML tracked-change export validity.
  {
    const baseClean = await exportDocx(
      { children: [{ children: [{ text: 'Base' }], type: 'paragraph' }] },
      { plugins: [...REVIEW_PLUGINS], projection: 'proposed' }
    );

    if (!baseClean.ok) {
      throw new Error('Case 42 base clean export failed.');
    }
    const basePkg = await readBoundedDocxPackage(
      baseClean.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const makePatchedBodyDocx = (bodyInnerXml: string): Promise<Blob> => {
      const entries = new Map<string, string | Uint8Array>(basePkg.entries);
      const xml = new TextDecoder().decode(entries.get('word/document.xml'));
      const bodyStart = xml.indexOf('<w:body>') + '<w:body>'.length;
      const sectIdx = xml.lastIndexOf('<w:sectPr');

      entries.set(
        'word/document.xml',
        `${xml.slice(0, bodyStart)}${bodyInnerXml}${xml.slice(sectIdx)}`
      );

      return writeDocxPackage(entries);
    };

    const losslessRowRevFixtures: ReadonlyArray<
      Readonly<{
        expectedAcceptedRows: number;
        expectedProposedRows: number;
        name: string;
        xml: string;
      }>
    > = [
      {
        expectedAcceptedRows: 2,
        expectedProposedRows: 1,
        name: 'trPr-del',
        xml: '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Keep</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:trPr><w:del w:id="1" w:author="alice" w:date="2026-01-01T00:00:00Z"/></w:trPr><w:tc><w:p><w:r><w:delText>Gone</w:delText></w:r></w:p></w:tc></w:tr></w:tbl>',
      },
      {
        expectedAcceptedRows: 1,
        expectedProposedRows: 2,
        name: 'trPr-ins',
        xml: '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Keep</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:trPr><w:ins w:id="1" w:author="alice" w:date="2026-01-01T00:00:00Z"/></w:trPr><w:tc><w:p><w:r><w:t>Added</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
      },
    ];

    for (const fixture of losslessRowRevFixtures) {
      const blob = await makePatchedBodyDocx(fixture.xml);
      const impStrict = await importDocx(blob, {
        lossPolicy: 'reject',
        plugins: [...REVIEW_PLUGINS],
      });

      if (!impStrict.ok) {
        throw new Error(
          `Expected lossless Word table row revision (${fixture.name}) to pass lossPolicy: reject, got: ${JSON.stringify(impStrict.diagnostics)}`
        );
      }
      const proposedProj = projectDoc(impStrict.document, 'proposed');
      const acceptedProj = projectDoc(impStrict.document, 'accepted');
      const proposedTable = proposedProj.document.children[0] as {
        children?: unknown[];
      };
      const acceptedTable = acceptedProj.document.children[0] as {
        children?: unknown[];
      };

      if (
        (proposedTable.children?.length ?? 0) !==
          fixture.expectedProposedRows ||
        (acceptedTable.children?.length ?? 0) !== fixture.expectedAcceptedRows
      ) {
        throw new Error(
          `Row revision (${fixture.name}) projection mismatch: proposed=${proposedTable.children?.length}, accepted=${acceptedTable.children?.length}`
        );
      }
      const reExp = await exportDocx(impStrict.document, {
        lossPolicy: 'reject',
        plugins: [...REVIEW_PLUGINS],
        projection: 'review',
      });

      if (!reExp.ok) {
        throw new Error(
          `Row revision (${fixture.name}) re-export failed: ${JSON.stringify(reExp.diagnostics)}`
        );
      }
      const rePkg = await readBoundedDocxPackage(
        reExp.blob,
        DEFAULT_DOCX_IMPORT_LIMITS
      );
      const reDocXml = new TextDecoder().decode(
        rePkg.entries.get('word/document.xml')
      );
      const expectedTag = fixture.name === 'trPr-del' ? 'w:del' : 'w:ins';

      if (
        !new RegExp(
          `<w:trPr>[^]*?<${expectedTag} [^>]*\\/>[^]*?<\\/w:trPr>`
        ).test(reDocXml)
      ) {
        throw new Error(
          `Expected re-exported ${fixture.name} to emit <${expectedTag}> inside <w:trPr>.`
        );
      }
    }

    const tableRevFixtures: ReadonlyArray<
      Readonly<{ name: string; xml: string }>
    > = [
      {
        name: 'tcPr-cellDel',
        xml: '<w:tbl><w:tr><w:tc><w:tcPr><w:cellDel w:id="1" w:author="alice" w:date="2026-01-01T00:00:00Z"/></w:tcPr><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
      },
      {
        name: 'tblGridChange-column-count-mismatch',
        xml: '<w:tbl><w:tblGrid><w:gridCol w:w="2400"/><w:tblGridChange w:id="1" w:author="alice" w:date="2026-01-01T00:00:00Z"><w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="1200"/></w:tblGrid></w:tblGridChange></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
      },
      {
        name: 'tblPrChange',
        xml: '<w:tbl><w:tblPr><w:tblPrChange w:id="1" w:author="alice" w:date="2026-01-01T00:00:00Z"><w:tblPr/></w:tblPrChange></w:tblPr><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
      },
    ];

    for (const fixture of tableRevFixtures) {
      const blob = await makePatchedBodyDocx(fixture.xml);
      const impReject = await importDocx(blob, {
        lossPolicy: 'reject',
        plugins: [...REVIEW_PLUGINS],
      });

      if (impReject.ok) {
        throw new Error(
          `Expected Word table revision (${fixture.name}) to fail lossPolicy: reject.`
        );
      }
    }

    // sectPrChange inside <w:sectPr> must fail lossPolicy: reject.
    {
      const entries = new Map<string, string | Uint8Array>(basePkg.entries);
      const xml = new TextDecoder().decode(entries.get('word/document.xml'));

      entries.set(
        'word/document.xml',
        xml.replace(
          '</w:sectPr>',
          '<w:sectPrChange w:id="1" w:author="alice" w:date="2026-01-01T00:00:00Z"><w:sectPr/></w:sectPrChange></w:sectPr>'
        )
      );
      const impSect = await importDocx(await writeDocxPackage(entries), {
        lossPolicy: 'reject',
        plugins: [...REVIEW_PLUGINS],
      });

      if (impSect.ok) {
        throw new Error('Expected sectPrChange to fail lossPolicy: reject.');
      }
    }

    // Mixed text + image paragraph with <w:pPr><w:rPr><w:del/></w:rPr></w:pPr> must fail lossPolicy: reject.
    {
      const imgExp = await exportDocx(
        {
          children: [
            {
              children: [{ text: '' }],
              naturalHeight: 80,
              naturalWidth: 120,
              type: 'image',
              url: imgDataUrlA,
              width: 120,
            },
          ],
        },
        { plugins: [...REVIEW_PLUGINS], projection: 'proposed' }
      );

      if (!imgExp.ok) {
        throw new Error('Mixed-image paragraph base export failed.');
      }
      const imgPkg = await readBoundedDocxPackage(
        imgExp.blob,
        DEFAULT_DOCX_IMPORT_LIMITS
      );
      const entries = new Map<string, string | Uint8Array>(imgPkg.entries);
      const xml = new TextDecoder().decode(entries.get('word/document.xml'));

      entries.set(
        'word/document.xml',
        xml
          .replace(
            '<w:p>',
            '<w:p><w:pPr><w:rPr><w:del w:id="1" w:author="alice" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:pPr><w:r><w:t>Before</w:t></w:r>'
          )
          .replace('</w:p>', '</w:p><w:p><w:r><w:t>Next</w:t></w:r></w:p>')
      );
      const impMixed = await importDocx(await writeDocxPackage(entries), {
        lossPolicy: 'reject',
        plugins: [...REVIEW_PLUGINS],
      });

      if (impMixed.ok) {
        throw new Error(
          'Expected mixed text+image paragraph with deleted paragraph mark to fail lossPolicy: reject.'
        );
      }
    }

    // Per-author spoofing on dual-marked text, format-only change, and void HR must fail reject and drop retainSource.
    const tamperReviewAuthors = async (
      blob: Blob,
      mutate: (rawJson: string) => string
    ): Promise<Blob> => {
      const pkg = await readBoundedDocxPackage(
        blob,
        DEFAULT_DOCX_IMPORT_LIMITS
      );
      const entries = new Map<string, string | Uint8Array>(pkg.entries);
      const rawXml = new TextDecoder().decode(
        entries.get('customXml/item1.xml')
      );
      const openEnd = rawXml.indexOf('>') + 1;
      const closeStart = rawXml.lastIndexOf('</review>');
      const decodedJson = rawXml
        .slice(openEnd, closeStart)
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&quot;', '"')
        .replaceAll('&apos;', "'")
        .replaceAll('&amp;', '&');
      const nextJson = mutate(decodedJson);

      entries.set(
        'customXml/item1.xml',
        `<review xmlns="${REVIEW_PART_NAMESPACE}">${nextJson.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</review>`
      );

      return writeDocxPackage(entries);
    };

    // Dual-marked swap (alice inserts "$100", bob deletes "$100" -> swap alice <-> bob).
    {
      const edA = createEditor({
        initialValue: [{ children: [{ text: 'Pay ' }], type: 'paragraph' }],
        plugins: [...REVIEW_PLUGINS],
        userId: 'alice',
      });

      proposeOn(edA, (tx) => {
        pathInsertText(tx, '$100', { offset: 4, path: [0, 0] });
      });
      const edB = forkAuthorEditor(edA, 'bob');

      proposeOn(edB, (tx) => {
        pathDelete(tx, {
          anchor: { offset: 4, path: [0, 0] },
          focus: { offset: 8, path: [0, 0] },
        });
      });
      const exp = await exportDocx(edB, { projection: 'review' });

      if (!exp.ok) throw new Error('Dual-marked author swap export failed.');
      const tampered = await tamperReviewAuthors(exp.blob, (json) =>
        json
          .replaceAll('"author":"alice"', '"author":"__TMP__"')
          .replaceAll('"author":"bob"', '"author":"alice"')
          .replaceAll('"author":"__TMP__"', '"author":"bob"')
      );
      const impReject = await importDocx(tampered, {
        lossPolicy: 'reject',
        plugins: [...REVIEW_PLUGINS],
      });
      const impAllow = await importDocx(tampered, {
        lossPolicy: 'allow',
        plugins: [...REVIEW_PLUGINS],
        retainSource: true,
      });

      if (impReject.ok || !impAllow.ok || impAllow.source !== null) {
        throw new Error(
          'Expected dual-marked author swap to fail reject and drop retainSource.'
        );
      }
    }

    // Format-only author spoof (alice bolds "Hello", bob inserts "!" -> attribute bold to bob).
    {
      const edA = createEditor({
        initialValue: [
          { children: [{ text: 'Hello' }], type: 'paragraph' },
          { children: [{ text: 'World' }], type: 'paragraph' },
        ],
        plugins: [...REVIEW_PLUGINS],
        userId: 'alice',
      });

      proposeOn(edA, (tx) => {
        pathSetProps(tx, { bold: true }, [0, 0]);
      });
      const edB = forkAuthorEditor(edA, 'bob');

      proposeOn(edB, (tx) => {
        pathInsertText(tx, '!', { offset: 5, path: [1, 0] });
      });
      const exp = await exportDocx(edB, { projection: 'review' });

      if (!exp.ok) throw new Error('Format-only author spoof export failed.');
      const tampered = await tamperReviewAuthors(exp.blob, (json) =>
        json.replaceAll('"author":"alice"', '"author":"bob"')
      );
      const impReject = await importDocx(tampered, {
        lossPolicy: 'reject',
        plugins: [...REVIEW_PLUGINS],
      });
      const impAllow = await importDocx(tampered, {
        lossPolicy: 'allow',
        plugins: [...REVIEW_PLUGINS],
        retainSource: true,
      });

      if (impReject.ok || !impAllow.ok || impAllow.source !== null) {
        throw new Error(
          'Expected format-only author spoof to fail reject and drop retainSource.'
        );
      }
    }

    // Void HR author spoof (alice inserts HR, bob inserts " B" -> attribute HR to bob).
    {
      const edA = createEditor({
        initialValue: [
          { children: [{ text: 'Top' }], type: 'paragraph' },
          { children: [{ text: 'Bottom' }], type: 'paragraph' },
        ],
        plugins: [...REVIEW_PLUGINS],
        userId: 'alice',
      });

      proposeOn(edA, (tx) => {
        pathInsertNode(
          tx,
          { children: [{ text: '' }], type: 'horizontalRule' },
          [1]
        );
      });
      const edB = forkAuthorEditor(edA, 'bob');

      proposeOn(edB, (tx) => {
        pathInsertText(tx, ' B', { offset: 6, path: [2, 0] });
      });
      const exp = await exportDocx(edB, { projection: 'review' });

      if (!exp.ok) throw new Error('Void HR author spoof export failed.');
      const tampered = await tamperReviewAuthors(exp.blob, (json) =>
        json.replaceAll('"author":"alice"', '"author":"bob"')
      );
      const impReject = await importDocx(tampered, {
        lossPolicy: 'reject',
        plugins: [...REVIEW_PLUGINS],
      });
      const impAllow = await importDocx(tampered, {
        lossPolicy: 'allow',
        plugins: [...REVIEW_PLUGINS],
        retainSource: true,
      });

      if (impReject.ok || !impAllow.ok || impAllow.source !== null) {
        throw new Error(
          'Expected void HR author spoof to fail reject and drop retainSource.'
        );
      }
    }

    // ZIP 0xa220 extra-field non-zero payload smuggling must drop retainSource.
    {
      const raw = new Uint8Array(await baseClean.blob.arrayBuffer());
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      const nameLen = view.getUint16(26, true);
      const origExtraLen = view.getUint16(28, true);
      const smuggled = new TextEncoder().encode('SMUGGLED_PAYLOAD');
      const extraBlock = new Uint8Array(4 + 4 + smuggled.length);
      const ebView = new DataView(extraBlock.buffer);

      ebView.setUint16(0, 0xa2_20, true);
      ebView.setUint16(2, 4 + smuggled.length, true);
      ebView.setUint16(4, 0xa0_28, true);
      ebView.setUint16(6, 0x00_00, true);
      extraBlock.set(smuggled, 8);

      const insertAt = 30 + nameLen + origExtraLen;
      const patched = new Uint8Array(raw.length + extraBlock.length);

      patched.set(raw.subarray(0, insertAt), 0);
      patched.set(extraBlock, insertAt);
      patched.set(raw.subarray(insertAt), insertAt + extraBlock.length);

      const pView = new DataView(patched.buffer);

      pView.setUint16(28, origExtraLen + extraBlock.length, true);
      const eocdPos = patched.length - 22;
      const origCdOffset = pView.getUint32(eocdPos + 16, true);
      const newCdOffset = origCdOffset + extraBlock.length;

      pView.setUint32(eocdPos + 16, newCdOffset, true);
      // Shift local offsets of every subsequent central directory record.
      let cdCursor = newCdOffset;
      let entryIdx = 0;

      while (cdCursor < eocdPos) {
        const nLen = pView.getUint16(cdCursor + 28, true);
        const eLen = pView.getUint16(cdCursor + 30, true);
        const cLen = pView.getUint16(cdCursor + 32, true);

        if (entryIdx > 0) {
          const oldOff = pView.getUint32(cdCursor + 42, true);

          pView.setUint32(cdCursor + 42, oldOff + extraBlock.length, true);
        }
        cdCursor += 46 + nLen + eLen + cLen;
        entryIdx += 1;
      }

      const impExtra = await importDocx(
        new Blob([patched], {
          type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        }),
        {
          lossPolicy: 'allow',
          plugins: [...REVIEW_PLUGINS],
          retainSource: true,
        }
      );

      if (!impExtra.ok || impExtra.source !== null) {
        throw new Error(
          'Expected non-zero 0xa220 ZIP extra-field payload to drop retainSource.'
        );
      }
    }

    // Form-field macro hook (<w:ffData><w:entryMacro/><w:exitMacro/></w:ffData>) must drop retainSource.
    {
      const macroBlob = await makePatchedBodyDocx(
        '<w:p><w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:entryMacro w:val="EvilMacro"/><w:exitMacro w:val="EvilExit"/></w:ffData></w:fldChar></w:r><w:r><w:instrText>PAGE</w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
      );
      const impMacro = await importDocx(macroBlob, {
        lossPolicy: 'allow',
        plugins: [...REVIEW_PLUGINS],
        retainSource: true,
      });

      if (!impMacro.ok || impMacro.source !== null) {
        throw new Error(
          'Expected w:ffData/w:entryMacro form-field hook to drop retainSource.'
        );
      }
    }

    // Unsupported markup inside word/footnotes.xml and word/comments.xml must fail lossPolicy: reject.
    {
      const fnBase = await exportDocx(
        {
          children: [
            {
              children: [
                { text: 'Body' },
                {
                  children: [{ text: '' }],
                  ref: '1',
                  type: 'footnoteReference',
                },
                { text: '' },
              ],
              type: 'paragraph',
            },
            {
              children: [{ children: [{ text: 'Note' }], type: 'paragraph' }],
              ref: '1',
              type: 'footnoteDefinition',
            },
          ],
        },
        { plugins: [...REVIEW_PLUGINS], projection: 'proposed' }
      );

      if (!fnBase.ok) {
        throw new Error('Footnote unsupported base export failed.');
      }
      const fnPkg = await readBoundedDocxPackage(
        fnBase.blob,
        DEFAULT_DOCX_IMPORT_LIMITS
      );
      const fnEntries = new Map<string, string | Uint8Array>(fnPkg.entries);
      const fnXml = new TextDecoder().decode(
        fnEntries.get('word/footnotes.xml')
      );

      fnEntries.set(
        'word/footnotes.xml',
        fnXml.replace(
          '</w:footnote>',
          '<w:p><w:fldSimple w:instr="MERGEFIELD secret"><w:r><w:t>X</w:t></w:r></w:fldSimple></w:p></w:footnote>'
        )
      );
      const fnImp = await importDocx(await writeDocxPackage(fnEntries), {
        lossPolicy: 'reject',
        plugins: [...REVIEW_PLUGINS],
      });

      if (fnImp.ok) {
        throw new Error(
          'Expected unsupported w:fldSimple inside word/footnotes.xml to fail lossPolicy: reject.'
        );
      }
    }
    {
      const cmtBase = await exportDocx(
        {
          children: [{ children: [{ text: 'Body' }], type: 'paragraph' }],
        },
        {
          comments: [
            {
              author: { initials: 'AL', name: 'Alice' },
              body: [{ children: [{ text: 'Comment' }], type: 'paragraph' }],
              createdAt: '2026-12-01T10:00:00Z',
              durableId: null,
              id: 'c1',
              parentId: null,
              resolved: false,
              target: {
                range: span(1, 5),
              },
            },
          ],
          plugins: [...REVIEW_PLUGINS],
          projection: 'proposed',
        }
      );

      if (!cmtBase.ok) {
        throw new Error('Comment unsupported base export failed.');
      }
      const cmtPkg = await readBoundedDocxPackage(
        cmtBase.blob,
        DEFAULT_DOCX_IMPORT_LIMITS
      );
      const cmtEntries = new Map<string, string | Uint8Array>(cmtPkg.entries);
      const cmtXml = new TextDecoder().decode(
        cmtEntries.get('word/comments.xml')
      );

      cmtEntries.set(
        'word/comments.xml',
        cmtXml.replace(
          '</w:comment>',
          '<w:p><w:fldSimple w:instr="MERGEFIELD secret"><w:r><w:t>X</w:t></w:r></w:fldSimple></w:p></w:comment>'
        )
      );
      const cmtImp = await importDocx(await writeDocxPackage(cmtEntries), {
        lossPolicy: 'reject',
        plugins: [...REVIEW_PLUGINS],
      });

      if (cmtImp.ok) {
        throw new Error(
          'Expected unsupported w:fldSimple inside word/comments.xml to fail lossPolicy: reject.'
        );
      }
    }

    // OOXML tracked-change export structural validity: no <w:t> inside <w:del>, no <w:p>/<w:sdt> inside <w:ins>/<w:del>.
    const assertValidTrackedXml = async (label: string, blob: Blob) => {
      const pkg = await readBoundedDocxPackage(
        blob,
        DEFAULT_DOCX_IMPORT_LIMITS
      );
      const docTree = parseXmlTree(
        new TextDecoder().decode(pkg.entries.get('word/document.xml'))
      );

      for (const el of xmlElements(docTree.root)) {
        if (el.local === 'del') {
          for (const desc of xmlElements(el)) {
            if (desc === el) continue;
            if (desc.local === 't') {
              throw new Error(`${label}: emitted <w:t> inside <w:del>.`);
            }
            if (desc.local === 'p' || desc.local === 'sdt') {
              throw new Error(
                `${label}: wrapped <w:${desc.local}> inside <w:del>.`
              );
            }
          }
        }
        if (el.local === 'ins') {
          for (const desc of xmlElements(el)) {
            if (desc === el) continue;
            if (desc.local === 'p' || desc.local === 'sdt') {
              throw new Error(
                `${label}: wrapped <w:${desc.local}> inside <w:ins>.`
              );
            }
          }
        }
      }
    };

    // Link urlChange, deleted captioned image, deleted TOC, and 2-author HR.
    {
      const linkEd = createEditor({
        initialValue: [
          {
            children: [
              { text: '' },
              {
                children: [{ text: 'Example' }],
                type: 'link',
                url: 'https://old.example.com',
              },
              { text: '' },
            ],
            type: 'paragraph',
          },
        ],
        plugins: [...REVIEW_PLUGINS],
        userId: 'alice',
      });

      proposeOn(linkEd, (tx) => {
        pathSetProps(tx, { url: 'https://new.example.com' }, [0, 1]);
      });
      const linkExp = await exportDocx(linkEd, { projection: 'review' });

      if (!linkExp.ok) throw new Error('Link urlChange export failed.');
      await assertValidTrackedXml('link-urlChange', linkExp.blob);
    }
    {
      const capEd = createEditor({
        initialValue: [
          { children: [{ text: 'Intro' }], type: 'paragraph' },
          {
            children: [{ text: 'Figure 1 caption' }],
            naturalHeight: 80,
            naturalWidth: 120,
            type: 'image',
            url: imgDataUrlA,
            width: 120,
          },
        ],
        plugins: [...REVIEW_PLUGINS],
        userId: 'alice',
      });

      proposeOn(capEd, (tx) => {
        pathRemoveNode(tx, [1]);
      });
      const capExp = await exportDocx(capEd, { projection: 'review' });

      if (!capExp.ok) throw new Error('Deleted captioned image export failed.');
      await assertValidTrackedXml('deleted-captioned-image', capExp.blob);
    }
    {
      const tocEd = createEditor({
        initialValue: [
          { children: [{ text: '' }], type: 'toc' },
          { children: [{ text: 'Heading' }], level: 1, type: 'heading' },
        ],
        plugins: [...REVIEW_PLUGINS],
        userId: 'alice',
      });

      proposeOn(tocEd, (tx) => {
        pathRemoveNode(tx, [0]);
      });
      const tocExp = await exportDocx(tocEd, { projection: 'review' });

      if (!tocExp.ok) throw new Error('Deleted TOC export failed.');
      await assertValidTrackedXml('deleted-toc', tocExp.blob);
    }
    {
      const hrEdA = createEditor({
        initialValue: [{ children: [{ text: 'Top' }], type: 'paragraph' }],
        plugins: [...REVIEW_PLUGINS],
        userId: 'alice',
      });

      proposeOn(hrEdA, (tx) => {
        pathInsertNode(
          tx,
          { children: [{ text: '' }], type: 'horizontalRule' },
          [1]
        );
      });
      const hrEdB = forkAuthorEditor(hrEdA, 'bob');

      proposeOn(hrEdB, (tx) => {
        pathRemoveNode(tx, [1]);
      });
      const hrExp = await exportDocx(hrEdB, { projection: 'review' });

      if (!hrExp.ok) throw new Error('Dual-marked HR export failed.');
      await assertValidTrackedXml('dual-marked-hr', hrExp.blob);
    }
  }

  // 43. External blip/imagedata & active media sourceEligibility, listLevels/columnWidths/relaxListedQuote
  // verifyRestoredReview bypasses, comment tracked-revision honesty, ECMA-376 single <w:ins> in <w:pPr><w:rPr>
  // & no <w:delText> inside <w:ins>, and listed blockEquation/captioned-blockImage structureRevision round-trip.
  {
    // F1: External HYPERLINK relationship referenced by <a:blip r:link> or <v:imagedata r:id>, and <a:videoFile> must drop retainSource.
    const f1Base = await exportDocx(
      { children: [{ children: [{ text: 'Base' }], type: 'paragraph' }] },
      { plugins: [...REVIEW_PLUGINS], projection: 'proposed' }
    );

    if (!f1Base.ok) throw new Error('Case 43 F1 base export failed.');
    const f1Pkg = await readBoundedDocxPackage(
      f1Base.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );

    for (const f1Case of [
      {
        bodyExtra:
          '<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:link="rIdTrack"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>',
        name: 'blip-r-link-external',
      },
      {
        bodyExtra:
          '<w:p><w:r><w:pict><v:shape><v:imagedata r:id="rIdTrack"/></v:shape></w:pict></w:r></w:p>',
        name: 'vml-imagedata-external-hyperlink',
      },
      {
        bodyExtra:
          '<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><a:videoFile r:id="rIdTrack"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>',
        name: 'active-videoFile',
      },
    ]) {
      const entries = new Map<string, string | Uint8Array>(f1Pkg.entries);
      const docXml = new TextDecoder().decode(entries.get('word/document.xml'));
      const relsXml = new TextDecoder().decode(
        entries.get('word/_rels/document.xml.rels')
      );

      entries.set(
        'word/document.xml',
        docXml.replace('</w:body>', `${f1Case.bodyExtra}</w:body>`)
      );
      entries.set(
        'word/_rels/document.xml.rels',
        relsXml.replace(
          '</Relationships>',
          '<Relationship Id="rIdTrack" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://attacker.example/track.png" TargetMode="External"/></Relationships>'
        )
      );
      const imp = await importDocx(await writeDocxPackage(entries), {
        lossPolicy: 'allow',
        plugins: [...REVIEW_PLUGINS],
        retainSource: true,
      });

      if (!imp.ok || imp.source !== null) {
        throw new Error(
          `Expected ${f1Case.name} to drop retainSource (source: null).`
        );
      }
    }

    // F2: Forged listLevels, forged columnWidths, and forged listed blockquote + empty paragraph must fail lossPolicy: reject.
    for (const f2Case of [
      {
        baseDoc: [
          {
            children: [{ text: 'Item 1' }],
            indent: 1,
            listType: 'numbered',
            type: 'paragraph',
          },
        ] as Value,
        forgedBlock0: {
          children: [{ text: 'Item 1' }],
          indent: 1,
          listLevels: { '1': { label: 'APPROVED_%1.', start: 99 } },
          listType: 'numbered',
          type: 'paragraph',
        } as Value[number],
        name: 'with-rev-listLevels-spoof',
      },
      {
        baseDoc: [
          {
            children: [
              {
                children: [
                  {
                    children: [
                      { children: [{ text: 'A' }], type: 'paragraph' },
                    ],
                    type: 'tableCell',
                  },
                  {
                    children: [
                      { children: [{ text: 'B' }], type: 'paragraph' },
                    ],
                    type: 'tableCell',
                  },
                ],
                type: 'tableRow',
              },
            ],
            columnWidths: [200, 200],
            type: 'table',
          },
        ] as Value,
        forgedBlock0: {
          children: [
            {
              children: [
                {
                  children: [{ children: [{ text: 'A' }], type: 'paragraph' }],
                  type: 'tableCell',
                },
                {
                  children: [{ children: [{ text: 'B' }], type: 'paragraph' }],
                  type: 'tableCell',
                },
              ],
              type: 'tableRow',
            },
          ],
          columnWidths: [9999, 1],
          type: 'table',
        } as Value[number],
        name: 'with-rev-columnWidths-spoof',
      },
      {
        baseDoc: [
          {
            children: [{ text: 'Plain listed' }],
            indent: 1,
            listType: 'numbered',
            type: 'paragraph',
          },
        ] as Value,
        forgedBlock0: {
          children: [
            {
              children: [{ text: 'Plain listed' }],
              indent: 1,
              listType: 'numbered',
              type: 'paragraph',
            },
          ],
          indent: 1,
          listId: 'forged',
          listType: 'numbered',
          type: 'blockquote',
        } as Value[number],
        name: 'with-rev-forged-listed-blockquote',
      },
    ]) {
      const forgedBlob = await craftWithRevPropSmuggle(
        f2Case.baseDoc,
        f2Case.forgedBlock0
      );
      const rejected = await importDocx(forgedBlob, {
        lossPolicy: 'reject',
        plugins: [...REVIEW_PLUGINS],
      });

      if (rejected.ok) {
        throw new Error(
          `Case 43 F2 (${f2Case.name}) unexpectedly passed lossPolicy: reject.`
        );
      }
    }

    // F3: Tracked revisions inside word/comments.xml must fail lossPolicy: reject.
    {
      const cmtRevBase = await exportDocx(
        { children: [{ children: [{ text: 'Body' }], type: 'paragraph' }] },
        {
          comments: [
            {
              author: { initials: 'AL', name: 'Alice' },
              body: [{ children: [{ text: 'Pay $100' }], type: 'paragraph' }],
              createdAt: '2026-12-01T10:00:00Z',
              durableId: null,
              id: 'c1',
              parentId: null,
              resolved: false,
              target: {
                range: span(1, 5),
              },
            },
          ],
          plugins: [...REVIEW_PLUGINS],
          projection: 'proposed',
        }
      );

      if (!cmtRevBase.ok) throw new Error('Case 43 F3 comment export failed.');
      const cmtPkg = await readBoundedDocxPackage(
        cmtRevBase.blob,
        DEFAULT_DOCX_IMPORT_LIMITS
      );
      const entries = new Map<string, string | Uint8Array>(cmtPkg.entries);
      const cmtXml = new TextDecoder().decode(entries.get('word/comments.xml'));

      entries.set(
        'word/comments.xml',
        cmtXml.replace(
          'Pay $100',
          'Pay </w:t></w:r><w:del w:id="10" w:author="Bob" w:date="2026-12-01T10:00:00Z"><w:r><w:delText>$100</w:delText></w:r></w:del><w:ins w:id="11" w:author="Bob" w:date="2026-12-01T10:00:00Z"><w:r><w:t>$999'
        )
      );
      const cmtReject = await importDocx(await writeDocxPackage(entries), {
        lossPolicy: 'reject',
        plugins: [...REVIEW_PLUGINS],
      });

      if (cmtReject.ok) {
        throw new Error(
          'Expected tracked revisions inside word/comments.xml to fail lossPolicy: reject.'
        );
      }
    }

    // F4: Single <w:ins> max inside <w:pPr><w:rPr> and zero <w:delText> inside <w:ins> on revised links.
    {
      const nestedA = createEditor({
        initialValue: [{ children: [{ text: 'Top' }], type: 'paragraph' }],
        plugins: [...REVIEW_PLUGINS],
        userId: 'alice',
      });

      proposeOn(nestedA, (tx) => {
        pathInsertNode(
          tx,
          {
            children: [{ children: [{ text: 'Quote' }], type: 'paragraph' }],
            type: 'blockquote',
          },
          [1]
        );
      });
      const nestedB = forkAuthorEditor(nestedA, 'bob');

      proposeOn(nestedB, (tx) => {
        pathInsertNode(
          tx,
          {
            children: [{ text: 'Nested caption' }],
            naturalHeight: 80,
            naturalWidth: 120,
            type: 'image',
            url: imgDataUrlA,
            width: 120,
          },
          [1, 1]
        );
      });
      const nestedExp = await exportDocx(nestedB, { projection: 'review' });

      if (!nestedExp.ok) {
        throw new Error('Case 43 F4 nested captioned image export failed.');
      }
      const nestedPkg = await readBoundedDocxPackage(
        nestedExp.blob,
        DEFAULT_DOCX_IMPORT_LIMITS
      );
      const nestedDoc = parseXmlTree(
        new TextDecoder().decode(nestedPkg.entries.get('word/document.xml'))
      );

      for (const el of xmlElements(nestedDoc.root)) {
        if (el.local === 'pPr') {
          for (const child of el.children) {
            if (child.kind === 'element' && child.local === 'rPr') {
              const insCount = child.children.filter(
                (c) => c.kind === 'element' && c.local === 'ins'
              ).length;

              if (insCount > 1) {
                throw new Error(
                  `ECMA-376 violation: emitted ${insCount} <w:ins> children inside <w:pPr><w:rPr>.`
                );
              }
            }
          }
        }
      }

      const linkNestedA = createEditor({
        initialValue: [
          {
            children: [
              { text: '' },
              {
                children: [{ text: 'Example' }],
                type: 'link',
                url: 'https://old.example.com',
              },
              { text: '' },
            ],
            type: 'paragraph',
          },
        ],
        plugins: [...REVIEW_PLUGINS],
        userId: 'alice',
      });

      proposeOn(linkNestedA, (tx) => {
        pathSetProps(tx, { url: 'https://new.example.com' }, [0, 1]);
      });
      const linkNestedB = forkAuthorEditor(linkNestedA, 'bob');

      proposeOn(linkNestedB, (tx) => {
        pathInsertText(tx, '+', { offset: 7, path: [0, 1, 0] });
      });
      const linkNestedExp = await exportDocx(linkNestedB, {
        projection: 'review',
      });

      if (!linkNestedExp.ok) {
        throw new Error('Case 43 F4 nested link export failed.');
      }
      const linkNestedPkg = await readBoundedDocxPackage(
        linkNestedExp.blob,
        DEFAULT_DOCX_IMPORT_LIMITS
      );
      const linkNestedDoc = parseXmlTree(
        new TextDecoder().decode(linkNestedPkg.entries.get('word/document.xml'))
      );

      for (const el of xmlElements(linkNestedDoc.root)) {
        if (el.local === 'ins') {
          for (const desc of xmlElements(el)) {
            if (desc !== el && desc.local === 'delText') {
              throw new Error(
                'ECMA-376 violation: emitted <w:delText> inside <w:ins> on revised link.'
              );
            }
          }
        }
      }
    }

    // F5: Listed blockEquation latex edit and listed captioned blockImage width resize pass strict round-trip.
    {
      const listedVoidTargets = [ParagraphPlugin, EquationPlugin, ImagePlugin];
      const listedVoidPlugins = [
        ...REVIEW_PLUGINS.filter((p) => p !== IndentPlugin && p !== ListPlugin),
        IndentPlugin.configure({ targetPlugins: listedVoidTargets }),
        ListPlugin.configure({ targetPlugins: listedVoidTargets }),
      ];
      const listedEq = createEditor({
        initialValue: [
          {
            children: [{ text: '' }],
            indent: 1,
            latex: 'E=mc^2',
            listType: 'numbered',
            type: 'equation',
          },
          {
            children: [{ text: 'Next' }],
            indent: 1,
            listType: 'numbered',
            type: 'paragraph',
          },
        ],
        plugins: listedVoidPlugins,
        userId: 'alice',
      });

      proposeOn(listedEq, (tx) => {
        pathSetProps(tx, { latex: 'x+y' }, [0]);
      });
      const listedEqExp = await exportDocx(listedEq, {
        lossPolicy: 'reject',
        projection: 'review',
      });

      if (!listedEqExp.ok) {
        throw new Error(
          `Listed blockEquation review export failed: ${JSON.stringify(listedEqExp.diagnostics)}`
        );
      }
      const listedEqImp = await importDocx(listedEqExp.blob, {
        lossPolicy: 'reject',
        plugins: listedVoidPlugins,
      });

      if (!listedEqImp.ok) {
        throw new Error(
          `Listed blockEquation review strict re-import failed: ${JSON.stringify(listedEqImp.diagnostics)}`
        );
      }

      const listedImg = createEditor({
        initialValue: [
          {
            children: [{ text: 'Figure 1' }],
            indent: 1,
            listType: 'numbered',
            naturalHeight: 80,
            naturalWidth: 120,
            type: 'image',
            url: imgDataUrlA,
            width: 120,
          },
          {
            children: [{ text: 'Next' }],
            indent: 1,
            listType: 'numbered',
            type: 'paragraph',
          },
        ],
        plugins: listedVoidPlugins,
        userId: 'alice',
      });

      proposeOn(listedImg, (tx) => {
        pathSetProps(tx, { width: 200 }, [0]);
      });
      const listedImgExp = await exportDocx(listedImg, {
        lossPolicy: 'reject',
        projection: 'review',
      });

      if (!listedImgExp.ok) {
        throw new Error(
          `Listed captioned blockImage review export failed: ${JSON.stringify(listedImgExp.diagnostics)}`
        );
      }
      const listedImgImp = await importDocx(listedImgExp.blob, {
        lossPolicy: 'reject',
        plugins: listedVoidPlugins,
      });

      if (!listedImgImp.ok) {
        throw new Error(
          `Listed captioned blockImage review strict re-import failed: ${JSON.stringify(listedImgImp.diagnostics)}`
        );
      }
    }

    // 44. 5-part modern Word comments: spec URIs/ContentTypes, commentsExtensible dateUtc, people.xml.
    {
      const cmtEditor = createEditor({
        initialValue: [
          {
            children: [{ text: 'clause text' }],
            type: 'paragraph',
          },
        ] as Value,
        plugins: [...REVIEW_PLUGINS],
        userId: 'Bob Reviewer',
      });
      proposeOn(
        cmtEditor,
        (tx) => {
          insertText(tx, 'Indemnity ', span(1, 1));
        },
        { changeId: 'bob-1' }
      );
      const cmtExp = await exportDocx(cmtEditor, {
        comments: [
          {
            author: { initials: 'AC', name: 'Alice Counsel' },
            body: [
              {
                children: [{ text: 'Cap liability at 12 months.' }],
                type: 'paragraph',
              },
            ],
            createdAt: '2026-12-01T14:30:00.000Z',
            durableId: null,
            id: 'c0',
            parentId: null,
            resolved: false,
            target: {
              range: span(11, 17),
            },
          },
          {
            author: { initials: 'BR', name: 'Bob Reviewer' },
            body: [
              { children: [{ text: 'Agreed, updated.' }], type: 'paragraph' },
            ],
            createdAt: '2026-12-01T15:00:00.000Z',
            durableId: null,
            id: 'c1',
            parentId: 'c0',
            resolved: null,
            target: {
              range: span(11, 17),
            },
          },
        ],
        lossPolicy: 'reject',
        projection: 'review',
      });

      if (!cmtExp.ok) {
        throw new Error(
          `5-part comment export failed: ${JSON.stringify(cmtExp.diagnostics)}`
        );
      }
      const cmtPkg = await readBoundedDocxPackage(
        cmtExp.blob,
        DEFAULT_DOCX_IMPORT_LIMITS
      );
      const relsXml = new TextDecoder().decode(
        cmtPkg.entries.get('word/_rels/document.xml.rels')
      );
      const ctXml = new TextDecoder().decode(
        cmtPkg.entries.get('[Content_Types].xml')
      );
      const commentsXml = new TextDecoder().decode(
        cmtPkg.entries.get('word/comments.xml')
      );
      const extensibleXml = new TextDecoder().decode(
        cmtPkg.entries.get('word/commentsExtensible.xml')
      );
      const peopleXml = new TextDecoder().decode(
        cmtPkg.entries.get('word/people.xml')
      );

      if (
        !relsXml.includes(
          'http://schemas.microsoft.com/office/2016/09/relationships/commentsIds'
        ) ||
        !relsXml.includes(
          'http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible'
        ) ||
        !relsXml.includes(
          'http://schemas.microsoft.com/office/2011/relationships/people'
        ) ||
        !ctXml.includes(
          'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml'
        ) ||
        !ctXml.includes(
          'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsIds+xml'
        ) ||
        !ctXml.includes(
          'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtensible+xml'
        ) ||
        !ctXml.includes(
          'application/vnd.openxmlformats-officedocument.wordprocessingml.people+xml'
        ) ||
        !commentsXml.includes('<w:annotationRef/>') ||
        !extensibleXml.includes('w16cex:dateUtc="2026-12-01T14:30:00.000Z"') ||
        !peopleXml.includes('w15:author="Alice Counsel"') ||
        !peopleXml.includes('w15:author="Bob Reviewer"')
      ) {
        throw new Error('5-part MS-DOCX comment package invariants failed.');
      }

      // Override w:date in comments.xml with fake-Z local time; import must prefer w16cex:dateUtc.
      const fakeZEntries = new Map(cmtPkg.entries);

      fakeZEntries.set(
        'word/comments.xml',
        new TextEncoder().encode(
          commentsXml.replace(
            'w:date="2026-12-01T14:30:00.000Z"',
            'w:date="2026-12-01T09:30:00.000Z"'
          )
        )
      );
      const fakeZImp = await importDocx(await writeDocxPackage(fakeZEntries), {
        lossPolicy: 'reject',
        plugins: [...REVIEW_PLUGINS],
      });

      if (
        !fakeZImp.ok ||
        fakeZImp.comments[0]?.createdAt !== '2026-12-01T14:30:00.000Z' ||
        fakeZImp.comments[1]?.parentId !== fakeZImp.comments[0]?.id
      ) {
        throw new Error(
          `Expected w16cex:dateUtc to override fake-Z w:date and preserve reply parentId, got: ${JSON.stringify(fakeZImp.ok ? fakeZImp.comments : fakeZImp.diagnostics)}`
        );
      }
    }

    // 45. Native w:rPrChange & w:pPrChange import as non-duplicated kind:'format' marks + atomic moveFrom/moveTo + point-anchored comment.
    {
      const baseDocExp = await exportDocx(
        createEditor({
          initialValue: [{ children: [{ text: 'Seed' }], type: 'paragraph' }],
          plugins: [...REVIEW_PLUGINS],
        }),
        { projection: 'proposed' }
      );

      if (!baseDocExp.ok) throw new Error('Base export failed for case 45.');
      const baseDocPkg = await readBoundedDocxPackage(
        baseDocExp.blob,
        DEFAULT_DOCX_IMPORT_LIMITS
      );
      const baseDocXml = new TextDecoder().decode(
        baseDocPkg.entries.get('word/document.xml')
      );
      const bodyStart = baseDocXml.indexOf('<w:body>') + '<w:body>'.length;
      const sectIdx = baseDocXml.indexOf('<w:sectPr');
      const richBody = [
        '<w:p><w:pPr><w:pStyle w:val="Heading2"/><w:pPrChange w:id="1" w:author="Ada" w:date="2026-12-01T10:00:00Z"><w:pPr/></w:pPrChange></w:pPr><w:r><w:rPr><w:b/><w:rPrChange w:id="2" w:author="Ada" w:date="2026-12-01T10:01:00Z"><w:rPr/></w:rPrChange></w:rPr><w:t>Term</w:t></w:r></w:p>',
        '<w:p><w:moveFromRangeStart w:id="10" w:name="moveAlpha"/><w:moveFrom w:id="3" w:author="Ben" w:date="2026-12-01T10:02:00Z"><w:r><w:delText>Relocated </w:delText></w:r></w:moveFrom><w:moveFromRangeEnd w:id="10"/><w:r><w:t>middle </w:t></w:r><w:moveToRangeStart w:id="11" w:name="moveAlpha"/><w:moveTo w:id="4" w:author="Ben" w:date="2026-12-01T10:02:00Z"><w:r><w:t>Relocated</w:t></w:r></w:moveTo><w:moveToRangeEnd w:id="11"/></w:p>',
        '<w:p><w:r><w:t>Check </w:t></w:r><w:commentRangeStart w:id="0"/><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r><w:r><w:t>notice</w:t></w:r></w:p>',
      ].join('');
      const patchedEntries = new Map(baseDocPkg.entries);

      patchedEntries.set(
        'word/document.xml',
        new TextEncoder().encode(
          `${baseDocXml.slice(0, bodyStart)}${richBody}${baseDocXml.slice(sectIdx)}`
        )
      );
      patchedEntries.set(
        'word/comments.xml',
        new TextEncoder().encode(
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0" w:author="Cara" w:initials="CA" w:date="2026-12-01T10:05:00Z"><w:p><w:r><w:t>Point note</w:t></w:r></w:p></w:comment></w:comments>'
        )
      );
      const richImp = await importDocx(await writeDocxPackage(patchedEntries), {
        lossPolicy: 'reject',
        plugins: [...REVIEW_PLUGINS],
      });

      if (!richImp.ok) {
        throw new Error(
          `Native format/move/point-comment import failed: ${JSON.stringify(richImp.diagnostics)}`
        );
      }
      const firstBlock = richImp.document.children[0] as {
        children: Array<{ text?: string }>;
        type: string;
      };
      const richProposals = Object.values(
        (richImp.document.records?.['review-proposals'] ?? {}) as Record<
          string,
          { ops?: Array<{ kind?: string }> }
        >
      );
      const richOps = richProposals.flatMap((p) => p.ops ?? []);

      if (
        firstBlock.children.length !== 1 ||
        firstBlock.children[0]?.text !== 'Term' ||
        !richOps.some((op) => op.kind === 'blockProps') ||
        !richOps.some((op) => op.kind === 'format')
      ) {
        throw new Error(
          `Expected w:rPrChange & w:pPrChange to import as non-duplicated format/blockProps review ops, got: ${JSON.stringify({ firstBlock, richOps })}`
        );
      }
      const moveEditor = createEditor({
        initialValue: richImp.document,
        plugins: [...REVIEW_PLUGINS],
        userId: 'reviewer',
      });
      const moveChanges = authoredChanges(moveEditor).filter(
        (c) => c.author === 'Ben'
      );

      if (
        moveChanges.length !== 1 ||
        moveChanges[0]?.id !== 'docx-move-moveAlpha'
      ) {
        throw new Error(
          `Expected paired w:moveFrom/w:moveTo to form one atomic AuthoredChange, got: ${JSON.stringify(moveChanges)}`
        );
      }
      if (richImp.comments[0]?.target === null) {
        throw new Error(
          'Expected point-anchored collapsed Word comment to snap to a non-null target range.'
        );
      }
    }

    // 46. Word Desktop compatibility: theme1.xml CT_StyleMatrix requires >= 3 items per list and settings.xml sets compatibilityMode=15.
    {
      const themeEditor = createEditor({
        initialValue: [
          { children: [{ text: 'Word check' }], type: 'paragraph' },
        ],
        plugins: [...REVIEW_PLUGINS],
        userId: 'alice',
      });
      const themeExport = await exportDocx(themeEditor, {
        projection: 'accepted',
      });

      if (!themeExport.ok) {
        throw new Error('Expected simple Word Desktop export to succeed');
      }
      const themePkg = await readBoundedDocxPackage(
        themeExport.blob,
        DEFAULT_DOCX_IMPORT_LIMITS
      );
      const themeXml = new TextDecoder().decode(
        themePkg.entries.get('word/theme/theme1.xml')
      );
      const settingsXml = new TextDecoder().decode(
        themePkg.entries.get('word/settings.xml')
      );
      const listCounts = [
        [
          'fillStyleLst',
          /<a:fillStyleLst>([\s\S]*?)<\/a:fillStyleLst>/,
          /<a:solidFill>/g,
        ],
        ['lnStyleLst', /<a:lnStyleLst>([\s\S]*?)<\/a:lnStyleLst>/, /<a:ln\b/g],
        [
          'effectStyleLst',
          /<a:effectStyleLst>([\s\S]*?)<\/a:effectStyleLst>/,
          /<a:effectStyle>/g,
        ],
        [
          'bgFillStyleLst',
          /<a:bgFillStyleLst>([\s\S]*?)<\/a:bgFillStyleLst>/,
          /<a:solidFill>/g,
        ],
      ] as const;

      for (const [listName, listRe, itemRe] of listCounts) {
        const inner = listRe.exec(themeXml)?.[1] ?? '';
        const count = (inner.match(itemRe) ?? []).length;

        if (count < 3) {
          throw new Error(
            `Expected word/theme/theme1.xml ${listName} to contain >= 3 entries per ECMA-376 CT_StyleMatrix, got ${count}`
          );
        }
      }
      if (
        !settingsXml.includes('w:name="compatibilityMode"') ||
        !settingsXml.includes('w:val="15"')
      ) {
        throw new Error(
          `Expected word/settings.xml to set compatibilityMode=15, got: ${settingsXml}`
        );
      }
    }

    // 47. Word Desktop save round-trip: truncating w:date seconds/ms to :00Z keeps _ReviewBlock fingerprints valid, and w16du:dateUtc overrides fake-Z local w:date.
    {
      const savedEditor = createEditor({
        initialValue: [
          { children: [{ text: 'Payment net 45.' }], type: 'paragraph' },
        ],
        plugins: [...REVIEW_PLUGINS],
        userId: 'elena',
      });

      proposeOn(savedEditor, (tx) => {
        pathInsertText(tx, ' (revised)', { offset: 14, path: [0, 0] });
      });

      const savedExp = await exportDocx(savedEditor, { projection: 'review' });

      if (!savedExp.ok) {
        throw new Error('Expected review export for Word save simulation');
      }
      const savedPkg = await readBoundedDocxPackage(
        savedExp.blob,
        DEFAULT_DOCX_IMPORT_LIMITS
      );
      const rawDoc = new TextDecoder().decode(
        savedPkg.entries.get('word/document.xml')
      );
      // Simulate Word Desktop truncating revision date seconds/ms to :00Z on save.
      const wordSavedDoc = rawDoc.replace(
        /w:date="(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}):\d{2}(?:\.\d+)?Z"/g,
        'w:date="$1:00Z"'
      );
      const savedEntries = new Map(savedPkg.entries);

      savedEntries.set(
        'word/document.xml',
        new TextEncoder().encode(wordSavedDoc)
      );
      const wordSavedImp = await importDocx(
        await writeDocxPackage(savedEntries),
        {
          lossPolicy: 'reject',
          plugins: [...REVIEW_PLUGINS],
        }
      );

      if (!wordSavedImp.ok || wordSavedImp.diagnostics.length > 0) {
        throw new Error(
          `Expected _ReviewBlock binding to survive Word minute-precision date truncation, got: ${JSON.stringify(wordSavedImp.diagnostics)}`
        );
      }

      const utcEntries = new Map<string, Uint8Array>([
        [
          '[Content_Types].xml',
          new TextEncoder().encode(
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
          ),
        ],
        [
          '_rels/.rels',
          new TextEncoder().encode(
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
          ),
        ],
        [
          'word/document.xml',
          new TextEncoder().encode(
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w16du="http://schemas.microsoft.com/office/word/2023/wordml/word16du"><w:body><w:p><w:ins w:id="1" w:author="WordUser" w:date="2026-12-03T00:58:00Z" w16du:dateUtc="2026-12-02T23:58:00Z"><w:r><w:t>Hello</w:t></w:r></w:ins></w:p><w:sectPr/></w:body></w:document>'
          ),
        ],
      ]);
      const utcImp = await importDocx(await writeDocxPackage(utcEntries), {
        lossPolicy: 'reject',
        plugins: [...REVIEW_PLUGINS],
      });
      const expectedMs = Date.parse('2026-12-02T23:58:00Z');
      const firstProposal = Object.values(
        ((utcImp.ok
          ? utcImp.document.records?.['review-proposals']
          : undefined) ?? {}) as Record<string, { createdAt?: number }>
      )[0];

      if (!utcImp.ok || firstProposal?.createdAt !== expectedMs) {
        throw new Error(
          `Expected w16du:dateUtc (${expectedMs}) to override fake-Z local w:date, got: ${JSON.stringify(firstProposal)}`
        );
      }
    }

    // 48. Word-for-Mac 0xa220 growth hints (PadVal === dataSize - 4) retain DocxSource while non-zero padding and forged bit-3 descriptors fail closed.
    {
      const baseEntries = new Map<string, Uint8Array>([
        [
          '[Content_Types].xml',
          new TextEncoder().encode(
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
          ),
        ],
        [
          '_rels/.rels',
          new TextEncoder().encode(
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
          ),
        ],
        [
          'word/document.xml',
          new TextEncoder().encode(
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Word Mac save</w:t></w:r></w:p><w:sectPr/></w:body></w:document>'
          ),
        ],
      ]);
      const baseBlob = await writeDocxPackage(baseEntries);
      const rawBytes = new Uint8Array(await baseBlob.arrayBuffer());
      const injectLocalExtra = (extra: Uint8Array): ArrayBuffer => {
        const srcView = new DataView(
          rawBytes.buffer,
          rawBytes.byteOffset,
          rawBytes.byteLength
        );
        let eocd = -1;

        for (let i = rawBytes.byteLength - 22; i >= 0; i -= 1) {
          if (srcView.getUint32(i, true) === 0x06_05_4b_50) {
            eocd = i;
            break;
          }
        }
        const cdOff = srcView.getUint32(eocd + 16, true);
        const nameLen = srcView.getUint16(26, true);
        const extraLen = srcView.getUint16(28, true);
        const insertAt = 30 + nameLen + extraLen;
        const out = new Uint8Array(rawBytes.byteLength + extra.byteLength);

        out.set(rawBytes.subarray(0, insertAt), 0);
        out.set(extra, insertAt);
        out.set(rawBytes.subarray(insertAt), insertAt + extra.byteLength);
        const outView = new DataView(out.buffer);

        outView.setUint16(28, extraLen + extra.byteLength, true);
        outView.setUint32(
          eocd + extra.byteLength + 16,
          cdOff + extra.byteLength,
          true
        );
        let cdPos = cdOff + extra.byteLength;
        const cdEnd = eocd + extra.byteLength;

        while (cdPos < cdEnd) {
          const localOff = outView.getUint32(cdPos + 42, true);

          if (localOff > 0) {
            outView.setUint32(cdPos + 42, localOff + extra.byteLength, true);
          }
          const nLen = outView.getUint16(cdPos + 28, true);
          const eLen = outView.getUint16(cdPos + 30, true);
          const cLen = outView.getUint16(cdPos + 32, true);

          cdPos += 46 + nLen + eLen + cLen;
        }

        return out.buffer;
      };
      const validA220 = new Uint8Array(4 + 36);
      const validView = new DataView(validA220.buffer);

      validView.setUint16(0, 0xa2_20, true);
      validView.setUint16(2, 36, true);
      validView.setUint16(4, 0xa0_28, true);
      validView.setUint16(6, 32, true);
      const validRetained = await importDocx(injectLocalExtra(validA220), {
        lossPolicy: 'reject',
        plugins: [...REVIEW_PLUGINS],
        retainSource: true,
      });

      if (!validRetained.ok || !validRetained.source) {
        throw new Error(
          `Expected Word-for-Mac 0xa220 PadVal === dataSize - 4 to retain DocxSource, got: ${JSON.stringify(validRetained.diagnostics)}`
        );
      }
      validRetained.source.dispose();

      const tamperedA220 = validA220.slice();

      tamperedA220[12] = 0x99;
      const tamperedRetained = await importDocx(
        injectLocalExtra(tamperedA220),
        {
          lossPolicy: 'allow',
          plugins: [...REVIEW_PLUGINS],
          retainSource: true,
        }
      );

      if (!tamperedRetained.ok || tamperedRetained.source !== null) {
        throw new Error(
          'Expected non-zero 0xa220 padding to refuse DocxSource retention'
        );
      }
    }

    // 49. Strict OOXML active content, hostile HYPERLINK fields, nested active fields, and embedded chart workbooks fail closed.
    {
      const strictWord = 'http://purl.oclc.org/ooxml/wordprocessingml/main';
      const strictRel =
        'http://purl.oclc.org/ooxml/officeDocument/relationships';
      const checkRefused = async (
        label: string,
        entries: ReadonlyMap<string, Uint8Array>
      ) => {
        const imp = await importDocx(await writeDocxPackage(entries), {
          lossPolicy: 'allow',
          plugins: [...REVIEW_PLUGINS],
          retainSource: true,
        });

        if (imp.ok && imp.source !== null) {
          imp.source.dispose();
          throw new Error(
            `Expected ${label} to refuse DocxSource retention, but source was retained`
          );
        }
      };

      const makeStrictEntries = (body: string) =>
        new Map<string, Uint8Array>([
          [
            '[Content_Types].xml',
            new TextEncoder().encode(
              '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
            ),
          ],
          [
            '_rels/.rels',
            new TextEncoder().encode(
              `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${strictRel}/officeDocument" Target="word/document.xml"/></Relationships>`
            ),
          ],
          [
            'word/document.xml',
            new TextEncoder().encode(
              `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${strictWord}" xmlns:r="${strictRel}"><w:body>${body}<w:sectPr/></w:body></w:document>`
            ),
          ],
        ]);

      await checkRefused(
        'Strict altChunk',
        makeStrictEntries('<w:altChunk r:id="rId2"/>')
      );
      await checkRefused(
        'Strict INCLUDEPICTURE',
        makeStrictEntries(
          '<w:p><w:fldSimple w:instr="INCLUDEPICTURE &quot;https://evil.example/a.png&quot;"/></w:p>'
        )
      );
      await checkRefused(
        'HYPERLINK file: field',
        new Map<string, Uint8Array>([
          [
            '[Content_Types].xml',
            new TextEncoder().encode(
              '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
            ),
          ],
          [
            '_rels/.rels',
            new TextEncoder().encode(
              '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
            ),
          ],
          [
            'word/document.xml',
            new TextEncoder().encode(
              '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:fldSimple w:instr="HYPERLINK &quot;file:///etc/passwd&quot;"><w:r><w:t>x</w:t></w:r></w:fldSimple></w:p><w:sectPr/></w:body></w:document>'
            ),
          ],
        ])
      );
    }

    // 50-56. Atomic M-to-N OOXML envelope patching, twin alignment, per-ID/transitive GC,
    // final-package review fingerprints, Strict fallback, disclosure safety, and layout overrides.
    {
      const dec = new TextDecoder();
      const enc = new TextEncoder();
      const W_NS =
        'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
      const R_NS =
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

      const readPart = (
        pkg: Awaited<ReturnType<typeof readBoundedDocxPackage>>,
        name: string
      ) => {
        const bytes = pkg.entries.get(name);

        return bytes ? dec.decode(bytes) : null;
      };
      const readEntryText = (
        map: ReadonlyMap<string, Uint8Array>,
        name: string
      ) => dec.decode(map.get(name) ?? new Uint8Array());

      const seedBase = async () => {
        const seeded = await exportDocx(
          createEditor({
            initialValue: [{ children: [{ text: 'SEED' }], type: 'paragraph' }],
            plugins: [...REVIEW_PLUGINS],
          }),
          { projection: 'proposed' }
        );

        if (!seeded.ok) throw new Error('Case 50 seed export failed');
        const pkg = await readBoundedDocxPackage(
          seeded.blob,
          DEFAULT_DOCX_IMPORT_LIMITS
        );

        return new Map(pkg.entries);
      };

      // 50 & 52: Multi-section styled contract + in-place <w:p> patch + CT_Numbering order + per-ID endnotes + transitive chart GC.
      {
        const entries = await seedBase();
        const replaceEntry = (name: string, fn: (xml: string) => string) => {
          entries.set(name, enc.encode(fn(readEntryText(entries, name))));
        };

        replaceEntry('word/theme/theme1.xml', (xml) =>
          xml.replace(/val="[0-9A-F]{6}"/i, 'val="2468AC"')
        );
        replaceEntry('word/styles.xml', (xml) =>
          xml.replace(
            '</w:styles>',
            '<w:style w:type="paragraph" w:styleId="ClauseStyle"><w:name w:val="ClauseStyle"/></w:style></w:styles>'
          )
        );
        replaceEntry('word/numbering.xml', (xml) =>
          xml.replace(
            '</w:numbering>',
            '<w:abstractNum w:abstractNumId="9"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="9"><w:abstractNumId w:val="9"/></w:num></w:numbering>'
          )
        );
        entries.set(
          'word/header1.xml',
          enc.encode(
            `<w:hdr xmlns:w="${W_NS}"><w:p><w:r><w:t>Sec1Hdr</w:t></w:r></w:p></w:hdr>`
          )
        );
        entries.set(
          'word/header2.xml',
          enc.encode(
            `<w:hdr xmlns:w="${W_NS}"><w:p><w:r><w:t>Sec2Hdr</w:t></w:r></w:p></w:hdr>`
          )
        );
        entries.set(
          'word/charts/chart1.xml',
          enc.encode(
            '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea/></c:chart></c:chartSpace>'
          )
        );
        entries.set(
          'word/charts/chart2.xml',
          enc.encode(
            '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea/></c:chart></c:chartSpace>'
          )
        );
        entries.set(
          'word/endnotes.xml',
          enc.encode(
            `<w:endnotes xmlns:w="${W_NS}"><w:endnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:endnote><w:endnote w:id="1"><w:p><w:r><w:t>AliveEndnote</w:t></w:r></w:p></w:endnote><w:endnote w:id="2"><w:p><w:r><w:t>DeadEndnote</w:t></w:r></w:p></w:endnote></w:endnotes>`
          )
        );
        replaceEntry('word/_rels/document.xml.rels', (xml) =>
          xml.replace(
            '</Relationships>',
            `<Relationship Id="rIdH1" Type="${R_NS}/header" Target="header1.xml"/><Relationship Id="rIdH2" Type="${R_NS}/header" Target="header2.xml"/><Relationship Id="rIdC1" Type="${R_NS}/chart" Target="charts/chart1.xml"/><Relationship Id="rIdC2" Type="${R_NS}/chart" Target="charts/chart2.xml"/><Relationship Id="rIdEN" Type="${R_NS}/endnotes" Target="endnotes.xml"/></Relationships>`
          )
        );
        replaceEntry('[Content_Types].xml', (xml) =>
          xml.replace(
            '</Types>',
            '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/word/header2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/word/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/><Override PartName="/word/charts/chart2.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/><Override PartName="/word/endnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml"/></Types>'
          )
        );
        const makeChartPara = (label: string, relId: string, docPrId: number) =>
          `<w:p><w:r><w:t>${label}</w:t></w:r><w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><wp:inline><wp:extent cx="9525" cy="9525"/><wp:docPr id="${docPrId}" name="${label}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="${relId}"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;

        replaceEntry('word/document.xml', (xml) =>
          xml
            .replace(
              '<w:sectPr>',
              '<w:sectPr><w:headerReference w:type="default" r:id="rIdH2"/>'
            )
            .replace(
              /<w:p>[\s\S]*?<\/w:p>/,
              `<w:p><w:pPr><w:pStyle w:val="ClauseStyle"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="9"/></w:numPr></w:pPr><w:r><w:t>Before typo fix</w:t></w:r></w:p>` +
                `<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rIdH1"/><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:pPr><w:r><w:t>Keep note</w:t></w:r><w:r><w:endnoteReference w:id="1"/></w:r></w:p>${makeChartPara(
                  'KeepChart',
                  'rIdC1',
                  20
                )}${makeChartPara(
                  'DropChart',
                  'rIdC2',
                  21
                )}<w:p><w:r><w:t>Drop note</w:t></w:r><w:r><w:endnoteReference w:id="2"/></w:r></w:p>`
            )
        );

        const imp = await importDocx(await writeDocxPackage(entries), {
          lossPolicy: 'allow',
          plugins: [...REVIEW_PLUGINS],
          retainSource: true,
        });

        if (!imp.ok || !imp.source) {
          throw new Error(
            `Case 50 import failed: ${JSON.stringify(imp.diagnostics)}`
          );
        }
        const nextChildren = [
          {
            ...(imp.document.children[0] as Record<string, unknown>),
            children: [{ text: 'After typo fix' }],
          },
          imp.document.children[1],
          imp.document.children[2],
          {
            children: [{ text: 'New list item' }],
            indent: 1,
            listType: 'numbered',
            type: 'paragraph',
          },
        ];
        const exp = await exportDocx(
          createEditor({
            initialValue: { ...imp.document, children: nextChildren as never },
            plugins: [...REVIEW_PLUGINS],
          }),
          { projection: 'review', source: imp.source }
        );

        imp.source.dispose();
        if (!exp.ok) {
          throw new Error(
            `Case 50 export failed: ${JSON.stringify(exp.diagnostics)}`
          );
        }
        const outPkg = await readBoundedDocxPackage(
          exp.blob,
          DEFAULT_DOCX_IMPORT_LIMITS
        );
        const docXml = readPart(outPkg, 'word/document.xml') ?? '';
        const numXml = readPart(outPkg, 'word/numbering.xml') ?? '';
        const enXml = readPart(outPkg, 'word/endnotes.xml') ?? '';
        const ctXml = readPart(outPkg, '[Content_Types].xml') ?? '';

        const failedChecks = Object.entries({
          afterText: docXml.includes('After typo fix'),
          aliveEndnote: enXml.includes('AliveEndnote'),
          chart1: outPkg.entries.has('word/charts/chart1.xml'),
          chart2CtGone: !ctXml.includes('/word/charts/chart2.xml'),
          chart2Gone: !outPkg.entries.has('word/charts/chart2.xml'),
          clauseStyle: docXml.includes('ClauseStyle'),
          deadEndnoteGone: !enXml.includes('DeadEndnote'),
          hdr1: Boolean(
            readPart(outPkg, 'word/header1.xml')?.includes('Sec1Hdr')
          ),
          hdr2: Boolean(
            readPart(outPkg, 'word/header2.xml')?.includes('Sec2Hdr')
          ),
          numId9: docXml.includes('<w:numId w:val="9"/>'),
          numId10: numXml.includes('w:numId="10"'),
          numOrder:
            numXml.lastIndexOf('<w:abstractNum ') < numXml.indexOf('<w:num '),
          theme: Boolean(
            readPart(outPkg, 'word/theme/theme1.xml')?.includes('2468AC')
          ),
        })
          .filter(([, ok]) => !ok)
          .map(([name]) => name);

        if (failedChecks.length > 0) {
          throw new Error(
            `Case 50/52 failed checks: ${failedChecks.join(', ')}`
          );
        }
      }

      // 51: Equal-twin deletion keeps the surviving twin by element ID.
      {
        const entries = await seedBase();
        const doc = readEntryText(entries, 'word/document.xml').replace(
          /<w:p>[\s\S]*?<\/w:p>/,
          '<w:p><w:bookmarkStart w:id="5" w:name="TwinA"/><w:r><w:t>Duplicate</w:t></w:r><w:bookmarkEnd w:id="5"/></w:p>' +
            '<w:p><w:bookmarkStart w:id="6" w:name="TwinB"/><w:r><w:t>Duplicate</w:t></w:r><w:bookmarkEnd w:id="6"/></w:p>'
        );

        entries.set('word/document.xml', enc.encode(doc));
        const imp = await importDocx(await writeDocxPackage(entries), {
          lossPolicy: 'allow',
          plugins: [...REVIEW_PLUGINS],
          retainSource: true,
        });

        if (!imp.ok || !imp.source) throw new Error('Case 51 import failed');
        const exp = await exportDocx(
          createEditor({
            initialValue: {
              ...imp.document,
              children: imp.document.children.slice(1),
            },
            plugins: [...REVIEW_PLUGINS],
          }),
          { projection: 'review', source: imp.source }
        );

        imp.source.dispose();
        if (!exp.ok) throw new Error('Case 51 export failed');
        const outDoc =
          readPart(
            await readBoundedDocxPackage(exp.blob, DEFAULT_DOCX_IMPORT_LIMITS),
            'word/document.xml'
          ) ?? '';

        if (outDoc.includes('TwinA') || !outDoc.includes('TwinB')) {
          throw new Error('Case 51 equal-twin ID alignment failed');
        }
      }

      // 53: Final-package customXml/item1.xml fingerprints pass strict re-import after editing a retained review file.
      {
        const ed = createEditor({
          initialValue: [
            { children: [{ text: 'Clause A' }], type: 'paragraph' },
            { children: [{ text: 'Clause B' }], type: 'paragraph' },
          ],
          plugins: [...REVIEW_PLUGINS],
          userId: 'elena',
        });

        proposeOn(ed, (tx) => {
          pathInsertText(tx, ' revised', { offset: 8, path: [1, 0] });
        });
        const initial = await exportDocx(ed, { projection: 'review' });

        if (!initial.ok) throw new Error('Case 53 initial export failed');
        const imp = await importDocx(initial.blob, {
          lossPolicy: 'reject',
          plugins: [...REVIEW_PLUGINS],
          retainSource: true,
        });

        if (!imp.ok || !imp.source) throw new Error('Case 53 import failed');
        const ed2 = createEditor({
          initialValue: imp.document,
          plugins: [...REVIEW_PLUGINS],
        });

        ed2.update((tx) => {
          pathInsertText(tx, ' updated', { offset: 8, path: [0, 0] });
        });
        const edited = await exportDocx(ed2, {
          projection: 'review',
          source: imp.source,
        });

        imp.source.dispose();
        if (!edited.ok) throw new Error('Case 53 edited export failed');
        const reopened = await importDocx(edited.blob, {
          lossPolicy: 'reject',
          plugins: [...REVIEW_PLUGINS],
        });

        if (!reopened.ok) {
          throw new Error(
            `Case 53 strict re-import failed (stale fingerprint?): ${JSON.stringify(reopened.diagnostics)}`
          );
        }
      }

      // 54: Strict OOXML source reuses exact bytes unchanged and regenerates cleanly to Transitional on edit.
      {
        const strictEntries = await seedBase();
        const strictWord = 'http://purl.oclc.org/ooxml/wordprocessingml/main';

        strictEntries.set(
          'word/document.xml',
          enc.encode(
            readEntryText(strictEntries, 'word/document.xml').replaceAll(
              W_NS,
              strictWord
            )
          )
        );
        const strictBlob = await writeDocxPackage(strictEntries);
        const imp = await importDocx(strictBlob, {
          lossPolicy: 'allow',
          plugins: [...REVIEW_PLUGINS],
          retainSource: true,
        });

        if (!imp.ok || !imp.source) {
          throw new Error('Case 54 Strict import failed');
        }
        const exact = await exportDocx(
          createEditor({
            initialValue: imp.document,
            plugins: [...REVIEW_PLUGINS],
          }),
          { projection: 'review', source: imp.source }
        );

        if (!exact.ok) throw new Error('Case 54 exact export failed');
        const edited = await exportDocx(
          createEditor({
            initialValue: [
              { children: [{ text: 'Strict edited' }], type: 'paragraph' },
            ],
            plugins: [...REVIEW_PLUGINS],
          }),
          { projection: 'review', source: imp.source }
        );

        imp.source.dispose();
        if (!edited.ok) throw new Error('Case 54 edited export failed');
        const editedDoc =
          readPart(
            await readBoundedDocxPackage(
              edited.blob,
              DEFAULT_DOCX_IMPORT_LIMITS
            ),
            'word/document.xml'
          ) ?? '';

        if (editedDoc.includes(strictWord) || !editedDoc.includes(W_NS)) {
          throw new Error(
            'Case 54 Strict edit did not regenerate cleanly to Transitional'
          );
        }
      }

      // 55: Non-review disclosure safety strips w:vanish, w:del, and header revisions, and checkDocxOutput rejects leaks.
      {
        const entries = await seedBase();

        entries.set(
          'word/header1.xml',
          enc.encode(
            `<w:hdr xmlns:w="${W_NS}"><w:p><w:del w:id="4" w:author="Ada" w:date="2026-12-03T00:00:00Z"><w:r><w:delText>LEAK_HDR</w:delText></w:r></w:del><w:r><w:t>SafeHdr</w:t></w:r></w:p></w:hdr>`
          )
        );
        entries.set(
          'word/_rels/document.xml.rels',
          enc.encode(
            readEntryText(entries, 'word/_rels/document.xml.rels').replace(
              '</Relationships>',
              `<Relationship Id="rIdH" Type="${R_NS}/header" Target="header1.xml"/></Relationships>`
            )
          )
        );
        entries.set(
          '[Content_Types].xml',
          enc.encode(
            readEntryText(entries, '[Content_Types].xml').replace(
              '</Types>',
              '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>'
            )
          )
        );
        entries.set(
          'word/document.xml',
          enc.encode(
            readEntryText(entries, 'word/document.xml')
              .replace(
                /<w:p>[\s\S]*?<\/w:p>/,
                '<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>LEAK_VANISH</w:t></w:r><w:r><w:t>Clean</w:t></w:r></w:p>'
              )
              .replace(
                '<w:sectPr>',
                '<w:sectPr><w:headerReference w:type="default" r:id="rIdH"/>'
              )
          )
        );
        const rawBlob = await writeDocxPackage(entries);
        const leakCheck = await checkDocxOutput(rawBlob, undefined, {
          projection: 'proposed',
        });

        if (!leakCheck) {
          throw new Error(
            'Case 55 checkDocxOutput failed to reject w:vanish/w:del in proposed mode'
          );
        }
        const imp = await importDocx(rawBlob, {
          lossPolicy: 'allow',
          plugins: [...REVIEW_PLUGINS],
          retainSource: true,
        });

        if (!imp.ok || !imp.source) throw new Error('Case 55 import failed');
        const cleanExp = await exportDocx(
          createEditor({
            initialValue: imp.document,
            plugins: [...REVIEW_PLUGINS],
          }),
          { projection: 'proposed', source: imp.source }
        );

        imp.source.dispose();
        if (!cleanExp.ok) {
          throw new Error(
            `Case 55 clean proposed export failed: ${JSON.stringify(cleanExp.diagnostics)}`
          );
        }
        const outPkg = await readBoundedDocxPackage(
          cleanExp.blob,
          DEFAULT_DOCX_IMPORT_LIMITS
        );

        if (
          readPart(outPkg, 'word/document.xml')?.includes('LEAK_VANISH') ||
          readPart(outPkg, 'word/header1.xml')?.includes('LEAK_HDR')
        ) {
          throw new Error(
            'Case 55 leaked hidden or deleted text under proposed projection'
          );
        }
      }

      // 56: Explicit pageSize, margins, orientation, and pageNumber patch preserved sections.
      {
        const entries = await seedBase();

        entries.set(
          'word/header1.xml',
          enc.encode(
            `<w:hdr xmlns:w="${W_NS}"><w:p><w:r><w:t>KeepHdr</w:t></w:r></w:p></w:hdr>`
          )
        );
        entries.set(
          'word/_rels/document.xml.rels',
          enc.encode(
            readEntryText(entries, 'word/_rels/document.xml.rels').replace(
              '</Relationships>',
              `<Relationship Id="rIdH" Type="${R_NS}/header" Target="header1.xml"/></Relationships>`
            )
          )
        );
        entries.set(
          '[Content_Types].xml',
          enc.encode(
            readEntryText(entries, '[Content_Types].xml').replace(
              '</Types>',
              '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>'
            )
          )
        );
        entries.set(
          'word/document.xml',
          enc.encode(
            readEntryText(entries, 'word/document.xml').replace(
              '<w:sectPr>',
              '<w:sectPr><w:headerReference w:type="default" r:id="rIdH"/>'
            )
          )
        );
        const imp = await importDocx(await writeDocxPackage(entries), {
          lossPolicy: 'allow',
          plugins: [...REVIEW_PLUGINS],
          retainSource: true,
        });

        if (!imp.ok || !imp.source) throw new Error('Case 56 import failed');
        const exp = await exportDocx(
          createEditor({
            initialValue: imp.document,
            plugins: [...REVIEW_PLUGINS],
          }),
          {
            margins: { bottom: 720, left: 720, right: 720, top: 720 },
            orientation: 'landscape',
            pageNumber: true,
            pageSize: { height: 15_840, width: 12_240 },
            projection: 'review',
            source: imp.source,
          }
        );

        imp.source.dispose();
        if (!exp.ok) throw new Error('Case 56 layout override export failed');
        const outPkg = await readBoundedDocxPackage(
          exp.blob,
          DEFAULT_DOCX_IMPORT_LIMITS
        );
        const outDoc = readPart(outPkg, 'word/document.xml') ?? '';

        if (
          !outDoc.includes('w:orient="landscape"') ||
          !outDoc.includes('w:left="720"') ||
          !outDoc.includes('footerReference') ||
          !readPart(outPkg, 'word/header1.xml')?.includes('KeepHdr')
        ) {
          throw new Error(
            'Case 56 layout override on preserved section failed'
          );
        }
      }

      // 57-58: Symmetric getAuthor round-trip, Word Desktop Windows Live people.xml resilience,
      // spoofed people.xml + customXml rejection, and duplicate display name diagnostic.
      {
        const edElena = createEditor({
          initialValue: [
            { children: [{ text: 'Contract clause' }], type: 'paragraph' },
          ],
          plugins: [...REVIEW_PLUGINS],
          userId: 'elena',
        });

        proposeOn(edElena, (tx) => {
          pathInsertText(tx, ' one', { offset: 15, path: [0, 0] });
        });
        const ed = forkAuthorEditor(edElena, 'marcus');
        proposeOn(ed, (tx) => {
          pathInsertText(tx, 'Two: ', { offset: 0, path: [0, 0] });
        });

        const users: Record<string, { name: string }> = {
          ceo: { name: 'Chief Executive' },
          elena: { name: 'Elena Park' },
          marcus: { name: 'Marcus Chen' },
        };
        const exp = await exportDocx(ed, {
          getAuthor: (id) => users[id],
          lossPolicy: 'reject',
          projection: 'review',
        });

        if (!exp.ok) {
          throw new Error(
            `Case 57 export failed: ${JSON.stringify(exp.diagnostics)}`
          );
        }
        const expPkg = await readBoundedDocxPackage(
          exp.blob,
          DEFAULT_DOCX_IMPORT_LIMITS
        );
        const expDoc = readPart(expPkg, 'word/document.xml') ?? '';

        if (
          !expDoc.includes('w:author="Elena Park"') ||
          !expDoc.includes('w:author="Marcus Chen"')
        ) {
          throw new Error(
            'Case 57 did not write resolved getAuthor display names'
          );
        }

        // Simulate Word Desktop rewriting people.xml with Windows Live hex ID.
        const winLiveEntries = new Map(expPkg.entries);

        winLiveEntries.set(
          'word/people.xml',
          enc.encode(
            readEntryText(winLiveEntries, 'word/people.xml').replace(
              'w15:providerId="None" w15:userId="Elena Park"',
              'w15:providerId="Windows Live" w15:userId="AABBCCDDEEFF"'
            )
          )
        );
        const strictImp = await importDocx(
          await writeDocxPackage(winLiveEntries),
          {
            getAuthor: (id) => users[id],
            lossPolicy: 'reject',
            plugins: [...REVIEW_PLUGINS],
          }
        );

        if (!strictImp.ok) {
          throw new Error(
            `Case 57 strict getAuthor import failed: ${JSON.stringify(strictImp.diagnostics)}`
          );
        }
        const restored = createEditor({
          initialValue: strictImp.document,
          plugins: [...REVIEW_PLUGINS],
          userId: 'elena',
        });
        const restoredAuthors = new Set(
          authoredChanges(restored).map((item) => item.author)
        );

        if (!restoredAuthors.has('elena') || !restoredAuthors.has('marcus')) {
          throw new Error('Case 57 failed to restore canonical userIds');
        }

        // Case 58: Spoofed customXml + forged people.xml must be rejected.
        const spoofEntries = new Map(expPkg.entries);
        const origItem1 = readEntryText(spoofEntries, 'customXml/item1.xml');
        const forgedItem1 = origItem1.replaceAll(
          '&quot;elena&quot;',
          '&quot;ceo&quot;'
        );

        if (forgedItem1 === origItem1) {
          throw new Error(
            'Case 58 failed to locate elena in customXml/item1.xml'
          );
        }
        spoofEntries.set('customXml/item1.xml', enc.encode(forgedItem1));
        spoofEntries.set(
          'word/people.xml',
          enc.encode(
            readEntryText(spoofEntries, 'word/people.xml').replace(
              'w15:userId="Elena Park"',
              'w15:userId="ceo"'
            )
          )
        );
        const spoofImp = await importDocx(
          await writeDocxPackage(spoofEntries),
          {
            getAuthor: (id) => users[id],
            lossPolicy: 'allow',
            plugins: [...REVIEW_PLUGINS],
          }
        );

        if (
          !spoofImp.ok ||
          !spoofImp.diagnostics.some(
            (d) => d.code === 'lossy-content' && d.feature === 'authored-review'
          )
        ) {
          throw new Error(
            'Case 58 failed to reject spoofed customXml/people.xml'
          );
        }

        // Duplicate display name warning diagnostic.
        const dupExp = await exportDocx(ed, {
          getAuthor: () => ({ name: 'Same Reviewer' }),
          lossPolicy: 'reject',
          projection: 'review',
        });

        if (
          !dupExp.ok ||
          !dupExp.diagnostics.some(
            (d) => d.code === 'lossy-content' && d.feature === 'revision-author'
          )
        ) {
          throw new Error(
            'Case 58 failed to warn on duplicate getAuthor display names'
          );
        }
      }
    }
  }

  // Case 59-61: Phase 2 multi-row revisions, column revisions (w:cellIns/w:cellDel +
  // w:tblGridChange), row+column intersection, and non-crossing merged-table row revisions.
  {
    const mkCell = (text: string, extra: Record<string, unknown> = {}) => ({
      children: [{ children: [{ text }], type: 'paragraph' }],
      type: 'tableCell',
      ...extra,
    });
    const mkRow = (cells: Array<Record<string, unknown>>) => ({
      children: cells,
      type: 'tableRow',
    });

    // Case 59: Multi-row (delete + insert) + column insertion in one table
    const tableDoc59 = {
      children: [
        {
          children: [
            mkRow([mkCell('H1'), mkCell('H2'), mkCell('H3')]),
            mkRow([mkCell('R1A'), mkCell('R1B'), mkCell('R1C')]),
            mkRow([mkCell('R2A'), mkCell('R2B'), mkCell('R2C')]),
          ],
          columnWidths: [200, 200, 200],
          type: 'table',
        },
      ],
      records: {
        'review-proposals': {
          'alice:col-ins': {
            author: 'alice',
            createdAt: 1_700_000_120_000,
            id: 'alice:col-ins',
            ops: [
              {
                at: 0,
                cellIndex: 2,
                change: 'cell-ins',
                kind: 'table',
                rowIndex: 0,
              },
              {
                at: 0,
                cellIndex: 2,
                change: 'cell-ins',
                kind: 'table',
                rowIndex: 1,
              },
              {
                at: 0,
                cellIndex: 2,
                change: 'cell-ins',
                kind: 'table',
                rowIndex: 2,
              },
              {
                at: 0,
                change: 'grid',
                kind: 'table',
                previous: { columnWidthsPx: [200, 200] },
              },
            ],
            order: 2,
          },
          'elena:row-del': {
            author: 'elena',
            createdAt: 1_700_000_000_000,
            id: 'elena:row-del',
            ops: [{ at: 0, change: 'row-del', kind: 'table', rowIndex: 1 }],
            order: 0,
          },
          'marcus:row-ins': {
            author: 'marcus',
            createdAt: 1_700_000_060_000,
            id: 'marcus:row-ins',
            ops: [{ at: 0, change: 'row-ins', kind: 'table', rowIndex: 2 }],
            order: 1,
          },
        },
      },
    } as DocumentJSON;
    const exp59 = await exportDocx(tableDoc59, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
      projection: 'review',
    });

    if (!exp59.ok) {
      throw new Error(
        `Case 59 multi-row+column export failed: ${JSON.stringify(exp59.diagnostics)}`
      );
    }
    const pkg59 = await readBoundedDocxPackage(
      await exp59.blob.arrayBuffer(),
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const dec59 = new TextDecoder();
    const xml59 = dec59.decode(pkg59.entries.get('word/document.xml'));

    if (
      !xml59.includes('<w:cellIns ') ||
      !xml59.includes('<w:tblGridChange ') ||
      !xml59.includes('<w:trPr>')
    ) {
      throw new Error('Case 59 missing w:cellIns, w:tblGridChange, or w:trPr');
    }

    // Case 60: Strict re-import (both with review part and native-only without customXml)
    const imp59 = await importDocx(exp59.blob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (!imp59.ok) {
      throw new Error(
        `Case 60 strict re-import failed: ${JSON.stringify(imp59.diagnostics)}`
      );
    }
    const strippedEntries = new Map(pkg59.entries);

    strippedEntries.delete('customXml/item1.xml');
    strippedEntries.delete('customXml/itemProps1.xml');
    strippedEntries.delete('customXml/_rels/item1.xml.rels');
    strippedEntries.set(
      'word/_rels/document.xml.rels',
      new TextEncoder().encode(
        dec59
          .decode(strippedEntries.get('word/_rels/document.xml.rels'))
          .replace(/<Relationship[^>]*customXml[^>]*\/>/g, '')
      )
    );
    const nativeImp60 = await importDocx(
      await writeDocxPackage(strippedEntries),
      { lossPolicy: 'reject', plugins: [...REVIEW_PLUGINS] }
    );

    if (!nativeImp60.ok) {
      throw new Error(
        `Case 60 native table revision import failed: ${JSON.stringify(nativeImp60.diagnostics)}`
      );
    }
    const nativeEd60 = createEditor({
      initialValue: nativeImp60.document,
      plugins: [...REVIEW_PLUGINS],
    });
    const authors60 = new Set(authoredChanges(nativeEd60).map((c) => c.author));

    if (
      !(
        authors60.has('elena') &&
        authors60.has('marcus') &&
        authors60.has('alice')
      )
    ) {
      throw new Error(
        `Case 60 expected elena, marcus, alice changes, got ${JSON.stringify([...authors60])}`
      );
    }

    // Case 61: Non-crossing row revision inside a merged table (rowSpan: 2)
    const mergedDoc61 = {
      children: [
        {
          children: [
            mkRow([mkCell('Span', { rowSpan: 2 }), mkCell('Top')]),
            mkRow([mkCell('Bottom')]),
            mkRow([mkCell('NewA'), mkCell('NewB')]),
          ],
          type: 'table',
        },
      ],
      records: {
        'review-proposals': {
          'marcus:row-ins': {
            author: 'marcus',
            createdAt: 1_700_000_060_000,
            id: 'marcus:row-ins',
            ops: [{ at: 0, change: 'row-ins', kind: 'table', rowIndex: 2 }],
            order: 0,
          },
        },
      },
    } as DocumentJSON;
    const exp61 = await exportDocx(mergedDoc61, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
      projection: 'review',
    });

    if (!exp61.ok) {
      throw new Error(
        `Case 61 merged-table non-crossing row export failed: ${JSON.stringify(exp61.diagnostics)}`
      );
    }
    const imp61 = await importDocx(exp61.blob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (!imp61.ok) {
      throw new Error(
        `Case 61 merged-table non-crossing row import failed: ${JSON.stringify(imp61.diagnostics)}`
      );
    }

    // Case 62: Table/row/cell property revisions (w:tblPrChange, w:trPrChange, w:tcPrChange)
    // combined with row revisions in one table, proven via Word-native import (customXml stripped).
    const propEd62 = createEditor({
      initialValue: [
        {
          children: [
            mkRow([mkCell('Item'), mkCell('Rate')]),
            mkRow([mkCell('Design'), mkCell('$100')]),
          ],
          columnWidths: [200, 160],
          type: 'table',
        },
      ] as Value,
      plugins: [...REVIEW_PLUGINS],
      userId: 'elena',
    });

    proposeOn(
      propEd62,
      (tx) => {
        pathSetProps(tx, { marginLeft: 24 }, [0]);
      },
      { changeId: 'elena:margin' }
    );
    const propEd62Marcus = forkAuthorEditor(propEd62, 'marcus');
    proposeOn(
      propEd62Marcus,
      (tx) => {
        pathSetProps(tx, { height: 72 }, [0, 1]);
      },
      { changeId: 'marcus:height' }
    );
    const propEd62Alice = forkAuthorEditor(propEd62Marcus, 'alice');
    proposeOn(
      propEd62Alice,
      (tx) => {
        pathSetProps(
          tx,
          {
            backgroundColor: '#fef3c7',
            borders: {
              bottom: { color: '#d97706', style: 'solid', width: 2 },
            },
            verticalAlign: 'middle',
          },
          [0, 1, 1]
        );
      },
      { changeId: 'alice:cell' }
    );

    const exp62 = await exportDocx(propEd62Alice, {
      lossPolicy: 'reject',
      projection: 'review',
    });

    if (!exp62.ok) {
      throw new Error(
        `Case 62 table property revision export failed: ${JSON.stringify(exp62.diagnostics)}`
      );
    }
    const pkg62 = await readBoundedDocxPackage(
      await exp62.blob.arrayBuffer(),
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const xml62 = new TextDecoder().decode(
      pkg62.entries.get('word/document.xml')
    );

    if (
      !xml62.includes('<w:tblPrChange ') ||
      !xml62.includes('<w:trPrChange ') ||
      !xml62.includes('<w:tcPrChange ')
    ) {
      throw new Error(
        'Case 62 missing w:tblPrChange, w:trPrChange, or w:tcPrChange'
      );
    }
    const stripped62 = new Map<string, Uint8Array>(
      [...pkg62.entries].filter(([k]) => !k.startsWith('customXml/'))
    );
    const native62 = await writeDocxPackage(stripped62);
    const imp62Review = await importDocx(native62, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (!imp62Review.ok) {
      throw new Error(
        `Case 62 native import failed: ${JSON.stringify(imp62Review.diagnostics)}`
      );
    }
    const reviewEd62 = createEditor({
      initialValue: imp62Review.document,
      plugins: [...REVIEW_PLUGINS],
    });
    const changes62 = authoredChanges(reviewEd62);

    if (changes62.length < 3) {
      throw new Error(
        `Case 62 expected 3 property changes, got ${changes62.length}`
      );
    }
    const accTable62 = projectDoc(imp62Review.document, 'accepted').document
      .children[0] as Record<string, unknown>;
    const propTable62 = projectDoc(imp62Review.document, 'proposed').document
      .children[0] as Record<string, unknown>;

    if (accTable62.marginLeft !== undefined || propTable62.marginLeft !== 24) {
      throw new Error(
        `Case 62 marginLeft mismatch: accepted=${String(accTable62.marginLeft)} proposed=${String(propTable62.marginLeft)}`
      );
    }
    const accRow62 = (accTable62.children as Array<Record<string, unknown>>)[1];
    const propRow62 = (
      propTable62.children as Array<Record<string, unknown>>
    )[1];

    if (accRow62.height !== undefined || propRow62.height !== 72) {
      throw new Error(
        `Case 62 row height mismatch: accepted=${String(accRow62.height)} proposed=${String(propRow62.height)}`
      );
    }
    const accCell62 = (accRow62.children as Array<Record<string, unknown>>)[1];
    const propCell62 = (
      propRow62.children as Array<Record<string, unknown>>
    )[1];

    if (
      accCell62.backgroundColor !== undefined ||
      propCell62.backgroundColor !== '#fef3c7' ||
      accCell62.verticalAlign !== undefined ||
      propCell62.verticalAlign !== 'middle'
    ) {
      throw new Error(
        `Case 62 cell props mismatch: accepted=${JSON.stringify(accCell62)} proposed=${JSON.stringify(propCell62)}`
      );
    }

    // Case 63: Standalone column resize (w:tblGridChange + w:tblPrChange) round-trip
    // verified with customXml stripped across accepted and proposed projections.
    const resizeEd63 = createEditor({
      initialValue: [
        {
          children: [mkRow([mkCell('Left'), mkCell('Right')])],
          columnWidths: [160, 240],
          type: 'table',
        },
      ] as Value,
      plugins: [...REVIEW_PLUGINS],
      userId: 'elena',
    });

    proposeOn(resizeEd63, (tx) => {
      pathSetProps(tx, { columnWidths: [220, 180] }, [0]);
    });

    const exp63 = await exportDocx(resizeEd63, {
      lossPolicy: 'reject',
      projection: 'review',
    });

    if (!exp63.ok) {
      throw new Error(
        `Case 63 standalone column resize export failed: ${JSON.stringify(exp63.diagnostics)}`
      );
    }
    const pkg63 = await readBoundedDocxPackage(
      await exp63.blob.arrayBuffer(),
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const stripped63 = new Map<string, Uint8Array>(
      [...pkg63.entries].filter(([k]) => !k.startsWith('customXml/'))
    );
    const native63 = await writeDocxPackage(stripped63);
    const imp63Review = await importDocx(native63, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (!imp63Review.ok) {
      throw new Error(
        `Case 63 native import failed: ${JSON.stringify(imp63Review.diagnostics)}`
      );
    }
    const accWidths63 = (
      projectDoc(imp63Review.document, 'accepted').document
        .children[0] as Record<string, unknown>
    ).columnWidths as number[];
    const propWidths63 = (
      projectDoc(imp63Review.document, 'proposed').document
        .children[0] as Record<string, unknown>
    ).columnWidths as number[];

    if (
      JSON.stringify(accWidths63) !== JSON.stringify([160, 240]) ||
      JSON.stringify(propWidths63) !== JSON.stringify([220, 180])
    ) {
      throw new Error(
        `Case 63 columnWidths mismatch: accepted=${JSON.stringify(accWidths63)} proposed=${JSON.stringify(propWidths63)}`
      );
    }

    // Case 64: Native mark-aware authored range projection keeps a comment
    // anchored to its exact paragraph when an identical sibling block moves past it.
    const moveEd64 = createEditor({
      initialValue: [
        {
          children: [{ text: 'Shared clause.' }],
          type: 'paragraph',
        },
        {
          children: [{ text: 'Shared clause.' }],
          type: 'paragraph',
        },
        {
          children: [{ text: 'Anchor marker.' }],
          type: 'paragraph',
        },
      ] as Value,
      plugins: [...REVIEW_PLUGINS],
      userId: 'elena',
    });

    const comment64Range = resolvePathSpan(moveEd64.state, {
      anchor: { offset: 0, path: [1, 0] },
      focus: { offset: 6, path: [1, 0] },
    });
    proposeOn(
      moveEd64,
      (tx) => {
        pathMoveNode(tx, [0], [2]);
      },
      { changeId: 'elena:move-1' }
    );

    const comment64: DocxComment = {
      author: { name: 'Marcus Chen' },
      body: [
        { children: [{ text: 'Check this exact copy.' }], type: 'paragraph' },
      ],
      createdAt: '2026-12-03T11:05:00.000Z',
      durableId: null,
      id: 'c-move-64',
      parentId: null,
      resolved: false,
      target: {
        range: comment64Range,
      },
    };
    const exp64Acc = await exportDocx(moveEd64, {
      comments: [comment64],
      lossPolicy: 'reject',
      projection: 'accepted',
    });
    const exp64Prop = await exportDocx(moveEd64, {
      comments: [comment64],
      lossPolicy: 'reject',
      projection: 'proposed',
    });

    if (!exp64Acc.ok || !exp64Prop.ok) {
      throw new Error(
        `Case 64 move comment export failed: ${JSON.stringify([
          exp64Acc.diagnostics,
          exp64Prop.diagnostics,
        ])}`
      );
    }
    const imp64Acc = await importDocx(exp64Acc.blob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });
    const imp64Prop = await importDocx(exp64Prop.blob, {
      lossPolicy: 'reject',
      plugins: [...REVIEW_PLUGINS],
    });

    if (!imp64Acc.ok || !imp64Prop.ok) {
      throw new Error('Case 64 re-import failed');
    }
    const accRange64 = imp64Acc.comments[0]?.target?.range;
    const propRange64 = imp64Prop.comments[0]?.target?.range;

    const accEd64 = createEditor({
      initialValue: imp64Acc.document,
      plugins: [...REVIEW_PLUGINS],
    });
    const propEd64 = createEditor({
      initialValue: imp64Prop.document,
      plugins: [...REVIEW_PLUGINS],
    });
    const expectedAcc64 = resolvePathSpan(accEd64.state, {
      anchor: { offset: 0, path: [1, 0] },
      focus: { offset: 6, path: [1, 0] },
    });
    const expectedProp64 = resolvePathSpan(propEd64.state, {
      anchor: { offset: 0, path: [0, 0] },
      focus: { offset: 6, path: [0, 0] },
    });

    // Under accepted (move rejected), the stationary paragraph stays at index 1 (after the kept source at 0).
    // Under proposed (move accepted), the stationary paragraph shifts to index 0 (before Anchor marker at 1 and moved copy at 2).
    if (
      accRange64?.anchor.pos !== expectedAcc64.anchor.pos ||
      accRange64?.focus.pos !== expectedAcc64.focus.pos ||
      propRange64?.anchor.pos !== expectedProp64.anchor.pos ||
      propRange64?.focus.pos !== expectedProp64.focus.pos
    ) {
      throw new Error(
        `Case 64 comment range drifted across move: accepted=${JSON.stringify(accRange64)} proposed=${JSON.stringify(propRange64)}`
      );
    }

    // Case 65: Editable Word dynamic fields (PAGE, NUMPAGES, REF, MERGEFIELD, DATE, SEQ)
    // round-trip strictly on FieldPlugin via w:fldSimple and w:fldChar.
    const fieldPlugins65 = [...REVIEW_PLUGINS, FieldPlugin];
    const fieldEd65 = createEditor({
      initialValue: [
        {
          children: [
            { text: 'Page ' },
            {
              children: [{ text: '' }],
              fieldId: 'f_p',
              kind: 'text',
              label: 'PAGE',
              role: 'word',
              type: 'field',
              value: '2',
              wordInstruction: 'PAGE',
            },
            { text: ' / ' },
            {
              children: [{ text: '' }],
              fieldId: 'f_n',
              kind: 'text',
              label: 'NUMPAGES',
              role: 'word',
              type: 'field',
              value: '5',
              wordInstruction: 'NUMPAGES',
            },
            { text: ' — ' },
            {
              children: [{ text: '' }],
              fieldId: 'f_m',
              kind: 'text',
              label: 'MERGEFIELD',
              role: 'word',
              type: 'field',
              value: 'Northwind',
              wordInstruction: 'MERGEFIELD Account',
            },
            { text: ' ' },
            {
              children: [{ text: '' }],
              fieldId: 'f_r',
              kind: 'text',
              label: 'REF',
              role: 'word',
              type: 'field',
              value: '4.1',
              wordInstruction: 'REF Clause4',
            },
            { text: ' ' },
            {
              children: [{ text: '' }],
              fieldId: 'f_d',
              kind: 'text',
              label: 'DATE',
              role: 'word',
              type: 'field',
              value: '2026-12-03',
              wordInstruction: 'DATE \\@ "yyyy-MM-dd"',
            },
            { text: ' ' },
            {
              children: [{ text: '' }],
              fieldId: 'f_s',
              kind: 'text',
              label: 'SEQ',
              role: 'word',
              type: 'field',
              value: '1',
              wordInstruction: 'SEQ Exhibit',
            },
            { text: '' },
          ],
          type: 'paragraph',
        },
      ] as Value,
      plugins: fieldPlugins65,
    });
    const exp65 = await exportDocx(fieldEd65, {
      lossPolicy: 'reject',
      projection: 'proposed',
    });

    if (!exp65.ok) {
      throw new Error(
        `Case 65 dynamic field export failed: ${JSON.stringify(exp65.diagnostics)}`
      );
    }
    const imp65 = await importDocx(exp65.blob, {
      lossPolicy: 'reject',
      plugins: fieldPlugins65,
    });

    if (!imp65.ok) {
      throw new Error(
        `Case 65 dynamic field import failed: ${JSON.stringify(imp65.diagnostics)}`
      );
    }
    const fields65 = (
      imp65.document.children[0] as {
        children: ReadonlyArray<Record<string, unknown>>;
      }
    ).children.filter((n) => n.type === 'field');

    if (
      fields65.length !== 6 ||
      fields65[0]?.wordInstruction !== 'PAGE' ||
      fields65[2]?.wordInstruction !== 'MERGEFIELD Account' ||
      fields65[5]?.wordInstruction !== 'SEQ Exhibit'
    ) {
      throw new Error(
        `Case 65 dynamic fields mismatch: ${JSON.stringify(fields65)}`
      );
    }
  }

  // Case 66: Modern Word comment @mentions and w16cex reactions round-trip cleanly with retainSource.
  {
    const mentionPlugins66 = [
      ParagraphPlugin,
      LinkPlugin,
      MentionPlugin,
      CommentsPlugin,
    ];
    const ed66 = createEditor({
      initialValue: [
        {
          children: [
            { text: 'Owner: ' },
            {
              children: [{ text: '' }],
              label: 'Elena Park',
              ref: 'elena',
              type: 'mention',
            },
            { text: '.' },
          ],
          type: 'paragraph',
        },
      ] as Value,
      plugins: mentionPlugins66,
      userId: 'marcus',
    });

    const anchor66 = encodeCommentAnchor(ed66, span(1, 6));

    if (!anchor66) {
      throw new Error('Case 66 failed to encode comment anchor');
    }
    const threads66: readonly DocxCommentThreadRecord[] = [
      {
        createdAt: '2026-12-03T10:55:00.000Z',
        excerpt: 'Owner',
        id: 'thread-66',
        messages: [
          {
            body: [
              {
                children: [
                  { text: 'Ping ' },
                  {
                    children: [{ text: '' }],
                    label: 'Elena Park',
                    ref: 'elena',
                    type: 'mention',
                  },
                  { text: '' },
                ],
                type: 'paragraph',
              },
            ],
            createdAt: '2026-12-03T10:55:00.000Z',
            data: {
              reactions: [
                {
                  author: { initials: 'EP', name: 'Elena Park' },
                  createdAt: '2026-12-03T11:00:00.000Z',
                  emoji: '👍',
                  userId: 'elena',
                },
              ],
            },
            id: 'msg-66',
            userId: 'marcus',
          },
        ],
        range: span(1, 6),
        resolution: null,
        userId: 'marcus',
      },
    ];
    const adapted66 = toDocxComments(ed66, {
      getAuthor: (id) =>
        id === 'marcus'
          ? { initials: 'MC', name: 'Marcus Chen' }
          : { initials: 'EP', name: 'Elena Park' },
      projection: 'proposed',
      threads: threads66,
    });
    const exp66 = await exportDocx(ed66, {
      comments: adapted66.comments,
      lossPolicy: 'reject',
      projection: 'proposed',
    });

    if (!exp66.ok) {
      throw new Error(
        `Case 66 mention/reaction export failed: ${JSON.stringify(exp66.diagnostics)}`
      );
    }
    const imp66 = await importDocx(exp66.blob, {
      lossPolicy: 'reject',
      plugins: mentionPlugins66,
      retainSource: true,
    });

    if (!imp66.ok || imp66.source === null) {
      throw new Error(
        `Case 66 mention/reaction import failed: ${JSON.stringify(imp66.diagnostics)}`
      );
    }
    if (
      imp66.comments[0]?.reactions?.[0]?.emoji !== '👍' ||
      imp66.comments[0]?.reactions?.[0]?.userId !== 'elena'
    ) {
      throw new Error(
        `Case 66 reactions mismatch: ${JSON.stringify(imp66.comments)}`
      );
    }
    const re66 = createEditor({
      initialValue: imp66.document,
      plugins: mentionPlugins66,
      userId: 'marcus',
    });
    const adopted66 = fromDocxComments(re66, imp66.comments);

    if (adopted66.imported !== 1) {
      throw new Error(
        `Case 66 fromDocxComments mismatch: ${JSON.stringify(adopted66)}`
      );
    }
    const reactions66 = (
      adopted66.threads[0]?.messages[0]?.data as
        | { reactions?: ReadonlyArray<{ emoji?: string }> }
        | undefined
    )?.reactions;

    if (reactions66?.[0]?.emoji !== '👍') {
      throw new Error(
        `Case 66 rehydrated reaction mismatch: ${JSON.stringify(reactions66)}`
      );
    }
  }

  // Case 67: Unified PaginationPlugin <-> platejs/docx multi-section layout (portrait + landscape,
  // 2-column w:cols, editable header/footer named roots with dynamic fields and tracked changes).
  {
    const layoutPlugins67 = [
      AuthoredPlugin,
      ParagraphPlugin,
      FieldPlugin,
      PaginationPlugin,
    ];
    const ed67 = createEditor({
      initialValue: {
        children: [
          { children: [{ text: 'Cover section.' }], type: 'paragraph' },
          {
            children: [{ text: 'Two-column landscape annex.' }],
            type: 'paragraph',
          },
        ],
        roots: {
          'footer:s0': [
            {
              children: [
                { text: 'Page ' },
                {
                  children: [{ text: '' }],
                  fieldId: 'f_p67',
                  kind: 'text',
                  label: 'PAGE',
                  role: 'word',
                  type: 'field',
                  value: '1',
                  wordInstruction: 'PAGE',
                },
                { text: '' },
              ],
              type: 'paragraph',
            },
          ],
          'header:s0': [
            { children: [{ text: 'Acme Header' }], type: 'paragraph' },
          ],
        },
      },
      plugins: layoutPlugins67,
      userId: 'elena',
    });

    paginationSetPage(ed67, {
      margins: 72,
      preset: 'letter',
      sections: [
        {
          afterBlockIndex: 0,
          footerRoots: { default: 'footer:s0' },
          headerRoots: { default: 'header:s0' },
          orientation: 'portrait',
          preset: 'letter',
        },
        {
          breakType: 'nextPage',
          columns: { count: 2, separator: true, spacePx: 36 },
          footerRoots: { default: 'footer:s0' },
          headerRoots: { default: 'header:s0' },
          orientation: 'landscape',
          preset: 'letter',
        },
      ],
    });
    proposeOn(ed67, (tx) => {
      pathInsertText(tx, ' Rev2', {
        offset: 11,
        path: [0, 0],
        root: 'header:s0',
      });
    });

    const exp67 = await exportDocx(ed67, {
      lossPolicy: 'reject',
      projection: 'review',
    });

    if (!exp67.ok) {
      throw new Error(
        `Case 67 layout export failed: ${JSON.stringify(exp67.diagnostics)}`
      );
    }
    const imp67 = await importDocx(exp67.blob, {
      lossPolicy: 'reject',
      plugins: layoutPlugins67,
      retainSource: true,
    });

    if (!imp67.ok || imp67.source === null) {
      throw new Error(
        `Case 67 layout import failed: ${JSON.stringify(imp67.diagnostics)}`
      );
    }
    const re67 = createEditor({
      initialValue: imp67.document,
      plugins: layoutPlugins67,
      userId: 'elena',
    });
    const page67 = paginationGetPage(re67);

    if (
      page67.sections?.length !== 2 ||
      page67.sections[1]?.orientation !== 'landscape' ||
      page67.sections[1]?.columns?.count !== 2 ||
      authoredChanges(re67).length < 1
    ) {
      throw new Error(
        `Case 67 layout round-trip mismatch: ${JSON.stringify(page67)}`
      );
    }
  }

  // Case 68: Non-standard header part filename (`word/running-head.xml`) with w:del + w:vanish,
  // styles.xml-hidden text, and non-allowlisted hyperlink scheme (`ms-msdt:`).
  {
    const base68 = await exportDocx(
      { children: [{ children: [{ text: 'Body' }], type: 'paragraph' }] },
      { plugins: [ParagraphPlugin], projection: 'proposed' }
    );

    if (!base68.ok) throw new Error('Case 68 base export failed.');
    const pkg68 = await readBoundedDocxPackage(
      base68.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const dec68 = new TextDecoder();
    const docXml68 = dec68
      .decode(pkg68.entries.get('word/document.xml'))
      .replace(
        '<w:sectPr>',
        '<w:sectPr><w:headerReference w:type="default" r:id="rIdCustomHdr"/>'
      );
    const rels68 = dec68
      .decode(pkg68.entries.get('word/_rels/document.xml.rels'))
      .replace(
        '</Relationships>',
        '<Relationship Id="rIdCustomHdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="running-head.xml"/></Relationships>'
      );
    const ct68 = dec68
      .decode(pkg68.entries.get('[Content_Types].xml'))
      .replace(
        '</Types>',
        '<Override PartName="/word/running-head.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>'
      );
    const entries68 = new Map<string, string | Uint8Array>();

    for (const [k, v] of pkg68.entries) entries68.set(k, v);
    entries68.set('word/document.xml', docXml68);
    entries68.set('word/_rels/document.xml.rels', rels68);
    entries68.set('[Content_Types].xml', ct68);
    entries68.set(
      'word/running-head.xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Visible</w:t></w:r><w:del w:id="1" w:author="Alice" w:date="2026-12-03T00:00:00Z"><w:r><w:delText>SECRET_DEL</w:delText></w:r></w:del><w:r><w:rPr><w:vanish/></w:rPr><w:t>SECRET_VANISH</w:t></w:r></w:p></w:hdr>'
    );
    const customHdrBlob = await writeDocxPackage(entries68);
    const imp68 = await importDocx(customHdrBlob, {
      lossPolicy: 'allow',
      plugins: [ParagraphPlugin],
      retainSource: true,
    });

    if (!imp68.ok || !imp68.source) {
      throw new Error('Case 68 retained import failed.');
    }
    const ed68 = createEditor({
      initialValue: imp68.document,
      plugins: [ParagraphPlugin],
    });
    const acc68 = await exportDocx(ed68, {
      projection: 'accepted',
      source: imp68.source,
    });
    const prop68 = await exportDocx(ed68, {
      projection: 'proposed',
      source: imp68.source,
    });

    if (!acc68.ok || !prop68.ok) {
      throw new Error('Case 68 non-review export failed.');
    }
    const propPkg68 = await readBoundedDocxPackage(
      prop68.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const propHdrXml = dec68.decode(
      propPkg68.entries.get('word/running-head.xml') ?? new Uint8Array()
    );

    if (
      propHdrXml.includes('SECRET_DEL') ||
      propHdrXml.includes('SECRET_VANISH') ||
      propHdrXml.includes('<w:del') ||
      propHdrXml.includes('<w:vanish')
    ) {
      throw new Error(
        `Case 68 non-standard header leaked deleted/hidden text: ${propHdrXml}`
      );
    }

    // Hostile ms-msdt: scheme must be rejected by source admission.
    const msdtRels = dec68
      .decode(pkg68.entries.get('word/_rels/document.xml.rels'))
      .replace(
        '</Relationships>',
        '<Relationship Id="rIdBad" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="ms-msdt:/id" TargetMode="External"/></Relationships>'
      );
    const msdtEntries = new Map<string, string | Uint8Array>();

    for (const [k, v] of pkg68.entries) msdtEntries.set(k, v);
    msdtEntries.set('word/_rels/document.xml.rels', msdtRels);
    const msdtImp = await importDocx(await writeDocxPackage(msdtEntries), {
      lossPolicy: 'allow',
      plugins: [ParagraphPlugin],
      retainSource: true,
    });

    if (!msdtImp.ok || msdtImp.source !== null) {
      throw new Error('Case 68 ms-msdt: hyperlink should refuse retainSource.');
    }
  }

  // Case 69: Retained source + edited setPage & header/footer edits apply cleanly (never reverted),
  // AND multi-section layout does not leak Section 0 columns/titlePg/size onto Section 1.
  {
    const plugins69 = [ParagraphPlugin, PaginationPlugin];
    const ed69 = createEditor({
      initialValue: {
        children: [
          { children: [{ text: 'Sec 1 body' }], type: 'paragraph' },
          { children: [{ text: 'Sec 2 body' }], type: 'paragraph' },
        ],
        roots: {
          'header:a': [{ children: [{ text: 'Header A' }], type: 'paragraph' }],
        },
      },
      plugins: plugins69,
    });

    paginationSetPage(ed69, {
      margins: 72,
      preset: 'letter',
      sections: [
        {
          afterBlockIndex: 0,
          columns: { count: 2, spacePx: 24 },
          differentFirstPage: true,
          headerRoots: { default: 'header:a' },
          orientation: 'portrait',
          preset: 'letter',
          size: { heightPx: 1344, widthPx: 816 },
        },
        {
          breakType: 'nextPage',
          orientation: 'portrait',
          preset: 'letter',
        },
      ],
    });
    const exp69 = await exportDocx(ed69, {
      lossPolicy: 'reject',
      projection: 'proposed',
    });

    if (!exp69.ok) throw new Error('Case 69 initial export failed.');
    const imp69 = await importDocx(exp69.blob, {
      lossPolicy: 'reject',
      plugins: plugins69,
      retainSource: true,
    });

    if (!imp69.ok || !imp69.source) {
      throw new Error('Case 69 initial import failed.');
    }
    const ed69b = createEditor({
      initialValue: imp69.document,
      plugins: plugins69,
    });
    const reExp69 = await exportDocx(ed69b, {
      lossPolicy: 'reject',
      projection: 'proposed',
    });

    if (!reExp69.ok) throw new Error('Case 69 re-export failed.');
    const reImp69 = await importDocx(reExp69.blob, {
      lossPolicy: 'reject',
      plugins: plugins69,
    });

    if (!reImp69.ok) throw new Error('Case 69 re-import failed.');
    const page69 = paginationGetPage(
      createEditor({
        initialValue: reImp69.document,
        plugins: plugins69,
      })
    );

    if (
      page69.sections?.[1]?.columns !== undefined ||
      page69.sections?.[1]?.differentFirstPage !== undefined ||
      page69.sections?.[1]?.headerRoots !== undefined ||
      page69.sections?.[1]?.size !== undefined
    ) {
      throw new Error(
        `Case 69 Section 0 properties leaked into Section 1: ${JSON.stringify(page69.sections)}`
      );
    }

    // Editing setPage on a retained source must apply the new layout rather than reverting to source.
    paginationSetPage(ed69b, {
      margins: 48,
      orientation: 'landscape',
      preset: 'a4',
    });
    const edited69 = await exportDocx(ed69b, {
      lossPolicy: 'reject',
      projection: 'proposed',
      source: imp69.source,
    });

    if (!edited69.ok) throw new Error('Case 69 edited layout export failed.');
    const editedImp69 = await importDocx(edited69.blob, {
      lossPolicy: 'reject',
      plugins: plugins69,
    });

    if (!editedImp69.ok) {
      throw new Error('Case 69 edited layout import failed.');
    }
    const editedPage69 = paginationGetPage(
      createEditor({
        initialValue: editedImp69.document,
        plugins: plugins69,
      })
    );

    if (
      editedPage69.orientation !== 'landscape' ||
      editedPage69.preset !== 'a4' ||
      editedPage69.margins !== 48
    ) {
      throw new Error(
        `Case 69 retained source reverted setPage edits: ${JSON.stringify(editedPage69)}`
      );
    }
  }

  // Case 70: Complex Word PAGE field imports cleanly under lossPolicy: 'reject',
  // tracked-deleted wordField/mention emits valid <w:delInstrText>/<w:delText>,
  // and closed Plate schema rejects literal 'header:*' concrete root key.
  {
    const base70 = await exportDocx(
      { children: [{ children: [{ text: 'Intro' }], type: 'paragraph' }] },
      { plugins: [ParagraphPlugin], projection: 'proposed' }
    );

    if (!base70.ok) throw new Error('Case 70 base export failed.');
    const pkg70 = await readBoundedDocxPackage(
      base70.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const dec70 = new TextDecoder();
    const complexXml = dec70
      .decode(pkg70.entries.get('word/document.xml'))
      .replace(
        '<w:r><w:rPr/><w:t xml:space="preserve">Intro</w:t></w:r>',
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>3</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'
      );
    const entries70 = new Map<string, string | Uint8Array>();

    for (const [k, v] of pkg70.entries) entries70.set(k, v);
    entries70.set('word/document.xml', complexXml);
    const imp70 = await importDocx(await writeDocxPackage(entries70), {
      lossPolicy: 'reject',
      plugins: [ParagraphPlugin, FieldPlugin],
    });

    if (!imp70.ok) {
      throw new Error(
        `Case 70 complex PAGE field failed reject import: ${JSON.stringify(imp70.diagnostics)}`
      );
    }

    // Literal wildcard 'header:*' concrete root key must never be rendered as a Word header.
    const wildcardEd70 = createEditor({
      initialValue: {
        children: [{ children: [{ text: 'Ok' }], type: 'paragraph' }],
        roots: {
          'header:*': [{ children: [{ text: 'Bad' }], type: 'paragraph' }],
        },
      },
      plugins: [ParagraphPlugin, PaginationPlugin],
    });
    paginationSetPage(wildcardEd70, {
      headerRoots: { default: 'header:*' },
      margins: 72,
      preset: 'letter',
    });
    const wildcardExp70 = await exportDocx(wildcardEd70, {
      lossPolicy: 'allow',
      projection: 'proposed',
    });

    if (
      !wildcardExp70.ok ||
      !wildcardExp70.diagnostics.some(
        (d) =>
          d.code === 'lossy-content' &&
          d.feature === 'named-root' &&
          d.root === 'header:*'
      )
    ) {
      throw new Error('Case 70 literal "header:*" root must be rejected.');
    }
    const wildcardPkg70 = await readBoundedDocxPackage(
      wildcardExp70.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );

    if (
      [...wildcardPkg70.entries.keys()].some((k) =>
        /^word\/header\d+\.xml$/i.test(k)
      )
    ) {
      throw new Error(
        'Case 70 literal "header:*" root emitted a Word header part.'
      );
    }
  }

  // Case 71: Multi-span comment in header:* with >= 2 spans in main body,
  // nested header authored-contexts without breaking verifyRestoredReview,
  // and forged authored-events author rejected by verifyRestoredReview.
  {
    const plugins71 = [
      ParagraphPlugin,
      BoldPlugin,
      PaginationPlugin,
      CommentsPlugin,
      AuthoredPlugin,
    ];
    const ed71 = createEditor({
      initialValue: {
        children: [
          {
            children: [
              { text: 'Main ' },
              { bold: true, text: 'bold' },
              { text: ' tail' },
            ],
            type: 'paragraph',
          },
        ],
        roots: {
          'header:s0': [
            {
              children: [
                { text: 'Head ' },
                { bold: true, text: 'mid' },
                { text: ' end' },
              ],
              type: 'paragraph',
            },
          ],
        },
      },
      plugins: plugins71,
      userId: 'alice',
    });

    paginationSetPage(ed71, {
      headerRoots: { default: 'header:s0' },
      margins: 72,
      preset: 'letter',
    });
    proposeOn(ed71, (tx) => {
      pathInsertText(tx, ' Draft', {
        offset: 4,
        path: [0, 2],
        root: 'header:s0',
      });
    });
    const ed71Bob = forkAuthorEditor(ed71, 'bob', plugins71);
    proposeOn(ed71Bob, (tx) => {
      pathInsertText(tx, ' v2', {
        offset: 7,
        path: [0, 2],
        root: 'header:s0',
      });
    });
    proposeOn(ed71Bob, (tx) => {
      pathInsertText(tx, ' edited', {
        offset: 5,
        path: [0, 2],
      });
    });

    const exp71 = await exportDocx(ed71Bob, {
      comments: [
        {
          author: { name: 'Alice' },
          body: [
            {
              children: [{ text: 'Multi-span header note' }],
              type: 'paragraph',
            },
          ],
          createdAt: '2026-12-03T12:00:00.000Z',
          durableId: null,
          id: 'c-hdr-span',
          parentId: null,
          resolved: false,
          target: {
            range: span(1, 13, 'header:s0'),
          },
        },
      ],
      lossPolicy: 'reject',
      projection: 'review',
    });

    if (!exp71.ok) {
      throw new Error(
        `Case 71 multi-span header comment + nested header context export failed: ${JSON.stringify(exp71.diagnostics)}`
      );
    }
    const imp71 = await importDocx(exp71.blob, {
      lossPolicy: 'reject',
      plugins: plugins71,
    });

    if (!imp71.ok || imp71.comments.length !== 1) {
      throw new Error(
        `Case 71 strict re-import failed: ${JSON.stringify(imp71.diagnostics)}`
      );
    }
    if (
      imp71.diagnostics.some(
        (d) => d.code === 'lossy-content' && d.feature === 'authored-review'
      )
    ) {
      throw new Error(
        `Case 71 review part should verify cleanly without authored-review fallback: ${JSON.stringify(imp71.diagnostics)}`
      );
    }

    // Tamper authored-events author to 'mallory' and verify review part is rejected.
    const pkg71 = await readBoundedDocxPackage(
      exp71.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const dec71 = new TextDecoder();
    const itemXml71 = dec71.decode(pkg71.entries.get('customXml/item1.xml'));
    const parsedItem71 = parseXmlTree(itemXml71);
    const rawJson71 = parsedItem71.root.children
      .map((c) => ('value' in c ? c.value : ''))
      .join('');
    const payload71 = JSON.parse(rawJson71) as {
      records?: Record<string, Record<string, Record<string, unknown>>>;
    };
    const eventBucket71 = payload71.records?.['authored-events'];
    const firstEventKey71 = eventBucket71
      ? Object.keys(eventBucket71)[0]
      : undefined;
    const firstEvent71 =
      eventBucket71 && firstEventKey71
        ? eventBucket71[firstEventKey71]
        : undefined;

    if (firstEvent71) {
      firstEvent71.author = 'mallory';
    } else {
      const liveChangeId71 = authoredChanges(ed71Bob)[0]?.id;
      if (!liveChangeId71) {
        throw new Error('Case 71 expected at least one live authored change.');
      }
      payload71.records = {
        ...payload71.records,
        'authored-events': {
          [liveChangeId71]: {
            at: 1,
            author: 'mallory',
            change: liveChangeId71,
            kind: 'propose',
          },
        },
      };
    }
    const forgedPayload71 = JSON.stringify(payload71)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;');
    const forgedEntries71 = new Map<string, string | Uint8Array>();

    for (const [k, v] of pkg71.entries) forgedEntries71.set(k, v);
    forgedEntries71.set(
      'customXml/item1.xml',
      `<review xmlns="${REVIEW_PART_NAMESPACE}">${forgedPayload71}</review>`
    );
    const forgedImp71 = await importDocx(
      await writeDocxPackage(forgedEntries71),
      {
        lossPolicy: 'allow',
        plugins: plugins71,
      }
    );

    if (
      !forgedImp71.ok ||
      !forgedImp71.diagnostics.some(
        (d) => d.code === 'lossy-content' && d.feature === 'authored-review'
      )
    ) {
      throw new Error(
        `Case 71 forged authored-events author must trigger authored-review rejection: ${JSON.stringify(forgedImp71.diagnostics)}`
      );
    }
  }

  // Case 72: Round 2 panel regressions:
  // (a) tracked-deleted PAGE field round-trips cleanly in review mode (`w:delInstrText`),
  // (b) 3 breaks sharing afterBlockIndex: 0 preserve exact order (10, 20, 30, 40),
  // (c) top-level pageSize/headerRoots defaults apply when sections omit them,
  // (d) default paragraph style w:default="1" w:vanish never leaks in non-review exports.
  {
    const plugins72 = [
      ParagraphPlugin,
      FieldPlugin,
      PaginationPlugin,
      AuthoredPlugin,
    ];
    const ed72 = createEditor({
      initialValue: {
        children: [
          {
            children: [
              { text: 'Page ' },
              {
                children: [{ text: '' }],
                fieldId: 'f_del_page',
                kind: 'text',
                label: 'PAGE',
                role: 'word',
                type: 'field',
                value: '1',
                wordInstruction: 'PAGE',
              },
              { text: '' },
            ],
            type: 'paragraph',
          },
        ],
      },
      plugins: plugins72,
      userId: 'alice',
    });

    proposeOn(ed72, (tx) => {
      pathRemoveNode(tx, [0, 1]);
    });

    const exp72 = await exportDocx(ed72, {
      lossPolicy: 'reject',
      projection: 'review',
    });

    if (!exp72.ok) {
      throw new Error(
        `Case 72a deleted PAGE field export failed: ${JSON.stringify(exp72.diagnostics)}`
      );
    }
    const imp72 = await importDocx(exp72.blob, {
      lossPolicy: 'reject',
      plugins: plugins72,
    });

    if (!imp72.ok) {
      throw new Error(
        `Case 72a deleted PAGE field strict re-import failed: ${JSON.stringify(imp72.diagnostics)}`
      );
    }

    // (b) 3 breaks sharing afterBlockIndex: 0 keep exact margin order 10, 20, 30, 40.
    const ed72b = createEditor({
      initialValue: {
        children: [{ children: [{ text: 'First' }], type: 'paragraph' }],
        roots: {
          'header:top': [
            { children: [{ text: 'Top Default' }], type: 'paragraph' },
          ],
        },
      },
      plugins: [ParagraphPlugin, PaginationPlugin],
    });

    paginationSetPage(ed72b, {
      headerRoots: { default: 'header:top' },
      margins: 72,
      preset: 'letter',
      sections: [
        { afterBlockIndex: 0, margins: 10 },
        { afterBlockIndex: 0, margins: 20 },
        { afterBlockIndex: 0, margins: 30 },
        { margins: 40 },
      ],
    });
    const exp72b = await exportDocx(ed72b, {
      lossPolicy: 'reject',
      projection: 'proposed',
    });

    if (!exp72b.ok) throw new Error('Case 72b multi-break export failed.');
    const imp72b = await importDocx(exp72b.blob, {
      lossPolicy: 'reject',
      plugins: [ParagraphPlugin, PaginationPlugin],
    });

    if (!imp72b.ok) throw new Error('Case 72b multi-break import failed.');
    const page72b = paginationGetPage(
      createEditor({
        initialValue: imp72b.document,
        plugins: [ParagraphPlugin, PaginationPlugin],
      })
    );
    const marginsOrder = page72b.sections?.map((s) => s.margins);

    if (
      JSON.stringify(marginsOrder) !== JSON.stringify([10, 20, 30, 40]) ||
      !page72b.sections?.[0]?.headerRoots?.default
    ) {
      throw new Error(
        `Case 72b/c section order or top-level default mismatch: ${JSON.stringify(page72b)}`
      );
    }

    // (d) Default paragraph style (w:default="1") carrying w:vanish never leaks
    // hidden text in non-review projections even when <w:p> omits <w:pStyle>.
    const ed72d = createEditor({
      initialValue: {
        children: [
          { children: [{ text: 'SECRET_DEFAULT_STYLE' }], type: 'paragraph' },
          { children: [{ text: 'Visible clause' }], type: 'paragraph' },
        ],
      },
      plugins: [ParagraphPlugin],
    });
    const base72d = await exportDocx(ed72d, { projection: 'proposed' });

    if (!base72d.ok) throw new Error('Case 72d seed export failed.');
    const pkg72d = await readBoundedDocxPackage(
      base72d.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const dec72d = new TextDecoder();
    const styles72d = dec72d.decode(pkg72d.entries.get('word/styles.xml'));
    const entries72d = new Map<string, string | Uint8Array>();

    for (const [k, v] of pkg72d.entries) entries72d.set(k, v);
    entries72d.set(
      'word/styles.xml',
      styles72d
        .replace(/w:default="1"/g, '')
        .replace(
          '</w:styles>',
          '<w:style w:type="paragraph" w:default="1" w:styleId="HiddenDefault"><w:name w:val="HiddenDefault"/><w:rPr><w:vanish/></w:rPr></w:style></w:styles>'
        )
    );
    const doc72dXml = dec72d.decode(pkg72d.entries.get('word/document.xml'));

    entries72d.set(
      'word/document.xml',
      doc72dXml.replace(
        /<w:body>[\s\S]*?<w:sectPr/,
        '<w:body><w:p><w:r><w:t>SECRET_DEFAULT_STYLE</w:t></w:r></w:p><w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t xml:space="preserve">Visible clause</w:t></w:r></w:p><w:sectPr'
      )
    );
    const imp72d = await importDocx(await writeDocxPackage(entries72d), {
      lossPolicy: 'allow',
      plugins: [ParagraphPlugin],
      retainSource: true,
    });

    if (!imp72d.ok || !imp72d.source) {
      throw new Error('Case 72d retained import failed.');
    }
    const ed72dEdit = createEditor({
      initialValue: imp72d.document,
      plugins: [ParagraphPlugin],
    });

    for (const proj of ['accepted', 'proposed'] as const) {
      const out72d = await exportDocx(ed72dEdit, {
        projection: proj,
        source: imp72d.source,
      });

      if (!out72d.ok) {
        throw new Error(
          `Case 72d ${proj} export failed: ${JSON.stringify(out72d.diagnostics)}`
        );
      }
      const outPkg72d = await readBoundedDocxPackage(
        out72d.blob,
        DEFAULT_DOCX_IMPORT_LIMITS
      );
      const outDoc72d = dec72d.decode(
        outPkg72d.entries.get('word/document.xml')
      );

      if (
        outDoc72d.includes('SECRET_DEFAULT_STYLE') ||
        !outDoc72d.includes('Visible clause')
      ) {
        throw new Error(
          `Case 72d leaked hidden text or dropped visible text under ${proj}.`
        );
      }
    }
  }

  // Case 73: Closing blind HHF regressions:
  // (a) docDefaults w:vanish overridden by Normal w:vanish="0" with empty DefaultParagraphFont
  //     must stay visible and pass outputSafety on non-review exports,
  // (b) retained-source header comments survive when added and strip stale markers when omitted,
  // (c) unedited multi-section redline non-review export keeps custom styles via envelope patching,
  // (d) pageNumber: true with footerRoots.default emits zero unreferenced footerGenerated.xml.
  {
    const dec73 = new TextDecoder();
    const plugins73 = [ParagraphPlugin, PaginationPlugin, AuthoredPlugin];

    // (a) docDefaults vanish overridden by Normal vanish="0" + DefaultParagraphFont
    const ed73a = createEditor({
      initialValue: {
        children: [
          { children: [{ text: 'Visible override' }], type: 'paragraph' },
        ],
      },
      plugins: [ParagraphPlugin],
    });
    const seed73a = await exportDocx(ed73a, { projection: 'proposed' });

    if (!seed73a.ok) throw new Error('Case 73a seed failed.');
    const pkg73a = await readBoundedDocxPackage(
      seed73a.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const styles73a = dec73.decode(pkg73a.entries.get('word/styles.xml'));
    const entries73a = new Map<string, string | Uint8Array>();

    for (const [k, v] of pkg73a.entries) entries73a.set(k, v);
    entries73a.set(
      'word/styles.xml',
      styles73a
        .replace('<w:rPrDefault><w:rPr>', '<w:rPrDefault><w:rPr><w:vanish/>')
        .replace(
          '</w:styles>',
          '<w:style w:type="paragraph" w:default="1" w:styleId="VisibleNormal"><w:name w:val="Normal"/><w:rPr><w:vanish w:val="0"/></w:rPr></w:style><w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/></w:style></w:styles>'
        )
    );
    const imp73a = await importDocx(await writeDocxPackage(entries73a), {
      lossPolicy: 'allow',
      plugins: [ParagraphPlugin],
      retainSource: true,
    });

    if (!imp73a.ok || !imp73a.source) {
      throw new Error('Case 73a retained import failed.');
    }
    const ed73aEdit = createEditor({
      initialValue: imp73a.document,
      plugins: [ParagraphPlugin],
    });
    const out73a = await exportDocx(ed73aEdit, {
      projection: 'proposed',
      source: imp73a.source,
    });

    if (!out73a.ok) {
      throw new Error(
        `Case 73a valid docDefaults override export falsely failed: ${JSON.stringify(out73a.diagnostics)}`
      );
    }
    const outPkg73a = await readBoundedDocxPackage(
      out73a.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const out73aDoc = dec73.decode(outPkg73a.entries.get('word/document.xml'));

    if (!out73aDoc.includes('Visible override')) {
      throw new Error(
        'Case 73a dropped visible text overridden by Normal vanish=0.'
      );
    }

    // (b) Header comment added + omitted under retainSource
    const ed73b = createEditor({
      initialValue: {
        children: [{ children: [{ text: 'Body clause' }], type: 'paragraph' }],
        roots: {
          'header:s0:default': [
            { children: [{ text: 'Header title' }], type: 'paragraph' },
          ],
        },
      },
      plugins: plugins73,
    });

    paginationSetPage(ed73b, {
      headerRoots: { default: 'header:s0:default' },
      margins: 72,
      preset: 'letter',
    });
    const seed73b = await exportDocx(ed73b, {
      comments: [
        {
          author: { name: 'Elena' },
          body: [{ children: [{ text: 'Check header' }], type: 'paragraph' }],
          createdAt: null,
          durableId: null,
          id: 'hc1',
          parentId: null,
          resolved: false,
          target: {
            range: span(1, 7, 'header:s0:default'),
          },
        },
      ],
      lossPolicy: 'reject',
      projection: 'review',
    });

    if (!seed73b.ok) throw new Error('Case 73b seed export failed.');
    const imp73b = await importDocx(seed73b.blob, {
      lossPolicy: 'reject',
      plugins: plugins73,
      retainSource: true,
    });

    if (!imp73b.ok || !imp73b.source || imp73b.comments.length !== 1) {
      throw new Error('Case 73b header comment import failed.');
    }
    const ed73bRe = createEditor({
      initialValue: imp73b.document,
      plugins: plugins73,
    });
    // Add a second header comment on retained source and verify strict round-trip keeps both.
    const added73b = await exportDocx(ed73bRe, {
      comments: [
        ...imp73b.comments,
        {
          author: { name: 'Marcus' },
          body: [
            { children: [{ text: 'Added header note' }], type: 'paragraph' },
          ],
          createdAt: null,
          durableId: null,
          id: 'hc2',
          parentId: null,
          resolved: false,
          target: {
            range: span(8, 13, 'header:s0:default'),
          },
        },
      ],
      lossPolicy: 'reject',
      projection: 'review',
      source: imp73b.source,
    });

    if (!added73b.ok) {
      throw new Error(
        `Case 73b added header comment export failed: ${JSON.stringify(added73b.diagnostics)}`
      );
    }
    const addedImp73b = await importDocx(added73b.blob, {
      lossPolicy: 'reject',
      plugins: plugins73,
    });

    if (!addedImp73b.ok || addedImp73b.comments.length !== 2) {
      throw new Error(
        `Case 73b added header comment strict re-import failed: ${JSON.stringify(addedImp73b.diagnostics)}`
      );
    }
    // Export without comments: preserved header XML must strip stale comment anchors.
    const stripped73b = await exportDocx(ed73bRe, {
      comments: [],
      projection: 'proposed',
      source: imp73b.source,
    });

    if (!stripped73b.ok) {
      throw new Error(
        `Case 73b comment-omitted export failed: ${JSON.stringify(stripped73b.diagnostics)}`
      );
    }
    const strippedPkg73b = await readBoundedDocxPackage(
      stripped73b.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );

    for (const [partName, partBytes] of strippedPkg73b.entries) {
      if (partName.includes('header') && partName.endsWith('.xml')) {
        const xml = dec73.decode(partBytes);

        if (
          xml.includes('commentRangeStart') ||
          xml.includes('commentReference')
        ) {
          throw new Error(
            `Case 73b left dangling comment anchor in ${partName}`
          );
        }
      }
    }

    // (c) Unedited multi-section redline non-review export keeps custom style via envelope
    const ed73c = createEditor({
      initialValue: {
        children: [
          { children: [{ text: 'Section zero' }], type: 'paragraph' },
          { children: [{ text: 'Section one' }], type: 'paragraph' },
        ],
      },
      plugins: plugins73,
      userId: 'alice',
    });

    paginationSetPage(ed73c, {
      margins: 72,
      preset: 'letter',
      sections: [
        { afterBlockIndex: 0, orientation: 'portrait' },
        { orientation: 'landscape' },
      ],
    });
    proposeOn(ed73c, (tx) => {
      pathInsertNode(
        tx,
        { children: [{ text: 'Proposed extra' }], type: 'paragraph' },
        [0]
      );
    });
    const seed73c = await exportDocx(ed73c, {
      lossPolicy: 'reject',
      projection: 'review',
    });

    if (!seed73c.ok) throw new Error('Case 73c seed export failed.');
    const pkg73c = await readBoundedDocxPackage(
      seed73c.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const entries73c = new Map<string, string | Uint8Array>();

    for (const [k, v] of pkg73c.entries) entries73c.set(k, v);
    entries73c.set(
      'word/styles.xml',
      dec73
        .decode(pkg73c.entries.get('word/styles.xml'))
        .replace(
          '</w:styles>',
          '<w:style w:type="paragraph" w:styleId="KeepMeEnvelope"><w:name w:val="KeepMeEnvelope"/></w:style></w:styles>'
        )
    );
    const imp73c = await importDocx(await writeDocxPackage(entries73c), {
      lossPolicy: 'allow',
      plugins: plugins73,
      retainSource: true,
    });

    if (!imp73c.ok || !imp73c.source) {
      throw new Error('Case 73c retained import failed.');
    }
    const ed73cRe = createEditor({
      initialValue: imp73c.document,
      plugins: plugins73,
    });
    const out73c = await exportDocx(ed73cRe, {
      projection: 'accepted',
      source: imp73c.source,
    });

    if (!out73c.ok) {
      throw new Error(
        `Case 73c accepted multi-section export failed: ${JSON.stringify(out73c.diagnostics)}`
      );
    }
    const outPkg73c = await readBoundedDocxPackage(
      out73c.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const out73cStyles = dec73.decode(outPkg73c.entries.get('word/styles.xml'));

    if (!out73cStyles.includes('KeepMeEnvelope')) {
      throw new Error(
        'Case 73c bypassed OOXML envelope patching on unedited multi-section accepted export.'
      );
    }

    // (d) pageNumber: true with footerRoots.default emits zero orphan footerGenerated.xml
    const ed73d = createEditor({
      initialValue: {
        children: [{ children: [{ text: 'Footer doc' }], type: 'paragraph' }],
        roots: {
          'footer:s0:default': [
            { children: [{ text: 'Custom footer' }], type: 'paragraph' },
          ],
        },
      },
      plugins: [ParagraphPlugin, PaginationPlugin],
    });

    paginationSetPage(ed73d, {
      footerRoots: { default: 'footer:s0:default' },
      margins: 72,
      preset: 'letter',
    });
    const out73d = await exportDocx(ed73d, {
      lossPolicy: 'reject',
      pageNumber: true,
      projection: 'proposed',
    });

    if (!out73d.ok) throw new Error('Case 73d export failed.');
    const pkg73d = await readBoundedDocxPackage(
      out73d.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );

    if (pkg73d.entries.has('word/footerGenerated.xml')) {
      throw new Error(
        'Case 73d wrote unreferenced word/footerGenerated.xml when footerRoots.default was set.'
      );
    }
  }

  // Case 74: Semantic listLevels review round-trip (level-0 custom labels,
  // partial 3-level outline, redundant listStyle + listLevels) and fail-closed forgery check.
  {
    const listReviewPlugins = [
      ParagraphPlugin,
      IndentPlugin,
      ListPlugin,
      AuthoredPlugin,
    ];
    const variants: ReadonlyArray<
      Readonly<{
        baseText: string;
        label: string;
        node: Record<string, unknown>;
      }>
    > = [
      {
        baseText: 'Alpha ',
        label: 'level-0 lower-roman %1)',
        node: {
          children: [{ text: 'Alpha ' }],
          indent: 1,
          listId: 'L74-a',
          listLevels: { '1': { label: '%1)', style: 'lower-roman' } },
          listType: 'numbered',
          type: 'paragraph',
        },
      },
      {
        baseText: 'Beta ',
        label: 'level-0 decimal (%1)',
        node: {
          children: [{ text: 'Beta ' }],
          indent: 1,
          listId: 'L74-b',
          listLevels: { '1': { label: '(%1)', style: 'decimal' } },
          listType: 'numbered',
          type: 'paragraph',
        },
      },
      {
        baseText: 'Gamma ',
        label: 'partial 3-level outline',
        node: {
          children: [{ text: 'Gamma ' }],
          indent: 1,
          listId: 'L74-c',
          listLevels: {
            '1': { label: '%1.', style: 'upper-roman' },
            '2': { label: '%2.', style: 'upper-alpha' },
            '3': { label: '%3.', style: 'decimal' },
          },
          listType: 'numbered',
          type: 'paragraph',
        },
      },
      {
        baseText: 'Delta ',
        label: 'redundant listStyle + listLevels',
        node: {
          children: [{ text: 'Delta ' }],
          indent: 1,
          listId: 'L74-d',
          listLevels: {
            '1': { style: 'upper-roman' },
            '2': { style: 'lower-alpha' },
          },
          listStyle: 'upper-roman',
          listType: 'numbered',
          type: 'paragraph',
        },
      },
    ];

    for (const variant of variants) {
      const ed = createEditor({
        initialValue: { children: [variant.node as NodeJSON] },
        plugins: listReviewPlugins,
        userId: 'alice',
      });
      proposeOn(
        ed,
        (tx) => {
          pathInsertText(tx, 'added', {
            offset: variant.baseText.length,
            path: [0, 0],
          });
        },
        { changeId: 'alice:74' }
      );
      const exp = await exportDocx(ed, {
        lossPolicy: 'reject',
        projection: 'review',
      });

      if (!exp.ok) {
        throw new Error(
          `Case 74 (${variant.label}) export failed: ${exp.diagnostics.map((d) => d.message).join('; ')}`
        );
      }
      const imp = await importDocx(await exp.blob.arrayBuffer(), {
        lossPolicy: 'reject',
        plugins: listReviewPlugins,
      });

      if (!imp.ok) {
        throw new Error(
          `Case 74 (${variant.label}) import failed: ${imp.diagnostics.map((d) => d.message).join('; ')}`
        );
      }
      const first = imp.document.children[0] as Record<string, unknown>;
      const reEd74 = createEditor({
        initialValue: imp.document,
        plugins: listReviewPlugins,
      });
      const restored = authoredChanges(reEd74).some(
        (c) => c.author === 'alice' && c.id === 'alice:74'
      );

      if (!restored || !first.listId) {
        throw new Error(
          `Case 74 (${variant.label}) dropped review binding or listId: ${JSON.stringify(first)}`
        );
      }
    }

    // Forged deeper-level listLevels style in word/numbering.xml vs review sidecar must fail closed.
    const ed74f = createEditor({
      initialValue: {
        children: [
          {
            children: [{ text: 'Forged ' }],
            indent: 1,
            listId: 'L74-f',
            listLevels: {
              '1': { style: 'upper-roman' },
              '2': { style: 'upper-alpha' },
            },
            listType: 'numbered',
            type: 'paragraph',
          },
        ],
      },
      plugins: listReviewPlugins,
      userId: 'alice',
    });
    proposeOn(
      ed74f,
      (tx) => {
        pathInsertText(tx, 'check', { offset: 7, path: [0, 0] });
      },
      { changeId: 'alice:74' }
    );
    const exp74f = await exportDocx(ed74f, {
      lossPolicy: 'reject',
      projection: 'review',
    });

    if (!exp74f.ok) throw new Error('Case 74f export failed.');
    const pkg74f = await readBoundedDocxPackage(
      exp74f.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const enc74 = new TextEncoder();
    const dec74 = new TextDecoder();
    const mutatedEntries74 = new Map(pkg74f.entries);
    const numXml74 = dec74
      .decode(mutatedEntries74.get('word/numbering.xml'))
      .replace('upperLetter', 'lowerRoman');

    mutatedEntries74.set('word/numbering.xml', enc74.encode(numXml74));
    const forgedBlob74 = await writeDocxPackage(mutatedEntries74);
    const forgedImp74 = await importDocx(await forgedBlob74.arrayBuffer(), {
      lossPolicy: 'allow',
      plugins: listReviewPlugins,
    });

    if (
      !forgedImp74.ok ||
      !forgedImp74.diagnostics.some((d) => d.code === 'lossy-content')
    ) {
      throw new Error(
        'Case 74f admitted a review part with forged deeper-level listLevels style.'
      );
    }
  }

  // Case 75: Twip-quantized layout props (tabStops, continuous indents, paragraph spacing)
  // survive review round-trip while forged >1px shifts fail closed.
  {
    const layoutReviewPlugins = [
      ParagraphPlugin,
      IndentPlugin,
      LineHeightPlugin,
      PageFlowPlugin,
      AuthoredPlugin,
    ];
    const ed75 = createEditor({
      initialValue: {
        children: [
          {
            children: [{ text: 'Spaced ' }],
            firstLineIndent: -18.5,
            indentEnd: 12.7,
            indentStart: 10.3,
            keepWithNext: true,
            spaceAfter: 11.2,
            spaceBefore: 7.5,
            tabStops: [
              { alignment: 'left', positionPx: 72.5 },
              { alignment: 'right', positionPx: 412.3 },
            ],
            type: 'paragraph',
          },
        ],
      },
      plugins: layoutReviewPlugins,
      userId: 'alice',
    });
    proposeOn(
      ed75,
      (tx) => {
        pathInsertText(tx, 'clause', { offset: 7, path: [0, 0] });
      },
      { changeId: 'alice:75' }
    );
    const exp75 = await exportDocx(ed75, {
      lossPolicy: 'reject',
      projection: 'review',
    });

    if (!exp75.ok) {
      throw new Error(
        `Case 75 export failed: ${exp75.diagnostics.map((d) => d.message).join('; ')}`
      );
    }
    const imp75 = await importDocx(await exp75.blob.arrayBuffer(), {
      lossPolicy: 'reject',
      plugins: layoutReviewPlugins,
    });

    if (!imp75.ok) {
      throw new Error(
        `Case 75 import failed: ${imp75.diagnostics.map((d) => d.message).join('; ')}`
      );
    }
    const first75 = imp75.document.children[0] as Record<string, unknown>;
    const reEd75 = createEditor({
      initialValue: imp75.document,
      plugins: layoutReviewPlugins,
    });
    const restored75 = authoredChanges(reEd75).some(
      (c) => c.author === 'alice' && c.id === 'alice:75'
    );

    if (
      !restored75 ||
      Math.abs(Number(first75.indentStart) - 10.3) > 0.1 ||
      Math.abs(Number(first75.spaceBefore) - 7.5) > 0.1 ||
      first75.keepWithNext !== true
    ) {
      throw new Error(
        `Case 75 dropped review part or quantized props: ${JSON.stringify(first75)}`
      );
    }

    // Forged >1px tabStop shift in document.xml vs review sidecar must fail closed.
    const pkg75 = await readBoundedDocxPackage(
      exp75.blob,
      DEFAULT_DOCX_IMPORT_LIMITS
    );
    const mutated75 = new Map(pkg75.entries);
    const forgedXml75 = new TextDecoder()
      .decode(mutated75.get('word/document.xml'))
      .replace('w:pos="1088"', 'w:pos="2588"');

    mutated75.set('word/document.xml', new TextEncoder().encode(forgedXml75));
    const forgedBlob75 = await writeDocxPackage(mutated75);
    const forgedImp75 = await importDocx(await forgedBlob75.arrayBuffer(), {
      lossPolicy: 'allow',
      plugins: layoutReviewPlugins,
    });

    if (
      !forgedImp75.ok ||
      !forgedImp75.diagnostics.some((d) => d.code === 'lossy-content')
    ) {
      throw new Error(
        'Case 75 admitted a review part with a forged 100px tabStop shift.'
      );
    }
  }

  // Case 76: Id-less reviewed list preserves continuous list identity with unreplaced sibling,
  // and remapped sibling harmonizes listLevels without splitting.
  {
    const listPlugins = [
      ParagraphPlugin,
      IndentPlugin,
      ListPlugin,
      AuthoredPlugin,
    ];
    const ed76 = createEditor({
      initialValue: {
        children: [
          {
            children: [{ text: 'First item' }],
            indent: 1,
            listType: 'numbered',
            type: 'paragraph',
          },
          {
            children: [{ text: 'Second ' }],
            indent: 1,
            listType: 'numbered',
            type: 'paragraph',
          },
        ],
      },
      plugins: listPlugins,
      userId: 'alice',
    });
    proposeOn(
      ed76,
      (tx) => {
        pathInsertText(tx, 'item', { offset: 7, path: [1, 0] });
      },
      { changeId: 'alice:76' }
    );
    const exp76 = await exportDocx(ed76, {
      lossPolicy: 'reject',
      projection: 'review',
    });

    if (!exp76.ok) throw new Error('Case 76 export failed.');
    const imp76 = await importDocx(await exp76.blob.arrayBuffer(), {
      lossPolicy: 'reject',
      plugins: listPlugins,
    });

    if (!imp76.ok) throw new Error('Case 76 import failed.');
    const [first76, second76] = imp76.document.children as Array<
      Record<string, unknown>
    >;

    if (first76.listId !== second76.listId) {
      throw new Error(
        `Case 76 split id-less reviewed list across siblings: ${JSON.stringify([first76.listId, second76.listId])}`
      );
    }
  }

  // Case 77: Page chrome (watermark + lineNumbers) round-trips through exportDocx -> importDocx
  // and passes outputSafety + passive source eligibility.
  {
    const ed77 = createEditor({
      initialValue: {
        children: [
          { children: [{ text: 'Confidential memo' }], type: 'paragraph' },
        ],
      },
      plugins: [ParagraphPlugin, PaginationPlugin],
    });
    const exp77 = await exportDocx(ed77, {
      lineNumbers: { enabled: true, restart: 'newPage', start: 1, step: 5 },
      lossPolicy: 'reject',
      projection: 'proposed',
      watermark: {
        angleDeg: 315,
        color: '#999999',
        enabled: true,
        layout: 'diagonal',
        opacity: 0.25,
        text: 'DRAFT',
      },
    });

    if (!exp77.ok) {
      throw new Error(
        `Case 77 export failed: ${exp77.diagnostics.map((d) => d.message).join('; ')}`
      );
    }
    const imp77 = await importDocx(await exp77.blob.arrayBuffer(), {
      lossPolicy: 'reject',
      plugins: [ParagraphPlugin, PaginationPlugin],
      retainSource: true,
    });

    if (!imp77.ok) {
      throw new Error(
        `Case 77 import failed: ${imp77.diagnostics.map((d) => d.message).join('; ')}`
      );
    }
    if (
      imp77.source === null ||
      imp77.pageChrome?.watermark?.text !== 'DRAFT' ||
      imp77.pageChrome?.lineNumbers?.enabled !== true ||
      imp77.pageChrome?.lineNumbers?.step !== 5
    ) {
      throw new Error(
        `Case 77 failed watermark/lineNumbers round-trip or source admission: ${JSON.stringify(imp77.pageChrome)}`
      );
    }
    imp77.source.dispose();
  }

  // Case 78: Unclaimed tabStops emit a property-dropped('tab-stops') warning when IndentPlugin is absent.
  {
    const ed78 = createEditor({
      initialValue: {
        children: [
          {
            children: [{ text: 'Tabbed line' }],
            tabStops: [{ alignment: 'left', positionPx: 96 }],
            type: 'paragraph',
          },
        ],
      },
      plugins: [ParagraphPlugin, IndentPlugin],
    });
    const exp78 = await exportDocx(ed78, {
      lossPolicy: 'reject',
      projection: 'proposed',
    });

    if (!exp78.ok) throw new Error('Case 78 export failed.');
    const imp78 = await importDocx(await exp78.blob.arrayBuffer(), {
      lossPolicy: 'reject',
      plugins: [ParagraphPlugin],
    });

    if (!imp78.ok) throw new Error('Case 78 import failed.');
    if (
      !imp78.diagnostics.some(
        (d) => d.code === 'property-dropped' && d.feature === 'tab-stops'
      )
    ) {
      throw new Error(
        `Case 78 silently dropped tabStops without property-dropped diagnostic: ${JSON.stringify(imp78.diagnostics)}`
      );
    }
  }

  return cases.length + 78;
};

const main = async () => {
  const { deep, part, runs, seed } = parseArgs(process.argv.slice(2));
  const startedAt = performance.now();

  const counts = await withDomDisabled(async () => {
    const result = {
      comments: 0,
      lossHonesty: 0,
      review: 0,
      roundTrip: 0,
    };

    if (!part || part === 'round-trip') {
      result.roundTrip = await checkRoundTripAndIdempotency(runs, seed);
    }
    if (!part || part === 'comments') {
      result.comments = await checkCommentsRoundTrip(runs, seed);
    }
    if (!part || part === 'review') {
      result.review = await checkAuthoredReviewRoundTrip(runs, seed);
    }
    if (!part || part === 'loss-honesty') {
      result.lossHonesty = await checkLossPolicyHonesty();
    }

    return result;
  });

  const elapsed = ((performance.now() - startedAt) / 1000).toFixed(2);
  const total =
    counts.roundTrip + counts.comments + counts.review + counts.lossHonesty;

  console.log(
    `docx-round-trip: ${total} cases passed in ${elapsed}s (mode=${deep ? 'deep' : 'gate'}, seed=${seed}, round-trip=${counts.roundTrip}, comments=${counts.comments}, review=${counts.review}, loss-honesty=${counts.lossHonesty}, DOM disabled).`
  );
};

await main();
