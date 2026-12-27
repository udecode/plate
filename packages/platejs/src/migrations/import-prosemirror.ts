import type { Descendant } from '../core/types';
import {
  IMPORT_META,
  mapNodes,
  sourceText,
  element,
  mention,
  dropProp,
  listBlocks,
  countNode,
  isRecord,
  pickKey,
  readArray,
  readBool,
  optionalString,
  readWidth,
  readSpanOrStart,
  readString,
  readWidthEntry,
  diagnose,
  checkEmpty,
  checkKeys,
  warnUnsafeRel,
  withDepth,
} from './import-core.internal';
import { customMarkFor, dispatchNode } from './import-custom-mappers.internal';
import { applyStandardMark } from './import-marks.internal';
import {
  collapsible,
  importDialect,
  importTable,
  type Frame,
  type Dialect,
} from './import-pipeline.internal';
import type {
  ImportExternalDocumentOptions,
  ImportExternalDocumentResult,
  ImportState,
  Fields,
} from './import-types.internal';

const PM_LIST_ITEM_RE = /^(?:li|listItem|list_item|taskItem|task_item)$/u;
const PM_ROW_RE = /^(?:tableRow|table_row|tr)$/u;
const PM_CELL_RE = /^(?:tableCell|tableHeader|table_cell|table_header|td|th)$/u;

const PM_TYPE_ALIASES: Readonly<Record<string, string>> = {
  bullet_list: 'bulletList',
  code_block: 'codeBlock',
  hard_break: 'hardBreak',
  horizontal_rule: 'horizontalRule',
  ordered_list: 'orderedList',
};

const resolvePmAlias = (type: string): string =>
  Object.hasOwn(PM_TYPE_ALIASES, type) ? PM_TYPE_ALIASES[type] : type;

const readPmAttrs = (
  s: ImportState,
  node: Fields,
  path: string,
  t: string,
  allowedKeys?: string
): Fields => {
  if (node.attrs == null) return {};
  if (!isRecord(node.attrs)) {
    dropProp(s, `${path}.attrs`, t);
    return {};
  }
  if (allowedKeys !== undefined) {
    checkKeys(s, node.attrs, `${path}.attrs`, t, allowedKeys);
  }
  return node.attrs;
};

const dropNodeMarks = (
  s: ImportState,
  rawNode: Fields,
  path: string,
  t: string
): void => {
  if (!Array.isArray(rawNode.marks) || rawNode.marks.length === 0) return;
  for (let i = 0; i < rawNode.marks.length; i += 1) {
    const mark = rawNode.marks[i];
    const mt = isRecord(mark) && typeof mark.type === 'string' ? mark.type : t;
    diagnose(s, 'dropped-mark', `${path}.marks[${i}]`, mt);
  }
};

const pmCode = (
  s: ImportState,
  rawNode: Fields,
  path: string,
  t: string,
  kids: readonly unknown[]
): Descendant[] => {
  const childrenPath = `${path}.content`;
  const attrs = readPmAttrs(s, rawNode, path, t, 'language params');
  const langKey = pickKey(attrs, 'language', 'params');
  const codeText = kids
    .map((child, childIndex) => {
      const childPath = `${childrenPath}[${childIndex}]`;
      if (!isRecord(child)) {
        diagnose(s, 'unsupported-node', childPath, 'unknown');
        return '';
      }
      const source = typeof child.type === 'string' ? child.type : 'unknown';
      countNode(s, childPath, source);
      if (Array.isArray(child.marks) && child.marks.length > 0) {
        diagnose(s, 'dropped-mark', `${childPath}.marks`, t);
      }
      const childType = resolvePmAlias(source);
      if (childType === 'hardBreak') {
        checkKeys(s, child, childPath, source, 'attrs marks type');
        return '\n';
      }
      if (childType === 'text') {
        checkKeys(s, child, childPath, source, 'attrs marks text type');
        readPmAttrs(s, child, childPath, source, '');
        return readString(s, child.text, `${childPath}.text`, source);
      }
      diagnose(s, 'fallback-block', childPath, source);
      return sourceText(child, 'content');
    })
    .join('');

  return [
    element(
      'codeBlock',
      path,
      t,
      {
        language: optionalString(
          s,
          attrs[langKey],
          `${path}.attrs.${langKey}`,
          t
        ),
      },
      [{ text: codeText }]
    ),
  ];
};

