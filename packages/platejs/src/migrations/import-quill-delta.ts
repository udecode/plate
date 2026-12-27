import type { Descendant } from '../core/types';
import {
  acceptsIndent,
  applyList,
  element,
  plainText,
  countNode,
  isBlockElement,
  isElementNode,
  isRecord,
  isTextNode,
  nonEmpty,
  readIndent,
  optionalString,
  positive,
  readWidth,
  readString,
  diagnose,
  checkDefaults,
  checkKeys,
  withDepth,
} from './import-core.internal';
import { customNodeFor } from './import-custom-mappers.internal';
import { readTextMarks } from './import-marks.internal';
import { importDialect } from './import-pipeline.internal';
import type {
  ImportExternalDocumentOptions,
  ImportExternalDocumentResult,
  ImportState,
  Fields,
} from './import-types.internal';

const QUILL_LINE_ATTR_KEYS =
  'align blockquote code-block header indent list table';
const QUILL_LINE_ATTR_SET =
  /*#__PURE__*/
  new Set(QUILL_LINE_ATTR_KEYS.split(' '));

const QUILL_LIST_TYPES: Readonly<Record<string, string>> = {
  bullet: 'bulleted',
  checked: 'task',
  ordered: 'numbered',
  unchecked: 'task',
};

const QUILL_LINE_DISALLOW: Readonly<Record<string, readonly string[]>> = {
  blockquote: ['header', 'indent', 'list'],
  'code-block': ['align', 'blockquote', 'header', 'indent', 'list', 'table'],
  header: ['indent', 'list'],
  table: ['blockquote', 'header', 'indent', 'list'],
};

type QuillLine = Readonly<{
  block: Descendant;
  codeLanguage?: string | null;
  kind: 'blockquote' | 'code' | 'normal' | 'table';
  path: string;
  rowId?: string;
}>;

type PendingLinePart =
  | Readonly<{ kind: 'inline'; nodes: Descendant[] }>
  | Readonly<{
      block: Descendant;
      kind: 'block';
      path: string;
      sourceType: string;
    }>;

const isQuillListType = (value: unknown): value is string =>
  typeof value === 'string' && Object.hasOwn(QUILL_LIST_TYPES, value);

const styleEmbed = (
  s: ImportState,
  lines: QuillLine[],
  lineIndex: number,
  attrs: Fields | undefined,
  opPath: string
): void => {
  if (!attrs) return;
  const line = lines[lineIndex];
  const { block } = line;
  const indent = positive(attrs.indent, true);
  const type = isElementNode(block) ? block.type : 'embed';
  const keep =
    indent !== undefined && isElementNode(block) && acceptsIndent(s, type);
  if (keep) lines[lineIndex] = { ...line, block: { ...block, indent } };
  checkKeys(s, attrs, `${opPath}.attributes`, type, keep ? 'indent' : '');
};

function lineType(s: ImportState, attrs: Fields, path: string) {
  const drop = (key: string) =>
    diagnose(s, 'dropped-property', `${path}.${key}`, key);
  const { table, blockquote, header, list } = attrs;
  if (attrs['code-block']) return 'code-block';
  if (table != null && table !== false && typeof table !== 'string') {
    drop('table');
  }
  if (nonEmpty(table)) return 'table';
  if (blockquote != null && typeof blockquote !== 'boolean') drop('blockquote');
  if (blockquote === true) return 'blockquote';
  if (header != null && header !== false) return 'header';
  readIndent(s, attrs.indent, `${path}.indent`, 'quill');
  if (list != null && list !== false && !isQuillListType(list)) drop('list');
  return 'quill';
}

