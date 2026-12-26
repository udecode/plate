import type { Descendant } from '../core/types';
import {
  acceptsIndent,
  applyListPropsToBlock,
  createImportedElement,
  extractPlainText,
  isElementNode,
  isTextNode,
  readNonEmptyString,
  readOptionalIndent,
  readPositiveNumber,
  recordDiagnostic,
  warnNonEmptyKeys,
  warnUnknownKeys,
} from './import-core.internal';
import type { ImportState, UnknownRecord } from './import-types.internal';

const QUILL_LINE_ATTR_KEYS =
  'align blockquote code-block header indent list table';
export const QUILL_LINE_ATTR_SET =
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

export type QuillLine = Readonly<{
  block: Descendant;
  codeLanguage?: string | null;
  kind: 'blockquote' | 'code' | 'normal' | 'table';
  path: string;
  rowId?: string;
}>;

export type PendingLinePart =
  | Readonly<{ kind: 'inline'; nodes: Descendant[] }>
  | Readonly<{
      block: Descendant;
      kind: 'block';
      path: string;
      sourceType: string;
    }>;

const isQuillListType = (value: unknown): value is string =>
  typeof value === 'string' && Object.hasOwn(QUILL_LIST_TYPES, value);

export const applyAttrsToStandaloneBlock = (
  state: ImportState,
  lines: QuillLine[],
  lineIndex: number,
  attrs: UnknownRecord | undefined,
  opPath: string
): void => {
  if (!attrs) return;
  const embedLine = lines[lineIndex];
  const embedBlock = embedLine?.block;
  const indent = readPositiveNumber(attrs.indent, true);
  if (
    indent !== undefined &&
    isElementNode(embedBlock) &&
    acceptsIndent(state, embedBlock.type)
  ) {
    lines[lineIndex] = { ...embedLine, block: { ...embedBlock, indent } };
    warnUnknownKeys(
      state,
      attrs,
      `${opPath}.attributes`,
      embedBlock.type,
      'indent'
    );
  } else {
    warnUnknownKeys(
      state,
      attrs,
      `${opPath}.attributes`,
      isElementNode(embedBlock) ? embedBlock.type : 'embed',
      ''
    );
  }
};

const validateQuillLineAttrs = (
  state: ImportState,
  attrs: UnknownRecord | undefined,
  path: string,
  mixedInlineOp?: boolean
): void => {
  if (!attrs) return;
  const attrPath = `${path}.attributes`;
  if (!mixedInlineOp) {
    warnUnknownKeys(state, attrs, attrPath, 'quill', QUILL_LINE_ATTR_KEYS);
  }
  if (attrs['code-block'] && attrs['code-block'] !== false) {
    warnNonEmptyKeys(
      state,
      attrs,
      attrPath,
      'code-block',
      QUILL_LINE_DISALLOW['code-block']
    );
    return;
  }
  if (
    attrs.table != null &&
    attrs.table !== false &&
    typeof attrs.table !== 'string'
  ) {
    recordDiagnostic(state, 'dropped-property', `${attrPath}.table`, 'table');
  }
  if (readNonEmptyString(attrs.table)) {
    warnNonEmptyKeys(
      state,
      attrs,
      attrPath,
      'table',
      QUILL_LINE_DISALLOW.table
    );
    return;
  }
  if (attrs.blockquote != null && typeof attrs.blockquote !== 'boolean') {
    recordDiagnostic(
      state,
      'dropped-property',
      `${attrPath}.blockquote`,
      'blockquote'
    );
  }
  if (attrs.blockquote === true) {
    warnNonEmptyKeys(
      state,
      attrs,
      attrPath,
      'blockquote',
      QUILL_LINE_DISALLOW.blockquote
    );
    return;
  }
  if (attrs.header != null && attrs.header !== false) {
    warnNonEmptyKeys(
      state,
      attrs,
      attrPath,
      'header',
      QUILL_LINE_DISALLOW.header
    );
    return;
  }
  readOptionalIndent(state, attrs.indent, `${attrPath}.indent`, 'quill');
  if (
    attrs.list != null &&
    attrs.list !== false &&
    !isQuillListType(attrs.list)
  ) {
    recordDiagnostic(state, 'dropped-property', `${attrPath}.list`, 'list');
  }
};