function pmList({ s, p, raw, t, kids, indent, cp, walk }: Frame, type: string) {
  const numbered = type === 'orderedList';
  const attrs = readPmAttrs(
    s,
    raw,
    p,
    t,
    numbered ? 'order start tight' : 'tight'
  );
  readBool(s, attrs.tight, `${p}.attrs.tight`, t);
  const k = pickKey(attrs, 'start', 'order');
  let listStart = numbered
    ? readSpanOrStart(s, attrs[k], `${p}.attrs.${k}`, t)
    : undefined;
  const depth = indent + 1;
  return withDepth(s, p, t, () =>
    mapNodes(kids, cp, (node, ip) => {
      const path = `${ip}.content`;
      const convert = (nodes: readonly unknown[]) => walk(nodes, path, depth);
      return dispatchNode(
        s,
        node,
        ip,
        (nodes, _item, it) => withDepth(s, ip, it, () => convert(nodes)),
        (item, it) => {
          if (!PM_LIST_ITEM_RE.test(it)) diagnose(s, 'fallback-block', ip, it);
          checkPart(s, item, ip, it);
          const nested = readArray(s, item.content, path, it);
          const task = type === 'taskList' || it === 'taskItem';
          const a = readPmAttrs(s, item, ip, it, task ? 'checked' : '');
          const checked = task
            ? (readBool(s, a.checked, `${ip}.attrs.checked`, it) ?? false)
            : undefined;
          const listType = task ? 'task' : numbered ? 'numbered' : 'bulleted';
          const result = listBlocks(
            s,
            convert(nested),
            { checked, indent: depth, listStart, listType },
            ip,
            it
          );
          if (result.consumedStart) listStart = undefined;
          return result.blocks;
        }
      );
    })
  );
}

function checkPart(s: ImportState, node: Fields, p: string, t: string) {
  checkKeys(s, node, p, t, 'attrs content marks type');
  dropNodeMarks(s, node, p, t);
}

function pmTable(frame: Frame) {
  const { s, raw, p, t } = frame;
  readPmAttrs(s, raw, p, t, '');
  return importTable(frame, {
    row(node, path, type) {
      if (!PM_ROW_RE.test(type)) return undefined;
      checkPart(s, node, path, type);
      readPmAttrs(s, node, path, type, '');
      readArray(s, node.content, `${path}.content`, type);
      return {};
    },
    cell(node, path, type, _kids, widths) {
      if (!PM_CELL_RE.test(type)) diagnose(s, 'fallback-block', path, type);
      checkPart(s, node, path, type);
      readArray(s, node.content, `${path}.content`, type);
      const a = readPmAttrs(
        s,
        node,
        path,
        type,
        'backgroundColor colspan colwidth rowspan'
      );
      const key = (name: string) => `${path}.attrs.${name}`;
      const colSpan = readSpanOrStart(s, a.colspan, key('colspan'), type);
      const rowSpan = readSpanOrStart(s, a.rowspan, key('rowspan'), type);
      const count = colSpan ?? 1;
      const cw = a.colwidth;
      if (cw != null && (!Array.isArray(cw) || cw.length > count)) {
        dropProp(s, key('colwidth'), type);
      }
      for (let i = 0; i < count; i++) {
        widths.push(
          Array.isArray(cw)
            ? readWidthEntry(s, cw[i], key(`colwidth[${i}]`), type, true)
            : null
        );
      }
      return {
        backgroundColor: a.backgroundColor,
        colSpan,
        header: /header$/iu.test(type) ? true : undefined,
        rowSpan,
      };
    },
    cellKeys: () => ({ backgroundColor: 'attrs.backgroundColor' }),
  });
}
const TEXT_STYLE_KEYS = [
  'color',
  'backgroundColor',
  'fontFamily',
  'fontSize',
] as const;
const BUILTIN_PM_BLOCK_RE =
  /^(?:blockquote|bulletList|codeBlock|heading|horizontalRule|image|orderedList|paragraph|table|taskList)$/u;

