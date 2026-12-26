import type { Descendant } from '../core/types';
import {
  applyBlockTextColor,
  checkBlockNoteProps,
  convertBlockNoteTable,
  hasNonEmptyContent,
  readBlockColor,
  readBlockTextAlign,
  warnDroppedIndent,
  type BlockNoteConvertInline,
} from './import-blocknote-table.internal';
import {
  acceptsIndent,
  createFallbackBlocks,
  createImportedElement,
  createMentionOrFallback,
  dropProp,
  extractPlainText,
  isRecord,
  isTextNode,
  mapIndexedNodes,
  readArrayField,
  readBooleanField,
  readFirstOptionalString,
  readOptionalStringField,
  readPositiveWidth,
  readSpanOrStart,
  readStringField,
  recordDiagnostic,
  warnUnknownKeys,
  withDepth,
} from './import-core.internal';
import { dispatchTypedNode } from './import-custom-mappers.internal';
import { readTextMarks } from './import-marks.internal';
import { runImportPipeline } from './import-pipeline.internal';
import type {
  ImportExternalDocumentOptions,
  ImportExternalDocumentResult,
  ImportState,
  UnknownRecord,
} from './import-types.internal';

type S = ImportState;
type R = UnknownRecord;

const BLOCKNOTE_CSS_MAP: Readonly<Record<string, string>> = {
  backgroundColor: 'backgroundColor',
  textColor: 'color',
};

const BLOCKNOTE_LIST_MAP: Readonly<
  Record<string, Readonly<{ extraKey: string; listType: string }>>
> = {
  bulletListItem: { extraKey: '', listType: 'bulleted' },
  checkListItem: { extraKey: ' checked', listType: 'task' },
  numberedListItem: { extraKey: ' start', listType: 'numbered' },
};

const TEXT_BLOCK_BASE_KEYS = 'backgroundColor textAlignment textColor';
const MEDIA_BLOCK_KEYS =
  'backgroundColor caption name previewWidth showPreview textAlignment url';
const MEDIA_BLOCK_RE = /^(?:audio|file|image|video)$/u;

const convertInlineItem = (
  s: S,
  item: R,
  p: string,
  t: string,
  convertInline: BlockNoteConvertInline
): Descendant[] => {
  if (t === 'text') {
    warnUnknownKeys(s, item, p, t, 'styles text type');
    if (item.styles != null && !isRecord(item.styles)) {
      dropProp(s, `${p}.styles`, t);
    }
    return [
      {
        ...(isRecord(item.styles)
          ? readTextMarks(
              s,
              item.styles,
              `${p}.styles`,
              BLOCKNOTE_CSS_MAP,
              true
            )
          : undefined),
        text: readStringField(s, item.text, `${p}.text`, t),
      },
    ];
  }
  if (t === 'link') {
    warnUnknownKeys(s, item, p, t, 'content href type');
    return [
      createImportedElement(
        t,
        p,
        t,
        { url: item.href },
        withDepth(s, p, t, () =>
          convertInline(item.content, `${p}.content`, t)
        ),
        { url: 'href' }
      ),
    ];
  }
  if (t === 'mention') {
    warnUnknownKeys(s, item, p, t, 'props type');
    if (item.props != null && !isRecord(item.props)) {
      dropProp(s, `${p}.props`, t);
    }
    const props = isRecord(item.props) ? item.props : {};
    warnUnknownKeys(s, props, `${p}.props`, t, 'id label user');
    const label = readOptionalStringField(
      s,
      props.label,
      `${p}.props.label`,
      t
    );
    const ref =
      readFirstOptionalString(s, props, `${p}.props`, t, 'user', 'id') ?? label;
    return createMentionOrFallback(s, p, t, ref, label);
  }
  if (hasNonEmptyContent(item.content)) {
    const inner = withDepth(s, p, t, () =>
      convertInline(item.content, `${p}.content`, t)
    );
    recordDiagnostic(s, 'fallback-block', p, t);
    return inner;
  }
  recordDiagnostic(s, 'unsupported-node', p, t);
  return [];
};

