import type { Descendant, ElementNode } from '../core/types';
import {
  fallbackBlocks,
  element,
  mention,
  dropProp,
  listBlocks,
  plainText,
  countNode,
  isBlockElement,
  isElementNode,
  isRecord,
  isTextNode,
  pickKey,
  readBool,
  readColumnWidths,
  firstString,
  nonEmpty,
  readIndent,
  optionalString,
  positive,
  readWidth,
  readSpanOrStart,
  readString,
  diagnose,
  checkEmpty,
  checkKeys,
  withDepth,
} from './import-core.internal';
import { dispatchNode } from './import-custom-mappers.internal';
import { readTextMarks } from './import-marks.internal';
import {
  type Frame,
  importDialect,
  importTable,
  type Dialect,
} from './import-pipeline.internal';
import type {
  ImportExternalDocumentOptions,
  ImportExternalDocumentResult,
  ImportState,
  Fields,
} from './import-types.internal';

type S = ImportState;
type R = Fields;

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

type SlateConvertNode = (
  rawNode: unknown,
  path: string,
  listIndent: number,
  inlineContext?: boolean
) => Descendant[];

type SlateConvertNodes = (
  nodes: readonly unknown[],
  path: string,
  listIndent: number,
  inlineContext?: boolean
) => Descendant[];

const resolveSlateAlias = (type: string): string =>
  Object.hasOwn(SLATE_TYPE_ALIASES, type) ? SLATE_TYPE_ALIASES[type] : type;

const resolveListKind = (
  type: string
): 'bulleted' | 'numbered' | 'task' | undefined =>
  Object.hasOwn(LIST_KIND_BY_TYPE, type) ? LIST_KIND_BY_TYPE[type] : undefined;

const isElementRecord = (v: unknown): v is R & { children: unknown[] } =>
  isRecord(v) && Array.isArray(v.children);

const readNodeType = (rec: R, fallback: string): string =>
  typeof rec.type === 'string' ? rec.type : fallback;

const hasInlineSibling = (raw: readonly unknown[]): boolean =>
  raw.some(
    (c) =>
      isRecord(c) &&
      ((typeof c.text === 'string' && !Array.isArray(c.children)) ||
        (typeof c.type === 'string' && SLATE_INLINE_TYPE_RE.test(c.type)))
  );

const warnSlateKeys = (s: S, rec: R, p: string, t: string, extra = ''): void =>
  checkKeys(s, rec, p, t, `children id type ${extra}`);

const hasMarksOrLinks = (nodes: readonly Descendant[]): boolean =>
  nodes.some((n) =>
    isTextNode(n)
      ? Object.keys(n).some(
          (k) => k !== 'text' && n[k] !== undefined && n[k] !== false
        )
      : isElementNode(n) &&
        (n.type !== 'paragraph' || hasMarksOrLinks(n.children))
  );

