import type { Descendant, ElementNode } from '../core/types';
import {
  applyListPropsToBlock,
  collectRawPlainText,
  createImportedElement,
  dropProp,
  groupInlineRuns,
  incrementNodeCount,
  isBlockElement,
  isRecord,
  pickKey,
  readArrayField,
  readBooleanField,
  readColumnWidths,
  readNonEmptyString,
  readOptionalIndent,
  readOptionalStringField,
  readPositiveWidth,
  readSpanOrStart,
  readStringField,
  recordDiagnostic,
  warnNonEmptyKeys,
  warnUnknownKeys,
  withDepth,
} from './import-core.internal';
import { dispatchTypedNode } from './import-custom-mappers.internal';
import type { ImportState, UnknownRecord } from './import-types.internal';

type S = ImportState;
type R = UnknownRecord;

const LEXICAL_ALIGNMENTS = [
  '',
  'left',
  'center',
  'right',
  'justify',
  'start',
  'end',
] as const;
const LEXICAL_BLOCK_CAPTION_RE = /^(?:heading|listitem|paragraph|quote)$/u;

export const LEXICAL_TEXT_KEYS = 'detail format mode style text type version';

export type LexicalConvertNodes = (
  rawNodes: unknown,
  path: string,
  inlineContext?: boolean
) => Descendant[];

export const readLexicalAlignment = (v: unknown): unknown =>
  typeof v === 'number' &&
  v >= 0 &&
  v < LEXICAL_ALIGNMENTS.length &&
  LEXICAL_ALIGNMENTS[v]
    ? LEXICAL_ALIGNMENTS[v]
    : v;

export const checkLexicalNode = (
  s: S,
  rec: R,
  p: string,
  t: string,
  keys: string,
  warnFI = true
): void => {
  warnUnknownKeys(s, rec, p, t, keys);
  const dir = rec.direction;
  if (dir != null && dir !== '' && dir !== 'ltr') {
    dropProp(s, `${p}.direction`, t);
  }
  if (warnFI) warnNonEmptyKeys(s, rec, p, t, ['format', 'indent'], false);
};

const extractCaptionText = (s: S, rawNodes: unknown, path: string) => {
  let hadFormatting = false;
  const walk = (nodes: unknown, curPath: string): string => {
    if (!Array.isArray(nodes)) return '';
    const parts: string[] = [];
    let hasBlock = false;
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      const np = `${curPath}[${i}]`;
      if (!isRecord(n)) continue;
      if (n.type === 'linebreak') {
        warnUnknownKeys(s, n, np, 'linebreak', 'type version');
        parts.push('\n');
      } else if (n.type === 'tab') {
        warnUnknownKeys(s, n, np, 'tab', LEXICAL_TEXT_KEYS);
        parts.push('\t');
      } else if (typeof n.text === 'string') {
        warnUnknownKeys(s, n, np, 'text', LEXICAL_TEXT_KEYS);
        if (
          (typeof n.format === 'number' && n.format > 0) ||
          readNonEmptyString(n.style)
        ) {
          hadFormatting = true;
        }
        parts.push(n.text);
      } else if (Array.isArray(n.children)) {
        const nt = typeof n.type === 'string' ? n.type : 'caption';
        warnUnknownKeys(
          s,
          n,
          np,
          nt,
          'children direction format indent isUnlinked rel target textFormat textStyle type url version'
        );
        if (
          typeof n.type === 'string' &&
          LEXICAL_BLOCK_CAPTION_RE.test(n.type)
        ) {
          hasBlock = true;
        } else if (n.type === 'link' || n.type === 'autolink') {
          hadFormatting = true;
        }
        parts.push(walk(n.children, `${np}.children`));
      } else if (n.type === 'link' || n.type === 'autolink') {
        hadFormatting = true;
      }
    }
    return parts.join(hasBlock ? '\n' : '');
  };
  const text = walk(rawNodes, path);
  return { hadFormatting, text };
};

