import type { Descendant } from '../core/types';
import { convertCollapsibleChildren } from './import-collapsible.internal';
import {
  IMPORT_META,
  createFallbackBlocks,
  createImportedElement,
  createMentionOrFallback,
  dropProp,
  isRecord,
  mapIndexedNodes,
  pickKey,
  readBooleanField,
  readNonEmptyString,
  readOptionalIndent,
  readOptionalStringField,
  readPositiveNumber,
  readStringField,
  recordDiagnostic,
  warnNonEmptyKeys,
  warnUnknownKeys,
  warnUnsafeRel,
  withDepth,
} from './import-core.internal';
import {
  applyCustomMarkMapper,
  dispatchTypedNode,
} from './import-custom-mappers.internal';
import {
  LEXICAL_TEXT_KEYS,
  checkLexicalNode,
  convertLexicalCode,
  convertLexicalImage,
  convertLexicalList,
  convertLexicalTable,
  readLexicalAlignment,
  type LexicalConvertNodes,
} from './import-lexical-blocks.internal';
import { runImportPipeline } from './import-pipeline.internal';
import type {
  ImportExternalDocumentOptions,
  ImportExternalDocumentResult,
  ImportState,
  UnknownRecord,
} from './import-types.internal';

type S = ImportState;
type R = UnknownRecord;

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