const readPmMarks = (s: ImportState, rawMarks: unknown, path: string) => {
  const marks: Fields = { [IMPORT_META]: [path, 'text'] };
  let linkMark: { href: unknown; path: string; target?: string } | undefined;

  if (rawMarks != null && !Array.isArray(rawMarks)) {
    diagnose(s, 'dropped-mark', `${path}.marks`, 'text');
  } else if (Array.isArray(rawMarks)) {
    for (let index = 0; index < rawMarks.length; index += 1) {
      const mark = rawMarks[index];
      const mp = `${path}.marks[${index}]`;
      if (!isRecord(mark) || typeof mark.type !== 'string') {
        diagnose(s, 'dropped-mark', mp, 'mark');
        continue;
      }
      const mt = mark.type;
      checkKeys(s, mark, mp, mt, 'attrs type');
      const customMark = customMarkFor(s, mt, mark, mp);
      if (customMark) {
        Object.assign(marks, customMark);
      } else if (mt === 'link') {
        const attrs = readPmAttrs(s, mark, mp, mt, 'class href rel target');
        warnUnsafeRel(s, attrs.rel, `${mp}.attrs.rel`, mt);
        if (optionalString(s, attrs.class, `${mp}.attrs.class`, mt)) {
          dropProp(s, `${mp}.attrs.class`, mt);
        }
        linkMark = {
          href: attrs.href,
          path: `${mp}.attrs`,
          target: optionalString(s, attrs.target, `${mp}.attrs.target`, mt),
        };
      } else if (mt === 'highlight') {
        const attrs = readPmAttrs(s, mark, mp, mt, 'color');
        marks.highlight = true;
        if (attrs.color != null) marks.backgroundColor = attrs.color;
      } else if (mt === 'textStyle') {
        const attrs = readPmAttrs(
          s,
          mark,
          mp,
          mt,
          'backgroundColor color fontFamily fontSize'
        );
        for (const key of TEXT_STYLE_KEYS) {
          if (attrs[key] != null) marks[key] = attrs[key];
        }
      } else if (applyStandardMark(marks, mt, s, mp)) {
        readPmAttrs(s, mark, mp, mt, '');
      } else {
        diagnose(s, 'dropped-mark', mp, mt);
      }
    }
  }
  return { linkMark, marks };
};

