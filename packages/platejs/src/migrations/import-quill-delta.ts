import type { Descendant } from './detached.internal';
import * as C from './import-core.internal';
import { customNodeFor } from './import-custom-mappers.internal';
import { readTextMarks } from './import-marks.internal';
import { importDialect } from './import-pipeline.internal';
import type {
  Fields,
  ImportExternalDocumentOptions,
  ImportExternalDocumentResult,
  ImportState,
} from './import-types.internal';

const LINE_ATTR_KEYS = 'align blockquote code-block header indent list table';
const LINE_ATTR_SET = new Set(LINE_ATTR_KEYS.split(' '));
const LIST_TYPES: Readonly<Record<string, string>> = {
  bullet: 'bulleted',
  checked: 'task',
  ordered: 'numbered',
  unchecked: 'task',
};
const LINE_DISALLOW: Readonly<Record<string, readonly string[]>> = {
  blockquote: ['header', 'indent', 'list'],
  'code-block': ['align', 'blockquote', 'header', 'indent', 'list', 'table'],
  header: ['indent', 'list'],
  table: ['blockquote', 'header', 'indent', 'list'],
};
const QUILL_CSS: Readonly<Record<string, string>> = {
  background: 'backgroundColor',
  color: 'color',
  font: 'fontFamily',
  size: 'fontSize',
};

type QuillLine = Readonly<{
  block: Descendant;
  codeLanguage?: string | null;
  kind: 'blockquote' | 'code' | 'normal' | 'table';
  path: string;
  rowId?: string;
}>;
type LinePart =
  | Readonly<{ kind: 'inline'; nodes: Descendant[] }>
  | Readonly<{
      block: Descendant;
      kind: 'block';
      path: string;
      sourceType: string;
    }>;

const isListType = (v: unknown): v is string =>
  typeof v === 'string' && Object.hasOwn(LIST_TYPES, v);

const styleEmbed = (
  s: ImportState,
  lines: QuillLine[],
  idx: number,
  attrs: Fields | undefined,
  p: string
) => {
  if (!attrs) return;
  const line = lines[idx];
  const { block } = line;
  const indent = C.positive(attrs.indent, true);
  const type = C.isElementNode(block) ? block.type : 'embed';
  const keep =
    indent !== undefined && C.isElementNode(block) && C.acceptsIndent(s, type);
  if (keep) lines[idx] = { ...line, block: { ...block, indent } };
  C.checkKeys(s, attrs, `${p}.attributes`, type, keep ? 'indent' : '');
};

const resolveLineType = (s: ImportState, attrs: Fields, p: string) => {
  const drop = (k: string) => C.diagnose(s, 'dropped-property', `${p}.${k}`, k);
  const { blockquote, header, list, table } = attrs;
  if (attrs['code-block']) return 'code-block';
  if (table != null && table !== false && typeof table !== 'string') {
    drop('table');
  }
  if (C.nonEmpty(table)) return 'table';
  if (blockquote != null && typeof blockquote !== 'boolean') drop('blockquote');
  if (blockquote === true) return 'blockquote';
  if (header != null && header !== false) return 'header';
  C.readIndent(s, attrs.indent, `${p}.indent`, 'quill');
  if (list != null && list !== false && !isListType(list)) drop('list');
  return 'quill';
};