const convertBuiltInBlock = (
  s: S,
  raw: R,
  p: string,
  t: string,
  depth: number,
  convertInline: BlockNoteConvertInline,
  convertBlocks: (rawBlocks: unknown, path: string, d: number) => Descendant[]
): Descendant[] => {
  warnUnknownKeys(s, raw, p, t, 'children content id props type');
  const { id } = raw;
  if (raw.props != null && !isRecord(raw.props)) dropProp(s, `${p}.props`, t);
  const rawChildren = readArrayField(s, raw.children, `${p}.children`, t);
  const props = isRecord(raw.props) ? raw.props : {};
  const convertNested = (d: number) =>
    rawChildren.length > 0
      ? withDepth(s, p, t, () => convertBlocks(rawChildren, `${p}.children`, d))
      : [];
  const optStr = (k: string) =>
    readOptionalStringField(s, props[k], `${p}.props.${k}`, t);
  const bool = (k: string) =>
    readBooleanField(s, props[k], `${p}.props.${k}`, t);
  const coloredInline = () =>
    applyBlockTextColor(
      convertInline(raw.content, `${p}.content`, t),
      readBlockColor(props, 'textColor'),
      `${p}.props`,
      t
    );

  const listSpec = Object.hasOwn(BLOCKNOTE_LIST_MAP, t)
    ? BLOCKNOTE_LIST_MAP[t]
    : undefined;

  if (t === 'paragraph' || t === 'heading' || listSpec !== undefined) {
    const extraKey =
      t === 'heading' ? ' isToggleable level' : (listSpec?.extraKey ?? '');
    checkBlockNoteProps(s, props, p, t, `${TEXT_BLOCK_BASE_KEYS}${extraKey}`, {
      dropBg: true,
    });
    const inlineChildren = coloredInline();

    if (t === 'heading') {
      const level = props.level ?? 1;
      if (bool('isToggleable') === true) {
        warnDroppedIndent(s, depth, p, t, 'details');
        if (readBlockTextAlign(props) !== undefined) {
          dropProp(s, `${p}.props.textAlignment`, t);
        }
        return [
          createImportedElement('details', p, t, { id }, [
            createImportedElement(
              'summary',
              p,
              t,
              {
                level:
                  typeof level === 'number' && level >= 1 && level <= 6
                    ? level
                    : 1,
              },
              inlineChildren
            ),
            ...convertNested(0),
          ]),
        ];
      }
      warnDroppedIndent(s, depth, p, t, 'heading');
      return [
        createImportedElement(
          t,
          p,
          t,
          { id, level, textAlign: readBlockTextAlign(props) },
          inlineChildren,
          {
            level: 'props.level',
            textAlign: 'props.textAlignment',
          }
        ),
        ...convertNested(depth),
      ];
    }

    const checked =
      t === 'checkListItem' ? (bool('checked') ?? false) : undefined;
    const blockProps = listSpec
      ? {
          checked,
          id,
          indent: depth + 1,
          listStart:
            t === 'numberedListItem'
              ? readSpanOrStart(s, props.start, `${p}.props.start`, t)
              : undefined,
          listType: listSpec.listType,
          textAlign: readBlockTextAlign(props),
        }
      : {
          id,
          indent: depth || undefined,
          textAlign: readBlockTextAlign(props),
        };
    return [
      createImportedElement('paragraph', p, t, blockProps, inlineChildren, {
        textAlign: 'props.textAlignment',
      }),
      ...convertNested(depth + 1),
    ];
  }

  if (t === 'toggleListItem' || t === 'quote') {
    const isQuote = t === 'quote';
    checkBlockNoteProps(s, props, p, t, TEXT_BLOCK_BASE_KEYS, {
      dropBg: true,
      dropTextAlign: !isQuote,
      indentDepth: depth,
      plateType: isQuote ? 'blockquote' : 'details',
    });
    return [
      createImportedElement(isQuote ? 'blockquote' : 'details', p, t, { id }, [
        createImportedElement(
          isQuote ? 'paragraph' : 'summary',
          p,
          t,
          isQuote ? { textAlign: readBlockTextAlign(props) } : undefined,
          coloredInline(),
          isQuote ? { textAlign: 'props.textAlignment' } : undefined
        ),
        ...convertNested(0),
      ]),
    ];
  }

  if (t === 'codeBlock') {
    checkBlockNoteProps(s, props, p, t, 'language', {
      indentDepth: depth,
      plateType: 'codeBlock',
    });
    const inline = convertInline(raw.content, `${p}.content`, t);
    if (inline.some((n) => isTextNode(n) && Object.keys(n).length > 1)) {
      recordDiagnostic(s, 'dropped-mark', `${p}.content`, t);
    }
    return [
      createImportedElement(t, p, t, { id, language: optStr('language') }, [
        { text: extractPlainText(inline, s) },
      ]),
      ...convertNested(depth),
    ];
  }

  if (t === 'divider') {
    checkBlockNoteProps(s, props, p, t, '', {
      indentDepth: depth,
      plateType: 'horizontalRule',
    });
    return [
      createImportedElement('horizontalRule', p, t, { id }),
      ...convertNested(depth),
    ];
  }

  if (t === 'table') {
    return [
      convertBlockNoteTable(s, raw, props, p, t, depth, convertInline),
      ...convertNested(depth),
    ];
  }

  if (MEDIA_BLOCK_RE.test(t)) {
    checkBlockNoteProps(s, props, p, t, MEDIA_BLOCK_KEYS, {
      dropBg: true,
      dropTextAlign: true,
      indentDepth: depth,
      plateType: t,
    });
    if (props.showPreview != null && props.showPreview !== true) {
      dropProp(s, `${p}.props.showPreview`, t);
    }
    const name = optStr('name');
    if (name !== undefined && (t === 'video' || t === 'audio')) {
      dropProp(s, `${p}.props.name`, t);
    }
    const caption = readStringField(s, props.caption, `${p}.props.caption`, t);
    return [
      createImportedElement(
        t,
        p,
        t,
        {
          alt: t === 'image' ? name : undefined,
          id,
          indent: depth > 0 && acceptsIndent(s, t) ? depth : undefined,
          name: t === 'file' ? name : undefined,
          url: props.url,
          width: readPositiveWidth(
            s,
            props.previewWidth,
            `${p}.props.previewWidth`,
            t
          ),
        },
        [{ text: caption }],
        { url: 'props.url' }
      ),
      ...convertNested(depth),
    ];
  }

  return createFallbackBlocks(
    s,
    t,
    p,
    [...convertInline(raw.content, `${p}.content`, t), ...convertNested(depth)],
    id
  );
};