export const convertLexicalImage = (
  s: S,
  raw: R,
  p: string,
  t: string
): Descendant[] => {
  warnUnknownKeys(
    s,
    raw,
    p,
    t,
    'alt altText caption showCaption src type url version width'
  );
  const cap = raw.caption;
  let captionText = '';
  if (typeof cap === 'string') {
    captionText = cap;
  } else if (
    isRecord(cap) &&
    isRecord(cap.editorState) &&
    isRecord(cap.editorState.root)
  ) {
    const es = cap.editorState;
    const rt = es.root as R;
    warnUnknownKeys(s, cap, `${p}.caption`, t, 'editorState');
    warnUnknownKeys(s, es, `${p}.caption.editorState`, t, 'root');
    warnUnknownKeys(
      s,
      rt,
      `${p}.caption.editorState.root`,
      t,
      'children direction format indent type version'
    );
    const extracted = extractCaptionText(
      s,
      rt.children,
      `${p}.caption.editorState.root.children`
    );
    captionText = extracted.text;
    if (extracted.hadFormatting) {
      recordDiagnostic(s, 'dropped-mark', `${p}.caption`, t);
    }
  } else if (cap != null) {
    dropProp(s, `${p}.caption`, t);
  }
  const ak = pickKey(raw, 'altText', 'alt');
  return [
    createImportedElement(
      t,
      p,
      t,
      {
        alt: readOptionalStringField(s, raw[ak], `${p}.${ak}`, t),
        url: raw.src ?? raw.url,
        width: readPositiveWidth(s, raw.width, `${p}.width`, t),
      },
      [{ text: captionText }],
      { url: pickKey(raw, 'src', 'url') }
    ),
  ];
};

export const convertLexicalCode = (
  s: S,
  raw: R,
  p: string,
  t: string,
  rawChildren: readonly unknown[]
): Descendant[] => {
  checkLexicalNode(
    s,
    raw,
    p,
    t,
    'children direction format indent language type version'
  );
  const codeText = rawChildren
    .map((child, i) => {
      const cp = `${p}.children[${i}]`;
      if (!isRecord(child)) {
        recordDiagnostic(s, 'unsupported-node', cp, 'unknown');
        return '';
      }
      const ct = typeof child.type === 'string' ? child.type : 'text';
      incrementNodeCount(s, cp, ct);
      if (ct === 'linebreak' || ct === 'tab') {
        warnUnknownKeys(
          s,
          child,
          cp,
          ct,
          ct === 'tab' ? LEXICAL_TEXT_KEYS : 'type version'
        );
        return ct === 'tab' ? '\t' : '\n';
      }
      if (typeof child.format === 'number' && child.format > 0) {
        recordDiagnostic(s, 'dropped-mark', `${cp}.format`, t);
      }
      if (ct === 'text' || ct === 'code-highlight') {
        warnUnknownKeys(
          s,
          child,
          cp,
          ct,
          'detail format highlightType mode style text type version'
        );
        return readStringField(s, child.text, `${cp}.text`, ct);
      }
      recordDiagnostic(s, 'fallback-block', cp, ct);
      return collectRawPlainText(child, 'children');
    })
    .join('');

  const language = readOptionalStringField(s, raw.language, `${p}.language`, t);
  return [
    createImportedElement('codeBlock', p, t, { language }, [
      { text: codeText },
    ]),
  ];
};

export const convertLexicalList = (
  s: S,
  rawList: R,
  p: string,
  depthLevel: number,
  convertNodes: LexicalConvertNodes
): Descendant[] => {
  checkLexicalNode(
    s,
    rawList,
    p,
    'list',
    'children direction format indent listType start tag type version'
  );
  const rt = rawList.listType;
  if (rt != null && rt !== 'bullet' && rt !== 'number' && rt !== 'check') {
    dropProp(s, `${p}.listType`, 'list');
  }
  const listType =
    rt === 'number' ? 'numbered' : rt === 'check' ? 'task' : 'bulleted';
  if (listType !== 'numbered' && rawList.start != null && rawList.start !== 1) {
    dropProp(s, `${p}.start`, 'list');
  }
  let listStart =
    listType === 'numbered'
      ? readSpanOrStart(s, rawList.start, `${p}.start`, 'list')
      : undefined;
  const items = readArrayField(s, rawList.children, `${p}.children`, 'list');

  return items.flatMap((rawItemInput, i) => {
    const ip = `${p}.children[${i}]`;
    return dispatchTypedNode(
      s,
      rawItemInput,
      ip,
      (nodes, _rec, it) =>
        withDepth(s, ip, it, () => convertNodes(nodes, `${ip}.children`, true)),
      (rawItem, it) => {
        if (it === 'list') {
          return withDepth(s, ip, 'list', () =>
            convertLexicalList(s, rawItem, ip, depthLevel + 1, convertNodes)
          );
        }
        if (it !== 'listitem') recordDiagnostic(s, 'fallback-block', ip, it);
        const itemKeys =
          listType === 'task'
            ? 'checked children direction format indent type value version'
            : 'children direction format indent type value version';
        checkLexicalNode(s, rawItem, ip, it, itemKeys, false);
        const kids = readArrayField(s, rawItem.children, `${ip}.children`, it);
        const inline: unknown[] = [];
        const nested: Array<[R, string]> = [];
        for (let j = 0; j < kids.length; j += 1) {
          const c = kids[j];
          if (isRecord(c) && c.type === 'list') {
            nested.push([c, `${ip}.children[${j}]`]);
          } else inline.push(c);
        }
        const indent = Math.max(
          depthLevel,
          (readOptionalIndent(s, rawItem.indent, `${ip}.indent`, it) ?? 0) + 1
        );
        const checked =
          listType === 'task'
            ? (readBooleanField(s, rawItem.checked, `${ip}.checked`, it) ??
              false)
            : undefined;
        const out: Descendant[] = [];
        if (inline.length > 0 || nested.length === 0) {
          const convertedChildren = convertNodes(
            inline,
            `${ip}.children`,
            true
          );
          const textAlign = readLexicalAlignment(rawItem.format);
          if (convertedChildren.some((c) => isBlockElement(c, s))) {
            let markedFirst = false;
            const blocks = groupInlineRuns(
              convertedChildren,
              (c) => !isBlockElement(c, s),
              (run) =>
                createImportedElement('paragraph', ip, it, { textAlign }, run, {
                  textAlign: 'format',
                }) as ElementNode
            ) as ElementNode[];
            for (const block of blocks) {
              out.push(
                applyListPropsToBlock(
                  s,
                  block,
                  markedFirst
                    ? { indent }
                    : { checked, indent, listStart, listType },
                  ip,
                  it
                )
              );
              if (!markedFirst) {
                markedFirst = true;
                listStart = undefined;
              }
            }
          } else {
            out.push(
              createImportedElement(
                'paragraph',
                ip,
                it,
                { checked, indent, listStart, listType, textAlign },
                convertedChildren,
                { textAlign: 'format' }
              )
            );
            listStart = undefined;
          }
        }
        for (const [sub, sp] of nested) {
          out.push(
            ...withDepth(s, sp, 'list', () =>
              convertLexicalList(s, sub, sp, depthLevel + 1, convertNodes)
            )
          );
        }
        return out;
      }
    );
  });
};