const flushLine = (
  s: ImportState,
  lines: QuillLine[],
  parts: LinePart[],
  attrs: Fields | undefined,
  p: string,
  mixed?: boolean
) => {
  if (parts.length && parts.every((pt) => pt.kind === 'block')) {
    parts.forEach((pt, i) => {
      if (pt.kind !== 'block') return;
      lines.push({ block: pt.block, kind: 'normal', path: pt.path });
      if (i === parts.length - 1 && attrs && !mixed) {
        styleEmbed(s, lines, lines.length - 1, attrs, p);
      }
    });
    return;
  }
  const at = `${p}.attributes`;
  const values = attrs ?? {};
  if (attrs && !mixed) C.checkKeys(s, attrs, at, 'quill', LINE_ATTR_KEYS);
  const type = attrs ? resolveLineType(s, attrs, at) : 'quill';
  if (type !== 'quill') {
    C.checkDefaults(s, values, at, type, LINE_DISALLOW[type]);
  }
  const { align: textAlign, header, list } = values;
  const depth = C.positive(values.indent, true) ?? 0;
  const contIndent = isListType(list) ? depth + 1 : depth || undefined;
  let emitted = false;

  const emit = (nodes: Descendant[]) => {
    if (type === 'code-block') {
      const code = values[type];
      if (typeof code !== 'boolean' && typeof code !== 'string') {
        C.diagnose(s, 'dropped-property', `${at}.${type}`, type);
      }
      if (nodes.some((n) => C.isTextNode(n) && Object.keys(n).length > 1)) {
        C.diagnose(s, 'dropped-mark', p, type);
      }
      const language =
        typeof code === 'string' && code !== 'plain'
          ? C.nonEmpty(code)
          : undefined;
      lines.push({
        block: C.element('codeBlock', p, type, { language }, [
          { text: C.plainText(nodes, s) },
        ]),
        codeLanguage: language ?? null,
        kind: 'code',
        path: p,
      });
      return;
    }
    const h = type === 'header';
    const props: Fields = h ? { level: header, textAlign } : { textAlign };
    if (type === 'quill' && contIndent) {
      props.indent = contIndent;
      if (!emitted && isListType(list)) {
        props.listType = LIST_TYPES[list];
        if (list === 'checked' || list === 'unchecked') {
          props.checked = list === 'checked';
        }
      }
    }
    const kind = type === 'blockquote' || type === 'table' ? type : 'normal';
    lines.push({
      block: C.element(
        h ? 'heading' : 'paragraph',
        at,
        type,
        props,
        nodes,
        h ? { level: 'header', textAlign: 'align' } : { textAlign: 'align' }
      ),
      kind,
      path: p,
      rowId: kind === 'table' ? C.nonEmpty(values.table) : undefined,
    });
    emitted = true;
  };

  if (!parts.length) emit([]);
  for (const pt of parts) {
    if (pt.kind === 'inline') emit(pt.nodes);
    else {
      C.diagnose(
        s,
        'fallback-block',
        pt.path,
        pt.sourceType,
        'lossy',
        'Split mid-line block embed'
      );
      let { block } = pt;
      if (
        contIndent !== undefined &&
        C.isElementNode(block) &&
        C.acceptsIndent(s, block.type)
      ) {
        block = C.applyList(
          s,
          block,
          { indent: contIndent },
          pt.path,
          pt.sourceType
        );
      }
      lines.push({ block, kind: 'normal', path: pt.path });
    }
  }
};

const groupLines = (
  s: ImportState,
  lines: readonly QuillLine[]
): Descendant[] => {
  const out: Descendant[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.kind === 'code') {
      const code: string[] = [C.plainText([line.block], s)];
      let next = i + 1;
      while (
        next < lines.length &&
        lines[next].kind === 'code' &&
        (lines[next].codeLanguage ?? null) === (line.codeLanguage ?? null)
      ) {
        code.push(C.plainText([lines[next].block], s));
        next += 1;
      }
      out.push(
        C.element(
          'codeBlock',
          line.path,
          'code-block',
          { language: line.codeLanguage ?? undefined },
          [{ text: code.join('\n') }]
        )
      );
      i = next;
    } else if (line.kind === 'blockquote') {
      const kids: Descendant[] = [];
      while (i < lines.length && lines[i].kind === 'blockquote') {
        kids.push(lines[i].block);
        i += 1;
      }
      out.push(
        C.element('blockquote', line.path, 'blockquote', undefined, kids)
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
            C.element('tableCell', line.path, 'table', undefined, [
              lines[i].block,
            ])
          );
          i += 1;
        }
        rows.push(C.element('tableRow', line.path, 'table', undefined, cells));
      }
      out.push(C.element('table', line.path, 'table', undefined, rows));
    } else {
      out.push(line.block);
      i += 1;
    }
  }
  return out;
};