/** Import a BlockNote JSON `Block[]` document into canonical Plate v54 format. */
export function importBlockNote(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  return runImportPipeline(
    'blocknote',
    input,
    options,
    Array.isArray(input),
    (state) => {
      const convertInline: BlockNoteConvertInline = (
        raw,
        path,
        sourceType = 'blocknote'
      ) => {
        if (typeof raw === 'string') return [{ text: raw }];
        if (raw == null) return [];
        if (!Array.isArray(raw)) {
          dropProp(state, path, sourceType);
          return [];
        }
        return mapIndexedNodes(raw, path, (itemInput, ip) =>
          typeof itemInput === 'string'
            ? [{ text: itemInput }]
            : dispatchTypedNode(
                state,
                itemInput,
                ip,
                (nodes, _rec, it) =>
                  withDepth(state, ip, it, () =>
                    convertInline(nodes, `${ip}.content`, it)
                  ),
                (item, it) =>
                  convertInlineItem(state, item, ip, it, convertInline),
                { inlineContext: true }
              )
        );
      };

      const convertBlocks = (
        rawBlocks: unknown,
        path: string,
        depth: number
      ): Descendant[] =>
        mapIndexedNodes(rawBlocks, path, (rawBlockInput, bp) =>
          dispatchTypedNode(
            state,
            rawBlockInput,
            bp,
            (nodes, rawBlock, t) =>
              withDepth(state, bp, t, () => {
                const isInlineList =
                  nodes === rawBlock.content ||
                  nodes.some(
                    (e) =>
                      typeof e === 'string' ||
                      (isRecord(e) && !Array.isArray(e.children))
                  );
                return isInlineList
                  ? convertInline(nodes, `${bp}.content`)
                  : convertBlocks(nodes, `${bp}.children`, depth + 1);
              }),
            (rawBlock, t) =>
              convertBuiltInBlock(
                state,
                rawBlock,
                bp,
                t,
                depth,
                convertInline,
                convertBlocks
              )
          )
        );

      return convertBlocks(input, '$', 0);
    }
  );
}
