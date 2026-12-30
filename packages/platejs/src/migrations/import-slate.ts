import type { ElementNode } from '../core/types';
import type { Descendant } from './detached.internal';
import * as C from './import-core.internal';
import { dispatchNode } from './import-custom-mappers.internal';
import { readTextMarks } from './import-marks.internal';
import {
  type Dialect,
  type Frame,
  importDialect,
  importTable,
} from './import-pipeline.internal';
import type {
  Fields,
  ImportExternalDocumentOptions,
  ImportExternalDocumentResult,
  ImportState,
} from './import-types.internal';

type S = ImportState;
type R = Fields;
type ConvertNode = (
  raw: unknown,
  path: string,
  indent: number,
  inline?: boolean
) => Descendant[];
type ConvertNodes = (
  nodes: readonly unknown[],
  path: string,
  indent: number,
  inline?: boolean
) => Descendant[];

const SLATE_ALIASES: Readonly<Record<string, string>> = {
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
const LIST_KINDS: Readonly<Record<string, 'bulleted' | 'numbered' | 'task'>> = {
  'bulleted-list': 'bulleted',
  'check-list': 'task',
  'numbered-list': 'numbered',
  ol: 'numbered',
  'ordered-list': 'numbered',
  'task-list': 'task',
  tl: 'task',
  ul: 'bulleted',
};
const SLATE_CSS: Readonly<Record<string, string>> = {
  background: 'backgroundColor',
  backgroundColor: 'backgroundColor',
  color: 'color',
  fontFamily: 'fontFamily',
  fontSize: 'fontSize',
};
const TABLE_SECTION_RE = /^t(?:body|foot|head)$/u;
const LIC_RE = /^(?:lic|p|paragraph)$/u;
const SLATE_INLINE_RE = /^(?:a|inline-equation|inlineEquation|link|mention)$/u;
const MEDIA_RE = /^(?:audio|file|image|mediaEmbed|video)$/u;
const HEADING_WORDS = 'one two three four five six'.split(' ');
const HEADING_ALIAS_RE = /^(?:h([1-6])|heading-([a-z]+))$/u;

const warnKeys = (r: C.Props, extra = '') => r.k(`children id type ${extra}`);
const hasInlineSibling = (raw: readonly unknown[]) =>
  raw.some(
    (c) =>
      C.isRecord(c) &&
      ((typeof c.text === 'string' && !Array.isArray(c.children)) ||
        (typeof c.type === 'string' && SLATE_INLINE_RE.test(c.type)))
  );
const hasMarksOrLinks = (nodes: readonly Descendant[]): boolean =>
  nodes.some((n) =>
    C.isTextNode(n)
      ? Object.keys(n).some(
          (k) => k !== 'text' && n[k] !== undefined && n[k] !== false
        )
      : C.isElementNode(n) &&
        (n.type !== 'paragraph' || hasMarksOrLinks(n.children))
  );
const readHeadingLevel = (type: string): number | undefined => {
  const m = HEADING_ALIAS_RE.exec(type);
  return m
    ? m[1]
      ? Number(m[1])
      : HEADING_WORDS.indexOf(m[2]) + 1 || undefined
    : undefined;
};

const extractCodeText = (
  s: S,
  raw: readonly unknown[],
  p: string,
  t: string
): string => {
  const lines: string[] = [];
  let cur = '';
  raw.forEach((child, i) => {
    const cp = `${p}[${i}]`;
    if (!C.isRecord(child)) {
      C.diagnose(s, 'unsupported-node', cp, 'unknown');
      return;
    }
    if (typeof child.text === 'string' && !Array.isArray(child.children)) {
      if (
        Object.keys(child).some(
          (k) => k !== 'text' && child[k] !== undefined && child[k] !== false
        )
      ) {
        C.diagnose(s, 'dropped-mark', cp, t);
      }
      cur += child.text;
    } else if (Array.isArray(child.children)) {
      C.checkKeys(
        s,
        child,
        cp,
        typeof child.type === 'string' ? child.type : 'code-line',
        'children id type'
      );
      if (cur) {
        lines.push(cur);
        cur = '';
      }
      lines.push(extractCodeText(s, child.children, `${cp}.children`, t));
    } else C.diagnose(s, 'unsupported-node', cp, t);
  });
  if (cur) lines.push(cur);
  return lines.join('\n');
};

const slateList = (
  s: S,
  rawList: R,
  p: string,
  listType: 'bulleted' | 'numbered' | 'task',
  indent: number,
  convertNode: ConvertNode,
  convertNodes: ConvertNodes
): Descendant[] => {
  const lt = typeof rawList.type === 'string' ? rawList.type : 'list';
  const lr = C.propsOf(s, rawList, p, lt);
  warnKeys(lr, 'listStart start');
  if (C.nonEmpty(rawList.id) !== undefined) lr.d('id');
  const sk = C.pickKey(rawList, 'start', 'listStart');
  let listStart = listType === 'numbered' ? lr.n(sk) : undefined;
  if (listType !== 'numbered' && rawList[sk] != null && rawList[sk] !== 1) {
    lr.d(sk);
  }

  return (Array.isArray(rawList.children) ? rawList.children : []).flatMap(
    (rawItemInput, i) => {
      const ip = `${p}.children[${i}]`;
      return dispatchNode(
        s,
        rawItemInput,
        ip,
        (nodes, _rec, it) =>
          C.withDepth(s, ip, it, () =>
            convertNodes(nodes, `${ip}.children`, indent)
          ),
        (rawItem, it) => {
          const ir = C.propsOf(s, rawItem, ip, it);
          warnKeys(ir, 'checked');
          const checkedProp = ir.b('checked');
          const isTask =
            listType === 'task' ||
            (Object.hasOwn(SLATE_ALIASES, it) ? SLATE_ALIASES[it] : it) ===
              'check-list-item' ||
            checkedProp !== undefined;
          const blocks: ElementNode[] = [];
          let run: Descendant[] = [];
          let usedId = false;
          const hasId = C.nonEmpty(rawItem.id) !== undefined;
          const takeId = () => {
            if (!usedId && hasId) {
              usedId = true;
              return rawItem.id;
            }
            return undefined;
          };
          const flush = () => {
            if (!run.length) return;
            blocks.push(
              C.element(
                'paragraph',
                ip,
                it,
                blocks.length ? undefined : { id: takeId() },
                run
              ) as ElementNode
            );
            run = [];
          };
          (rawItem.children as unknown[]).forEach((child, ci) => {
            const cp = `${ip}.children[${ci}]`;
            const subKind =
              C.isRecord(child) &&
              typeof child.type === 'string' &&
              Object.hasOwn(LIST_KINDS, child.type)
                ? LIST_KINDS[child.type]
                : undefined;
            if (subKind) {
              flush();
              const sub = C.withDepth(s, cp, (child as R).type as string, () =>
                slateList(
                  s,
                  child as R,
                  cp,
                  subKind,
                  indent + 1,
                  convertNode,
                  convertNodes
                )
              );
              for (const b of sub) if (C.isBlockElement(b, s)) blocks.push(b);
            } else if (
              C.isRecord(child) &&
              Array.isArray(child.children) &&
              typeof child.type === 'string' &&
              LIC_RE.test(child.type)
            ) {
              flush();
              C.checkKeys(
                s,
                child,
                cp,
                child.type,
                'children id type align textAlign'
              );
              const id =
                C.nonEmpty(child.id) !== undefined
                  ? child.id
                  : blocks.length
                    ? undefined
                    : takeId();
              blocks.push(
                C.element(
                  'paragraph',
                  cp,
                  child.type,
                  { id, textAlign: child.textAlign ?? child.align },
                  convertNodes(child.children, `${cp}.children`, indent, true),
                  { textAlign: C.pickKey(child, 'textAlign', 'align') }
                ) as ElementNode
              );
            } else {
              for (const out of convertNode(child, cp, indent)) {
                if (C.isBlockElement(out, s)) {
                  flush();
                  if (
                    !blocks.length &&
                    out.id === undefined &&
                    hasId &&
                    !usedId
                  ) {
                    usedId = true;
                    blocks.push({ ...out, id: rawItem.id } as ElementNode);
                  } else blocks.push(out);
                } else run.push(out);
              }
            }
          });
          flush();
          const res = C.listBlocks(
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
                C.element('paragraph', ip, it, { id: takeId() }) as ElementNode,
            }
          );
          if (hasId && !usedId) ir.d('id');
          if (res.consumedStart) listStart = undefined;
          return res.blocks;
        },
        {
          defaultType: 'list-item',
          requireChildrenArray: true,
          unknownType: 'list-item',
        }
      );
    }
  );
};