const flushLine = (
  s: ImportState,
  lines: QuillLine[],
  parts: PendingLinePart[],
  attrs: Fields | undefined,
  path: string,
  mixedInlineOp?: boolean
): void => {
  if (parts.length > 0 && parts.every((part) => part.kind === 'block')) {
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      if (part.kind !== 'block') continue;
      lines.push({ block: part.block, kind: 'normal', path: part.path });
      if (i === parts.length - 1 && attrs && !mixedInlineOp) {
        styleEmbed(s, lines, lines.length - 1, attrs, path);
      }
    }
    return;
  }

  const at = `${path}.attributes`;
  const values = attrs ?? {};
  if (attrs && !mixedInlineOp) {
    checkKeys(s, attrs, at, 'quill', QUILL_LINE_ATTR_KEYS);
  }
  const type = attrs ? lineType(s, attrs, at) : 'quill';
  if (type !== 'quill') {
    checkDefaults(s, values, at, type, QUILL_LINE_DISALLOW[type]);
  }
  const { align: textAlign, list, header } = values;
  const depth = positive(values.indent, true) ?? 0;
  const continuationIndent = isQuillListType(list)
    ? depth + 1
    : depth || undefined;
  let emitted = false;
  const emit = (nodes: Descendant[]) => {
    if (type === 'code-block') {
      const code = values[type];
      if (typeof code !== 'boolean' && typeof code !== 'string') {
        diagnose(s, 'dropped-property', `${at}.${type}`, type);
      }
      if (nodes.some((n) => isTextNode(n) && Object.keys(n).length > 1)) {
        diagnose(s, 'dropped-mark', path, type);
      }
      const language =
        typeof code === 'string' && code !== 'plain'
          ? nonEmpty(code)
          : undefined;
      const block = element('codeBlock', path, type, { language }, [
        { text: plainText(nodes, s) },
      ]);
      lines.push({ block, codeLanguage: language ?? null, kind: 'code', path });
      return;
    }
    const heading = type === 'header';
    const props: Fields = heading
      ? { level: header, textAlign }
      : { textAlign };
    if (type === 'quill' && continuationIndent) {
      props.indent = continuationIndent;
      if (!emitted && isQuillListType(list)) {
        props.listType = QUILL_LIST_TYPES[list];
        if (list === 'checked' || list === 'unchecked') {
          props.checked = list === 'checked';
        }
      }
    }
    const keys: Record<string, string> = heading
      ? { level: 'header', textAlign: 'align' }
      : { textAlign: 'align' };
    const block = element(
      heading ? 'heading' : 'paragraph',
      at,
      type,
      props,
      nodes,
      keys
    );
    const kind = type === 'blockquote' || type === 'table' ? type : 'normal';
    lines.push({
      block,
      kind,
      path,
      rowId: kind === 'table' ? nonEmpty(values.table) : undefined,
    });
    emitted = true;
  };
  if (!parts.length) emit([]);
  for (const part of parts) {
    if (part.kind === 'inline') {
      emit(part.nodes);
    } else {
      diagnose(
        s,
        'fallback-block',
        part.path,
        part.sourceType,
        'lossy',
        'Split mid-line block embed'
      );
      let { block } = part;
      if (
        continuationIndent !== undefined &&
        isElementNode(block) &&
        acceptsIndent(s, block.type)
      ) {
        block = applyList(
          s,
          block,
          { indent: continuationIndent },
          part.path,
          part.sourceType
        );
      }
      lines.push({ block, kind: 'normal', path: part.path });
    }
  }
};

const groupLines = (
  s: ImportState,
  lines: readonly QuillLine[]
): Descendant[] => {
  const blocks: Descendant[] = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (line.kind === 'code') {
      const codeLines = [plainText([line.block], s)];
      let next = i + 1;
      while (
        next < lines.length &&
        lines[next].kind === 'code' &&
        (lines[next].codeLanguage ?? null) === (line.codeLanguage ?? null)
      ) {
        codeLines.push(plainText([lines[next].block], s));
        next += 1;
      }
      const props = { language: line.codeLanguage ?? undefined };
      blocks.push(
        element('codeBlock', line.path, 'code-block', props, [
          { text: codeLines.join('\n') },
        ])
      );
      i = next;
    } else if (line.kind === 'blockquote') {
      const quoteBlocks: Descendant[] = [];
      while (i < lines.length && lines[i].kind === 'blockquote') {
        quoteBlocks.push(lines[i].block);
        i += 1;
      }
      blocks.push(
        element('blockquote', line.path, 'blockquote', undefined, quoteBlocks)
      );
    } else if (line.kind === 'table') {
      const rows: Descendant[] = [];
      while (i < lines.length && lines[i].kind === 'table') {
        const { rowId } = lines[i];
        const cells: Descendant[] = [];
        while (
          i < lines.length &&
          lines[i].kind === 'table' &&
          lines[i].rowId === rowId
        ) {
          cells.push(
            element('tableCell', line.path, 'table', undefined, [
              lines[i].block,
            ])
          );
          i += 1;
        }
        rows.push(element('tableRow', line.path, 'table', undefined, cells));
      }
      blocks.push(element('table', line.path, 'table', undefined, rows));
    } else {
      blocks.push(line.block);
      i += 1;
    }
  }
  return blocks;
};
const QUILL_CSS_MAP: Readonly<Record<string, string>> = {
  background: 'backgroundColor',
  color: 'color',
  font: 'fontFamily',
  size: 'fontSize',
};