const emitQuillInlineSegment = (
  state: ImportState,
  lines: QuillLine[],
  currentInline: Descendant[],
  attrs: UnknownRecord | undefined,
  path: string,
  isContinuationListSegment: boolean
): void => {
  const codeBlockAttr = attrs?.['code-block'];
  if (codeBlockAttr && codeBlockAttr !== false) {
    if (
      typeof codeBlockAttr !== 'boolean' &&
      typeof codeBlockAttr !== 'string'
    ) {
      recordDiagnostic(
        state,
        'dropped-property',
        `${path}.attributes.code-block`,
        'code-block'
      );
    }
    if (
      currentInline.some(
        (node) => isTextNode(node) && Object.keys(node).length > 1
      )
    ) {
      recordDiagnostic(state, 'dropped-mark', path, 'code-block');
    }
    const codeLanguage =
      typeof codeBlockAttr === 'string' && codeBlockAttr !== 'plain'
        ? (readNonEmptyString(codeBlockAttr) ?? null)
        : null;
    lines.push({
      block: createImportedElement(
        'codeBlock',
        path,
        'code-block',
        { language: codeLanguage ?? undefined },
        [{ text: extractPlainText(currentInline, state) }]
      ),
      codeLanguage,
      kind: 'code',
      path,
    });
    return;
  }

  const tableRowId = readNonEmptyString(attrs?.table);
  if (tableRowId) {
    lines.push({
      block: createImportedElement(
        'paragraph',
        `${path}.attributes`,
        'table',
        { textAlign: attrs?.align },
        currentInline,
        { textAlign: 'align' }
      ),
      kind: 'table',
      path,
      rowId: tableRowId,
    });
    return;
  }

  const textAlign = attrs?.align;
  if (attrs?.blockquote === true) {
    lines.push({
      block: createImportedElement(
        'paragraph',
        `${path}.attributes`,
        'blockquote',
        { textAlign },
        currentInline,
        { textAlign: 'align' }
      ),
      kind: 'blockquote',
      path,
    });
    return;
  }

  if (attrs?.header != null && attrs.header !== false) {
    lines.push({
      block: createImportedElement(
        'heading',
        `${path}.attributes`,
        'header',
        { level: attrs.header, textAlign },
        currentInline,
        { level: 'header', textAlign: 'align' }
      ),
      kind: 'normal',
      path,
    });
    return;
  }

  const paragraphProps: UnknownRecord = { textAlign };
  const indent = readPositiveNumber(attrs?.indent, true) ?? 0;
  const listAttr = attrs?.list;
  if (isQuillListType(listAttr)) {
    paragraphProps.indent = indent + 1;
    if (!isContinuationListSegment) {
      paragraphProps.listType = QUILL_LIST_TYPES[listAttr];
      if (listAttr === 'checked' || listAttr === 'unchecked') {
        paragraphProps.checked = listAttr === 'checked';
      }
    }
  } else if (indent > 0) {
    paragraphProps.indent = indent;
  }

  lines.push({
    block: createImportedElement(
      'paragraph',
      `${path}.attributes`,
      'quill',
      paragraphProps,
      currentInline,
      { textAlign: 'align' }
    ),
    kind: 'normal',
    path,
  });
};

export const flushQuillLine = (
  state: ImportState,
  lines: QuillLine[],
  parts: PendingLinePart[],
  attrs: UnknownRecord | undefined,
  path: string,
  mixedInlineOp?: boolean
): void => {
  if (parts.length > 0 && parts.every((part) => part.kind === 'block')) {
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      if (part.kind !== 'block') continue;
      lines.push({ block: part.block, kind: 'normal', path: part.path });
      if (i === parts.length - 1 && attrs && !mixedInlineOp) {
        applyAttrsToStandaloneBlock(
          state,
          lines,
          lines.length - 1,
          attrs,
          path
        );
      }
    }
    return;
  }

  validateQuillLineAttrs(state, attrs, path, mixedInlineOp);

  if (parts.length === 0) {
    emitQuillInlineSegment(state, lines, [], attrs, path, false);
    return;
  }
  if (parts.length === 1 && parts[0].kind === 'inline') {
    emitQuillInlineSegment(state, lines, parts[0].nodes, attrs, path, false);
    return;
  }

  const isListLine = isQuillListType(attrs?.list);
  const rawIndent = readPositiveNumber(attrs?.indent, true) ?? 0;
  const continuationIndent = isListLine
    ? rawIndent + 1
    : rawIndent || undefined;
  let emittedInlineSegment = false;

  for (const part of parts) {
    if (part.kind === 'inline') {
      emitQuillInlineSegment(
        state,
        lines,
        part.nodes,
        attrs,
        path,
        isListLine && emittedInlineSegment
      );
      emittedInlineSegment = true;
    } else {
      recordDiagnostic(
        state,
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
        acceptsIndent(state, block.type)
      ) {
        block = applyListPropsToBlock(
          state,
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

export const groupQuillLines = (
  s: ImportState,
  lines: readonly QuillLine[]
): Descendant[] => {
  const blocks: Descendant[] = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (line.kind === 'code') {
      const codeLines = [extractPlainText([line.block], s)];
      let next = i + 1;
      while (
        next < lines.length &&
        lines[next].kind === 'code' &&
        (lines[next].codeLanguage ?? null) === (line.codeLanguage ?? null)
      ) {
        codeLines.push(extractPlainText([lines[next].block], s));
        next += 1;
      }
      const props = { language: line.codeLanguage ?? undefined };
      blocks.push(
        createImportedElement('codeBlock', line.path, 'code-block', props, [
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
        createImportedElement(
          'blockquote',
          line.path,
          'blockquote',
          undefined,
          quoteBlocks
        )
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
            createImportedElement('tableCell', line.path, 'table', undefined, [
              lines[i].block,
            ])
          );
          i += 1;
        }
        rows.push(
          createImportedElement(
            'tableRow',
            line.path,
            'table',
            undefined,
            cells
          )
        );
      }
      blocks.push(
        createImportedElement('table', line.path, 'table', undefined, rows)
      );
    } else {
      blocks.push(line.block);
      i += 1;
    }
  }
  return blocks;
};
