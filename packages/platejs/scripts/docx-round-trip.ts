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
import fc from 'fast-check';

import { AuthoredPlugin, projectAuthoredDocument } from '../src/authored';
import {
  createEditor,
  createEditorView,
  type Descendant,
  ElementApi,
  TextApi,
  type Value,
} from '../src/core';
import { exportDocx } from '../src/docx/export/lib/exportDocx';
import { importDocx } from '../src/docx/import/lib/importDocx';
import {
  DEFAULT_DOCX_IMPORT_LIMITS,
  readBoundedDocxPackage,
  writeDocxPackage,
} from '../src/docx/internal/docxPackage';
import { findDocxSourceViolations } from '../src/docx/internal/sourceEligibility';
import type { DocxComment } from '../src/docx/internal/types';
import {
  BaseBlockquotePlugin,
  BaseBoldPlugin,
  BaseCodePlugin,
  BaseHeadingPlugin,
  BaseHighlightPlugin,
  BaseHorizontalRulePlugin,
  BaseItalicPlugin,
  BaseKbdPlugin,
  BaseScriptPlugin,
  BaseStrikethroughPlugin,
  BaseUnderlinePlugin,
} from '../src/features/basic-nodes';
import {
  BaseFontBackgroundColorPlugin,
  BaseFontColorPlugin,
  BaseLineHeightPlugin,
  BaseTextAlignPlugin,
} from '../src/features/basic-styles';
import { BaseCodeBlockPlugin } from '../src/features/code-block';
import {
  BaseFootnoteDefinitionPlugin,
  BaseFootnotePlugin,
} from '../src/features/footnote';
import { BaseIndentPlugin } from '../src/features/indent';
import { BaseLinkPlugin } from '../src/features/link';
import { BaseListPlugin } from '../src/features/list';
import { BaseImagePlugin } from '../src/features/media';
import { BaseTablePlugin } from '../src/features/table';
import { BaseTocPlugin } from '../src/features/toc';
import { BaseParagraphPlugin } from '../src/lib';
import { BaseEquationPlugin, BaseInlineEquationPlugin } from '../src/math';

const FULL_PLUGINS = [
  BaseParagraphPlugin,
  BaseHeadingPlugin,
  BaseBlockquotePlugin,
  BaseCodeBlockPlugin,
  BaseHorizontalRulePlugin,
  BaseImagePlugin,
  BaseBoldPlugin,
  BaseItalicPlugin,
  BaseUnderlinePlugin,
  BaseStrikethroughPlugin,
  BaseCodePlugin,
  BaseKbdPlugin,
  BaseScriptPlugin,
  BaseHighlightPlugin,
  BaseFontColorPlugin,
  BaseFontBackgroundColorPlugin,
  BaseLineHeightPlugin,
  BaseTextAlignPlugin,
  BaseIndentPlugin,
  BaseListPlugin,
  BaseLinkPlugin,
  BaseTablePlugin,
  BaseTocPlugin,
  BaseEquationPlugin,
  BaseInlineEquationPlugin,
  BaseFootnotePlugin,
  BaseFootnoteDefinitionPlugin,
] as const;

const REVIEW_PLUGINS = [...FULL_PLUGINS, AuthoredPlugin] as const;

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

  return leaf as Descendant;
});

const linkInlineArb: fc.Arbitrary<Descendant> = fc
  .tuple(fc.constantFrom(...SAFE_URLS), textWordArb)
  .map(([url, label]) => ({
    children: [{ text: label }],
    type: 'link',
    url,
  }));

const inlineEquationArb: fc.Arbitrary<Descendant> = fc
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
    const out: Descendant[] = [];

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

const listBlockGroupArb: fc.Arbitrary<Descendant[]> = fc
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