const insertEmbed = (
  s: ImportState,
  op: Fields,
  insertValue: Fields,
  attrs: Fields | undefined,
  opPath: string,
  inlineRun: Descendant[],
  lineParts: PendingLinePart[],
  lines: QuillLine[],
  convertNestedOps: (nodes: readonly unknown[], path: string) => Descendant[]
): number => {
  const embedType = Object.keys(insertValue)[0] ?? 'embed';
  const pushBlockPart = (block: Descendant, sourceType: string) => {
    if (inlineRun.length > 0) {
      lineParts.push({ kind: 'inline', nodes: inlineRun.splice(0) });
    }
    lineParts.push({ block, kind: 'block', path: opPath, sourceType });
  };

  const customNodes = customNodeFor(
    s,
    embedType,
    op,
    opPath,
    (nodes) =>
      withDepth(s, opPath, embedType, () =>
        convertNestedOps(nodes, `${opPath}.ops`)
      ),
    true
  );
  if (customNodes) {
    for (const node of customNodes) {
      if (isBlockElement(node, s)) {
        pushBlockPart(node, embedType);
      } else {
        inlineRun.push(node);
      }
    }
    return -1;
  }

  checkKeys(s, insertValue, `${opPath}.insert`, embedType, embedType);

  if (embedType === 'formula') {
    if (attrs) {
      for (const key in attrs) {
        if (
          Object.hasOwn(attrs, key) &&
          attrs[key] != null &&
          attrs[key] !== false
        ) {
          diagnose(s, 'dropped-mark', `${opPath}.attributes.${key}`, key);
        }
      }
    }
    inlineRun.push(
      element('inlineEquation', opPath, embedType, {
        latex: readString(
          s,
          insertValue.formula,
          `${opPath}.insert.formula`,
          embedType
        ),
      })
    );
    return -1;
  }

  const isDivider = embedType === 'divider' || embedType === 'hr';
  if (isDivider || embedType === 'image' || embedType === 'video') {
    if (attrs) {
      checkKeys(
        s,
        attrs,
        `${opPath}.attributes`,
        embedType,
        embedType === 'image'
          ? 'alt width'
          : embedType === 'video'
            ? 'width'
            : ''
      );
    }
    const embedBlock = isDivider
      ? element('horizontalRule', opPath, embedType)
      : element(
          embedType === 'image' ? 'image' : 'mediaEmbed',
          `${opPath}.insert`,
          embedType,
          {
            alt:
              embedType === 'image'
                ? optionalString(
                    s,
                    attrs?.alt,
                    `${opPath}.attributes.alt`,
                    embedType
                  )
                : undefined,
            url: insertValue[embedType],
            width: readWidth(
              s,
              attrs?.width,
              `${opPath}.attributes.width`,
              embedType,
              true
            ),
          },
          undefined,
          { url: embedType }
        );

    if (isDivider && inlineRun.length === 0 && lineParts.length === 0) {
      lines.push({ block: embedBlock, kind: 'normal', path: opPath });
      return lines.length - 1;
    }
    pushBlockPart(embedBlock, embedType);
    return -1;
  }

  diagnose(s, 'unsupported-node', `${opPath}.insert`, embedType);
  return -1;
};