const readLexicalTextMarks = (s: S, node: R, p: string): R => {
  const marks: R = { [IMPORT_META]: [p, 'text'] };
  const mask = readPositiveNumber(node.format, true);
  if (mask) {
    for (let bit = 0; bit < 8; bit += 1) {
      if (!(mask & (1 << bit))) continue;
      const name = LEXICAL_FORMAT_BITS[bit];
      const custom = applyCustomMarkMapper(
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
          recordDiagnostic(s, 'dropped-mark', `${p}.format`, 'text');
        }
        marks.script = 'sup';
      } else {
        marks[name] = true;
      }
    }
    if (mask & ~255) recordDiagnostic(s, 'dropped-mark', `${p}.format`, 'text');
  } else if (node.format != null && node.format !== 0) {
    recordDiagnostic(s, 'dropped-mark', `${p}.format`, 'text');
  }

  if (node.style != null && typeof node.style !== 'string') {
    dropProp(s, `${p}.style`, 'text');
  }
  const styleText = readNonEmptyString(node.style);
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
      const custom = applyCustomMarkMapper(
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

const convertLexicalBuiltInNode = (
  s: S,
  raw: R,
  p: string,
  t: string,
  inline: boolean | undefined,
  convertNode: (raw: unknown, path: string, inline?: boolean) => Descendant[],
  convertNodes: LexicalConvertNodes
): Descendant[] => {
  const rawChildren = Array.isArray(raw.children) ? raw.children : [];
  const cp = `${p}.children`;
  if (raw.children != null && !Array.isArray(raw.children)) dropProp(s, cp, t);

  const check = (keys: string, warnFI = true) =>
    checkLexicalNode(s, raw, p, t, keys, warnFI);
  const warnKeys = (keys: string) => warnUnknownKeys(s, raw, p, t, keys);
  const optStr = (k: string) =>
    readOptionalStringField(s, raw[k], `${p}.${k}`, t);
  const warnNonEmpty = (keys: readonly string[]) =>
    warnNonEmptyKeys(s, raw, p, t, keys, false);

  if (t === 'text') {
    warnKeys(LEXICAL_TEXT_KEYS);
    warnNonEmpty(['detail']);
    if (raw.mode != null && raw.mode !== 'normal' && raw.mode !== 0) {
      dropProp(s, `${p}.mode`, t);
    }
    return [
      {
        ...readLexicalTextMarks(s, raw, p),
        text: readStringField(s, raw.text, `${p}.text`, t),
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
      createImportedElement(
        'link',
        p,
        t,
        { target: optStr('target'), url: raw.url },
        withDepth(s, p, t, () => convertNodes(rawChildren, cp, true))
      ),
    ];
  }
  if (t === 'mention') {
    warnKeys('detail format mentionName mode ref style text type version');
    warnNonEmpty(['format', 'style']);
    const label = optStr('text');
    const ref = optStr(pickKey(raw, 'mentionName', 'ref')) ?? label;
    return createMentionOrFallback(s, p, t, ref, label);
  }
  if (t === 'equation') {
    warnKeys('equation inline latex type version');
    const isInline = readBooleanField(s, raw.inline, `${p}.inline`, t);
    const eqKey = pickKey(raw, 'equation', 'latex');
    return [
      createImportedElement(isInline === true ? 'inlineEquation' : t, p, t, {
        latex: readStringField(s, raw[eqKey], `${p}.${eqKey}`, t),
      }),
    ];
  }
  if (t === 'image') return convertLexicalImage(s, raw, p, t);
  if (t === 'paragraph' || t === 'heading') {
    const isH = t === 'heading';
    check(
      isH
        ? 'children direction format indent tag type version'
        : LEXICAL_PARAGRAPH_KEYS,
      false
    );
    if (!isH) {
      const hasText = hasDescendantText(rawChildren);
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
      createImportedElement(
        t,
        p,
        t,
        {
          indent: !isH
            ? readOptionalIndent(s, raw.indent, `${p}.indent`, t)
            : undefined,
          level,
          textAlign: readLexicalAlignment(raw.format),
        },
        convertNodes(rawChildren, cp, true),
        isH ? { level: 'tag', textAlign: 'format' } : { textAlign: 'format' }
      ),
    ];
  }
  if (t === 'quote') {
    check('children direction format indent type version');
    return [
      createImportedElement(
        'blockquote',
        p,
        t,
        undefined,
        convertNodes(rawChildren, cp, true)
      ),
    ];
  }
  if (t === 'code') return convertLexicalCode(s, raw, p, t, rawChildren);
  if (t === 'horizontalrule') {
    warnKeys('type version');
    return [createImportedElement('horizontalRule', p, t)];
  }
  if (t === 'list') {
    return withDepth(s, p, t, () =>
      convertLexicalList(s, raw, p, 1, convertNodes)
    );
  }
  if (t === 'table') {
    return convertLexicalTable(s, raw, p, t, rawChildren, convertNodes);
  }
  if (t === 'youtube' || t === 'embed') {
    check('direction format indent type url version videoID');
    const videoId = optStr('videoID');
    return [
      createImportedElement(
        'mediaEmbed',
        p,
        t,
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
    return convertCollapsibleChildren(s, p, t, rawChildren, {
      checkPart: (c, cPath, pt) =>
        checkLexicalNode(
          s,
          c,
          cPath,
          pt,
          'children direction format indent type version',
          false
        ),
      childKey: 'children',
      contentType: 'collapsible-content',
      convertBody: (nodes, path) => convertNodes(nodes, path),
      convertFallback: (c, cPath) => convertNode(c, cPath),
      convertSummary: (nodes, path) => convertNodes(nodes, path, true),
      open: raw.open,
      openPath: `${p}.open`,
      summaryType: 'collapsible-title',
    });
  }
  if (rawChildren.length > 0) {
    const inner = withDepth(s, p, t, () =>
      convertNodes(rawChildren, cp, inline)
    );
    if (inline) {
      recordDiagnostic(s, 'fallback-block', p, t);
      return inner;
    }
    return createFallbackBlocks(s, t, p, inner);
  }
  recordDiagnostic(s, 'unsupported-node', p, t);
  return [];
};

/** Import a Lexical JSON editor state (`{ root: SerializedRootNode }`) into canonical Plate v54 format. */
export function importLexical(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  const validEnvelope =
    isRecord(input) &&
    isRecord(input.root) &&
    input.root.type === 'root' &&
    Array.isArray(input.root.children);

  return runImportPipeline(
    'lexical',
    input,
    options,
    validEnvelope,
    (state) => {
      warnUnknownKeys(state, input as R, '$', 'lexical', 'root');
      const root = (input as R).root as R;
      checkLexicalNode(
        state,
        root,
        '$.root',
        'root',
        'children direction format indent type version'
      );

      const convertNode = (
        rawNode: unknown,
        nodePath: string,
        inlineContext?: boolean
      ): Descendant[] =>
        dispatchTypedNode(
          state,
          rawNode,
          nodePath,
          (nodes, _rec, t) =>
            withDepth(state, nodePath, t, () =>
              convertNodes(nodes, `${nodePath}.children`, inlineContext)
            ),
          (rec, t) =>
            convertLexicalBuiltInNode(
              state,
              rec,
              nodePath,
              t,
              inlineContext,
              convertNode,
              convertNodes
            ),
          { inlineContext }
        );

      const convertNodes: LexicalConvertNodes = (
        rawNodes,
        path,
        inlineContext
      ) =>
        mapIndexedNodes(rawNodes, path, (node, np) =>
          convertNode(node, np, inlineContext)
        );

      return convertNodes(root.children, '$.root.children');
    }
  );
}
