import type { Descendant } from '../core/types';
import {
  createFallbackBlocks,
  createImportedElement,
  createMentionOrFallback,
  dropProp,
  incrementNodeCount,
  isRecord,
  isTextNode,
  mapIndexedNodes,
  pickKey,
  readBooleanField,
  readFirstOptionalString,
  readNonEmptyString,
  readOptionalIndent,
  readOptionalStringField,
  readPositiveNumber,
  readSpanOrStart,
  readStringField,
  recordDiagnostic,
  warnNonEmptyChildren,
  warnUnknownKeys,
  withDepth,
} from './import-core.internal';
import { dispatchTypedNode } from './import-custom-mappers.internal';
import { readTextMarks } from './import-marks.internal';
import { runImportPipeline } from './import-pipeline.internal';
import {
  convertSlateList,
  convertSlateMedia,
  convertSlateTable,
  hasInlineSibling,
  readNodeType,
  resolveListKind,
  resolveSlateAlias,
  warnSlateKeys,
  type SlateConvertNode,
  type SlateConvertNodes,
} from './import-slate-blocks.internal';
import type {
  ImportExternalDocumentOptions,
  ImportExternalDocumentResult,
  ImportState,
  UnknownRecord,
} from './import-types.internal';

type S = ImportState;
type R = UnknownRecord;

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
      recordDiagnostic(s, 'unsupported-node', cp, 'unknown');
      continue;
    }
    if (typeof child.text === 'string' && !Array.isArray(child.children)) {
      if (
        Object.keys(child).some(
          (k) => k !== 'text' && child[k] !== undefined && child[k] !== false
        )
      ) {
        recordDiagnostic(s, 'dropped-mark', cp, t);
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
      recordDiagnostic(s, 'unsupported-node', cp, t);
    }
  }
  if (cur) lines.push(cur);
  return lines.join('\n');
};

const convertSlateBuiltInNode = (
  s: S,
  raw: R,
  p: string,
  t: string,
  listIndent: number,
  inline: boolean | undefined,
  convertNode: SlateConvertNode,
  convertNodes: SlateConvertNodes
): Descendant[] => {
  const ct = resolveSlateAlias(t);
  const kids = raw.children as unknown[];
  const cp = `${p}.children`;
  const { id } = raw;
  const convertKids = (nextIndent: number, childInline?: boolean) =>
    withDepth(s, p, t, () => convertNodes(kids, cp, nextIndent, childInline));
  const emit = (
    type: string,
    props?: R,
    children?: readonly unknown[],
    keyMap?: Readonly<Record<string, string>>
  ) => createImportedElement(type, p, t, props, children, keyMap);
  const checkKeys = (extra = '') => warnSlateKeys(s, raw, p, t, extra);
  const optStr = (k: string) =>
    readOptionalStringField(s, raw[k], `${p}.${k}`, t);
  const bool = (k: string) => readBooleanField(s, raw[k], `${p}.${k}`, t);

  const headingAliasLevel = readHeadingAliasLevel(ct);
  if (
    ct === 'paragraph' ||
    ct === 'heading' ||
    headingAliasLevel !== undefined
  ) {
    const isH = ct === 'heading' || headingAliasLevel !== undefined;
    checkKeys(
      isH
        ? 'align level textAlign'
        : 'align checked indent listStart listType textAlign'
    );
    const alignKey = pickKey(raw, 'textAlign', 'align');
    const textAlign = raw.textAlign ?? raw.align;
    const rawListType = raw.listType;
    const listType =
      rawListType === 'bulleted' ||
      rawListType === 'numbered' ||
      rawListType === 'task'
        ? rawListType
        : undefined;
    if (!isH && rawListType != null && !listType) {
      dropProp(s, `${p}.listType`, t);
    }
    const indentVal = isH
      ? undefined
      : readOptionalIndent(s, raw.indent, `${p}.indent`, t);
    const props = isH
      ? { id, level: headingAliasLevel ?? raw.level ?? 1, textAlign }
      : {
          checked: bool('checked'),
          id,
          indent: indentVal,
          listStart: readSpanOrStart(s, raw.listStart, `${p}.listStart`, t),
          listType,
          textAlign,
        };
    return [
      emit(
        isH ? 'heading' : 'paragraph',
        props,
        convertKids(listIndent, true),
        { textAlign: alignKey }
      ),
    ];
  }

  const listKind = resolveListKind(t);
  if (listKind) {
    return withDepth(s, p, t, () =>
      convertSlateList(
        s,
        raw,
        p,
        listKind,
        listIndent + 1,
        convertNode,
        convertNodes
      )
    );
  }
  if (MEDIA_ELEMENT_RE.test(ct)) {
    return convertSlateMedia(s, ct, raw, p, t, kids, convertNodes);
  }
  if (ct === 'blockquote') {
    checkKeys();
    return [emit(ct, { id }, convertKids(0, hasInlineSibling(kids)))];
  }
  if (ct === 'callout') {
    checkKeys('backgroundColor icon variant');
    return [
      emit(
        ct,
        {
          backgroundColor: raw.backgroundColor,
          icon: optStr('icon'),
          id,
          variant: optStr('variant'),
        },
        convertKids(0, hasInlineSibling(kids))
      ),
    ];
  }
  if (ct === 'details') {
    checkKeys('open');
    return [emit(ct, { id, open: bool('open') }, convertKids(0))];
  }
  if (ct === 'summary') {
    checkKeys('level');
    const lvl = readPositiveNumber(raw.level, true);
    if (raw.level != null && (lvl === undefined || lvl > 6)) {
      dropProp(s, `${p}.level`, t);
    }
    return [
      emit(
        ct,
        { id, level: lvl && lvl <= 6 ? lvl : undefined },
        convertKids(0, true)
      ),
    ];
  }
  if (ct === 'codeBlock') {
    checkKeys('lang language');
    return [
      emit(ct, { id, language: optStr(pickKey(raw, 'language', 'lang')) }, [
        { text: extractSlateCodeText(s, kids, cp, t) },
      ]),
    ];
  }
  if (ct === 'horizontalRule') {
    checkKeys();
    warnNonEmptyChildren(s, kids, cp, t, true);
    return [emit(ct, { id })];
  }
  if (ct === 'check-list-item') {
    checkKeys('checked indent');
    return [
      emit(
        'paragraph',
        {
          checked: bool('checked') ?? false,
          id,
          indent:
            readOptionalIndent(s, raw.indent, `${p}.indent`, t) ??
            listIndent + 1,
          listType: 'task',
        },
        convertKids(listIndent, true)
      ),
    ];
  }
  if (ct === 'table') {
    return convertSlateTable(s, raw, p, t, kids, convertNodes);
  }
  if (ct === 'link') {
    checkKeys('href target url');
    return [
      emit(
        ct,
        { id, target: optStr('target'), url: raw.url ?? raw.href },
        convertKids(listIndent, true),
        {
          url: pickKey(raw, 'url', 'href'),
        }
      ),
    ];
  }
  if (ct === 'mention') {
    checkKeys('character label ref value');
    warnNonEmptyChildren(s, kids, cp, t, true);
    const label = readFirstOptionalString(s, raw, p, t, 'label', 'character');
    const ref =
      readFirstOptionalString(s, raw, p, t, 'ref', 'character', 'value') ??
      readNonEmptyString(raw.id);
    return createMentionOrFallback(s, p, t, ref, label, id);
  }
  if (ct === 'equation' || ct === 'inlineEquation') {
    checkKeys('latex tex texExpression');
    warnNonEmptyChildren(s, kids, cp, t, true);
    const eqKey = pickKey(raw, 'latex', 'texExpression', 'tex');
    return [
      emit(ct, {
        id,
        latex: readStringField(s, raw[eqKey], `${p}.${eqKey}`, t),
      }),
    ];
  }
  return createFallbackBlocks(s, t, p, convertKids(listIndent, inline), id);
};

