import type { Descendant, ElementNode } from '../core/types';
import {
  IMPORT_META,
  applyList,
  sourceText,
  element,
  mention,
  dropProp,
  groupInlineRuns,
  countNode,
  isBlockElement,
  isRecord,
  pickKey,
  readArray,
  readBool,
  readColumnWidths,
  nonEmpty,
  readIndent,
  optionalString,
  positive,
  readWidth,
  readSpanOrStart,
  readString,
  diagnose,
  checkDefaults,
  checkKeys,
  warnUnsafeRel,
  withDepth,
} from './import-core.internal';
import { customMarkFor, dispatchNode } from './import-custom-mappers.internal';
import {
  type Frame,
  collapsible,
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

const LEXICAL_TEXT_KEYS = 'detail format mode style text type version';

type LexicalConvertNodes = (
  nodes: unknown,
  path: string,
  inlineContext?: boolean
) => Descendant[];

const alignmentOf = (v: unknown): unknown =>
  typeof v === 'number' &&
  v >= 0 &&
  v < LEXICAL_ALIGNMENTS.length &&
  LEXICAL_ALIGNMENTS[v]
    ? LEXICAL_ALIGNMENTS[v]
    : v;

const checkLexical = (
  s: S,
  rec: R,
  p: string,
  t: string,
  keys: string,
  warnFI = true
): void => {
  checkKeys(s, rec, p, t, keys);
  const dir = rec.direction;
  if (dir != null && dir !== '' && dir !== 'ltr') {
    dropProp(s, `${p}.direction`, t);
  }
  if (warnFI) checkDefaults(s, rec, p, t, ['format', 'indent'], false);
};

const extractCaptionText = (s: S, source: unknown, path: string) => {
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
        checkKeys(s, n, np, 'linebreak', 'type version');
        parts.push('\n');
      } else if (n.type === 'tab') {
        checkKeys(s, n, np, 'tab', LEXICAL_TEXT_KEYS);
        parts.push('\t');
      } else if (typeof n.text === 'string') {
        checkKeys(s, n, np, 'text', LEXICAL_TEXT_KEYS);
        if (
          (typeof n.format === 'number' && n.format > 0) ||
          nonEmpty(n.style)
        ) {
          hadFormatting = true;
        }
        parts.push(n.text);
      } else if (Array.isArray(n.children)) {
        const nt = typeof n.type === 'string' ? n.type : 'caption';
        checkKeys(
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
  const text = walk(source, path);
  return { hadFormatting, text };
};

const lexicalImage = (s: S, raw: R, p: string, t: string): Descendant[] => {
  checkKeys(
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
    checkKeys(s, cap, `${p}.caption`, t, 'editorState');
    checkKeys(s, es, `${p}.caption.editorState`, t, 'root');
    checkKeys(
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
      diagnose(s, 'dropped-mark', `${p}.caption`, t);
    }
  } else if (cap != null) dropProp(s, `${p}.caption`, t);

  const ak = pickKey(raw, 'altText', 'alt');
  return [
    element(
      t,
      p,
      t,
      {
        alt: optionalString(s, raw[ak], `${p}.${ak}`, t),
        url: raw.src ?? raw.url,
        width: readWidth(s, raw.width, `${p}.width`, t),
      },
      [{ text: captionText }],
      { url: pickKey(raw, 'src', 'url') }
    ),
  ];
};

const lexicalCode = (
  s: S,
  raw: R,
  p: string,
  t: string,
  kids: readonly unknown[]
): Descendant[] => {
  checkLexical(
    s,
    raw,
    p,
    t,
    'children direction format indent language type version'
  );
  const codeText = kids
    .map((child, i) => {
      const cp = `${p}.children[${i}]`;
      if (!isRecord(child)) {
        diagnose(s, 'unsupported-node', cp, 'unknown');
        return '';
      }
      const ct = typeof child.type === 'string' ? child.type : 'text';
      countNode(s, cp, ct);
      if (ct === 'linebreak' || ct === 'tab') {
        checkKeys(
          s,
          child,
          cp,
          ct,
          ct === 'tab' ? LEXICAL_TEXT_KEYS : 'type version'
        );
        return ct === 'tab' ? '\t' : '\n';
      }
      if (typeof child.format === 'number' && child.format > 0) {
        diagnose(s, 'dropped-mark', `${cp}.format`, t);
      }
      if (ct === 'text' || ct === 'code-highlight') {
        checkKeys(
          s,
          child,
          cp,
          ct,
          'detail format highlightType mode style text type version'
        );
        return readString(s, child.text, `${cp}.text`, ct);
      }
      diagnose(s, 'fallback-block', cp, ct);
      return sourceText(child, 'children');
    })
    .join('');

  const language = optionalString(s, raw.language, `${p}.language`, t);
  return [element('codeBlock', p, t, { language }, [{ text: codeText }])];
};

const lexicalList = (
  s: S,
  rawList: R,
  p: string,
  depthLevel: number,
  convertNodes: LexicalConvertNodes
): Descendant[] => {
  checkLexical(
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
  const items = readArray(s, rawList.children, `${p}.children`, 'list');

  return items.flatMap((rawItemInput, i) => {
    const ip = `${p}.children[${i}]`;
    return dispatchNode(
      s,
      rawItemInput,
      ip,
      (nodes, _rec, it) =>
        withDepth(s, ip, it, () => convertNodes(nodes, `${ip}.children`, true)),
      (rawItem, it) => {
        if (it === 'list') {
          return withDepth(s, ip, 'list', () =>
            lexicalList(s, rawItem, ip, depthLevel + 1, convertNodes)
          );
        }
        if (it !== 'listitem') diagnose(s, 'fallback-block', ip, it);
        const itemKeys =
          listType === 'task'
            ? 'checked children direction format indent type value version'
            : 'children direction format indent type value version';
        checkLexical(s, rawItem, ip, it, itemKeys, false);
        const kids = readArray(s, rawItem.children, `${ip}.children`, it);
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
          (readIndent(s, rawItem.indent, `${ip}.indent`, it) ?? 0) + 1
        );
        const checked =
          listType === 'task'
            ? (readBool(s, rawItem.checked, `${ip}.checked`, it) ?? false)
            : undefined;
        const out: Descendant[] = [];
        if (inline.length > 0 || nested.length === 0) {
          const convertedChildren = convertNodes(
            inline,
            `${ip}.children`,
            true
          );
          const textAlign = alignmentOf(rawItem.format);
          if (convertedChildren.some((c) => isBlockElement(c, s))) {
            let markedFirst = false;
            const blocks = groupInlineRuns(
              convertedChildren,
              (c) => !isBlockElement(c, s),
              (run) =>
                element('paragraph', ip, it, { textAlign }, run, {
                  textAlign: 'format',
                }) as ElementNode
            ) as ElementNode[];
            for (const block of blocks) {
              out.push(
                applyList(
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
              element(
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
              lexicalList(s, sub, sp, depthLevel + 1, convertNodes)
            )
          );
        }
        return out;
      }
    );
  });
};

function lexicalTable(frame: Frame) {
  const { s, raw, p, t } = frame;
  checkLexical(
    s,
    raw,
    p,
    t,
    'children colWidths direction format indent type version'
  );
  return importTable(frame, {
    widths: () => readColumnWidths(s, raw.colWidths, `${p}.colWidths`, t),
    row(node, path, type) {
      if (type !== 'tablerow') diagnose(s, 'fallback-block', path, type);
      checkLexical(
        s,
        node,
        path,
        type,
        'children direction format height indent type version'
      );
      readArray(s, node.children, `${path}.children`, type);
      return {
        height: readWidth(s, node.height, `${path}.height`, type),
      };
    },
    cell(node, path, type) {
      if (type !== 'tablecell') diagnose(s, 'fallback-block', path, type);
      checkLexical(
        s,
        node,
        path,
        type,
        'backgroundColor children colSpan direction format headerState indent rowSpan type version'
      );
      readArray(s, node.children, `${path}.children`, type);
      const { headerState, backgroundColor } = node;
      if (headerState != null && typeof headerState !== 'number') {
        dropProp(s, `${path}.headerState`, type);
      }
      const colSpan = readSpanOrStart(s, node.colSpan, `${path}.colSpan`, type);
      const rowSpan = readSpanOrStart(s, node.rowSpan, `${path}.rowSpan`, type);
      const header =
        typeof headerState === 'number' && headerState > 0 ? true : undefined;
      return { backgroundColor, colSpan, header, rowSpan };
    },
  });
}
const LEXICAL_FORMAT_BITS = [
  'bold',
  'italic',
  'strikethrough',
  'underline',
  'code',
  'subscript',
  'superscript',
  'highlight',
] as const;

const LEXICAL_CSS_MAP: Readonly<Record<string, string>> = {
  'background-color': 'backgroundColor',
  color: 'color',
  'font-family': 'fontFamily',
  'font-size': 'fontSize',
};

const CSS_PROPERTY_NAME_RE = /^-?[a-z][a-z0-9-]*$/u;
const LEXICAL_PARAGRAPH_KEYS =
  'children direction format indent textFormat textStyle type version';

const hasDescendantText = (nodes: readonly unknown[]): boolean =>
  nodes.some(
    (n) =>
      isRecord(n) &&
      ((typeof n.text === 'string' && n.text.length > 0) ||
        (Array.isArray(n.children) && hasDescendantText(n.children)))
  );

const lexicalMarks = (s: S, node: R, p: string): R => {
  const marks: R = { [IMPORT_META]: [p, 'text'] };
  const mask = positive(node.format, true);
  if (mask) {
    for (let bit = 0; bit < 8; bit += 1) {
      if (!(mask & (1 << bit))) continue;
      const name = LEXICAL_FORMAT_BITS[bit];
      const custom = customMarkFor(
        s,
        name,
        { bit: 1 << bit, type: name },
        `${p}.format`
      );
      if (custom) {
        Object.assign(marks, custom);
      } else if (bit === 5) {
        marks.script = 'sub';
      } else if (bit === 6) {
        if (marks.script === 'sub') {
          diagnose(s, 'dropped-mark', `${p}.format`, 'text');
        }
        marks.script = 'sup';
      } else {
        marks[name] = true;
      }
    }
    if (mask & ~255) diagnose(s, 'dropped-mark', `${p}.format`, 'text');
  } else if (node.format != null && node.format !== 0) {
    diagnose(s, 'dropped-mark', `${p}.format`, 'text');
  }

  if (node.style != null && typeof node.style !== 'string') {
    dropProp(s, `${p}.style`, 'text');
  }
  const styleText = nonEmpty(node.style);
  if (styleText) {
    for (const decl of styleText.split(';')) {
      const colon = decl.indexOf(':');
      if (colon === -1 && !decl.trim()) continue;
      const prop = colon > 0 ? decl.slice(0, colon).trim().toLowerCase() : '';
      if (!CSS_PROPERTY_NAME_RE.test(prop)) {
        dropProp(s, `${p}.style`, 'text');
        continue;
      }
      const val = decl.slice(colon + 1).trim();
      const custom = customMarkFor(
        s,
        prop,
        { property: prop, type: prop, value: val },
        `${p}.style`
      );
      if (custom) Object.assign(marks, custom);
      else if (Object.hasOwn(LEXICAL_CSS_MAP, prop)) {
        marks[LEXICAL_CSS_MAP[prop]] = val;
      } else dropProp(s, `${p}.style`, 'text');
    }
  }
  return marks;
};

const lexical: Dialect = {
  childKey: 'children',
  root(input) {
    if (!isRecord(input) || !isRecord(input.root)) return undefined;
    const { root } = input;
    if (root.type !== 'root' || !Array.isArray(root.children)) return undefined;
    return {
      nodes: root.children,
      path: '$.root.children',
      check(s) {
        checkKeys(s, input, '$', 'lexical', 'root');
        checkLexical(
          s,
          root,
          '$.root',
          'root',
          'children direction format indent type version'
        );
      },
    };
  },
  convert(frame) {
    const { s, raw, p, t, kids, cp, walk, emit, children } = frame;
    const convertNodes: LexicalConvertNodes = (nodes, path, inline) =>
      walk(nodes, path, 0, inline);
    if (raw.children != null && !Array.isArray(raw.children)) {
      dropProp(s, cp, t);
    }

    const check = (keys: string, warnFI = true) =>
      checkLexical(s, raw, p, t, keys, warnFI);
    const warnKeys = (keys: string) => checkKeys(s, raw, p, t, keys);
    const optStr = (k: string) => optionalString(s, raw[k], `${p}.${k}`, t);
    const warnNonEmpty = (keys: readonly string[]) =>
      checkDefaults(s, raw, p, t, keys, false);

    if (t === 'text') {
      warnKeys(LEXICAL_TEXT_KEYS);
      warnNonEmpty(['detail']);
      if (raw.mode != null && raw.mode !== 'normal' && raw.mode !== 0) {
        dropProp(s, `${p}.mode`, t);
      }
      return [
        {
          ...lexicalMarks(s, raw, p),
          text: readString(s, raw.text, `${p}.text`, t),
        },
      ];
    }
    if (t === 'linebreak' || t === 'tab') {
      warnKeys(t === 'tab' ? LEXICAL_TEXT_KEYS : 'type version');
      if (t === 'tab') warnNonEmpty(['format', 'style']);
      return [{ text: t === 'tab' ? '\t' : '\n' }];
    }
    if (t === 'link' || t === 'autolink') {
      check(
        'children direction format indent isUnlinked rel target type url version'
      );
      warnUnsafeRel(s, raw.rel, `${p}.rel`, t);
      if (raw.isUnlinked != null && raw.isUnlinked !== false) {
        dropProp(s, `${p}.isUnlinked`, t);
      }
      return [
        emit(
          'link',
          { target: optStr('target'), url: raw.url },
          children(0, true)
        ),
      ];
    }
    if (t === 'mention') {
      warnKeys('detail format mentionName mode ref style text type version');
      warnNonEmpty(['format', 'style']);
      const label = optStr('text');
      const ref = optStr(pickKey(raw, 'mentionName', 'ref')) ?? label;
      return mention(s, p, t, ref, label);
    }
    if (t === 'equation') {
      warnKeys('equation inline latex type version');
      const isInline = readBool(s, raw.inline, `${p}.inline`, t);
      const eqKey = pickKey(raw, 'equation', 'latex');
      return [
        emit(isInline === true ? 'inlineEquation' : t, {
          latex: readString(s, raw[eqKey], `${p}.${eqKey}`, t),
        }),
      ];
    }
    if (t === 'image') return lexicalImage(s, raw, p, t);
    if (t === 'paragraph' || t === 'heading') {
      const isH = t === 'heading';
      check(
        isH
          ? 'children direction format indent tag type version'
          : LEXICAL_PARAGRAPH_KEYS,
        false
      );
      if (!isH) {
        const hasText = hasDescendantText(kids);
        if (
          raw.textFormat != null &&
          raw.textFormat !== 0 &&
          (typeof raw.textFormat !== 'number' || !hasText)
        ) {
          dropProp(s, `${p}.textFormat`, t);
        }
        if (
          raw.textStyle != null &&
          raw.textStyle !== '' &&
          (typeof raw.textStyle !== 'string' || !hasText)
        ) {
          dropProp(s, `${p}.textStyle`, t);
        }
      } else {
        warnNonEmpty(['indent']);
      }
      const level = isH
        ? typeof raw.tag === 'string'
          ? raw.tag.trim().replace(/^h/iu, '')
          : raw.tag == null
            ? 1
            : raw.tag
        : undefined;
      return [
        emit(
          t,
          {
            indent: !isH
              ? readIndent(s, raw.indent, `${p}.indent`, t)
              : undefined,
            level,
            textAlign: alignmentOf(raw.format),
          },
          convertNodes(kids, cp, true),
          isH ? { level: 'tag', textAlign: 'format' } : { textAlign: 'format' }
        ),
      ];
    }
    if (t === 'quote') {
      check('children direction format indent type version');
      return [emit('blockquote', undefined, convertNodes(kids, cp, true))];
    }
    if (t === 'code') return lexicalCode(s, raw, p, t, kids);
    if (t === 'horizontalrule') {
      warnKeys('type version');
      return [element('horizontalRule', p, t)];
    }
    if (t === 'list') {
      return withDepth(s, p, t, () => lexicalList(s, raw, p, 1, convertNodes));
    }
    if (t === 'table') return lexicalTable(frame);

    if (t === 'youtube' || t === 'embed') {
      check('direction format indent type url version videoID');
      const videoId = optStr('videoID');
      return [
        emit(
          'mediaEmbed',
          {
            provider: t === 'youtube' ? 'youtube' : undefined,
            url:
              raw.url ??
              (videoId
                ? `https://www.youtube.com/watch?v=${videoId}`
                : undefined),
          },
          undefined,
          { url: pickKey(raw, 'url', 'videoID') }
        ),
      ];
    }
    if (t === 'collapsible-container') {
      check('children direction format indent open type version');
      return collapsible(frame, {
        checkPart: (c, cPath, pt) =>
          checkLexical(
            s,
            c,
            cPath,
            pt,
            'children direction format indent type version',
            false
          ),
        contentType: 'collapsible-content',
        open: raw.open,
        openPath: `${p}.open`,
        summaryType: 'collapsible-title',
      });
    }
    return undefined;
  },
};
/** Import a Lexical JSON editor state (`{ root: SerializedRootNode }`) into canonical Plate v54 format. */
export function importLexical(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  return importDialect('lexical', input, options, lexical);
}
