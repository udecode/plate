import type { Descendant } from './detached.internal';
import * as C from './import-core.internal';
import { customMarkFor, dispatchNode } from './import-custom-mappers.internal';
import { applyStandardMark } from './import-marks.internal';
import {
  type Dialect,
  type Frame,
  collapsible,
  importDialect,
  importTable,
} from './import-pipeline.internal';
import type {
  Fields,
  ImportExternalDocumentOptions,
  ImportExternalDocumentResult,
  ImportState,
} from './import-types.internal';

const PM_ALIASES: Readonly<Record<string, string>> = {
  bullet_list: 'bulletList',
  code_block: 'codeBlock',
  hard_break: 'hardBreak',
  horizontal_rule: 'horizontalRule',
  ordered_list: 'orderedList',
};
const PM_LIST_ITEM_RE = /^(?:li|listItem|list_item|taskItem|task_item)$/u;
const PM_ROW_RE = /^(?:tableRow|table_row|tr)$/u;
const PM_CELL_RE = /^(?:tableCell|tableHeader|table_cell|table_header|td|th)$/u;
const PM_BUILTIN_RE =
  /^(?:blockquote|bulletList|codeBlock|heading|horizontalRule|image|orderedList|paragraph|table|taskList)$/u;
const PM_VOID_RE =
  /^(?:blockMath|horizontalRule|image|inlineMath|mathematics|mention|youtube)$/u;

const attrsOf = (
  s: ImportState,
  node: Fields,
  p: string,
  t: string,
  keys?: string
): C.Props => {
  const rec = C.isRecord(node.attrs) ? node.attrs : {};
  if (node.attrs != null && !C.isRecord(node.attrs)) {
    C.dropProp(s, `${p}.attrs`, t);
  }
  const ap = C.propsOf(s, rec, `${p}.attrs`, t);
  if (keys !== undefined && C.isRecord(node.attrs)) ap.k(keys);
  return ap;
};

const dropMarks = (s: ImportState, node: Fields, p: string, t: string) => {
  if (!Array.isArray(node.marks) || !node.marks.length) return;
  node.marks.forEach((m, i) =>
    C.diagnose(
      s,
      'dropped-mark',
      `${p}.marks[${i}]`,
      C.isRecord(m) && typeof m.type === 'string' ? m.type : t
    )
  );
};

const checkPart = (s: ImportState, node: Fields, p: string, t: string) => {
  C.checkKeys(s, node, p, t, 'attrs content marks type');
  dropMarks(s, node, p, t);
};

const readMarks = (s: ImportState, rawMarks: unknown, p: string) => {
  const marks: Fields = { [C.IMPORT_META]: [p, 'text'] };
  let link: { href: unknown; path: string; target?: string } | undefined;
  if (rawMarks != null && !Array.isArray(rawMarks)) {
    C.diagnose(s, 'dropped-mark', `${p}.marks`, 'text');
  } else if (Array.isArray(rawMarks)) {
    rawMarks.forEach((m, i) => {
      const mp = `${p}.marks[${i}]`;
      if (!C.isRecord(m) || typeof m.type !== 'string') {
        C.diagnose(s, 'dropped-mark', mp, 'mark');
        return;
      }
      const mt = m.type;
      C.checkKeys(s, m, mp, mt, 'attrs type');
      const custom = customMarkFor(s, mt, m, mp);
      if (custom) Object.assign(marks, custom);
      else if (mt === 'link') {
        const a = attrsOf(s, m, mp, mt, 'class href rel target');
        C.warnUnsafeRel(s, a.rec.rel, `${mp}.attrs.rel`, mt);
        if (a.o('class')) a.d('class');
        link = { href: a.rec.href, path: `${mp}.attrs`, target: a.o('target') };
      } else if (mt === 'highlight') {
        const a = attrsOf(s, m, mp, mt, 'color');
        marks.highlight = true;
        if (a.rec.color != null) marks.backgroundColor = a.rec.color;
      } else if (mt === 'textStyle') {
        const a = attrsOf(
          s,
          m,
          mp,
          mt,
          'backgroundColor color fontFamily fontSize'
        );
        for (const k of [
          'color',
          'backgroundColor',
          'fontFamily',
          'fontSize',
        ]) {
          if (a.rec[k] != null) marks[k] = a.rec[k];
        }
      } else if (applyStandardMark(marks, mt, s, mp)) {
        attrsOf(s, m, mp, mt, '');
      } else C.diagnose(s, 'dropped-mark', mp, mt);
    });
  }
  return { link, marks };
};