/** Import a Slate JSON document (`Descendant[]` or `{ children }`) into canonical Plate v54 format. */
export function importSlate(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  const rootChildren = Array.isArray(input)
    ? input
    : isRecord(input) && Array.isArray(input.children)
      ? input.children
      : null;

  return runImportPipeline(
    'slate',
    input,
    options,
    rootChildren !== null,
    (state) => {
      if (isRecord(input)) {
        warnUnknownKeys(state, input, '$', 'slate', 'children');
      }

      const convertNode: SlateConvertNode = (
        rawNodeInput,
        nodePath,
        listIndent,
        inlineContext
      ) => {
        if (!isRecord(rawNodeInput)) {
          recordDiagnostic(state, 'unsupported-node', nodePath, 'unknown');
          return [];
        }
        if (
          typeof rawNodeInput.text === 'string' &&
          !Array.isArray(rawNodeInput.children)
        ) {
          incrementNodeCount(state, nodePath, 'text');
          return [
            {
              ...readTextMarks(state, rawNodeInput, nodePath, SLATE_CSS_MAP),
              text: rawNodeInput.text,
            },
          ];
        }
        return dispatchTypedNode(
          state,
          rawNodeInput,
          nodePath,
          (nodes, _rec, t) =>
            withDepth(state, nodePath, t, () =>
              convertNodes(
                nodes,
                `${nodePath}.children`,
                listIndent,
                inlineContext
              )
            ),
          (rec, t) =>
            convertSlateBuiltInNode(
              state,
              rec,
              nodePath,
              t,
              listIndent,
              inlineContext,
              convertNode,
              convertNodes
            ),
          {
            defaultType: 'paragraph',
            inlineContext,
            requireChildrenArray: true,
          }
        );
      };

      const convertNodes: SlateConvertNodes = (
        rawNodes,
        path,
        listIndent,
        inlineContext
      ) =>
        mapIndexedNodes(rawNodes, path, (node, np) =>
          convertNode(node, np, listIndent, inlineContext)
        );

      const result = convertNodes(
        rootChildren ?? [],
        Array.isArray(input) ? '$' : '$.children',
        0
      );
      return result.length === 1 &&
        isTextNode(result[0]) &&
        result[0].text === ''
        ? []
        : result;
    }
  );
}
