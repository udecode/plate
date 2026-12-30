import type { ElementNode } from '../core/types';
import type { Descendant } from './detached.internal';
import * as C from './import-core.internal';
import { customMarkFor, dispatchNode } from './import-custom-mappers.internal';
import {
  type Dialect,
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

type S = ImportState;
type R = Fields;
type ConvertInline = (nodes: unknown, path: string) => Descendant[];

const ALIGN = 'left center right justify start end'.split(' ');
const BITS =
  'bold italic strikethrough underline code subscript superscript highlight'.split(
    ' '
  );
const CSS_MAP: Readonly<Record<string, string>> = {
  'background-color': 'backgroundColor',
  color: 'color',
  'font-family': 'fontFamily',
  'font-size': 'fontSize',
};
const BASE = 'children direction format indent type version';
const TEXT_KEYS = 'detail format mode style text type version';
const CAPTION_BLOCK_RE = /^(?:heading|listitem|paragraph|quote)$/u;
const CSS_NAME_RE = /^-?[a-z][a-z0-9-]*$/u;

const alignOf = (v: unknown): unknown =>
  typeof v === 'number' ? ALIGN[v - 1] || v : v;
const isLink = (t: unknown) => t === 'link' || t === 'autolink';

const readBreak = (s: S, n: R, p: string, t: unknown): string | undefined => {
  if (t !== 'linebreak' && t !== 'tab') return undefined;
  C.checkKeys(s, n, p, t, t === 'tab' ? TEXT_KEYS : 'type version');
  return t === 'tab' ? '\t' : '\n';
};

const checkLex = (r: C.Props, keys: string, warnFI = true) => {
  r.k(keys);
  const dir = r.rec.direction;
  if (dir != null && dir !== '' && dir !== 'ltr') r.d('direction');
  if (warnFI) {
    C.checkDefaults(r.st, r.rec, r.p, r.t, ['format', 'indent'], false);
  }
};

const hasDescText = (nodes: readonly unknown[]): boolean =>
  nodes.some(
    (n) =>
      C.isRecord(n) &&
      ((typeof n.text === 'string' && n.text.length > 0) ||
        (Array.isArray(n.children) && hasDescText(n.children)))
  );

const extractCaption = (s: S, source: unknown, path: string) => {
  let hadFmt = false;
  const walk = (nodes: unknown, cp: string): string => {
    if (!Array.isArray(nodes)) return '';
    const parts: string[] = [];
    let hasBlock = false;
    nodes.forEach((n, i) => {
      const np = `${cp}[${i}]`;
      if (!C.isRecord(n)) return;
      const br = readBreak(s, n, np, n.type);
      if (br) {
        parts.push(br);
      } else if (typeof n.text === 'string') {
        C.checkKeys(s, n, np, 'text', TEXT_KEYS);
        if (
          (typeof n.format === 'number' && n.format > 0) ||
          C.nonEmpty(n.style)
        ) {
          hadFmt = true;
        }
        parts.push(n.text);
      } else if (Array.isArray(n.children)) {
        const nt = typeof n.type === 'string' ? n.type : 'caption';
        C.checkKeys(
          s,
          n,
          np,
          nt,
          `${BASE} isUnlinked rel target textFormat textStyle url`
        );
        if (typeof n.type === 'string' && CAPTION_BLOCK_RE.test(n.type)) {
          hasBlock = true;
        } else if (isLink(n.type)) hadFmt = true;
        parts.push(walk(n.children, `${np}.children`));
      } else if (isLink(n.type)) hadFmt = true;
    });
    return parts.join(hasBlock ? '\n' : '');
  };
  const text = walk(source, path);
  return { hadFmt, text };
};

const readMarks = (s: S, node: R, p: string): R => {
  const marks: R = { [C.IMPORT_META]: [p, 'text'] };
  const dropFmt = () => C.diagnose(s, 'dropped-mark', `${p}.format`, 'text');
  const dropStyle = () => C.dropProp(s, `${p}.style`, 'text');
  const mask = C.positive(node.format, true);
  if (mask) {
    for (let b = 0; b < 8; b += 1) {
      if (!(mask & (1 << b))) continue;
      const name = BITS[b];
      const custom = customMarkFor(
        s,
        name,
        { bit: 1 << b, type: name },
        `${p}.format`
      );
      if (custom) Object.assign(marks, custom);
      else if (b === 5) marks.script = 'sub';
      else if (b === 6) {
        if (marks.script === 'sub') dropFmt();
        marks.script = 'sup';
      } else marks[name] = true;
    }
    if (mask & ~255) dropFmt();
  } else if (node.format != null && node.format !== 0) dropFmt();
  if (node.style != null && typeof node.style !== 'string') dropStyle();
  const styleText = C.nonEmpty(node.style);
  if (styleText) {
    for (const decl of styleText.split(';')) {
      const col = decl.indexOf(':');
      if (col === -1 && !decl.trim()) continue;
      const prop = col > 0 ? decl.slice(0, col).trim().toLowerCase() : '';
      if (!CSS_NAME_RE.test(prop)) {
        dropStyle();
        continue;
      }
      const val = decl.slice(col + 1).trim();
      const custom = customMarkFor(
        s,
        prop,
        { property: prop, type: prop, value: val },
        `${p}.style`
      );
      if (custom) Object.assign(marks, custom);
      else if (Object.hasOwn(CSS_MAP, prop)) marks[CSS_MAP[prop]] = val;
      else dropStyle();
    }
  }
  return marks;
};

const lexicalList = (
  s: S,
  rawList: R,
  p: string,
  depth: number,
  convertInline: ConvertInline
): Descendant[] => {
  const lr = C.propsOf(s, rawList, p, 'list');
  checkLex(lr, `${BASE} listType start tag`);
  const rt = rawList.listType;
  if (rt != null && rt !== 'bullet' && rt !== 'number' && rt !== 'check') {
    lr.d('listType');
  }
  const listType =
    rt === 'number' ? 'numbered' : rt === 'check' ? 'task' : 'bulleted';
  if (listType !== 'numbered' && rawList.start != null && rawList.start !== 1) {
    lr.d('start');
  }
  let listStart = listType === 'numbered' ? lr.n('start') : undefined;

  return lr.a('children').flatMap((rawItemInput, i) => {
    const ip = `${p}.children[${i}]`;
    return dispatchNode(
      s,
      rawItemInput,
      ip,
      (nodes, _rec, it) =>
        C.withDepth(s, ip, it, () => convertInline(nodes, `${ip}.children`)),
      (rawItem, it) => {
        if (it === 'list') {
          return C.withDepth(s, ip, 'list', () =>
            lexicalList(s, rawItem, ip, depth + 1, convertInline)
          );
        }
        if (it !== 'listitem') C.diagnose(s, 'fallback-block', ip, it);
        const ir = C.propsOf(s, rawItem, ip, it);
        checkLex(
          ir,
          `${BASE} value${listType === 'task' ? ' checked' : ''}`,
          false
        );
        const inline: unknown[] = [];
        const nested: Array<[R, string]> = [];
        ir.a('children').forEach((c, j) => {
          if (C.isRecord(c) && c.type === 'list') {
            nested.push([c, `${ip}.children[${j}]`]);
          } else inline.push(c);
        });
        const indent = Math.max(
          depth,
          (C.readIndent(s, rawItem.indent, `${ip}.indent`, it) ?? 0) + 1
        );
        const checked =
          listType === 'task' ? (ir.b('checked') ?? false) : undefined;
        const out: Descendant[] = [];
        if (inline.length || !nested.length) {
          const kids = convertInline(inline, `${ip}.children`);
          const textAlign = alignOf(rawItem.format);
          if (kids.some((c) => C.isBlockElement(c, s))) {
            let marked = false;
            const blocks = C.groupInlineRuns(
              kids,
              (c) => !C.isBlockElement(c, s),
              (run) =>
                C.element('paragraph', ip, it, { textAlign }, run, {
                  textAlign: 'format',
                }) as ElementNode
            ) as ElementNode[];
            for (const b of blocks) {
              out.push(
                C.applyList(
                  s,
                  b,
                  marked
                    ? { indent }
                    : { checked, indent, listStart, listType },
                  ip,
                  it
                )
              );
              marked = true;
              listStart = undefined;
            }
          } else {
            out.push(
              C.element(
                'paragraph',
                ip,
                it,
                { checked, indent, listStart, listType, textAlign },
                kids,
                { textAlign: 'format' }
              )
            );
            listStart = undefined;
          }
        }
        for (const [sub, sp] of nested) {
          out.push(
            ...C.withDepth(s, sp, 'list', () =>
              lexicalList(s, sub, sp, depth + 1, convertInline)
            )
          );
        }
        return out;
      }
    );
  });
};

const lexical: Dialect = {
  childKey: 'children',
  convert(frame) {
    const { children, cp, emit, kids, p, r, raw, s, t, walk } = frame;
    const convertInline: ConvertInline = (nodes, path) =>
      walk(nodes, path, 0, true);
    if (raw.children != null && !Array.isArray(raw.children)) r.d('children');

    if (t === 'text') {
      r.k(TEXT_KEYS);
      C.checkDefaults(s, raw, p, t, ['detail'], false);
      if (raw.mode != null && raw.mode !== 'normal' && raw.mode !== 0) {
        r.d('mode');
      }
      return [{ ...readMarks(s, raw, p), text: r.s('text') }];
    }
    const br = readBreak(s, raw, p, t);
    if (br) {
      if (t === 'tab') {
        C.checkDefaults(s, raw, p, t, ['format', 'style'], false);
      }
      return [{ text: br }];
    }
    if (isLink(t)) {
      checkLex(r, `${BASE} isUnlinked rel target url`);
      C.warnUnsafeRel(s, raw.rel, `${p}.rel`, t);
      if (raw.isUnlinked != null && raw.isUnlinked !== false) r.d('isUnlinked');
      return [
        emit(
          'link',
          { target: r.o('target'), url: raw.url },
          children(0, true)
        ),
      ];
    }
    if (t === 'mention') {
      r.k(`${TEXT_KEYS} mentionName ref`);
      C.checkDefaults(s, raw, p, t, ['format', 'style'], false);
      const label = r.o('text');
      return C.mention(
        s,
        p,
        t,
        r.o(C.pickKey(raw, 'mentionName', 'ref')) ?? label,
        label
      );
    }
    if (t === 'equation') {
      r.k('equation inline latex type version');
      const k = C.pickKey(raw, 'equation', 'latex');
      return [
        emit(r.b('inline') === true ? 'inlineEquation' : t, { latex: r.s(k) }),
      ];
    }
    if (t === 'image') {
      r.k('alt altText caption showCaption src type url version width');
      const cap = raw.caption;
      let captionText = '';
      if (typeof cap === 'string') captionText = cap;
      else if (
        C.isRecord(cap) &&
        C.isRecord(cap.editorState) &&
        C.isRecord(cap.editorState.root)
      ) {
        const es = cap.editorState;
        const rt = es.root as R;
        const cp0 = `${p}.caption`;
        const cp1 = `${cp0}.editorState`;
        const cp2 = `${cp1}.root`;
        C.checkKeys(s, cap, cp0, t, 'editorState');
        C.checkKeys(s, es, cp1, t, 'root');
        C.checkKeys(s, rt, cp2, t, BASE);
        const ex = extractCaption(s, rt.children, `${cp2}.children`);
        captionText = ex.text;
        if (ex.hadFmt) C.diagnose(s, 'dropped-mark', cp0, t);
      } else if (cap != null) r.d('caption');
      return [
        emit(
          t,
          {
            alt: r.o(C.pickKey(raw, 'altText', 'alt')),
            url: raw.src ?? raw.url,
            width: r.w('width'),
          },
          [{ text: captionText }],
          { url: C.pickKey(raw, 'src', 'url') }
        ),
      ];
    }
    if (t === 'paragraph' || t === 'heading') {
      const isH = t === 'heading';
      checkLex(r, isH ? `${BASE} tag` : `${BASE} textFormat textStyle`, false);
      if (isH) C.checkDefaults(s, raw, p, t, ['indent'], false);
      else {
        const hasText = hasDescText(kids);
        if (
          raw.textFormat != null &&
          raw.textFormat !== 0 &&
          (typeof raw.textFormat !== 'number' || !hasText)
        ) {
          r.d('textFormat');
        }
        if (
          raw.textStyle != null &&
          raw.textStyle !== '' &&
          (typeof raw.textStyle !== 'string' || !hasText)
        ) {
          r.d('textStyle');
        }
      }
      const level = isH
        ? typeof raw.tag === 'string'
          ? raw.tag.trim().replace(/^h/iu, '')
          : (raw.tag ?? 1)
        : undefined;
      return [
        emit(
          t,
          {
            indent: isH
              ? undefined
              : C.readIndent(s, raw.indent, `${p}.indent`, t),
            level,
            textAlign: alignOf(raw.format),
          },
          convertInline(kids, cp),
          isH ? { level: 'tag', textAlign: 'format' } : { textAlign: 'format' }
        ),
      ];
    }
    if (t === 'quote') {
      checkLex(r, BASE);
      return [emit('blockquote', undefined, convertInline(kids, cp))];
    }
    if (t === 'code') {
      checkLex(r, `${BASE} language`);
      const text = kids
        .map((c, i) => {
          const cPath = `${p}.children[${i}]`;
          if (!C.isRecord(c)) {
            C.diagnose(s, 'unsupported-node', cPath, 'unknown');
            return '';
          }
          const ct = typeof c.type === 'string' ? c.type : 'text';
          C.countNode(s, cPath, ct);
          const cbr = readBreak(s, c, cPath, ct);
          if (cbr) return cbr;
          if (typeof c.format === 'number' && c.format > 0) {
            C.diagnose(s, 'dropped-mark', `${cPath}.format`, t);
          }
          if (ct === 'text' || ct === 'code-highlight') {
            C.checkKeys(s, c, cPath, ct, `${TEXT_KEYS} highlightType`);
            return C.readString(s, c.text, `${cPath}.text`, ct);
          }
          C.diagnose(s, 'fallback-block', cPath, ct);
          return C.sourceText(c, 'children');
        })
        .join('');
      return [emit('codeBlock', { language: r.o('language') }, [{ text }])];
    }
    if (t === 'horizontalrule') {
      r.k('type version');
      return [emit('horizontalRule')];
    }
    if (t === 'list') {
      return C.withDepth(s, p, t, () =>
        lexicalList(s, raw, p, 1, convertInline)
      );
    }
    if (t === 'table') {
      checkLex(r, `${BASE} colWidths`);
      return importTable(frame, {
        cell(node, path, type) {
          if (type !== 'tablecell') C.diagnose(s, 'fallback-block', path, type);
          const cr = C.propsOf(s, node, path, type);
          checkLex(cr, `${BASE} backgroundColor colSpan headerState rowSpan`);
          cr.a('children');
          const hs = node.headerState;
          if (hs != null && typeof hs !== 'number') cr.d('headerState');
          return {
            backgroundColor: node.backgroundColor,
            colSpan: cr.n('colSpan'),
            header: typeof hs === 'number' && hs > 0 ? true : undefined,
            rowSpan: cr.n('rowSpan'),
          };
        },
        row(node, path, type) {
          if (type !== 'tablerow') C.diagnose(s, 'fallback-block', path, type);
          const rr = C.propsOf(s, node, path, type);
          checkLex(rr, `${BASE} height`);
          rr.a('children');
          return { height: rr.w('height') };
        },
        widths: () => C.readColumnWidths(s, raw.colWidths, `${p}.colWidths`, t),
      });
    }
    if (t === 'youtube' || t === 'embed') {
      checkLex(r, 'direction format indent type url version videoID');
      const vid = r.o('videoID');
      return [
        emit(
          'mediaEmbed',
          {
            provider: t === 'youtube' ? 'youtube' : undefined,
            url:
              raw.url ??
              (vid ? `https://www.youtube.com/watch?v=${vid}` : undefined),
          },
          undefined,
          { url: C.pickKey(raw, 'url', 'videoID') }
        ),
      ];
    }
    if (t === 'collapsible-container') {
      checkLex(r, `${BASE} open`);
      return collapsible(frame, {
        checkPart: (c, cPath, pt) =>
          checkLex(C.propsOf(s, c, cPath, pt), BASE, false),
        contentType: 'collapsible-content',
        open: raw.open,
        openPath: `${p}.open`,
        summaryType: 'collapsible-title',
      });
    }
    return undefined;
  },
  root(input) {
    if (!C.isRecord(input) || !C.isRecord(input.root)) return undefined;
    const { root } = input;
    if (root.type !== 'root' || !Array.isArray(root.children)) return undefined;
    return {
      check(s) {
        C.checkKeys(s, input, '$', 'lexical', 'root');
        checkLex(C.propsOf(s, root, '$.root', 'root'), BASE);
      },
      nodes: root.children,
      path: '$.root.children',
    };
  },
};

/** Import a Lexical JSON editor state (`{ root: SerializedRootNode }`) into canonical Plate v54 format. */
export function importLexical(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  return importDialect('lexical', input, options, lexical);
}