const insertEmbed = (
  s: ImportState,
  op: Fields,
  ins: Fields,
  attrs: Fields | undefined,
  p: string,
  inlineRun: Descendant[],
  parts: LinePart[],
  lines: QuillLine[],
  convertOps: (ops: readonly unknown[], path: string) => Descendant[]
): number => {
  const et = Object.keys(ins)[0] ?? 'embed';
  const pushBlock = (block: Descendant, st: string) => {
    if (inlineRun.length) {
      parts.push({ kind: 'inline', nodes: inlineRun.splice(0) });
    }
    parts.push({ block, kind: 'block', path: p, sourceType: st });
  };
  const custom = customNodeFor(
    s,
    et,
    op,
    p,
    (nodes) => C.withDepth(s, p, et, () => convertOps(nodes, `${p}.ops`)),
    true
  );
  if (custom) {
    for (const n of custom) {
      if (C.isBlockElement(n, s)) pushBlock(n, et);
      else inlineRun.push(n);
    }
    return -1;
  }
  C.checkKeys(s, ins, `${p}.insert`, et, et);
  if (et === 'formula') {
    if (attrs) {
      for (const k in attrs) {
        if (Object.hasOwn(attrs, k) && attrs[k] != null && attrs[k] !== false) {
          C.diagnose(s, 'dropped-mark', `${p}.attributes.${k}`, k);
        }
      }
    }
    inlineRun.push(
      C.element('inlineEquation', p, et, {
        latex: C.readString(s, ins.formula, `${p}.insert.formula`, et),
      })
    );
    return -1;
  }
  const isDiv = et === 'divider' || et === 'hr';
  if (isDiv || et === 'image' || et === 'video') {
    const ar = attrs ? C.propsOf(s, attrs, `${p}.attributes`, et) : undefined;
    ar?.k(et === 'image' ? 'alt width' : et === 'video' ? 'width' : '');
    const block = isDiv
      ? C.element('horizontalRule', p, et)
      : C.element(
          et === 'image' ? 'image' : 'mediaEmbed',
          `${p}.insert`,
          et,
          {
            alt: et === 'image' ? ar?.o('alt') : undefined,
            url: ins[et],
            width: ar?.w('width', true),
          },
          undefined,
          { url: et }
        );
    if (isDiv && !inlineRun.length && !parts.length) {
      return lines.push({ block, kind: 'normal', path: p }) - 1;
    }
    pushBlock(block, et);
    return -1;
  }
  C.diagnose(s, 'unsupported-node', `${p}.insert`, et);
  return -1;
};

const quill = {
  markMap: QUILL_CSS,
  root: (input: unknown) =>
    C.isRecord(input) && Array.isArray(input.ops)
      ? {
          check: (s: ImportState) => C.checkKeys(s, input, '$', 'quill', 'ops'),
          nodes: input.ops,
          path: '$.ops',
        }
      : undefined,
  stream(s: ImportState, source: unknown, rootPath: string) {
    const convertOps = (
      ops: readonly unknown[],
      opsPath: string
    ): Descendant[] => {
      const lines: QuillLine[] = [];
      let inlineRun: Descendant[] = [];
      let parts: LinePart[] = [];
      let pendingEmbed = -1;
      const flush = (
        attrs: Fields | undefined,
        path: string,
        mixed?: boolean
      ) => {
        if (inlineRun.length) parts.push({ kind: 'inline', nodes: inlineRun });
        flushLine(s, lines, parts, attrs, path, mixed);
        parts = [];
        inlineRun = [];
      };
      ops.forEach((op, i) => {
        const opPath = `${opsPath}[${i}]`;
        if (!C.isRecord(op)) {
          C.diagnose(s, 'unsupported-node', opPath, 'op');
          pendingEmbed = -1;
          return;
        }
        C.countNode(s, opPath, 'op');
        C.checkKeys(s, op, opPath, 'op', 'attributes delete insert retain');
        const attrs = C.isRecord(op.attributes) ? op.attributes : undefined;
        if (op.attributes != null && !attrs) {
          C.diagnose(s, 'dropped-property', `${opPath}.attributes`, 'op');
        }
        const ins = op.insert;
        if (ins === undefined) {
          if (op.retain !== undefined || op.delete !== undefined) {
            C.diagnose(s, 'unsupported-node', opPath, 'op');
          }
          pendingEmbed = -1;
          return;
        }
        if (typeof ins === 'string') {
          const segs = ins.split('\n');
          const skip = pendingEmbed !== -1 && ins.startsWith('\n');
          if (skip && ins === '\n') {
            styleEmbed(s, lines, pendingEmbed, attrs, opPath);
          }
          pendingEmbed = -1;
          const at = `${opPath}.attributes`;
          const skipKeys = segs.length > 1 ? LINE_ATTR_SET : undefined;
          let marks: Fields | undefined;
          let url: unknown;
          for (let j = skip ? 1 : 0; j < segs.length; j += 1) {
            const text = segs[j];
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
                  : C.element('link', at, 'link', { url }, [leaf], {
                      url: 'link',
                    })
              );
            }
            if (j < segs.length - 1) {
              C.countNode(s, opPath, 'line');
              flush(attrs, opPath, Boolean(text));
            }
          }
        } else if (C.isRecord(ins)) {
          pendingEmbed = insertEmbed(
            s,
            op,
            ins,
            attrs,
            opPath,
            inlineRun,
            parts,
            lines,
            convertOps
          );
        } else {
          pendingEmbed = -1;
          C.diagnose(s, 'unsupported-node', `${opPath}.insert`, typeof ins);
        }
      });
      if (inlineRun.length || parts.length) flush(undefined, opsPath);
      return groupLines(s, lines);
    };
    return convertOps(source as unknown[], rootPath);
  },
};

/** Import a Quill Delta JSON document (`{ ops }`) into canonical Plate v54 format. */
export function importQuillDelta(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  return importDialect('quill', input, options, quill);
}