const singleBlockArb: fc.Arbitrary<Descendant[]> = fc.oneof(
  { arbitrary: paragraphBlockArb.map((b): Descendant[] => [b]), weight: 5 },
  { arbitrary: headingBlockArb.map((b): Descendant[] => [b]), weight: 3 },
  { arbitrary: blockquoteBlockArb.map((b): Descendant[] => [b]), weight: 2 },
  { arbitrary: codeBlockArb.map((b): Descendant[] => [b]), weight: 2 },
  { arbitrary: imageBlockArb.map((b): Descendant[] => [b]), weight: 2 },
  { arbitrary: listBlockGroupArb, weight: 3 },
  {
    arbitrary: tableBlockArb.map((b): Descendant[] => [
      b as unknown as Descendant,
    ]),
    weight: 2,
  },
  {
    arbitrary: fc
      .constant(null)
      .map((): Descendant[] => [{ children: [{ text: '' }], type: 'toc' }]),
    weight: 1,
  },
  { arbitrary: blockEquationArb.map((b): Descendant[] => [b]), weight: 2 },
  {
    arbitrary: fc
      .constant(null)
      .map((): Descendant[] => [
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
    const blocks: Descendant[] = [];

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
      const refChildren: Descendant[] = [{ text: 'Claim' }];
      const defs: Descendant[] = [];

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

    return blocks as Value;
  });

const collectVisibleText = (nodes: readonly Descendant[]): string => {
  const parts: string[] = [];
  const walk = (items: readonly Descendant[]) => {
    for (const node of items) {
      if (TextApi.isText(node)) {
        parts.push(node.text);
      } else if (ElementApi.isElement(node)) {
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
        const expectedText = collectVisibleText(
          editor.read((s) => s.value()).children
        );
        const actualText1 = collectVisibleText(imported1.document.children);

        if (actualText1 !== expectedText) {
          throw new Error(
            `Text drift on round 1:\nexpected: ${JSON.stringify(expectedText)}\nactual:   ${JSON.stringify(actualText1)}`
          );
        }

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
              range: {
                anchor: { offset: start, path: [0, 0] },
                focus: { offset: end, path: [0, 0] },
              },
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
              range: {
                anchor: { offset: start, path: [0, 0] },
                focus: { offset: end, path: [0, 0] },
              },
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
          root.target.range.anchor.offset !== start ||
          root.target.range.focus.offset !== end
        ) {
          throw new Error(
            `Comment anchor drift: expected ${start}..${end}, got ${JSON.stringify(root.target)}`
          );
        }
      }
    ),
    { numRuns: Math.max(8, Math.floor(runs / 2)), seed: seed + 1 }
  );

  return count;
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
        const view = createEditorView(editor, {
          authored: { intent: 'propose' },
        });
        const split = baseText.indexOf(' ') + 1;

        view.update.text.insert(insertedText, {
          at: {
            anchor: { offset: split, path: [0, 0] },
            focus: { offset: baseText.length, path: [0, 0] },
          },
        });
        if (makeBold) {
          view.update.nodes.set(
            { bold: true },
            {
              at: {
                anchor: { offset: 0, path: [0, 0] },
                focus: { offset: split - 1, path: [0, 0] },
              },
              match: TextApi.isText,
              split: true,
            }
          );
        }

        const currentDoc = editor.read((s) => s.value());
        const expectedAccepted = collectVisibleText(
          projectAuthoredDocument(currentDoc, {
            projection: 'accepted',
          }).document.children
        );
        const expectedProposed = collectVisibleText(
          projectAuthoredDocument(currentDoc, {
            projection: 'proposed',
          }).document.children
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
          projectAuthoredDocument(imported.document, {
            projection: 'accepted',
          }).document.children
        );
        const actualProposed = collectVisibleText(
          projectAuthoredDocument(imported.document, {
            projection: 'proposed',
          }).document.children
        );

        if (
          actualAccepted !== expectedAccepted ||
          actualProposed !== expectedProposed
        ) {
          throw new Error(
            `Review projection drift:\naccepted: ${expectedAccepted} vs ${actualAccepted}\nproposed: ${expectedProposed} vs ${actualProposed}`
          );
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
      omittedPlugins: [BaseParagraphPlugin],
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
      omittedPlugins: [BaseParagraphPlugin],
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
      omittedPlugins: [BaseParagraphPlugin],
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
      omittedPlugins: [BaseParagraphPlugin],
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
      omittedPlugins: [BaseParagraphPlugin],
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
      omittedPlugins: [BaseParagraphPlugin],
      value: [{ children: [{ text: 'Title' }], level: 1, type: 'heading' }],
    },
    {
      expectedFeature: 'quote',
      name: 'missing blockquote plugin',
      omittedPlugins: [BaseParagraphPlugin],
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
      omittedPlugins: [BaseParagraphPlugin],
      value: [
        { children: [{ text: 'Above' }], type: 'paragraph' },
        { children: [{ text: '' }], type: 'horizontalRule' },
        { children: [{ text: 'Below' }], type: 'paragraph' },
      ],
    },
    {
      expectedFeature: 'toc',
      name: 'missing toc plugin',
      omittedPlugins: [BaseParagraphPlugin, BaseHeadingPlugin],
      value: [
        { children: [{ text: '' }], type: 'toc' },
        { children: [{ text: 'Section' }], level: 1, type: 'heading' },
      ],
    },
    {
      expectedCode: 'property-dropped',
      expectedFeature: 'line-height',
      name: 'missing lineHeight plugin',
      omittedPlugins: [BaseParagraphPlugin],
      value: [
        { children: [{ text: 'Spaced' }], lineHeight: 1.5, type: 'paragraph' },
      ],
    },
    {
      expectedCode: 'property-dropped',
      expectedFeature: 'indent',
      name: 'missing indent plugin',
      omittedPlugins: [BaseParagraphPlugin],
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

  return cases.length + 2;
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
