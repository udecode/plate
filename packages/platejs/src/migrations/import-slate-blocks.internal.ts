import type { Descendant, ElementNode } from '../core/types';
import {
  createImportedElement,
  dropProp,
  emitListItemBlocks,
  extractPlainText,
  isBlockElement,
  isElementNode,
  isRecord,
  isTextNode,
  pickKey,
  readBooleanField,
  readColumnWidths,
  readNonEmptyString,
  readOptionalStringField,
  readPositiveWidth,
  readSpanOrStart,
  recordDiagnostic,
  warnNonEmptyChildren,
  warnUnknownKeys,
  withDepth,
} from './import-core.internal';
import { dispatchTypedNode } from './import-custom-mappers.internal';
import type { ImportState, UnknownRecord } from './import-types.internal';

type S = ImportState;
type R = UnknownRecord;

const SLATE_TYPE_ALIASES: Readonly<Record<string, string>> = {
  a: 'link',
  'block-quote': 'blockquote',
  'code-block': 'codeBlock',
  code_block: 'codeBlock',
  'horizontal-rule': 'horizontalRule',
  hr: 'horizontalRule',
  img: 'image',
  'inline-equation': 'inlineEquation',
  'media-embed': 'mediaEmbed',
  p: 'paragraph',
  'thematic-break': 'horizontalRule',
  todo: 'check-list-item',
};

const LIST_KIND_BY_TYPE: Readonly<
  Record<string, 'bulleted' | 'numbered' | 'task'>
> = {
  'bulleted-list': 'bulleted',
  'check-list': 'task',
  'numbered-list': 'numbered',
  ol: 'numbered',
  'ordered-list': 'numbered',
  'task-list': 'task',
  tl: 'task',
  ul: 'bulleted',
};

const TABLE_SECTION_RE = /^t(?:body|foot|head)$/u;
const LIST_ITEM_CONTENT_RE = /^(?:lic|p|paragraph)$/u;
const SLATE_INLINE_TYPE_RE =
  /^(?:a|inline-equation|inlineEquation|link|mention)$/u;

export type SlateConvertNode = (
  rawNode: unknown,
  nodePath: string,
  listIndent: number,
  inlineContext?: boolean
) => Descendant[];

export type SlateConvertNodes = (
  rawNodes: readonly unknown[],
  path: string,
  listIndent: number,
  inlineContext?: boolean
) => Descendant[];

export const resolveSlateAlias = (type: string): string =>
  Object.hasOwn(SLATE_TYPE_ALIASES, type) ? SLATE_TYPE_ALIASES[type] : type;

export const resolveListKind = (
  type: string
): 'bulleted' | 'numbered' | 'task' | undefined =>
  Object.hasOwn(LIST_KIND_BY_TYPE, type) ? LIST_KIND_BY_TYPE[type] : undefined;

const isElementRecord = (v: unknown): v is R & { children: unknown[] } =>
  isRecord(v) && Array.isArray(v.children);

export const readNodeType = (rec: R, fallback: string): string =>
  typeof rec.type === 'string' ? rec.type : fallback;

export const hasInlineSibling = (raw: readonly unknown[]): boolean =>
  raw.some(
    (c) =>
      isRecord(c) &&
      ((typeof c.text === 'string' && !Array.isArray(c.children)) ||
        (typeof c.type === 'string' && SLATE_INLINE_TYPE_RE.test(c.type)))
  );

export const warnSlateKeys = (
  s: S,
  rec: R,
  p: string,
  t: string,
  extra = ''
): void => warnUnknownKeys(s, rec, p, t, `children id type ${extra}`);

const hasMarksOrLinks = (nodes: readonly Descendant[]): boolean =>
  nodes.some((n) =>
    isTextNode(n)
      ? Object.keys(n).some(
          (k) => k !== 'text' && n[k] !== undefined && n[k] !== false
        )
      : isElementNode(n) &&
        (n.type !== 'paragraph' || hasMarksOrLinks(n.children))
  );