/** Import a Quill Delta JSON document (`{ ops }`) into canonical Plate v54 format. */
export function importQuillDelta(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  return importDialect('quill', input, options, quill);
}
const quill = {
  markMap: QUILL_CSS_MAP,
  root: (input: unknown) =>
    isRecord(input) && Array.isArray(input.ops)
      ? {
          nodes: input.ops,
          path: '$.ops',
          check: (s: ImportState) => checkKeys(s, input, '$', 'quill', 'ops'),
        }
      : undefined,
  stream: (s: ImportState, source: unknown, rootPath: string) => {
    const convertOps = (
      ops: readonly unknown[],
      opsPath: string
    ): Descendant[] => {
      const lines: QuillLine[] = [];
      let inlineRun: Descendant[] = [];
      let lineParts: PendingLinePart[] = [];
      let pendingEmbed = -1;

      const flush = (
        attrs: Fields | undefined,
        path: string,
        mixedInlineOp?: boolean
      ) => {
        if (inlineRun.length) {
          lineParts.push({ kind: 'inline', nodes: inlineRun });
        }
        flushLine(s, lines, lineParts, attrs, path, mixedInlineOp);
        lineParts = [];
        inlineRun = [];
      };

      for (let opIndex = 0; opIndex < ops.length; opIndex += 1) {
        const op = ops[opIndex];
        const opPath = `${opsPath}[${opIndex}]`;
        if (!isRecord(op)) {
          diagnose(s, 'unsupported-node', opPath, 'op');
          pendingEmbed = -1;
          continue;
        }
        countNode(s, opPath, 'op');
        checkKeys(s, op, opPath, 'op', 'attributes delete insert retain');

        const attrs = isRecord(op.attributes) ? op.attributes : undefined;
        if (op.attributes != null && !attrs) {
          diagnose(s, 'dropped-property', `${opPath}.attributes`, 'op');
        }
        const insertValue = op.insert;
        if (insertValue === undefined) {
          if (op.retain !== undefined || op.delete !== undefined) {
            diagnose(s, 'unsupported-node', opPath, 'op');
          }
          pendingEmbed = -1;
          continue;
        }

        if (typeof insertValue === 'string') {
          const segments = insertValue.split('\n');
          const skip = pendingEmbed !== -1 && insertValue.startsWith('\n');
          if (skip && insertValue === '\n') {
            styleEmbed(s, lines, pendingEmbed, attrs, opPath);
          }
          pendingEmbed = -1;
          const at = `${opPath}.attributes`;
          const skipKeys =
            segments.length > 1 ? QUILL_LINE_ATTR_SET : undefined;
          let marks: Fields | undefined;
          let url: unknown;
          for (let i = skip ? 1 : 0; i < segments.length; i++) {
            const text = segments[i];
            if (text) {
              marks ??= attrs
                ? readTextMarks(
                    s,
                    attrs,
                    at,
                    false,
                    (link) => {
                      url = link;
                    },
                    skipKeys
                  )
                : {};
              const leaf = { ...marks, text };
              inlineRun.push(
                url === undefined
                  ? leaf
                  : element('link', at, 'link', { url }, [leaf], {
                      url: 'link',
                    })
              );
            }
            if (i < segments.length - 1) {
              countNode(s, opPath, 'line');
              flush(attrs, opPath, Boolean(text));
            }
          }
        } else if (isRecord(insertValue)) {
          pendingEmbed = insertEmbed(
            s,
            op,
            insertValue,
            attrs,
            opPath,
            inlineRun,
            lineParts,
            lines,
            convertOps
          );
        } else {
          pendingEmbed = -1;
          diagnose(
            s,
            'unsupported-node',
            `${opPath}.insert`,
            typeof insertValue
          );
        }
      }

      if (inlineRun.length > 0 || lineParts.length > 0) {
        flush(undefined, opsPath);
      }

      return groupLines(s, lines);
    };

    return convertOps(source as unknown[], rootPath);
  },
};