const pmCode = ({ emit, kids, p, raw, s, t }: Frame): Descendant[] => {
  const a = attrsOf(s, raw, p, t, 'language params');
  const text = kids
    .map((c, i) => {
      const cp = `${p}.content[${i}]`;
      if (!C.isRecord(c)) {
        C.diagnose(s, 'unsupported-node', cp, 'unknown');
        return '';
      }
      const src = typeof c.type === 'string' ? c.type : 'unknown';
      C.countNode(s, cp, src);
      if (Array.isArray(c.marks) && c.marks.length) {
        C.diagnose(s, 'dropped-mark', `${cp}.marks`, t);
      }
      const ct = Object.hasOwn(PM_ALIASES, src) ? PM_ALIASES[src] : src;
      if (ct === 'hardBreak') {
        C.checkKeys(s, c, cp, src, 'attrs marks type');
        return '\n';
      }
      if (ct === 'text') {
        C.checkKeys(s, c, cp, src, 'attrs marks text type');
        attrsOf(s, c, cp, src, '');
        return C.readString(s, c.text, `${cp}.text`, src);
      }
      C.diagnose(s, 'fallback-block', cp, src);
      return C.sourceText(c, 'content');
    })
    .join('');
  return [
    emit(
      'codeBlock',
      { language: a.o(C.pickKey(a.rec, 'language', 'params')) },
      [{ text }]
    ),
  ];
};

const pmList = (
  { cp, indent, kids, p, raw, s, t, walk }: Frame,
  type: string
) => {
  const numbered = type === 'orderedList';
  const a = attrsOf(s, raw, p, t, numbered ? 'order start tight' : 'tight');
  a.b('tight');
  let listStart = numbered
    ? a.n(C.pickKey(a.rec, 'start', 'order'))
    : undefined;
  const depth = indent + 1;
  return C.withDepth(s, p, t, () =>
    C.mapNodes(kids, cp, (node, ip) => {
      const path = `${ip}.content`;
      return dispatchNode(
        s,
        node,
        ip,
        (nodes, _item, it) =>
          C.withDepth(s, ip, it, () => walk(nodes, path, depth)),
        (item, it) => {
          if (!PM_LIST_ITEM_RE.test(it)) {
            C.diagnose(s, 'fallback-block', ip, it);
          }
          checkPart(s, item, ip, it);
          const task = type === 'taskList' || it === 'taskItem';
          const ia = attrsOf(s, item, ip, it, task ? 'checked' : '');
          const res = C.listBlocks(
            s,
            walk(C.readArray(s, item.content, path, it), path, depth),
            {
              checked: task ? (ia.b('checked') ?? false) : undefined,
              indent: depth,
              listStart,
              listType: task ? 'task' : numbered ? 'numbered' : 'bulleted',
            },
            ip,
            it
          );
          if (res.consumedStart) listStart = undefined;
          return res.blocks;
        }
      );
    })
  );
};

const pmTable = (frame: Frame) => {
  const { p, raw, s, t } = frame;
  attrsOf(s, raw, p, t, '');
  return importTable(frame, {
    cell(node, path, type, _kids, widths) {
      if (!PM_CELL_RE.test(type)) C.diagnose(s, 'fallback-block', path, type);
      checkPart(s, node, path, type);
      C.readArray(s, node.content, `${path}.content`, type);
      const a = attrsOf(
        s,
        node,
        path,
        type,
        'backgroundColor colspan colwidth rowspan'
      );
      const colSpan = a.n('colspan');
      const count = colSpan ?? 1;
      const cw = a.rec.colwidth;
      if (cw != null && (!Array.isArray(cw) || cw.length > count)) {
        a.d('colwidth');
      }
      for (let i = 0; i < count; i += 1) {
        widths.push(
          Array.isArray(cw)
            ? C.readWidthEntry(s, cw[i], `${a.p}.colwidth[${i}]`, type, true)
            : null
        );
      }
      return {
        backgroundColor: a.rec.backgroundColor,
        colSpan,
        header: /header$/iu.test(type) ? true : undefined,
        rowSpan: a.n('rowspan'),
      };
    },
    cellKeys: () => ({ backgroundColor: 'attrs.backgroundColor' }),
    row(node, path, type) {
      if (!PM_ROW_RE.test(type)) return undefined;
      checkPart(s, node, path, type);
      attrsOf(s, node, path, type, '');
      C.readArray(s, node.content, `${path}.content`, type);
      return {};
    },
  });
};