const convertSlateListItem = (
  s: S,
  rawItem: R,
  ip: string,
  it: string,
  listType: 'bulleted' | 'numbered' | 'task',
  indent: number,
  listStart: number | undefined,
  convertNode: SlateConvertNode,
  convertNodes: SlateConvertNodes
) => {
  warnSlateKeys(s, rawItem, ip, it, 'checked');
  const rawKids = rawItem.children as unknown[];
  const checkedProp = readBooleanField(s, rawItem.checked, `${ip}.checked`, it);
  const isTask =
    listType === 'task' ||
    resolveSlateAlias(it) === 'check-list-item' ||
    checkedProp !== undefined;

  const blocks: ElementNode[] = [];
  let run: Descendant[] = [];
  let usedId = false;
  const hasId = readNonEmptyString(rawItem.id) !== undefined;
  const takeId = () => {
    if (!usedId && hasId) {
      usedId = true;
      return rawItem.id;
    }
    return undefined;
  };
  const flush = () => {
    if (run.length === 0) return;
    const props = blocks.length === 0 ? { id: takeId() } : undefined;
    blocks.push(
      createImportedElement('paragraph', ip, it, props, run) as ElementNode
    );
    run = [];
  };

  for (let ci = 0; ci < rawKids.length; ci += 1) {
    const child = rawKids[ci];
    const cp = `${ip}.children[${ci}]`;
    const subKind =
      isRecord(child) && typeof child.type === 'string'
        ? resolveListKind(child.type)
        : undefined;
    if (subKind) {
      flush();
      const sub = child as R;
      const subOut = withDepth(s, cp, sub.type as string, () =>
        convertSlateList(
          s,
          sub,
          cp,
          subKind,
          indent + 1,
          convertNode,
          convertNodes
        )
      );
      for (const b of subOut) {
        if (isBlockElement(b, s)) blocks.push(b);
      }
    } else if (
      isElementRecord(child) &&
      typeof child.type === 'string' &&
      LIST_ITEM_CONTENT_RE.test(child.type)
    ) {
      flush();
      warnSlateKeys(s, child, cp, child.type, 'align textAlign');
      const id =
        readNonEmptyString(child.id) !== undefined
          ? child.id
          : blocks.length === 0
            ? takeId()
            : undefined;
      blocks.push(
        createImportedElement(
          'paragraph',
          cp,
          child.type,
          { id, textAlign: child.textAlign ?? child.align },
          convertNodes(child.children, `${cp}.children`, indent, true),
          { textAlign: pickKey(child, 'textAlign', 'align') }
        ) as ElementNode
      );
    } else {
      for (const out of convertNode(child, cp, indent)) {
        if (isBlockElement(out, s)) {
          flush();
          if (blocks.length === 0 && out.id === undefined && hasId && !usedId) {
            usedId = true;
            blocks.push({ ...out, id: rawItem.id } as ElementNode);
          } else {
            blocks.push(out);
          }
        } else {
          run.push(out);
        }
      }
    }
  }
  flush();

  const res = emitListItemBlocks(
    s,
    blocks,
    {
      checked: isTask ? (checkedProp ?? false) : undefined,
      indent,
      listStart,
      listType: isTask ? 'task' : listType,
    },
    ip,
    it,
    {
      emptyBlock: () =>
        createImportedElement('paragraph', ip, it, {
          id: takeId(),
        }) as ElementNode,
    }
  );
  if (hasId && !usedId) dropProp(s, `${ip}.id`, it);
  return res;
};

export const convertSlateList = (
  s: S,
  rawList: R,
  p: string,
  listType: 'bulleted' | 'numbered' | 'task',
  indent: number,
  convertNode: SlateConvertNode,
  convertNodes: SlateConvertNodes
): Descendant[] => {
  const lt = readNodeType(rawList, 'list');
  warnSlateKeys(s, rawList, p, lt, 'listStart start');
  if (readNonEmptyString(rawList.id) !== undefined) dropProp(s, `${p}.id`, lt);
  const startKey = pickKey(rawList, 'start', 'listStart');
  let listStart: number | undefined;
  if (listType === 'numbered') {
    listStart = readSpanOrStart(s, rawList[startKey], `${p}.${startKey}`, lt);
  } else if (rawList[startKey] != null && rawList[startKey] !== 1) {
    dropProp(s, `${p}.${startKey}`, lt);
  }
  const items = Array.isArray(rawList.children) ? rawList.children : [];
  return items.flatMap((rawItemInput, i) => {
    const ip = `${p}.children[${i}]`;
    return dispatchTypedNode(
      s,
      rawItemInput,
      ip,
      (nodes, _rec, it) =>
        withDepth(s, ip, it, () =>
          convertNodes(nodes, `${ip}.children`, indent)
        ),
      (rawItem, it) => {
        const res = convertSlateListItem(
          s,
          rawItem,
          ip,
          it,
          listType,
          indent,
          listStart,
          convertNode,
          convertNodes
        );
        if (res.consumedStart) listStart = undefined;
        return res.blocks;
      },
      {
        defaultType: 'list-item',
        requireChildrenArray: true,
        unknownType: 'list-item',
      }
    );
  });
};

const convertSlateCell = (
  s: S,
  rawInput: unknown,
  cp: string,
  convertNodes: SlateConvertNodes
): Descendant[] =>
  dispatchTypedNode(
    s,
    rawInput,
    cp,
    (nodes, _rec, ct) =>
      withDepth(s, cp, ct, () => convertNodes(nodes, `${cp}.children`, 0)),
    (cell, ct) => {
      warnSlateKeys(
        s,
        cell,
        cp,
        ct,
        'background backgroundColor colSpan colspan header rowSpan rowspan'
      );
      const ck = pickKey(cell, 'colSpan', 'colspan');
      const rk = pickKey(cell, 'rowSpan', 'rowspan');
      const hdr = readBooleanField(s, cell.header, `${cp}.header`, ct);
      const kids = cell.children as unknown[];
      return [
        createImportedElement(
          'tableCell',
          cp,
          ct,
          {
            backgroundColor: cell.backgroundColor ?? cell.background,
            colSpan: readSpanOrStart(s, cell[ck], `${cp}.${ck}`, ct),
            header:
              ct === 'table-header' || ct === 'th' || hdr === true
                ? true
                : undefined,
            id: cell.id,
            rowSpan: readSpanOrStart(s, cell[rk], `${cp}.${rk}`, ct),
          },
          convertNodes(kids, `${cp}.children`, 0, hasInlineSibling(kids)),
          { backgroundColor: pickKey(cell, 'backgroundColor', 'background') }
        ),
      ];
    },
    {
      defaultType: 'tableCell',
      requireChildrenArray: true,
      unknownType: 'tableCell',
    }
  );