const listItem = (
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
  const checkedProp = readBool(s, rawItem.checked, `${ip}.checked`, it);
  const isTask =
    listType === 'task' ||
    resolveSlateAlias(it) === 'check-list-item' ||
    checkedProp !== undefined;

  const blocks: ElementNode[] = [];
  let run: Descendant[] = [];
  let usedId = false;
  const hasId = nonEmpty(rawItem.id) !== undefined;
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
    blocks.push(element('paragraph', ip, it, props, run) as ElementNode);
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
        slateList(s, sub, cp, subKind, indent + 1, convertNode, convertNodes)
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
        nonEmpty(child.id) !== undefined
          ? child.id
          : blocks.length === 0
            ? takeId()
            : undefined;
      blocks.push(
        element(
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

  const res = listBlocks(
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
        element('paragraph', ip, it, {
          id: takeId(),
        }) as ElementNode,
    }
  );
  if (hasId && !usedId) dropProp(s, `${ip}.id`, it);
  return res;
};

const slateList = (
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
  if (nonEmpty(rawList.id) !== undefined) dropProp(s, `${p}.id`, lt);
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
    return dispatchNode(
      s,
      rawItemInput,
      ip,
      (nodes, _rec, it) =>
        withDepth(s, ip, it, () =>
          convertNodes(nodes, `${ip}.children`, indent)
        ),
      (rawItem, it) => {
        const res = listItem(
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

function slateTable(frame: Frame) {
  const { s, raw, p, t } = frame;
  warnSlateKeys(s, raw, p, t, 'colSizes columnWidths');
  return importTable(frame, {
    preserveId: true,
    wrap(node, path, type) {
      if (!TABLE_SECTION_RE.test(type)) return false;
      warnSlateKeys(s, node, path, type);
      if (nonEmpty(node.id) !== undefined) dropProp(s, `${path}.id`, type);
      return true;
    },
    row(node, path, type) {
      warnSlateKeys(s, node, path, type, 'height size');
      const k = pickKey(node, 'height', 'size');
      return {
        height: readWidth(s, node[k], `${path}.${k}`, type),
        id: node.id,
      };
    },
    cell(node, path, type) {
      warnSlateKeys(
        s,
        node,
        path,
        type,
        'background backgroundColor colSpan colspan header rowSpan rowspan'
      );
      const span = (k: string) =>
        readSpanOrStart(s, node[k], `${path}.${k}`, type);
      const header = readBool(s, node.header, `${path}.header`, type);
      return {
        backgroundColor: node.backgroundColor ?? node.background,
        colSpan: span(pickKey(node, 'colSpan', 'colspan')),
        header:
          type === 'table-header' || type === 'th' || header === true
            ? true
            : undefined,
        id: node.id,
        rowSpan: span(pickKey(node, 'rowSpan', 'rowspan')),
      };
    },
    inline: hasInlineSibling,
    cellKeys: (node) => ({
      backgroundColor: pickKey(node, 'backgroundColor', 'background'),
    }),
    widths() {
      const k = pickKey(raw, 'columnWidths', 'colSizes');
      return readColumnWidths(s, raw[k], `${p}.${k}`, t, true);
    },
  });
}
const slateMedia = (
  s: S,
  kind: string,
  raw: R,
  p: string,
  t: string,
  kids: readonly unknown[],
  convertNodes: SlateConvertNodes
): Descendant[] => {
  const cp = `${p}.children`;
  warnSlateKeys(s, raw, p, t, 'alt caption name provider src url width');
  const cap = raw.caption;
  if (cap !== undefined || kind !== 'image') {
    checkEmpty(s, kids, cp, t, true);
  }
  const readCapNodes = (nodes: readonly unknown[], capPath: string) => {
    const capNodes = convertNodes(nodes, capPath, 0, true);
    if (hasMarksOrLinks(capNodes)) diagnose(s, 'dropped-mark', capPath, t);

    return plainText(capNodes, s);
  };
  let captionText = '';
  if (typeof cap === 'string') {
    captionText = cap;
  } else if (Array.isArray(cap)) {
    captionText = readCapNodes(cap, `${p}.caption`);
  } else if (cap != null) {
    dropProp(s, `${p}.caption`, t);
  } else if (kind === 'image') {
    captionText = withDepth(s, p, t, () => readCapNodes(kids, cp));
  }
  const optStr = (k: string) => optionalString(s, raw[k], `${p}.${k}`, t);
  const width = readWidth(s, raw.width, `${p}.width`, t, true);
  const props = {
    alt: optStr('alt'),
    id: raw.id,
    name: optStr('name'),
    provider: optStr('provider'),
    url: raw.url ?? raw.src,
    width,
  };
  return [
    element(kind, p, t, props, [{ text: captionText }], {
      url: pickKey(raw, 'url', 'src'),
    }),
  ];
};
const SLATE_CSS_MAP: Readonly<Record<string, string>> = {
  background: 'backgroundColor',
  backgroundColor: 'backgroundColor',
  color: 'color',
  fontFamily: 'fontFamily',
  fontSize: 'fontSize',
};

const MEDIA_ELEMENT_RE = /^(?:audio|file|image|mediaEmbed|video)$/u;
const HEADING_WORDS = 'one two three four five six'.split(' ');
const HEADING_ALIAS_RE = /^(?:h([1-6])|heading-([a-z]+))$/u;

const readHeadingAliasLevel = (type: string): number | undefined => {
  const m = HEADING_ALIAS_RE.exec(type);
  if (!m) return undefined;
  if (m[1]) return Number(m[1]);
  const i = HEADING_WORDS.indexOf(m[2]);
  return i !== -1 ? i + 1 : undefined;
};

const extractSlateCodeText = (
  s: S,
  raw: readonly unknown[],
  p: string,
  t: string
): string => {
  const lines: string[] = [];
  let cur = '';
  for (let i = 0; i < raw.length; i += 1) {
    const child = raw[i];
    const cp = `${p}[${i}]`;
    if (!isRecord(child)) {
      diagnose(s, 'unsupported-node', cp, 'unknown');
      continue;
    }
    if (typeof child.text === 'string' && !Array.isArray(child.children)) {
      if (
        Object.keys(child).some(
          (k) => k !== 'text' && child[k] !== undefined && child[k] !== false
        )
      ) {
        diagnose(s, 'dropped-mark', cp, t);
      }
      cur += child.text;
    } else if (Array.isArray(child.children)) {
      warnSlateKeys(s, child, cp, readNodeType(child, 'code-line'));
      if (cur) {
        lines.push(cur);
        cur = '';
      }
      lines.push(extractSlateCodeText(s, child.children, `${cp}.children`, t));
    } else {
      diagnose(s, 'unsupported-node', cp, t);
    }
  }
  if (cur) lines.push(cur);
  return lines.join('\n');
};

const slateKeys: Record<string, string> = {
  blockquote: '',
  callout: 'backgroundColor icon variant',
  details: 'open',
  summary: 'level',
  codeBlock: 'lang language',
  horizontalRule: '',
  'check-list-item': 'checked indent',
  link: 'href target url',
  mention: 'character label ref value',
  equation: 'latex tex texExpression',
  inlineEquation: 'latex tex texExpression',
  heading: 'align level textAlign',
  paragraph: 'align checked indent listStart listType textAlign',
};
function slateNode(frame: Frame) {
  const {
    raw,
    p,
    t,
    s,
    walk,
    visit,
    children,
    emit,
    kids,
    cp,
    indent,
    inline,
  } = frame;
  const { id } = raw;
  const alias = frame.kind;
  const level = readHeadingAliasLevel(alias);
  const type = level ? 'heading' : alias;
  const list = resolveListKind(t);
  if (list) {
    return withDepth(s, p, t, () =>
      slateList(s, raw, p, list, indent + 1, visit, walk)
    );
  }
  if (MEDIA_ELEMENT_RE.test(type)) {
    return slateMedia(s, type, raw, p, t, kids, walk);
  }
  if (type === 'table') return slateTable(frame);
  if (!Object.hasOwn(slateKeys, type)) {
    return fallbackBlocks(s, t, p, children(indent, inline), id);
  }
  warnSlateKeys(s, raw, p, t, slateKeys[type]);
  const str = (key: string) => optionalString(s, raw[key], `${p}.${key}`, t);
  const bool = (key: string) => readBool(s, raw[key], `${p}.${key}`, t);
  const readDepth = () => readIndent(s, raw.indent, `${p}.indent`, t);
  const body = (props: Fields, keys?: Record<string, string>) => [
    emit(type, props, children(indent, true), keys),
  ];
  switch (type) {
    case 'heading':
    case 'paragraph': {
      const textAlign = raw.textAlign ?? raw.align;
      const keys = { textAlign: pickKey(raw, 'textAlign', 'align') };
      if (type === 'heading') {
        return body({ id, level: level ?? raw.level ?? 1, textAlign }, keys);
      }
      const kind = raw.listType;
      const listType =
        kind === 'bulleted' || kind === 'numbered' || kind === 'task'
          ? kind
          : undefined;
      if (kind != null && !listType) dropProp(s, `${p}.listType`, t);
      const depth = readDepth();
      return body(
        {
          checked: bool('checked'),
          id,
          indent: depth,
          listStart: readSpanOrStart(s, raw.listStart, `${p}.listStart`, t),
          listType,
          textAlign,
        },
        keys
      );
    }
    case 'check-list-item': {
      const props = {
        checked: bool('checked') ?? false,
        id,
        indent: readDepth() ?? indent + 1,
        listType: 'task',
      };
      return [emit('paragraph', props, children(indent, true))];
    }
    case 'link': {
      return body(
        { id, target: str('target'), url: raw.url ?? raw.href },
        { url: pickKey(raw, 'url', 'href') }
      );
    }
    case 'blockquote':
    case 'callout': {
      const props =
        type === 'callout'
          ? {
              backgroundColor: raw.backgroundColor,
              icon: str('icon'),
              id,
              variant: str('variant'),
            }
          : { id };
      return [emit(type, props, children(0, hasInlineSibling(kids)))];
    }
    case 'details': {
      return [emit(type, { id, open: bool('open') }, children())];
    }
    case 'summary': {
      const n = positive(raw.level, true);
      if (raw.level != null && (!n || n > 6)) dropProp(s, `${p}.level`, t);
      return [
        emit(
          type,
          { id, level: n && n <= 6 ? n : undefined },
          children(0, true)
        ),
      ];
    }
    case 'codeBlock': {
      const language = str(pickKey(raw, 'language', 'lang'));
      return [
        emit(type, { id, language }, [
          { text: extractSlateCodeText(s, kids, cp, t) },
        ]),
      ];
    }
    default: {
      checkEmpty(s, kids, cp, t, true);
      if (type === 'horizontalRule') return [emit(type, { id })];
      if (type === 'mention') {
        const label = firstString(s, raw, p, t, 'label', 'character');
        const ref =
          firstString(s, raw, p, t, 'ref', 'character', 'value') ??
          nonEmpty(id);
        return mention(s, p, t, ref, label, id);
      }
      const key = pickKey(raw, 'latex', 'texExpression', 'tex');
      return [
        emit(type, { id, latex: readString(s, raw[key], `${p}.${key}`, t) }),
      ];
    }
  }
}

const slate: Dialect = {
  typeMap: SLATE_TYPE_ALIASES,
  defaultType: 'paragraph',
  markMap: SLATE_CSS_MAP,
  childKey: 'children',
  trimEmpty: true,
  root(input) {
    if (Array.isArray(input)) return { nodes: input, path: '$' };
    if (isRecord(input) && Array.isArray(input.children)) {
      return {
        nodes: input.children,
        path: '$.children',
        check: (s) => checkKeys(s, input, '$', 'slate', 'children'),
      };
    }
    return undefined;
  },
  leaf(s, node, p) {
    if (isTextNode(node)) {
      countNode(s, p, 'text');
      return [{ ...readTextMarks(s, node, p), text: node.text }];
    }
    return undefined;
  },
  convert: slateNode,
};
/** Import a Slate JSON document (`Descendant[]` or `{ children }`) into canonical Plate v54 format. */
export function importSlate(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  return importDialect('slate', input, options, slate);
}