type PmHandler = (f: Frame, a: C.Props) => Descendant[];
const PM_KEYS: Readonly<Record<string, string>> = {
  blockquote: '',
  heading: 'level textAlign',
  horizontalRule: '',
  image: 'alt src title width',
  paragraph: 'textAlign',
};
const TIPTAP_KEYS: Readonly<Record<string, string>> = {
  blockMath: 'latex',
  callout: 'backgroundColor icon variant',
  details: 'open',
  inlineMath: 'latex',
  mathematics: 'latex',
  mention: 'id label mentionSuggestionChar',
  youtube: 'src start width',
};
const TIPTAP_HANDLERS: Readonly<Record<string, PmHandler>> = {
  blockMath: ({ emit }, a) => [emit('equation', { latex: a.s('latex') })],
  callout: ({ children, emit }, a) => [
    emit(
      'callout',
      {
        backgroundColor: a.rec.backgroundColor,
        icon: a.o('icon'),
        variant: a.o('variant'),
      },
      children(),
      { backgroundColor: 'attrs.backgroundColor' }
    ),
  ],
  details: (f, a) =>
    collapsible(f, {
      checkPart(node, np, nt) {
        C.checkKeys(f.s, node, np, nt, 'attrs content type');
        attrsOf(f.s, node, np, nt, '');
      },
      contentType: 'detailsContent',
      open: a.rec.open,
      openPath: `${a.p}.open`,
      summaryType: 'detailsSummary',
    }),
  inlineMath: ({ emit }, a) => [
    emit('inlineEquation', { latex: a.s('latex') }),
  ],
  mathematics: ({ emit }, a) => [
    emit('inlineEquation', { latex: a.s('latex') }),
  ],
  mention({ p, s, t }, a) {
    const ch = a.rec.mentionSuggestionChar;
    if (ch != null && ch !== '@') a.d('mentionSuggestionChar');
    const label = a.o('label');
    return C.mention(s, p, t, a.o('id') ?? label, label);
  },
  youtube({ emit }, a) {
    if (a.rec.start != null && a.rec.start !== 0) a.d('start');
    return [
      emit(
        'mediaEmbed',
        { provider: 'youtube', url: a.rec.src, width: a.w('width') },
        undefined,
        { url: 'attrs.src' }
      ),
    ];
  },
};

function convertPm(
  frame: Frame,
  extKeys?: Readonly<Record<string, string>>,
  extHandlers?: Readonly<Record<string, PmHandler>>
): Descendant[] | undefined {
  const {
    children,
    cp,
    emit,
    indent,
    kids,
    kind: type,
    p,
    r,
    raw,
    s,
    t,
    walk,
  } = frame;
  if (type === 'text' || type === 'hardBreak') {
    const isText = type === 'text';
    r.k(isText ? 'attrs marks text type' : 'attrs marks type');
    attrsOf(s, raw, p, t, '');
    const { link, marks } = readMarks(s, raw.marks, p);
    const leaf = { ...marks, text: isText ? r.s('text') : '\n' };
    return [
      link
        ? C.element(
            'link',
            link.path,
            'link',
            { target: link.target, url: link.href },
            [leaf],
            {
              url: 'href',
            }
          )
        : leaf,
    ];
  }
  r.k('attrs content marks text type');
  if (raw.marks != null && !Array.isArray(raw.marks)) {
    C.diagnose(s, 'dropped-mark', `${p}.marks`, t);
  } else dropMarks(s, raw, p, t);
  if (raw.content != null && !Array.isArray(raw.content)) r.d('content');

  if (PM_BUILTIN_RE.test(type)) {
    if (raw.text != null) r.d('text');
    if (type === 'codeBlock') return pmCode(frame);
    if (type === 'table') return pmTable(frame);
    if (!Object.hasOwn(PM_KEYS, type)) return pmList(frame, type);
  } else if (!extKeys || !Object.hasOwn(extKeys, type)) return undefined;

  if (PM_VOID_RE.test(type)) C.checkEmpty(s, kids, cp, t);
  const a = attrsOf(s, raw, p, t, PM_KEYS[type] ?? extKeys?.[type]);
  if (type === 'heading' || type === 'paragraph') {
    const h = type === 'heading';
    return [
      emit(
        type,
        {
          level: h ? (a.rec.level ?? 1) : undefined,
          textAlign: a.rec.textAlign,
        },
        walk(kids, cp, indent, true),
        h
          ? { level: 'attrs.level', textAlign: 'attrs.textAlign' }
          : { textAlign: 'attrs.textAlign' }
      ),
    ];
  }
  if (type === 'blockquote') return [emit(type, undefined, children())];
  if (type === 'horizontalRule') return [emit(type)];
  if (type === 'image') {
    return [
      emit(
        type,
        { alt: a.o('alt'), url: a.rec.src, width: a.w('width', true) },
        [{ text: a.s('title') }],
        { url: 'attrs.src' }
      ),
    ];
  }
  return extHandlers?.[type]?.(frame, a);
}

const pmRoot: Dialect['root'] = (input) =>
  C.isRecord(input) &&
  input.type === 'doc' &&
  (input.content === undefined || Array.isArray(input.content))
    ? {
        check: (s, fmt) => C.checkKeys(s, input, '$', fmt, 'content type'),
        nodes: input.content,
        path: '$.content',
      }
    : undefined;
const pm: Dialect = {
  childKey: 'content',
  convert: (f) => convertPm(f),
  root: pmRoot,
  trimEmpty: true,
  typeMap: PM_ALIASES,
};
const tiptap: Dialect = {
  childKey: 'content',
  convert: (f) => convertPm(f, TIPTAP_KEYS, TIPTAP_HANDLERS),
  root: pmRoot,
  trimEmpty: true,
  typeMap: PM_ALIASES,
};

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