const SLATE_KEYS: Readonly<Record<string, string>> = {
  blockquote: '',
  callout: 'backgroundColor icon variant',
  'check-list-item': 'checked indent',
  codeBlock: 'lang language',
  details: 'open',
  equation: 'latex tex texExpression',
  heading: 'align level textAlign',
  horizontalRule: '',
  inlineEquation: 'latex tex texExpression',
  link: 'href target url',
  mention: 'character label ref value',
  paragraph: 'align checked indent listStart listType textAlign',
  summary: 'level',
};

function slateNode(frame: Frame): Descendant[] {
  const {
    children,
    cp,
    emit,
    indent,
    inline,
    kids,
    p,
    r,
    raw,
    s,
    t,
    visit,
    walk,
  } = frame;
  const { id } = raw;
  const level = readHeadingLevel(frame.kind);
  const type = level ? 'heading' : frame.kind;

  if (Object.hasOwn(LIST_KINDS, t)) {
    return C.withDepth(s, p, t, () =>
      slateList(s, raw, p, LIST_KINDS[t], indent + 1, visit, walk)
    );
  }
  if (MEDIA_RE.test(type)) {
    warnKeys(r, 'alt caption name provider src url width');
    const cap = raw.caption;
    if (cap !== undefined || type !== 'image') {
      C.checkEmpty(s, kids, cp, t, true);
    }
    const readCap = (nodes: readonly unknown[], capPath: string) => {
      const capNodes = walk(nodes, capPath, 0, true);
      if (hasMarksOrLinks(capNodes)) C.diagnose(s, 'dropped-mark', capPath, t);
      return C.plainText(capNodes, s);
    };
    let captionText = '';
    if (typeof cap === 'string') captionText = cap;
    else if (Array.isArray(cap)) captionText = readCap(cap, `${p}.caption`);
    else if (cap != null) r.d('caption');
    else if (type === 'image') {
      captionText = C.withDepth(s, p, t, () => readCap(kids, cp));
    }
    return [
      emit(
        type,
        {
          alt: r.o('alt'),
          id,
          name: r.o('name'),
          provider: r.o('provider'),
          url: raw.url ?? raw.src,
          width: r.w('width', true),
        },
        [{ text: captionText }],
        { url: C.pickKey(raw, 'url', 'src') }
      ),
    ];
  }
  if (type === 'table') {
    warnKeys(r, 'colSizes columnWidths');
    return importTable(frame, {
      cell(node, path, ct) {
        const cr = C.propsOf(s, node, path, ct);
        warnKeys(
          cr,
          'background backgroundColor colSpan colspan header rowSpan rowspan'
        );
        const header = cr.b('header');
        return {
          backgroundColor: node.backgroundColor ?? node.background,
          colSpan: cr.n(C.pickKey(node, 'colSpan', 'colspan')),
          header:
            ct === 'table-header' || ct === 'th' || header === true
              ? true
              : undefined,
          id: node.id,
          rowSpan: cr.n(C.pickKey(node, 'rowSpan', 'rowspan')),
        };
      },
      cellKeys: (node) => ({
        backgroundColor: C.pickKey(node, 'backgroundColor', 'background'),
      }),
      inline: hasInlineSibling,
      preserveId: true,
      row(node, path, rt) {
        const rr = C.propsOf(s, node, path, rt);
        warnKeys(rr, 'height size');
        return {
          height: rr.w(C.pickKey(node, 'height', 'size')),
          id: node.id,
        };
      },
      widths: () => {
        const k = C.pickKey(raw, 'columnWidths', 'colSizes');
        return C.readColumnWidths(s, raw[k], `${p}.${k}`, t, true);
      },
      wrap(node, path, wt) {
        if (!TABLE_SECTION_RE.test(wt)) return false;
        C.checkKeys(s, node, path, wt, 'children id type');
        if (C.nonEmpty(node.id) !== undefined) C.dropProp(s, `${path}.id`, wt);
        return true;
      },
    });
  }
  if (!Object.hasOwn(SLATE_KEYS, type)) {
    return C.fallbackBlocks(s, t, p, children(indent, inline), id);
  }
  warnKeys(r, SLATE_KEYS[type]);

  if (type === 'heading' || type === 'paragraph') {
    const textAlign = raw.textAlign ?? raw.align;
    const km = { textAlign: C.pickKey(raw, 'textAlign', 'align') };
    if (type === 'heading') {
      return [
        emit(
          type,
          { id, level: level ?? raw.level ?? 1, textAlign },
          children(indent, true),
          km
        ),
      ];
    }
    const kind = raw.listType;
    const listType =
      kind === 'bulleted' || kind === 'numbered' || kind === 'task'
        ? kind
        : undefined;
    if (kind != null && !listType) r.d('listType');
    return [
      emit(
        type,
        {
          checked: r.b('checked'),
          id,
          indent: C.readIndent(s, raw.indent, `${p}.indent`, t),
          listStart: r.n('listStart'),
          listType,
          textAlign,
        },
        children(indent, true),
        km
      ),
    ];
  }
  if (type === 'check-list-item') {
    return [
      emit(
        'paragraph',
        {
          checked: r.b('checked') ?? false,
          id,
          indent: C.readIndent(s, raw.indent, `${p}.indent`, t) ?? indent + 1,
          listType: 'task',
        },
        children(indent, true)
      ),
    ];
  }
  if (type === 'link') {
    return [
      emit(
        type,
        { id, target: r.o('target'), url: raw.url ?? raw.href },
        children(indent, true),
        {
          url: C.pickKey(raw, 'url', 'href'),
        }
      ),
    ];
  }
  if (type === 'blockquote' || type === 'callout') {
    const props =
      type === 'callout'
        ? {
            backgroundColor: raw.backgroundColor,
            icon: r.o('icon'),
            id,
            variant: r.o('variant'),
          }
        : { id };
    return [emit(type, props, children(0, hasInlineSibling(kids)))];
  }
  if (type === 'details') {
    return [emit(type, { id, open: r.b('open') }, children())];
  }
  if (type === 'summary') {
    const n = C.positive(raw.level, true);
    if (raw.level != null && (!n || n > 6)) r.d('level');
    return [
      emit(type, { id, level: n && n <= 6 ? n : undefined }, children(0, true)),
    ];
  }
  if (type === 'codeBlock') {
    return [
      emit(type, { id, language: r.o(C.pickKey(raw, 'language', 'lang')) }, [
        { text: extractCodeText(s, kids, cp, t) },
      ]),
    ];
  }
  C.checkEmpty(s, kids, cp, t, true);
  if (type === 'horizontalRule') return [emit(type, { id })];
  if (type === 'mention') {
    const label = C.firstString(s, raw, p, t, 'label', 'character');
    return C.mention(
      s,
      p,
      t,
      C.firstString(s, raw, p, t, 'ref', 'character', 'value') ??
        C.nonEmpty(id),
      label,
      id
    );
  }
  return [
    emit(type, {
      id,
      latex: r.s(C.pickKey(raw, 'latex', 'texExpression', 'tex')),
    }),
  ];
}

const slate: Dialect = {
  childKey: 'children',
  convert: slateNode,
  defaultType: 'paragraph',
  leaf(s, node, p) {
    if (!C.isTextNode(node)) return undefined;
    C.countNode(s, p, 'text');
    return [{ ...readTextMarks(s, node, p), text: node.text }];
  },
  markMap: SLATE_CSS,
  root: (input) =>
    Array.isArray(input)
      ? { nodes: input, path: '$' }
      : C.isRecord(input) && Array.isArray(input.children)
        ? {
            check: (s) => C.checkKeys(s, input, '$', 'slate', 'children'),
            nodes: input.children,
            path: '$.children',
          }
        : undefined,
  trimEmpty: true,
  typeMap: SLATE_ALIASES,
};

/** Import a Slate JSON document (`Descendant[]` or `{ children }`) into canonical Plate v54 format. */
export function importSlate(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  return importDialect('slate', input, options, slate);
}