export const convertSlateTable = (
  s: S,
  raw: R,
  p: string,
  t: string,
  rawChildren: readonly unknown[],
  convertNodes: SlateConvertNodes
): Descendant[] => {
  warnSlateKeys(s, raw, p, t, 'colSizes columnWidths');
  return [
    withDepth(s, p, t, () => {
      const rows: Descendant[] = [];
      const collectRows = (items: readonly unknown[], rp: string) => {
        for (let i = 0; i < items.length; i += 1) {
          const item = items[i];
          const ip = `${rp}[${i}]`;
          if (!isElementRecord(item)) {
            recordDiagnostic(s, 'unsupported-node', ip, 'tableRow');
            continue;
          }
          const rt = readNodeType(item, '');
          if (TABLE_SECTION_RE.test(rt)) {
            warnSlateKeys(s, item, ip, rt);
            if (readNonEmptyString(item.id) !== undefined) {
              dropProp(s, `${ip}.id`, rt);
            }
            collectRows(item.children, `${ip}.children`);
            continue;
          }
          rows.push(
            ...dispatchTypedNode(
              s,
              item,
              ip,
              (nodes, _rec, resolved) =>
                withDepth(s, ip, resolved, () =>
                  convertNodes(nodes, `${ip}.children`, 0)
                ),
              (row, resolved) => {
                warnSlateKeys(s, row, ip, resolved, 'height size');
                const hk = pickKey(row, 'height', 'size');
                const height = readPositiveWidth(
                  s,
                  row[hk],
                  `${ip}.${hk}`,
                  resolved
                );
                const kids = (row.children as unknown[]).flatMap((c, ci) =>
                  convertSlateCell(s, c, `${ip}.children[${ci}]`, convertNodes)
                );
                return [
                  createImportedElement(
                    'tableRow',
                    ip,
                    resolved,
                    { height, id: row.id },
                    kids
                  ),
                ];
              },
              {
                defaultType: 'tableRow',
                requireChildrenArray: true,
                unknownType: 'tableRow',
              }
            )
          );
        }
      };
      collectRows(rawChildren, `${p}.children`);
      const wk = pickKey(raw, 'columnWidths', 'colSizes');
      const widths = readColumnWidths(s, raw[wk], `${p}.${wk}`, t, true);
      return createImportedElement(
        t,
        p,
        t,
        { columnWidths: widths, id: raw.id },
        rows
      );
    }),
  ];
};

export const convertSlateMedia = (
  s: S,
  canonicalType: string,
  raw: R,
  p: string,
  t: string,
  rawChildren: readonly unknown[],
  convertNodes: SlateConvertNodes
): Descendant[] => {
  const cp = `${p}.children`;
  warnSlateKeys(s, raw, p, t, 'alt caption name provider src url width');
  const cap = raw.caption;
  if (cap !== undefined || canonicalType !== 'image') {
    warnNonEmptyChildren(s, rawChildren, cp, t, true);
  }
  const readCapNodes = (nodes: readonly unknown[], capPath: string) => {
    const capNodes = convertNodes(nodes, capPath, 0, true);
    if (hasMarksOrLinks(capNodes)) {
      recordDiagnostic(s, 'dropped-mark', capPath, t);
    }
    return extractPlainText(capNodes, s);
  };
  let captionText = '';
  if (typeof cap === 'string') {
    captionText = cap;
  } else if (Array.isArray(cap)) {
    captionText = readCapNodes(cap, `${p}.caption`);
  } else if (cap != null) {
    dropProp(s, `${p}.caption`, t);
  } else if (canonicalType === 'image') {
    captionText = withDepth(s, p, t, () => readCapNodes(rawChildren, cp));
  }
  const optStr = (k: string) =>
    readOptionalStringField(s, raw[k], `${p}.${k}`, t);
  const width = readPositiveWidth(s, raw.width, `${p}.width`, t, true);
  const props = {
    alt: optStr('alt'),
    id: raw.id,
    name: optStr('name'),
    provider: optStr('provider'),
    url: raw.url ?? raw.src,
    width,
  };
  return [
    createImportedElement(canonicalType, p, t, props, [{ text: captionText }], {
      url: pickKey(raw, 'url', 'src'),
    }),
  ];
};