const pmKeys: Record<string, string> = {
  paragraph: 'textAlign',
  heading: 'level textAlign',
  blockquote: '',
  horizontalRule: '',
  image: 'alt src title width',
};
const tiptapKeys: Record<string, string> = {
  mention: 'id label mentionSuggestionChar',
  inlineMath: 'latex',
  mathematics: 'latex',
  blockMath: 'latex',
  youtube: 'src start width',
  details: 'open',
  callout: 'backgroundColor icon variant',
};
function pmNode(frame: Frame, tiptap: boolean) {
  const { s, raw, p, t, kids, cp, walk, children, emit, indent } = frame;
  const type = frame.kind;
  const text = type === 'text';
  if (text || type === 'hardBreak') {
    checkKeys(
      s,
      raw,
      p,
      t,
      text ? 'attrs marks text type' : 'attrs marks type'
    );
    readPmAttrs(s, raw, p, t, '');
    const { linkMark: link, marks } = readPmMarks(s, raw.marks, p);
    const leaf = {
      ...marks,
      text: text ? readString(s, raw.text, `${p}.text`, t) : '\n',
    };
    return [
      link
        ? element(
            'link',
            link.path,
            'link',
            { target: link.target, url: link.href },
            [leaf],
            { url: 'href' }
          )
        : leaf,
    ];
  }
  checkKeys(s, raw, p, t, 'attrs content marks text type');
  if (raw.marks != null && !Array.isArray(raw.marks)) {
    diagnose(s, 'dropped-mark', `${p}.marks`, t);
  } else dropNodeMarks(s, raw, p, t);
  if (raw.content != null && !Array.isArray(raw.content)) dropProp(s, cp, t);
  if (BUILTIN_PM_BLOCK_RE.test(type)) {
    if (raw.text != null) dropProp(s, `${p}.text`, t);
    if (type === 'codeBlock') return pmCode(s, raw, p, t, kids);
    if (type === 'table') return pmTable(frame);
    if (!Object.hasOwn(pmKeys, type)) return pmList(frame, type);
  } else if (!tiptap || !Object.hasOwn(tiptapKeys, type)) return undefined;
  if (
    /^(?:image|mention|inlineMath|mathematics|blockMath|youtube)$/u.test(type)
  ) {
    checkEmpty(s, kids, cp, t);
  }
  const attrs = readPmAttrs(s, raw, p, t, pmKeys[type] ?? tiptapKeys[type]);
  const path = `${p}.attrs.`;
  const str = (key: string) => optionalString(s, attrs[key], path + key, t);
  const dropUnless = (key: string, value: unknown) => {
    if (attrs[key] != null && attrs[key] !== value) dropProp(s, path + key, t);
  };
  switch (type) {
    case 'heading':
    case 'paragraph': {
      const heading = type === 'heading';
      return [
        emit(
          type,
          {
            level: heading ? (attrs.level ?? 1) : undefined,
            textAlign: attrs.textAlign,
          },
          walk(kids, cp, indent, true),
          heading
            ? { level: 'attrs.level', textAlign: 'attrs.textAlign' }
            : { textAlign: 'attrs.textAlign' }
        ),
      ];
    }
    case 'blockquote': {
      return [emit(type, undefined, children())];
    }
    case 'horizontalRule': {
      checkEmpty(s, kids, cp, t);
      return [emit(type)];
    }
    case 'image': {
      return [
        emit(
          type,
          {
            alt: str('alt'),
            url: attrs.src,
            width: readWidth(s, attrs.width, `${path}width`, t, true),
          },
          [{ text: readString(s, attrs.title, `${path}title`, t) }],
          { url: 'attrs.src' }
        ),
      ];
    }
    case 'mention': {
      dropUnless('mentionSuggestionChar', '@');
      const label = str('label');
      return mention(s, p, t, str('id') ?? label, label);
    }
    case 'youtube': {
      dropUnless('start', 0);
      return [
        emit(
          'mediaEmbed',
          {
            provider: 'youtube',
            url: attrs.src,
            width: readWidth(s, attrs.width, `${path}width`, t),
          },
          undefined,
          { url: 'attrs.src' }
        ),
      ];
    }
    case 'details': {
      return collapsible(frame, {
        checkPart(node, np, nt) {
          checkKeys(s, node, np, nt, 'attrs content type');
          readPmAttrs(s, node, np, nt, '');
        },
        contentType: 'detailsContent',
        open: attrs.open,
        openPath: `${path}open`,
        summaryType: 'detailsSummary',
      });
    }
    case 'callout': {
      return [
        emit(
          type,
          {
            backgroundColor: attrs.backgroundColor,
            icon: str('icon'),
            variant: str('variant'),
          },
          children(),
          { backgroundColor: 'attrs.backgroundColor' }
        ),
      ];
    }
    default: {
      return [
        emit(type === 'blockMath' ? 'equation' : 'inlineEquation', {
          latex: readString(s, attrs.latex, `${path}latex`, t),
        }),
      ];
    }
  }
}
const pm: Dialect = {
  typeMap: PM_TYPE_ALIASES,
  childKey: 'content',
  trimEmpty: true,
  root: (input) =>
    isRecord(input) &&
    input.type === 'doc' &&
    (input.content === undefined || Array.isArray(input.content))
      ? {
          nodes: input.content,
          path: '$.content',
          check: (s, format) =>
            checkKeys(s, input, '$', format, 'content type'),
        }
      : undefined,
  convert: (frame) => pmNode(frame, false),
};
const tiptap: Dialect = { ...pm, convert: (frame) => pmNode(frame, true) };
/** Import a ProseMirror JSON document (`{ type: 'doc', content }`) into canonical Plate v54 format. */
export function importProseMirror(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  return importDialect('prosemirror', input, options, pm);
}
/** Import a Tiptap JSON document (`{ type: 'doc', content }`) into canonical Plate v54 format. */
export function importTiptap(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  return importDialect('tiptap', input, options, tiptap);
}