const convertLexicalCell = (
  s: S,
  rawInput: unknown,
  cp: string,
  convertNodes: LexicalConvertNodes
): Descendant[] =>
  dispatchTypedNode(
    s,
    rawInput,
    cp,
    (nodes, _rec, ct) =>
      withDepth(s, cp, ct, () => convertNodes(nodes, `${cp}.children`)),
    (cell, ct) => {
      if (ct !== 'tablecell') recordDiagnostic(s, 'fallback-block', cp, ct);
      checkLexicalNode(
        s,
        cell,
        cp,
        ct,
        'backgroundColor children colSpan direction format headerState indent rowSpan type version'
      );
      const kids = readArrayField(s, cell.children, `${cp}.children`, ct);
      if (cell.headerState != null && typeof cell.headerState !== 'number') {
        dropProp(s, `${cp}.headerState`, ct);
      }
      const colSpan = readSpanOrStart(s, cell.colSpan, `${cp}.colSpan`, ct);
      const rowSpan = readSpanOrStart(s, cell.rowSpan, `${cp}.rowSpan`, ct);
      const header =
        typeof cell.headerState === 'number' && cell.headerState > 0
          ? true
          : undefined;
      return [
        createImportedElement(
          'tableCell',
          cp,
          ct,
          { backgroundColor: cell.backgroundColor, colSpan, header, rowSpan },
          convertNodes(kids, `${cp}.children`)
        ),
      ];
    }
  );

export const convertLexicalTable = (
  s: S,
  raw: R,
  p: string,
  t: string,
  rawChildren: readonly unknown[],
  convertNodes: LexicalConvertNodes
): Descendant[] => {
  checkLexicalNode(
    s,
    raw,
    p,
    t,
    'children colWidths direction format indent type version'
  );
  return [
    withDepth(s, p, t, () => {
      const widths = readColumnWidths(s, raw.colWidths, `${p}.colWidths`, t);
      const rows = rawChildren.flatMap((rowInput, ri) => {
        const rp = `${p}.children[${ri}]`;
        return dispatchTypedNode(
          s,
          rowInput,
          rp,
          (nodes, _rec, rt) =>
            withDepth(s, rp, rt, () => convertNodes(nodes, `${rp}.children`)),
          (row, rt) => {
            if (rt !== 'tablerow') {
              recordDiagnostic(s, 'fallback-block', rp, rt);
            }
            checkLexicalNode(
              s,
              row,
              rp,
              rt,
              'children direction format height indent type version'
            );
            const rowKids = readArrayField(
              s,
              row.children,
              `${rp}.children`,
              rt
            );
            const height = readPositiveWidth(s, row.height, `${rp}.height`, rt);
            const cells = rowKids.flatMap((c, ci) =>
              convertLexicalCell(s, c, `${rp}.children[${ci}]`, convertNodes)
            );
            return [
              createImportedElement('tableRow', rp, rt, { height }, cells),
            ];
          }
        );
      });
      return createImportedElement(t, p, t, { columnWidths: widths }, rows);
    }),
  ];
};
